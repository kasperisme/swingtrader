#!/usr/bin/env python3
"""
generate_blog_post.py — Auto-generate and publish news impact blog posts to Sanity,
then post an X (Twitter) thread summarising the analysis with a backlink.

Queries the Supabase swingtrader schema for recently scored news articles,
uses the local Ollama instance to write a structured analysis post, then
publishes it to the newsimpactscreener Sanity project (project ID: y2lg8a3c).
Optionally posts a 4-tweet X thread using the same research data.

Modes:
  pre-market   — looks back 14 h (overnight news), run at 08:30 ET weekdays
  intra-market — looks back  6 h (morning session), run at 14:30 ET weekdays

Usage:
  python scripts/generate_blog_post.py --mode pre-market
  python scripts/generate_blog_post.py --mode intra-market
  python scripts/generate_blog_post.py --mode pre-market --dry-run
  python scripts/generate_blog_post.py --mode pre-market --skip-x
  python scripts/generate_blog_post.py --check-x-auth

Required env vars (analytics/.env):
  SUPABASE_URL, SUPABASE_KEY, SUPABASE_SCHEMA
  SANITY_TOKEN   — Sanity write token (Editor role or above)

Optional env vars:
  SANITY_PROJECT_ID        (default: y2lg8a3c)
  SANITY_DATASET           (default: production)
  OLLAMA_BASE_URL          (default: http://localhost:11434)
  OLLAMA_BLOG_MODEL        (default: OLLAMA_IMPACT_MODEL → gemma4:e4b)
  NEWS_LOOKBACK_HOURS      (override default per mode)
  NEWS_MAX_ARTICLES        (default: 20 — max articles pulled for analysis)
  SITE_BASE_URL            (default: https://newsimpactscreener.com)
  X_CONSUMER_KEY           — OAuth 1.0a API Key
  X_CONSUMER_SECRET        — OAuth 1.0a API Secret
  X_ACCESS_TOKEN           — OAuth 1.0a Access Token
  X_ACCESS_SECRET          — OAuth 1.0a Access Token Secret
  X_OAUTH1_CALLBACK        — OAuth 1.0a callback URL (default: oob)
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import os
import pathlib
import re
import sys
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

import httpx
from dotenv import load_dotenv

# ---------------------------------------------------------------------------
# Bootstrap
# ---------------------------------------------------------------------------

_REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
load_dotenv(dotenv_path=_REPO_ROOT / ".env")

sys.path.insert(0, str(_REPO_ROOT))

from shared.db import get_supabase_client, _as_json  # noqa: E402
from services.agent_core import simple_chat  # noqa: E402
from services.rag import search_news  # noqa: E402

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(message)s",
    datefmt="%H:%M:%S",
)
log = logging.getLogger(__name__)
USE_SEMANTIC_RETRIEVAL = os.environ.get(
    "USE_SEMANTIC_RETRIEVAL", "true"
).strip().lower() not in {"0", "false", "no", "off"}

try:
    from xdk import Client as XClient  # type: ignore
    from xdk.oauth1_auth import OAuth1  # type: ignore

    _XDK_AVAILABLE = True
except ImportError:
    _XDK_AVAILABLE = False

# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------

SANITY_PROJECT_ID = os.environ.get("SANITY_PROJECT_ID", "y2lg8a3c")
SANITY_DATASET = os.environ.get("SANITY_DATASET", "production")
SANITY_API_VER = "2021-06-07"
SANITY_TOKEN = os.environ.get("SANITY_TOKEN", "")

SITE_BASE_URL = os.environ.get(
    "SITE_BASE_URL", "https://newsimpactscreener.com"
).rstrip("/")
X_ACCESS_TOKEN = os.environ.get("X_ACCESS_TOKEN", "")
X_ACCESS_SECRET = os.environ.get("X_ACCESS_SECRET", "")
X_CONSUMER_KEY = os.environ.get("X_CONSUMER_KEY", "")
X_CONSUMER_SECRET = os.environ.get("X_CONSUMER_SECRET", "")
X_OAUTH1_CALLBACK = os.environ.get("X_OAUTH1_CALLBACK", "oob")

AUTHOR_ID = "81d00698-faa2-4dc7-81b8-bec6ec3b8884"

CATEGORY_IDS = {
    "pre-market": "1ca18181-78f8-4c58-8bf8-e9acc1c8c127",
    "intra-market": "3dcae939-2a2f-4768-aee0-adefd45f9f54",
    "news-impact": "728b9f28-2c16-4984-8764-c765fa27fa92",
}

LOOKBACK_HOURS = {
    "pre-market": 14,
    "intra-market": 6,
}

EASTERN_TZ_OFFSET = timedelta(hours=-4)  # EDT; use -5 for EST (standard)

# ---------------------------------------------------------------------------
# Supabase helpers
# ---------------------------------------------------------------------------


def _fetch_recent_articles(
    mode: str, lookback_hours: int, max_articles: int
) -> list[dict]:
    """
    Pull scored articles from Supabase: news_articles JOIN news_impact_vectors.

    Returns a list of dicts with keys:
      id, title, url, slug, source, created_at,
      impact_json, top_dimensions
    """
    client = get_supabase_client()
    schema = "swingtrader"

    since = datetime.now(timezone.utc) - timedelta(hours=lookback_hours)
    since_iso = since.isoformat()

    art_res = (
        client.schema(schema)
        .table("news_articles")
        .select("id, title, url, slug, source, created_at")
        .gte("created_at", since_iso)
        .order("created_at", desc=True)
        .limit(max_articles)
        .execute()
    )
    articles = art_res.data or []
    if not articles:
        log.warning("No articles found in the last %d hours.", lookback_hours)
        return []

    article_ids = [a["id"] for a in articles]

    vec_res = (
        client.schema(schema)
        .table("news_impact_vectors")
        .select("article_id, impact_json, top_dimensions")
        .in_("article_id", article_ids)
        .execute()
    )
    vectors_by_id: dict[int, dict] = {v["article_id"]: v for v in (vec_res.data or [])}

    # Attach impact data and filter to articles that have been scored
    enriched = []
    for a in articles:
        vec = vectors_by_id.get(a["id"])
        if vec is None:
            continue  # not yet scored — skip
        enriched.append(
            {
                **a,
                "impact_json": _as_json(vec["impact_json"], default={}),
                "top_dimensions": _as_json(vec["top_dimensions"], default=[]),
            }
        )

    log.info(
        "Fetched %d scored articles (of %d total in window).",
        len(enriched),
        len(articles),
    )
    return enriched


def _fetch_tickers_for_articles(article_ids: list[int]) -> dict[int, list[str]]:
    """Return {article_id: [ticker, ...]} for the given article IDs."""
    if not article_ids:
        return {}
    client = get_supabase_client()
    schema = "swingtrader"
    res = (
        client.schema(schema)
        .table("news_article_tickers")
        .select("article_id, ticker")
        .in_("article_id", article_ids)
        .execute()
    )
    out: dict[int, list[str]] = {}
    for row in res.data or []:
        out.setdefault(row["article_id"], []).append(row["ticker"])
    return out


def _fetch_company_metadata(tickers: list[str]) -> dict[str, dict]:
    """Return {ticker: metadata_json} (sector, industry, name) from company_vectors."""
    if not tickers:
        return {}
    client = get_supabase_client()
    schema = "swingtrader"
    meta: dict[str, dict] = {}
    for t in tickers:
        res = (
            client.schema(schema)
            .table("company_vectors")
            .select("ticker, metadata_json")
            .eq("ticker", t)
            .order("vector_date", desc=True)
            .limit(1)
            .execute()
        )
        if res.data:
            meta[t] = _as_json(res.data[0].get("metadata_json"), default={})
    return meta


# ---------------------------------------------------------------------------
# Data analysis helpers
# ---------------------------------------------------------------------------


def _impact_magnitude(impact_json: dict) -> float:
    """Sum of abs values of all impact dimensions — used to rank articles."""
    return sum(abs(v) for v in impact_json.values() if isinstance(v, (int, float)))


def _top_dims(impact_json: dict, n: int = 5) -> list[tuple[str, float]]:
    """Return top N dimensions by absolute score, descending."""
    items = [(k, v) for k, v in impact_json.items() if isinstance(v, (int, float))]
    return sorted(items, key=lambda x: abs(x[1]), reverse=True)[:n]


def _aggregate_dimensions(articles: list[dict]) -> list[tuple[str, float]]:
    """Cumulative average score per dimension across all articles."""
    totals: dict[str, float] = {}
    counts: dict[str, int] = {}
    for a in articles:
        for dim, score in (a.get("impact_json") or {}).items():
            if isinstance(score, (int, float)):
                totals[dim] = totals.get(dim, 0.0) + score
                counts[dim] = counts.get(dim, 0) + 1
    avgs = {dim: totals[dim] / counts[dim] for dim in totals}
    return sorted(avgs.items(), key=lambda x: abs(x[1]), reverse=True)


def _top_tickers(
    tickers_map: dict[int, list[str]],
    articles: list[dict],
    n: int = 5,
) -> list[str]:
    """Return the N tickers that appear across the highest-impact articles."""
    ticker_weight: dict[str, float] = {}
    for a in articles:
        mag = _impact_magnitude(a.get("impact_json") or {})
        for t in tickers_map.get(a["id"], []):
            ticker_weight[t] = ticker_weight.get(t, 0.0) + mag
    return [
        t
        for t, _ in sorted(ticker_weight.items(), key=lambda x: x[1], reverse=True)[:n]
    ]


_PLAIN_DIMS = {
    "interest_rate_sensitivity_duration": "sensitivity to higher interest rates",
    "pricing_power_structural": "ability to raise prices",
    "price_momentum": "recent price momentum",
    "forward_growth_expectations": "expected future growth",
    "revenue_cyclicality": "swings with the economic cycle",
    "upstream_concentration": "dependence on a few suppliers",
    "valuation_multiple": "valuation level",
    "factor_value": "cheap-valuation (value) appeal",
    "sector_energy": "the energy sector",
    "sector_technology": "the technology sector",
    "consumer_sector": "consumer demand",
    "eps_growth_rate": "earnings growth",
}


def _fmt_dim(dim: str) -> str:
    """Plain-English label for a scorer dimension (falls back to Title Case)."""
    return _PLAIN_DIMS.get(dim, dim.replace("_", " ").lower())


def _valid_symbols(candidates: list[str]) -> set[str]:
    """Subset of candidates that exist in the tickers universe (safe to link to /quote)."""
    if not candidates:
        return set()
    try:
        res = (
            get_supabase_client().schema("swingtrader").table("tickers")
            .select("symbol").in_("symbol", list(set(candidates))).execute()
        )
        return {r["symbol"] for r in res.data or []}
    except Exception as exc:
        log.warning("Ticker validation failed, no links: %s", exc)
        return set()


_TK = r"[A-Z]{1,5}(?:[.\-][A-Z])?"
_NOT_TICKER_LABELS = {"AI", "CEO", "CFO", "EPS", "IT", "ON", "ALL", "US", "FED", "GDP", "IPO", "ETF", "SEC", "FDA", "A", "I"}
TICKER_LABEL = re.compile(rf"^({_TK})((?:\s*(?:&|,|and)\s*{_TK})*)(:?)$")


def _norm_symbol(t: str) -> str:
    """Posts write BRK.B; the tickers table and /quote use BRK-B."""
    return t.replace(".", "-")


def _label_tickers(text: str) -> Optional[tuple[list[str], str]]:
    """'MRVL & LITE:' -> (['MRVL','LITE'], ':'); None if the text is not a pure ticker label."""
    m = TICKER_LABEL.match(text.strip())
    if not m:
        return None
    syms = re.findall(_TK, m.group(1) + m.group(2))
    if any(x in _NOT_TICKER_LABELS for x in syms):
        return None  # ordinary words/acronyms that happen to be symbols
    return syms, m.group(3)


_CORP_SUFFIX = re.compile(
    r"[,.]?\s+(inc|incorporated|corp|corporation|company|co|ltd|limited|plc|holdings?|group|"
    r"class [a-c]|common stock|n\.?v|s\.?a|ag|llc|lp)\b\.?", re.I)


def _company_names(symbols: list[str]) -> dict[str, str]:
    """{symbol: short company name} (e.g. TSLA -> 'Tesla') for linking names in headlines."""
    if not symbols:
        return {}
    try:
        rows = (get_supabase_client().schema("swingtrader").table("tickers")
                .select("symbol,company_name").in_("symbol", list(set(symbols))).execute().data or [])
    except Exception as exc:
        log.warning("Company name lookup failed: %s", exc)
        return {}
    out = {}
    for r in rows:
        n = (r.get("company_name") or "")
        for _ in range(3):
            n = _CORP_SUFFIX.sub("", n)
        n = re.sub(r"\.com$", "", n.strip(" ,."), flags=re.I)
        if len(n) >= 4 and n.lower() not in {"the", "first", "united", "american", "general", "global", "national"}:
            out[r["symbol"]] = n
    return out


def _link_company_names(blocks: list[dict], names: dict[str, str]) -> list[dict]:
    """Link the first mention of each company name inside bold text to /quote/<SYM>."""
    done: set[str] = set()
    out = []
    for b in blocks:
        if b.get("_type") != "block":
            out.append(b); continue
        kids, defs = [], list(b.get("markDefs", []))
        for c in b.get("children", []):
            text = c.get("text", "")
            if c.get("marks") != ["strong"] or not text:
                kids.append(c); continue
            for sym, nm in names.items():
                if sym in done:
                    continue
                m = re.search(rf"(?<![A-Za-z0-9]){re.escape(nm)}(?![A-Za-z0-9])", text, re.I)
                if not m:
                    continue
                k = _key()
                defs.append({"_key": k, "_type": "link", "href": f"/quote/{sym}"})
                if m.start():
                    kids.append({**c, "_key": _key(), "text": text[:m.start()]})
                kids.append({**c, "_key": _key(), "text": text[m.start():m.end()], "marks": ["strong", k]})
                text = text[m.end():]
                done.add(sym)
                c = {**c, "text": text}
                if not text:
                    break
            if text:
                kids.append({**c, "_key": _key(), "text": text})
        out.append({**b, "children": kids, "markDefs": defs})
    return out


_PAREN_TK = re.compile(rf"\(\s*({_TK}(?:\s*[,/&]\s*{_TK})*)\s*\)")


def _paren_candidates(blocks: list[dict]) -> list[str]:
    out: list[str] = []
    for b in blocks or []:
        for c in b.get("children", []):
            for m in _PAREN_TK.finditer(c.get("text", "")):
                out += [_norm_symbol(x) for x in re.findall(_TK, m.group(1))]
    return [x for x in dict.fromkeys(out) if x not in _NOT_TICKER_LABELS]


def _link_paren_tickers(blocks: list[dict], valid: set[str]) -> list[dict]:
    """'Crypto Asset Volatility (COIN, HOOD)' -> each bracketed ticker links to /quote/<SYM>."""
    out = []
    for b in blocks or []:
        if b.get("_type") != "block":
            out.append(b); continue
        kids, defs = [], list(b.get("markDefs", []))
        for c in b.get("children", []):
            text, marks = c.get("text", ""), c.get("marks", [])
            if not set(marks) <= {"strong", "em"} or not _PAREN_TK.search(text):
                kids.append(c); continue
            pos = 0
            for m in _PAREN_TK.finditer(text):
                syms = re.findall(_TK, m.group(1))
                if not all(_norm_symbol(x) in valid for x in syms):
                    continue
                inner = m.start(1)
                kids.append({**c, "_key": _key(), "text": text[pos:inner]})
                cur = inner
                for sym in syms:
                    i = text.index(sym, cur)
                    if i > cur:
                        kids.append({**c, "_key": _key(), "text": text[cur:i]})
                    k = _key()
                    defs.append({"_key": k, "_type": "link", "href": f"/quote/{_norm_symbol(sym)}"})
                    kids.append({**c, "_key": _key(), "text": sym, "marks": [*marks, k]})
                    cur = i + len(sym)
                pos = cur
            kids.append({**c, "_key": _key(), "text": text[pos:]})
        out.append({**b, "children": [k for k in kids if k.get("text")], "markDefs": defs})
    return out


def _ceo_index() -> list[dict]:
    """All directory CEOs: slug, symbols and a first-last matcher that ignores middle names."""
    try:
        rows = (get_supabase_client().schema("swingtrader").table("ceo_directory_v")
                .select("ceo_slug,ceo_name,symbols").limit(1000).execute().data or [])
    except Exception as exc:
        log.warning("CEO directory lookup failed: %s", exc)
        return []
    out = []
    for r in rows:
        parts = re.sub(r"\b(Mr|Ms|Dr|Mrs)\.?\s+", "", r["ceo_name"] or "").split()
        if len(parts) < 2:
            continue
        first, last = parts[0], parts[-1]
        if len(first) < 3 or len(last) < 3:
            continue
        out.append({
            "slug": r["ceo_slug"], "symbols": set(r.get("symbols") or []),
            "key": (first.lower(), last.lower()),
            "rx": re.compile(rf"(?<![A-Za-z]){re.escape(first)}(?:\s+[A-Z][A-Za-z]*\.?)?\s+{re.escape(last)}(?![A-Za-z])"),
        })
    return out


def _link_ceos(blocks: list[dict], ceos: list[dict], tickers: list[str]) -> list[dict]:
    """Link the first mention of each CEO name to /ceos/<slug>. Ambiguous names resolve by
    the post's tickers; if still ambiguous they are left alone."""
    by_key: dict[tuple, list[dict]] = {}
    for c in ceos:
        by_key.setdefault(c["key"], []).append(c)
    tset = {_norm_symbol(t) for t in tickers}
    chosen = []
    for group in by_key.values():
        if len(group) == 1:
            chosen.append(group[0])
        else:
            hit = [c for c in group if c["symbols"] & tset]
            if len(hit) == 1:
                chosen.append(hit[0])
    done: set[str] = set()
    out = []
    for b in blocks or []:
        if b.get("_type") != "block":
            out.append(b); continue
        kids, defs = [], list(b.get("markDefs", []))
        for ch in b.get("children", []):
            text, marks = ch.get("text", ""), ch.get("marks", [])
            if not text or not set(marks) <= {"strong", "em"}:
                kids.append(ch); continue
            while True:
                found = None
                for c in chosen:
                    if c["slug"] in done:
                        continue
                    m = c["rx"].search(text)
                    if m and (found is None or m.start() < found[1].start()):
                        found = (c, m)
                if not found:
                    break
                c, m = found
                k = _key()
                defs.append({"_key": k, "_type": "link", "href": f"/ceos/{c['slug']}"})
                if m.start():
                    kids.append({**ch, "_key": _key(), "text": text[:m.start()]})
                kids.append({**ch, "_key": _key(), "text": text[m.start():m.end()], "marks": [*marks, k]})
                text = text[m.end():]
                done.add(c["slug"])
            if text:
                kids.append({**ch, "_key": _key(), "text": text})
        out.append({**b, "children": kids, "markDefs": defs})
    return out


def _excerpt_from(md: str, limit: int = 158) -> str:
    """First sentence(s) of the opening paragraph, plain text, <= limit chars."""
    for para in re.split(r"\n{2,}", md.strip()):
        t = para.strip()
        if not t or t.startswith("#") or t[0] in "*-•":
            continue
        t = re.sub(r"\*\*|\[([^\]]+)\]\([^)]*\)", r"\1", t).replace("\n", " ")
        if len(t) <= limit:
            return t
        cut = t[:limit].rsplit(" ", 1)[0].rstrip(",;:")
        return cut + "…"
    return ""


DISCLAIMER = "Research and commentary, not investment advice. Scores come from our automated news-impact model and can be wrong."
CTA = "Screen these names yourself with the free [market screener](/marketscreenings), or browse [our research](/research)."


def _score_tier(score: float) -> str:
    """Translate a -1..+1 news impact score into human language."""
    abs_s = abs(score)
    if abs_s >= 0.6:
        tier = "strong"
    elif abs_s >= 0.3:
        tier = "moderate"
    elif abs_s >= 0.1:
        tier = "mild"
    else:
        return "neutral"
    direction = "bullish" if score > 0 else "bearish"
    return f"{tier} {direction}"


# ---------------------------------------------------------------------------
# Ollama blog post generation
# ---------------------------------------------------------------------------


def _build_prompt(
    mode: str,
    articles: list[dict],
    tickers_map: dict[int, list[str]],
    company_meta: dict[str, dict],
    now_et: datetime,
) -> str:
    """Build the user prompt for the Anthropic blog post generation call."""

    date_str = now_et.strftime("%A, %B %-d")
    period_label = "Pre-Market" if mode == "pre-market" else "Intra-Market"

    # Top 5 articles by impact magnitude
    ranked = sorted(
        articles,
        key=lambda a: _impact_magnitude(a.get("impact_json") or {}),
        reverse=True,
    )[:5]

    articles_block = ""
    for i, a in enumerate(ranked, 1):
        title = a.get("title") or "Untitled"
        source = a.get("source") or "Unknown source"
        tickers = tickers_map.get(a["id"], [])
        ticker_str = ", ".join(tickers) if tickers else "no tickers extracted"
        top = _top_dims(a.get("impact_json") or {}, n=4)
        dims_str = "\n".join(f"    - {_fmt_dim(d)}: {_score_tier(s)}" for d, s in top)
        articles_block += (
            f"\n{i}. **{title}** ({source})\n"
            f"   Tickers: {ticker_str}\n"
            f"   Top impact dimensions:\n{dims_str}\n"
        )

    # Aggregate factor moves
    agg = _aggregate_dimensions(articles)[:8]
    agg_str = "\n".join(f"  - {_fmt_dim(d)}: {_score_tier(s)}" for d, s in agg)

    # Top tickers + company context
    top_tickers = _top_tickers(tickers_map, articles, n=5)
    tickers_block = ""
    for t in top_tickers:
        meta = company_meta.get(t, {})
        name = meta.get("name") or t
        sector = meta.get("sector") or "Unknown sector"
        industry = meta.get("industry") or ""
        tickers_block += (
            f"  - {t} ({name}) — {sector}"
            + (f", {industry}" if industry else "")
            + "\n"
        )

    # Semantic evidence snippets (embedding retrieval over recent corpus).
    semantic_hits: list[dict] = []
    if USE_SEMANTIC_RETRIEVAL:
        retrieval_query = (
            f"{period_label} market narrative. "
            f"Top tickers: {', '.join(top_tickers) or 'none'}. "
            f"Key factor dimensions: {', '.join(_fmt_dim(d) for d, _ in agg[:5])}. "
            "Provide the most relevant recent snippets to support blog analysis."
        )
        semantic_hits = search_news(
            retrieval_query,
            lookback_hours=LOOKBACK_HOURS.get(mode, 14),
            tickers=top_tickers or None,
            limit=10,
        )
    semantic_block = ""
    for i, hit in enumerate(semantic_hits[:8], 1):
        semantic_block += (
            f"  {i}. [article_id={hit['article_id']}] {hit.get('title','')[:90]}\n"
            f"     snippet: {str(hit.get('snippet') or '')[:220]}\n"
        )

    prompt = f"""You are writing a concise, insight-packed market analysis blog post for the NewsImpactScreener blog.

The post is for the **{period_label} Edition — {date_str}**.

Audience: quantitative-minded swing traders who care about which news events move which factor dimensions (macro sensitivity, sector rotation, tariff exposure, etc.) and which companies are most exposed.

Tone: direct, analytical, no fluff. Think Bloomberg Brief meets quantitative hedge fund morning note.

---

**Top {len(ranked)} stories by impact magnitude:**
{articles_block}

**Aggregate factor moves across all {len(articles)} scored articles:**
{agg_str}

**Top exposed companies (by appearance in high-impact stories):**
{tickers_block}

**Semantic evidence snippets (for grounding and citations):**
{semantic_block if semantic_block else "  (none)"}

---

Write the blog post body. Structure it as:

1. One opening paragraph (2 sentences) that states what changed and the net lean for {period_label.lower()} positioning. It must be specific (name the sector or driver), never generic.

2. A single line starting with **Takeaway:** that says who the news favours, who it hurts, and what to watch {"at the open" if mode == "pre-market" else "into the close"}.

3. ## Top Stories — 3 stories, each as a bullet: bold headline, then two sentences. Sentence one is the fact (include any figure that appears in the article data). Sentence two is the so-what in plain English for a trader. Mention tickers as bold symbols like **NVDA**.

4. ## What the Model Sees — 3 bullets on the strongest factor moves, in plain English (e.g. "sensitivity to higher interest rates"), direction and one reason each. Do not repeat the stories.

5. ## What to Watch — 2 bullets on the next catalysts or levels, only if supported by the data above; otherwise say which of today's themes could reverse.

Rules: plain English only, no jargon labels or title-cased factor names; never cite raw numerical scores; every claim must come from the data above (do not invent prices, dates or numbers); no buy/sell/short instructions; do not call a partnership or deal bearish or bullish unless the data says so. Use markdown headers (##). Under 380 words.
"""
    return prompt


def _build_caveman_prompt(body_markdown: str) -> str:
    """Build prompt to compress a blog post body into caveman style."""
    return f"""Compress the blog post below into caveman style. Same structure and sections. ~70% fewer words.

Rules:
- Drop: articles (a/an/the), filler words (just/basically/really), hedging, pleasantries
- Keep: technical terms exact, ticker symbols, numbers, dimension names, direction (bullish/bearish)
- Pattern: [thing] [action] [reason]. [next step].
- Fragments OK. Short synonyms. Active voice only.
- Preserve all ## headings. Preserve bold (**text**).
- Output ONLY the compressed markdown. No preamble, no commentary.

Original post:
{body_markdown}
"""


def _ollama_model() -> str:
    return (
        os.environ.get("OLLAMA_BLOG_MODEL")
        or os.environ.get("OLLAMA_IMPACT_MODEL")
        or "gemma4:e4b"
    )


def _ollama_base_url() -> str:
    return os.environ.get("OLLAMA_BASE_URL", "http://localhost:11434").rstrip("/")


async def _ollama_simple_chat(
    *, system: str, user: str, num_predict: int, label: str
) -> str:
    """Stream one Ollama chat completion via services.agent_core.

    Streaming is required: OLLAMA_BLOG_MODEL is often a `:cloud` model that
    proxies through Ollama Cloud, which closes idle connections after ~60s.
    Non-streaming requests at typical num_predict sizes time out before the
    model finishes generating.
    """
    model = _ollama_model()
    log.info("Calling Ollama model=%s for %s", model, label)
    async with httpx.AsyncClient() as client:
        return await simple_chat(
            client,
            base_url=_ollama_base_url(),
            model=model,
            system=system,
            user=user,
            options={"num_predict": num_predict},
            think=False,
            label=label,
        )


async def _call_ollama(prompt: str) -> str:
    """Generate the blog post body markdown."""
    return await _ollama_simple_chat(
        system=(
            "You are a quantitative finance market analyst writing concise, "
            "insight-dense blog posts about how news events shift factor "
            "exposures. Use plain English, no emojis, no hype."
        ),
        user=prompt,
        num_predict=int(os.environ.get("OLLAMA_BLOG_NUM_PREDICT", "1500")),
        label="Blog body",
    )


async def _make_headline(body_markdown: str, period_label: str, date_str: str, fallback: str) -> str:
    """One-line headline carrying the post's key message; falls back to the generic title."""
    try:
        raw = await _ollama_simple_chat(
            system=(
                "You write sharp, factual headlines for market analysis posts. "
                "Output ONE line only: no quotes, no markdown, no emojis, no hype."
            ),
            user=(
                f"Write a headline for this {period_label} post dated {date_str}. "
                f"Format exactly: '{period_label} {date_str}: <key message>'. "
                "The key message is the post's main takeaway (what moved and which way), "
                "max 70 characters after the colon, specific, no clickbait.\n\n"
                + body_markdown[:1800]
            ),
            num_predict=60,
            label="Headline",
        )
        line = raw.strip().splitlines()[0].strip().strip("\"'*# ")
        if line.startswith(f"{period_label} {date_str}:") and 25 <= len(line) <= 110:
            return line
        log.warning("Headline rejected, using fallback: %r", line)
    except Exception as exc:  # never block publishing on a headline
        log.warning("Headline generation failed: %s", exc)
    return fallback


async def _call_ollama_caveman(body_markdown: str) -> str:
    """Compress the blog post body into caveman style."""
    return await _ollama_simple_chat(
        system=(
            "You compress financial blog posts into ultra-terse caveman prose. "
            "Same structure, ~70% fewer words. No articles, no filler, no hedging. "
            "Keep all technical terms, tickers, numbers, and dimension names exact."
        ),
        user=_build_caveman_prompt(body_markdown),
        num_predict=int(os.environ.get("OLLAMA_CAVEMAN_NUM_PREDICT", "600")),
        label="Caveman body",
    )


# ---------------------------------------------------------------------------
# Portable Text (Sanity blockContent) builder
# ---------------------------------------------------------------------------


def _key() -> str:
    return uuid.uuid4().hex[:12]


def _span(text: str, marks: Optional[list[str]] = None) -> dict:
    return {
        "_type": "span",
        "_key": _key(),
        "text": text,
        "marks": marks or [],
    }


def _block(
    children: list[dict],
    style: str = "normal",
    mark_defs: Optional[list] = None,
    bullet: bool = False,
) -> dict:
    block = {
        "_type": "block",
        "_key": _key(),
        "style": style,
        "markDefs": mark_defs or [],
        "children": children,
    }
    if bullet:
        block["listItem"] = "bullet"
        block["level"] = 1
    return block


def _markdown_to_portable_text(md: str, link_symbols: Optional[set] = None) -> list[dict]:
    """
    Convert simple markdown (##, **, plain paragraphs) to Sanity Portable Text blocks.
    Handles: ## headings, **bold** inline, blank-line-separated paragraphs.
    """
    blocks: list[dict] = []

    for para in re.split(r"\n{2,}", md.strip()):
        lines = para.strip().splitlines()
        if not lines:
            continue

        first = lines[0].strip()

        # Heading
        if first.startswith("## "):
            heading_text = first[3:].strip()
            blocks.append(_block([_span(heading_text)], style="h2"))
            rest = "\n".join(lines[1:]).strip()
            if rest:
                blocks.extend(_markdown_to_portable_text(rest, link_symbols))
            continue

        if first.startswith("# "):
            heading_text = first[2:].strip()
            blocks.append(_block([_span(heading_text)], style="h1"))
            rest = "\n".join(lines[1:]).strip()
            if rest:
                blocks.extend(_markdown_to_portable_text(rest, link_symbols))
            continue

        # Normal paragraph — each line becomes its own block so sections
        # like "Top Stories" and "Company Exposure Spotlight" aren't cramped.
        for line in lines:
            line = line.strip()
            if not line:
                continue
            bullet = bool(re.match(r"^[*\-•]\s+", line))
            if bullet:
                line = re.sub(r"^[*\-•]\s+", "", line)
            children, defs = _parse_inline(line, link_symbols)
            if children:
                blocks.append(_block(children, style="normal", mark_defs=defs, bullet=bullet))

    return blocks


_LINK = re.compile(r"\[([^\]]+)\]\((/[^)\s]*|https?://[^)\s]+)\)")


def _parse_inline(text: str, link_symbols: Optional[set] = None) -> tuple[list[dict], list[dict]]:
    """Split **bold** and [text](href); returns (children, markDefs).

    A bold token that is exactly a validated ticker (optionally with a trailing
    colon) becomes a link to /quote/<SYM>."""
    children: list[dict] = []
    defs: list[dict] = []

    def add(txt: str, marks: list[str], href: Optional[str] = None):
        if not txt:
            return
        m = list(marks)
        if href:
            k = _key()
            defs.append({"_key": k, "_type": "link", "href": href})
            m.append(k)
        children.append(_span(txt, m))

    for i, part in enumerate(re.split(r"\*\*(.+?)\*\*", text)):
        if not part:
            continue
        marks = ["strong"] if i % 2 == 1 else []
        lt = _label_tickers(part) if marks else None
        if lt and link_symbols and all(_norm_symbol(x) in link_symbols for x in lt[0]):
            syms, colon = lt
            for j, sym in enumerate(syms):
                if j:
                    add(" & " if j == len(syms) - 1 and len(syms) == 2 else ", ", marks)
                add(sym, marks, f"/quote/{_norm_symbol(sym)}")
            add(colon, marks)
            continue
        pos = 0
        for lm in _LINK.finditer(part):
            add(part[pos:lm.start()], marks)
            add(lm.group(1), marks, lm.group(2))
            pos = lm.end()
        add(part[pos:], marks)
    return children, defs


# ---------------------------------------------------------------------------
# Sanity publishing
# ---------------------------------------------------------------------------


def _slug_from_title(title: str) -> str:
    slug = title.lower()
    slug = re.sub(r"[^a-z0-9\s-]", "", slug)
    slug = re.sub(r"[\s]+", "-", slug.strip())
    return slug[:96]


def _publish_to_sanity(
    title: str,
    slug: str,
    body_markdown: str,
    caveman_markdown: str,
    mode: str,
    published_at: str,
    dry_run: bool = False,
    related_tickers: Optional[list[str]] = None,
) -> Optional[str]:
    """Create and immediately publish a post to Sanity. Returns the document ID."""
    if not SANITY_TOKEN:
        raise RuntimeError("SANITY_TOKEN is not set in .env")

    doc_id = f"blog-auto-{uuid.uuid4().hex[:16]}"

    category_refs = [
        {"_type": "reference", "_ref": CATEGORY_IDS[mode], "_key": _key()},
        {"_type": "reference", "_ref": CATEGORY_IDS["news-impact"], "_key": _key()},
    ]

    link_symbols = _valid_symbols(
        [_norm_symbol(t) for t in (related_tickers or [])]
        + [_norm_symbol(t) for lab in re.findall(r"\*\*([^*]+?)\*\*", body_markdown) if (lt := _label_tickers(lab)) for t in lt[0]]
    )
    footer = f"\n\n{CTA}\n\n_{DISCLAIMER}_"
    body_blocks = _markdown_to_portable_text(body_markdown + footer.replace("_", ""), link_symbols)
    caveman_blocks = _markdown_to_portable_text(caveman_markdown, link_symbols)
    related = [_norm_symbol(t) for t in (related_tickers or []) if _norm_symbol(t) in link_symbols][:6]
    names = _company_names(related)
    body_blocks = _link_company_names(body_blocks, names)
    caveman_blocks = _link_company_names(caveman_blocks, names)
    paren_valid = _valid_symbols(_paren_candidates(body_blocks) + _paren_candidates(caveman_blocks))
    body_blocks = _link_paren_tickers(body_blocks, paren_valid)
    caveman_blocks = _link_paren_tickers(caveman_blocks, paren_valid)
    ceos = _ceo_index()
    body_blocks = _link_ceos(body_blocks, ceos, related)
    caveman_blocks = _link_ceos(caveman_blocks, ceos, related)

    document = {
        "_id": doc_id,
        "_type": "post",
        "title": title,
        "slug": {"_type": "slug", "current": slug},
        "author": {"_type": "reference", "_ref": AUTHOR_ID},
        "categories": category_refs,
        "publishedAt": published_at,
        "excerpt": _excerpt_from(body_markdown),
        "relatedTickers": related,
        "body": body_blocks,
        "cavemanBody": caveman_blocks,
    }

    mutations = [{"createOrReplace": document}]

    url = f"https://{SANITY_PROJECT_ID}.api.sanity.io/v{SANITY_API_VER}/data/mutate/{SANITY_DATASET}"
    headers = {
        "Authorization": f"Bearer {SANITY_TOKEN}",
        "Content-Type": "application/json",
    }

    if dry_run:
        log.info("[dry-run] Would POST to %s", url)
        log.info("[dry-run] Document: %s", json.dumps(document, indent=2)[:800])
        return doc_id

    resp = httpx.post(url, headers=headers, json={"mutations": mutations}, timeout=30)
    resp.raise_for_status()
    result = resp.json()
    log.info("Sanity mutation result: %s", result)

    # Now publish (move from drafts to published)
    publish_mutations = [{"patch": {"id": doc_id, "unset": ["_id"]}}]
    publish_url = (
        f"https://{SANITY_PROJECT_ID}.api.sanity.io/v{SANITY_API_VER}"
        f"/data/mutate/{SANITY_DATASET}?returnDocuments=false"
    )
    # Sanity auto-publishes createOrReplace when id has no drafts. prefix
    # The doc was created as published already (no "drafts." prefix on _id).
    log.info("Published post: %s (slug: %s)", doc_id, slug)
    return doc_id


# ---------------------------------------------------------------------------
# X (Twitter) thread generation and posting
# ---------------------------------------------------------------------------


def _build_x_thread_prompt(
    mode: str,
    articles: list[dict],
    tickers_map: dict[int, list[str]],
    company_meta: dict[str, dict],
    now_et: datetime,
    blog_url: str,
) -> str:
    date_str = now_et.strftime("%b %-d")
    period_label = "Pre-Market" if mode == "pre-market" else "Intra-Market"

    ranked = sorted(
        articles,
        key=lambda a: _impact_magnitude(a.get("impact_json") or {}),
        reverse=True,
    )[:5]
    top_tickers = _top_tickers(tickers_map, articles, n=5)
    agg = _aggregate_dimensions(articles)[:5]

    articles_block = ""
    for i, a in enumerate(ranked[:3], 1):
        title = (a.get("title") or "Untitled")[:80]
        tickers = tickers_map.get(a["id"], [])
        ticker_str = " ".join(f"${t}" for t in tickers[:3])
        articles_block += f"\n{i}. {title} {ticker_str}"

    dims_block = "\n".join(f"  {_fmt_dim(d)}: {_score_tier(s)}" for d, s in agg)
    ticker_list = ", ".join(f"{i + 1}. ${t}" for i, t in enumerate(top_tickers))
    lead_ticker = f"${top_tickers[0]}" if top_tickers else "the top ticker"

    return f"""Write a 4-tweet X (Twitter) thread for the {period_label} News Impact update on {date_str}.

Rules:
- Each tweet must be under 280 characters.
- No emojis. No hype.
- Separate each tweet with the exact delimiter on its own line: ---TWEET---
- Do NOT number the tweets or add any labels.
- Each tweet may contain at most ONE cashtag like $NVDA.
- If multiple tickers should be mentioned, place them in separate tweets instead of using multiple cashtags in one tweet.
- Use the highest-priority ticker first and lower-priority tickers only in later tweets.

Context:
Top stories:{articles_block}

Aggregate factor moves:
{dims_block}

Ticker priority (highest first): {ticker_list}

Thread structure:
Tweet 1: 2-sentence hook — what moved and why it matters for {period_label.lower()} positioning. Mention exactly one ticker with $ prefix, and it must be {lead_ticker}.
Tweet 2: Top factor dimension move with direction (bullish/bearish) and one next-most-important stock or sector that is exposed. Use at most one cashtag.
Tweet 3: One sharp observation — a risk or setup that traders might be missing from this data. If you mention a ticker, use at most one cashtag and prefer a lower-priority ticker than earlier tweets.
Tweet 4: "Full {period_label} analysis: {blog_url}" followed by hashtags #SwingTrading #MarketNews #NewsImpact

Output only the 4 tweets separated by ---TWEET---. No other text before or after.
"""


async def _call_ollama_for_x(prompt: str) -> str:
    """Generate the 4-tweet X thread."""
    return await _ollama_simple_chat(
        system=(
            "You write short, factual X (Twitter) threads about market-moving news. "
            "Each tweet is strictly under 280 characters. No emojis. No filler. No numbering."
        ),
        user=prompt,
        num_predict=int(os.environ.get("OLLAMA_X_NUM_PREDICT", "500")),
        label="X thread",
    )


def _parse_x_thread(raw: str) -> list[str]:
    """Split Ollama output into individual tweets, enforcing 280-char hard cap."""
    tweets = [t.strip() for t in raw.split("---TWEET---") if t.strip()]
    return [t[:280] for t in tweets]


def _enforce_single_cashtag(text: str) -> str:
    """
    X allows at most one cashtag per post.
    Keep the first cashtag and convert later cashtags to plain ticker text.
    """
    kept_first = False

    def replace(match: re.Match[str]) -> str:
        nonlocal kept_first
        ticker = match.group(1)
        if not kept_first:
            kept_first = True
            return f"${ticker}"
        return ticker

    return re.sub(r"\$([A-Z][A-Z0-9]{0,9})\b", replace, text)[:280]


def _sanitize_x_thread(tweets: list[str]) -> list[str]:
    sanitized = [_enforce_single_cashtag(tweet) for tweet in tweets]
    for i, (before, after) in enumerate(zip(tweets, sanitized), 1):
        if before != after:
            log.info(
                "Sanitized tweet %d to enforce single cashtag. before=%s after=%s",
                i,
                before,
                after,
            )
    return sanitized


def _build_x_client() -> Optional[Any]:
    """Create an authenticated X client using OAuth 1.0a user context."""
    if not _XDK_AVAILABLE:
        log.error("xdk is not installed — cannot use X API. Run: pip install xdk")
        return None

    if not X_ACCESS_TOKEN or not X_ACCESS_SECRET or not X_CONSUMER_KEY or not X_CONSUMER_SECRET:
        log.warning(
            "Missing OAuth 1.0a credentials. Set X_ACCESS_TOKEN, X_ACCESS_SECRET, "
            "X_CONSUMER_KEY, and X_CONSUMER_SECRET."
        )
        return None

    oauth1 = OAuth1(
        api_key=X_CONSUMER_KEY,
        api_secret=X_CONSUMER_SECRET,
        callback=X_OAUTH1_CALLBACK,
        access_token=X_ACCESS_TOKEN,
        access_token_secret=X_ACCESS_SECRET,
    )
    return XClient(auth=oauth1)


def _check_x_auth() -> bool:
    """Validate OAuth 1.0a credentials by calling the authenticated user endpoint."""
    client = _build_x_client()
    if client is None:
        return False

    try:
        response = client.users.get_me()
        user = response.data
    except Exception as exc:
        log.error("X OAuth 1.0a auth check failed: %s", exc)
        return False

    username = getattr(user, "username", None) or getattr(user, "user_name", None)
    user_id = getattr(user, "id", None)
    name = getattr(user, "name", None)
    log.info(
        "X OAuth 1.0a auth check succeeded. user_id=%s username=%s name=%s",
        user_id or "unknown",
        username or "unknown",
        name or "unknown",
    )
    return True


def _post_x_thread(tweets: list[str], dry_run: bool = False) -> Optional[str]:
    """
    Post a tweet thread to X. Each tweet replies to the previous one.
    Returns the ID of the root tweet, or None on failure/skip.
    """
    if not tweets:
        log.warning("No tweets to post — skipping X thread.")
        return None

    if dry_run:
        log.info("[dry-run] X thread (%d tweets):", len(tweets))
        for i, t in enumerate(tweets, 1):
            log.info("  [%d/%d] (%d chars) %s", i, len(tweets), len(t), t)
        return "dry-run-id"

    client = _build_x_client()
    if client is None:
        log.warning("Skipping X thread because OAuth 1.0a client could not be created.")
        return None

    root_id: Optional[str] = None
    reply_to: Optional[str] = None

    for i, text in enumerate(tweets):
        body: dict[str, Any] = {"text": text}
        if reply_to:
            body["reply"] = {"in_reply_to_tweet_id": reply_to}
        log.info("Posting tweet %d/%d payload: %s", i + 1, len(tweets), json.dumps(body, ensure_ascii=False))
        try:
            response = client.posts.create(body=body)
        except Exception as exc:
            response_obj = getattr(exc, "response", None)
            log.error(
                "X post failed for tweet %d/%d. body=%s status=%s response=%s error=%s",
                i + 1,
                len(tweets),
                json.dumps(body, ensure_ascii=False),
                getattr(response_obj, "status_code", "unknown"),
                getattr(response_obj, "text", "n/a"),
                exc,
            )
            raise
        tweet_id = str(response.data.id)
        log.info("Posted tweet %d/%d id=%s", i + 1, len(tweets), tweet_id)
        if root_id is None:
            root_id = tweet_id
        reply_to = tweet_id

    return root_id


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------


def parse_blog_post_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Auto-generate Sanity blog post from Supabase news impact data"
    )
    parser.add_argument("--mode", choices=["pre-market", "intra-market"])
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Build and log the post without publishing or posting",
    )
    parser.add_argument(
        "--check-x-auth",
        action="store_true",
        help="Only verify X OAuth 1.0a credentials and exit",
    )
    parser.add_argument(
        "--skip-x", action="store_true", help="Skip X thread generation and posting"
    )
    parser.add_argument(
        "--skip-sanity",
        action="store_true",
        help="Skip blog post generation and Sanity publishing (X thread only)",
    )
    parser.add_argument(
        "--lookback-hours",
        type=int,
        default=None,
        help="Override default lookback window",
    )
    parser.add_argument(
        "--max-articles", type=int, default=int(os.environ.get("NEWS_MAX_ARTICLES", 20))
    )
    args = parser.parse_args(argv)
    if not args.check_x_auth and not args.mode:
        parser.error("--mode is required unless --check-x-auth is used")
    return args


async def main(args: argparse.Namespace) -> dict:
    lookback = args.lookback_hours or int(
        os.environ.get("NEWS_LOOKBACK_HOURS", LOOKBACK_HOURS[args.mode])
    )

    now_utc = datetime.now(timezone.utc)
    now_et = now_utc + EASTERN_TZ_OFFSET  # approximate ET

    log.info(
        "Mode: %s | Lookback: %d h | Now ET: %s",
        args.mode,
        lookback,
        now_et.strftime("%Y-%m-%d %H:%M"),
    )

    meta: dict = {"mode": args.mode, "lookback_hours": lookback}

    # 1. Pull data from Supabase
    articles = _fetch_recent_articles(args.mode, lookback, args.max_articles)
    if not articles:
        log.warning("No scored articles found — exiting.")
        sys.exit(0)

    article_ids = [a["id"] for a in articles]
    tickers_map = _fetch_tickers_for_articles(article_ids)

    all_tickers = list({t for ts in tickers_map.values() for t in ts})
    top_tickers = _top_tickers(tickers_map, articles, n=8)
    company_meta = _fetch_company_metadata(top_tickers)

    meta["articles_fetched"] = len(articles)
    meta["tickers_unique"] = len(all_tickers)

    log.info("Articles: %d | Unique tickers: %d", len(articles), len(all_tickers))

    # 2. Derive title/slug/URL (needed by both blog and X thread)
    period_label = "Pre-Market" if args.mode == "pre-market" else "Intra-Market"
    date_str = now_et.strftime("%b %-d")
    title = f"{period_label} News Impact: {date_str}"
    slug = _slug_from_title(title)
    blog_url = f"{SITE_BASE_URL}/blog/{slug}"

    # 3. Generate and publish blog post (unless skipped)
    if not args.skip_sanity:
        prompt = _build_prompt(args.mode, articles, tickers_map, company_meta, now_et)
        body_markdown = await _call_ollama(prompt)
        title = await _make_headline(body_markdown, period_label, date_str, title)
        log.info("Generated post: %r (%d chars)", title, len(body_markdown))

        caveman_markdown = await _call_ollama_caveman(body_markdown)
        log.info("Generated caveman body (%d chars)", len(caveman_markdown))

        if args.dry_run:
            print("\n" + "=" * 60)
            print(f"TITLE: {title}")
            print(f"URL:   {blog_url}")
            print("=" * 60)
            print(body_markdown)
            print("\n--- CAVEMAN BODY ---")
            print(caveman_markdown)
            print("=" * 60 + "\n")
        doc_id = _publish_to_sanity(
            title=title,
            slug=slug,
            body_markdown=body_markdown,
            caveman_markdown=caveman_markdown,
            mode=args.mode,
            published_at=now_utc.isoformat(),
            dry_run=args.dry_run,
            related_tickers=top_tickers,
        )
        log.info("Sanity document ID: %s", doc_id)
        meta["body_chars"] = len(body_markdown)
        meta["caveman_chars"] = len(caveman_markdown)
        meta["sanity_doc_id"] = doc_id
        meta["blog_url"] = blog_url
    else:
        log.info("Skipping Sanity blog post (--skip-sanity). Blog URL: %s", blog_url)

    # 4. Generate and post X thread
    if not args.skip_x:
        x_prompt = _build_x_thread_prompt(
            mode=args.mode,
            articles=articles,
            tickers_map=tickers_map,
            company_meta=company_meta,
            now_et=now_et,
            blog_url=blog_url,
        )
        x_raw = await _call_ollama_for_x(x_prompt)
        tweets = _parse_x_thread(x_raw)
        tweets = _sanitize_x_thread(tweets)
        log.info("Generated X thread: %d tweets", len(tweets))
        if args.dry_run:
            print("\n--- X THREAD ---")
            for i, t in enumerate(tweets, 1):
                print(f"[{i}] ({len(t)} chars) {t}\n")
            print("--- END X THREAD ---\n")
        root_id = _post_x_thread(tweets, dry_run=args.dry_run)
        if root_id and not args.dry_run:
            log.info("X thread posted. Root tweet ID: %s", root_id)
        elif not args.dry_run and tweets:
            try:
                from shared.health import PartialJobFailure  # noqa: E402
                raise PartialJobFailure("X thread was not posted (xdk unavailable or missing credentials)")
            except ImportError:
                pass
        meta["x_tweets_generated"] = len(tweets)
        meta["x_root_tweet_id"] = root_id if not args.dry_run else None

    log.info("Done.")
    return meta


if __name__ == "__main__":
    _args = parse_blog_post_args(sys.argv[1:])
    if _args.check_x_auth:
        sys.exit(0 if _check_x_auth() else 1)
    _job_name = f"blog_post_{_args.mode.replace('-', '_')}"
    try:
        from shared.health import JobHeartbeat, update_job_metadata
        with JobHeartbeat(_job_name, expected_interval=24.0):
            _meta = asyncio.run(main(_args))
        update_job_metadata(_job_name, _meta)
    except ImportError:
        asyncio.run(main(_args))
