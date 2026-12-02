import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ArrowLeft, ArrowUpRight, Lock, TrendingUp } from "lucide-react";
import { createClient as createSupabaseClient } from "@supabase/supabase-js";

import { createClient } from "@/lib/supabase/server";
import { getTrendingLookup, type TrendingLookupEntry } from "@/lib/trends";
import { BriefingBanner } from "@/components/briefing-banner";
import { getTopicsForArticle } from "@/app/actions/topics";
import { ArticleBriefingCTA } from "./_components/article-briefing-cta";
import { ArticleEngagementTracker } from "./_components/article-engagement-tracker";
import {
  fetchRelatedArticles,
  RecommendedArticle,
  RelatedArticles,
  type RelatedArticle,
} from "./_components/related-articles";
import { SITE_URL } from "@/lib/site";
import {
  buildArticleJsonLd,
  GATED_CLASS,
  type AboutCompany,
} from "./_structured-data";
import {
  buildVerdict,
  claimMetaOf,
  percentileAnchor,
  rationaleAddsInformation,
  splitClaim,
  type Anchor,
  type Novelty,
} from "@/lib/news/article-verdict";
import { getScoreDistribution } from "@/lib/news/score-distribution";
import { AnchorCaption, ScoreRail } from "./_components/score-rail";
import { parseImpactSummary } from "@/lib/news/impact-summary";
import { ImpactSummaryBanner } from "./_components/impact-summary-banner";
import {
  PricePart,
  PricePartSkeleton,
  VerdictBanner,
} from "./_components/verdict-banner";
import { GOOGLE_INDEXES_ARTICLES } from "@/lib/seo-flags";

const SITE_BASE_URL = SITE_URL;

function clampText(s: string, max: number): string {
  const t = s.trim().replace(/\s+/g, " ");
  if (t.length <= max) return t;
  // Cut at the last word boundary inside the budget rather than mid-word.
  // "This Payroll Software Com…" reads as a rendering bug in a SERP; "This
  // Payroll Software…" reads as an abbreviation. Fall back to the hard cut
  // only when there is no space in the last 40% of the budget, which means a
  // single very long token.
  const cut = t.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(" ");
  const head = lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut;
  return head.trimEnd().replace(/[\s,;:—–-]+$/, "") + "…";
}

function signedScore(n: number, digits = 2): string {
  return `${n >= 0 ? "+" : ""}${n.toFixed(digits)}`;
}

/**
 * Build the SEO <title>: "[headline] — TICKER ±score". The brand is left to
 * the root layout's title template.
 *
 * This used to hardcode " | NewsImpactScreener" (21 chars) and bound the WHOLE
 * string to 60. Once a ticker tag like " — MSFT -0.60" (14 chars) was also
 * reserved, the headline was left 25 characters. Live output, verbatim:
 * "Seattle Times and Newsday… — MSFT -0.60 | NewsImpactScreener" and "This
 * Payroll Software Com… — PAYC +0.80 | NewsImpactScreener". The headline is
 * the only part carrying the query anyone actually searches, and it was the
 * part being thrown away — to spend a third of the budget on a brand name
 * spelled differently here than the "· News Impact Screener" used site-wide.
 *
 * Google truncates the RENDERED title near 60 characters, so the fix is not a
 * shorter string but a better ordering: give the headline the budget, put the
 * ticker tag after it, and let the brand ride at the end of a longer title
 * where being cut off costs nothing.
 */
const HEADLINE_TITLE_BUDGET = 65;

function buildBoundedTitle(headline: string, tickerTag: string): string {
  return `${clampText(headline, HEADLINE_TITLE_BUDGET)}${tickerTag}`;
}

type ArticleRow = {
  id: number;
  slug: string | null;
  title: string | null;
  url: string | null;
  source: string | null;
  publisher: string | null;
  published_at: string | null;
  created_at: string;
  image_url: string | null;
  search_tags: string[] | null;
  has_analysis: boolean | null;
};

type HeadRow = {
  cluster: string;
  scores_json: unknown;
  reasoning_json: unknown;
  /** Per-key extras (claim novelty). Only selected by the page body. */
  meta_json?: unknown;
};

type KeyPoint = {
  id: string;
  impact: number;
  claim: string;
  /** Empty when the stored rationale only restated the claim. */
  rationale: string;
  novelty: Novelty | null;
  noveltyBasis: string;
  anchor: Anchor | null;
};

type TickerScoreRow = { ticker: string; score: number; reason: string; anchor: Anchor | null };

function asNumberMap(v: unknown): Record<string, number> {
  if (!v) return {};
  if (typeof v === "string") {
    try {
      return asNumberMap(JSON.parse(v));
    } catch {
      return {};
    }
  }
  if (typeof v !== "object") return {};
  const out: Record<string, number> = {};
  for (const [k, raw] of Object.entries(v as Record<string, unknown>)) {
    const n = Number(raw);
    if (Number.isFinite(n)) out[k] = n;
  }
  return out;
}

function asObject(v: unknown): Record<string, unknown> {
  if (!v) return {};
  if (typeof v === "string") {
    try {
      return asObject(JSON.parse(v));
    } catch {
      return {};
    }
  }
  if (typeof v !== "object") return {};
  return v as Record<string, unknown>;
}

function asStringMap(v: unknown): Record<string, string> {
  const obj = asObject(v);
  const out: Record<string, string> = {};
  for (const [k, raw] of Object.entries(obj)) {
    out[k] = String(raw ?? "");
  }
  return out;
}

async function createServerDataClient() {
  const secretKey = process.env.SUPABASE_SECRET_KEY;
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (secretKey && supabaseUrl) {
    return createSupabaseClient(supabaseUrl, secretKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return createClient();
}

function scoreClass(v: number): string {
  if (v > 0.03) return "text-emerald-500";
  if (v < -0.03) return "text-rose-500";
  return "text-muted-foreground";
}

function formatUTC(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Unknown";
  return new Intl.DateTimeFormat("en-GB", {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "UTC",
  }).format(d);
}

function formatAgeSince(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Unknown age";
  const diffMs = Date.now() - d.getTime();
  if (diffMs < 0) return "Just now";
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  const week = 7 * day;
  if (diffMs < hour) return `${Math.max(1, Math.floor(diffMs / minute))}m ago`;
  if (diffMs < day) return `${Math.floor(diffMs / hour)}h ago`;
  if (diffMs < week) return `${Math.floor(diffMs / day)}d ago`;
  return `${Math.floor(diffMs / week)}w ago`;
}

function Eyebrow({ label, meta }: { label: string; meta?: string }) {
  return (
    <div className="mb-5 flex flex-wrap items-baseline gap-x-4 gap-y-1">
      <p className="inline-flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.2em] text-amber-500/80">
        <span className="h-px w-6 bg-amber-500/60" />
        {label}
      </p>
      {meta ? (
        <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted-foreground">
          {meta}
        </p>
      ) : null}
    </div>
  );
}

function ScoreText({ value, digits = 3 }: { value: number; digits?: number }) {
  const sign = value >= 0 ? "+" : "";
  return (
    <span className={`font-mono text-xs tabular-nums ${scoreClass(value)}`}>
      {sign}
      {value.toFixed(digits)}
    </span>
  );
}

/**
 * Lock overlay for gated list rows — sits over the blurred preview and routes to
 * the early-access CTA on the same page.
 */
function GateOverlay({ count, noun }: { count: number; noun: string }) {
  return (
    <div className="absolute inset-0 flex items-center justify-center">
      <Link
        href="#early-access"
        className="inline-flex items-center gap-2 rounded-full border border-amber-500/30 bg-background/80 px-4 py-2 font-mono text-[11px] uppercase tracking-[0.18em] text-amber-400 backdrop-blur-sm transition-colors hover:border-amber-500/60 hover:text-amber-300"
      >
        <Lock size={12} />
        Unlock {count} more {noun}
        {count === 1 ? "" : "s"}
      </Link>
    </div>
  );
}

function TickerSentimentList({ rows }: { rows: TickerScoreRow[] }) {
  if (rows.length === 0) {
    return (
      <p className="text-sm text-muted-foreground/80">
        No ticker sentiment head found.
      </p>
    );
  }
  return (
    <ul className="divide-y divide-border/40">
      {rows.map((row) => (
        <li key={row.ticker} className="py-3 first:pt-0 last:pb-0">
          <div className="flex items-baseline justify-between gap-3">
            <Link
              href={quoteHref(row.ticker)}
              title={`${row.ticker} price chart and news catalysts`}
              className="font-semibold tracking-tight text-foreground transition-colors hover:text-amber-400"
            >
              {row.ticker}
            </Link>
            <ScoreText value={row.score} digits={2} />
          </div>
          <ScoreRail value={row.score} className="mt-2 max-w-64" />
          <AnchorCaption anchor={row.anchor} className="mt-1" />
          {row.reason ? (
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              {row.reason}
            </p>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function normalizeTagSlug(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
}

function buildSearchTagsFromHeads(heads: HeadRow[]): string[] {
  const tags = new Set<string>();
  for (const head of heads) {
    if (head.cluster === "ARTICLE_TAGS") {
      for (const [key, val] of Object.entries(asNumberMap(head.scores_json))) {
        const slug = normalizeTagSlug(key);
        if (slug && Number(val) > 0) tags.add(slug);
      }
    } else if (head.cluster === "TICKER_SENTIMENT") {
      for (const [key, val] of Object.entries(asNumberMap(head.scores_json))) {
        const ticker = String(key).toUpperCase().trim();
        if (ticker && Math.abs(Number(val)) >= 0.05) tags.add(ticker);
      }
    }
  }
  return [...tags].sort();
}

function formatTagLabel(tag: string): string {
  if (/^[A-Z]{1,6}$/.test(tag)) return tag;
  return tag.replace(/_/g, " ");
}

function articleTagSearchHref(tag: string): string {
  return `/articles?tag=${encodeURIComponent(tag)}`;
}

function ArticleTagsRow({
  tags,
  trending = {},
}: {
  tags: string[];
  trending?: Record<string, TrendingLookupEntry>;
}) {
  if (tags.length === 0) return null;

  // Highlight only the top 3 of THIS article's tags by most positive growth
  // (rising only — brand-new counts as top growth). Everything else stays a
  // plain chip, so the eye lands on the genuine movers.
  const growthScore = (e: TrendingLookupEntry) =>
    e.isNew ? Number.POSITIVE_INFINITY : e.deltaPct ?? 0;
  const topGrowth = tags
    .map((tag) => ({ tag, info: trending[tag] }))
    .filter(
      (x): x is { tag: string; info: TrendingLookupEntry } =>
        Boolean(x.info) && (x.info!.isNew || (x.info!.deltaPct ?? 0) > 0),
    )
    .sort((a, b) => growthScore(b.info) - growthScore(a.info))
    .slice(0, 3)
    .map((x) => x.tag);
  const highlight = new Set(topGrowth);

  // Growth value for any tag: brand-new ranks highest, then by %, and tags with
  // no trending data sink to the bottom.
  const growthOf = (tag: string): number => {
    const e = trending[tag];
    if (!e) return Number.NEGATIVE_INFINITY;
    return growthScore(e);
  };

  // Top movers first (in growth order); every remaining tag sorted by growth too.
  const sorted = [...tags].sort((a, b) => {
    const ha = highlight.has(a);
    const hb = highlight.has(b);
    if (ha !== hb) return ha ? -1 : 1;
    if (ha && hb) return topGrowth.indexOf(a) - topGrowth.indexOf(b);
    const ga = growthOf(a);
    const gb = growthOf(b);
    if (ga === gb) return 0;
    if (ga === Number.POSITIVE_INFINITY) return -1;
    if (gb === Number.POSITIVE_INFINITY) return 1;
    if (ga === Number.NEGATIVE_INFINITY) return 1;
    if (gb === Number.NEGATIVE_INFINITY) return -1;
    return gb - ga;
  });

  return (
    <section className="mt-4">
      <ul className="flex flex-wrap gap-2" aria-label="Article search tags">
        {sorted.map((tag) => {
          const t = highlight.has(tag) ? trending[tag] : undefined;
          if (t) {
            // Highlighted chips are always rising (filter guarantees Δ% > 0 or
            // New), so always render the green badge — fall back to "<1%" for
            // sub-rounding growth so big stable themes still read as up.
            const raw = t.deltaPct != null ? t.deltaPct * 100 : 0;
            const badge = t.isNew ? "New" : raw >= 1 ? `▲${Math.round(raw)}%` : "▲<1%";
            return (
              <li key={tag}>
                <Link
                  href={articleTagSearchHref(tag)}
                  title={`${formatTagLabel(tag)} — top mover, surging now`}
                  className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500 bg-emerald-500 px-2.5 py-1 font-mono text-xs text-white transition-colors hover:border-emerald-600 hover:bg-emerald-600"
                >
                  <TrendingUp size={11} className="text-white" />
                  {formatTagLabel(tag)}
                  {badge ? (
                    <span className="ml-0.5 rounded bg-emerald-700 px-1.5 py-0.5 text-[11px] font-bold tabular-nums text-white shadow-sm">
                      {badge}
                    </span>
                  ) : null}
                </Link>
              </li>
            );
          }
          return (
            <li key={tag}>
              <Link
                href={articleTagSearchHref(tag)}
                className="inline-flex items-center rounded-md border border-border/70 bg-muted/25 px-2.5 py-1 font-mono text-xs text-foreground/90 transition-colors hover:border-emerald-400/40 hover:bg-emerald-500/10 hover:text-emerald-300"
              >
                {formatTagLabel(tag)}
              </Link>
            </li>
          );
        })}
      </ul>
      <p className="mt-3 font-mono text-[10px] uppercase tracking-[0.2em] text-muted-foreground">
        {highlight.size > 0 ? (
          <span className="text-emerald-400/80">
            Top {highlight.size} mover{highlight.size > 1 ? "s" : ""} · tap to explore
          </span>
        ) : (
          "Search tags"
        )}
      </p>
    </section>
  );
}

const NOVELTY_LABEL: Record<Novelty, string> = { new: "New", priced_in: "Priced in" };

/**
 * "Priced in" vs "New" — more decision-relevant than the score itself: a −0.8
 * claim the market has held for a quarter is not a reason to act today. New
 * gets the page's attention colour; priced-in stays quiet on purpose.
 */
function NoveltyTag({ novelty, basis }: { novelty: Novelty; basis: string }) {
  const cls =
    novelty === "new"
      ? "border-amber-500/50 bg-amber-500/10 text-amber-700 dark:text-amber-300"
      : "border-border bg-muted/40 text-muted-foreground";
  return (
    <p className="mt-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
      <span
        className={`rounded-sm border px-1.5 py-px font-mono text-[9px] font-semibold uppercase tracking-wider ${cls}`}
      >
        {NOVELTY_LABEL[novelty]}
      </span>
      {basis ? <span className="text-[11px] text-muted-foreground">{basis}</span> : null}
    </p>
  );
}

function KeyPointRow({ row, idx }: { row: KeyPoint; idx: number }) {
  return (
    <li className="py-4 first:pt-0 last:pb-0">
      <div className="flex items-start gap-3">
        <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-border/60 bg-muted/30 font-mono text-[10px] text-muted-foreground">
          {idx + 1}
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
          <div className="min-w-0 flex-1">
            <p className="text-sm leading-relaxed text-foreground/90">{row.claim}</p>
            {row.novelty ? <NoveltyTag novelty={row.novelty} basis={row.noveltyBasis} /> : null}
            {row.rationale ? (
              <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                <span className="mr-1.5 font-mono text-[9px] uppercase tracking-wider text-foreground/60">
                  So what
                </span>
                {row.rationale}
              </p>
            ) : null}
          </div>
          <div className="w-full shrink-0 sm:w-36 sm:text-right">
            <ScoreText value={row.impact} digits={2} />
            <ScoreRail value={row.impact} className="mt-1.5" />
            <AnchorCaption anchor={row.anchor} className="mt-1" />
          </div>
        </div>
      </div>
    </li>
  );
}

function KeyPointsList({
  rows,
  lockAfter,
}: {
  rows: KeyPoint[];
  /** Show this many claims free, then blur + gate the rest. */
  lockAfter?: number;
}) {
  if (rows.length === 0) {
    return (
      <p className="text-sm text-muted-foreground/80">
        No key-points head found for this article.
      </p>
    );
  }
  const limit = lockAfter ?? rows.length;
  const free = rows.slice(0, limit);
  const locked = rows.slice(limit);
  return (
    <div>
      <ol className="divide-y divide-border/40">
        {free.map((row, idx) => (
          <KeyPointRow key={row.id} row={row} idx={idx} />
        ))}
      </ol>
      {locked.length > 0 && (
        <div className="relative mt-3.5">
          <ol
            aria-hidden
            className={`${GATED_CLASS} divide-y divide-border/40 select-none blur-[5px] [mask-image:linear-gradient(to_bottom,black,transparent)]`}
          >
            {locked.map((row, idx) => (
              <KeyPointRow key={row.id} row={row} idx={limit + idx} />
            ))}
          </ol>
          <GateOverlay count={locked.length} noun="claim" />
        </div>
      )}
    </div>
  );
}

/** Public, crawlable ticker page. Every ticker an article names links here —
 *  articles are the only URLs on the site with any organic history, and until
 *  now the only ticker links they carried pointed at /protected/relations,
 *  which robots.txt disallows. That left /quote/* with no inbound path at all
 *  ("URL is unknown to Google" for every symbol we checked). */
function quoteHref(ticker: string): string {
  return `/quote/${encodeURIComponent(ticker.trim().toUpperCase())}`;
}

function TickerRelationshipList({
  rows,
}: {
  rows: Array<{
    from: string;
    to: string;
    relType: string;
    score: number;
    reason: string;
    anchor: Anchor | null;
  }>;
}) {
  if (rows.length === 0) {
    return (
      <p className="text-sm text-muted-foreground/80">
        No ticker relationship head found.
      </p>
    );
  }
  return (
    <ul className="divide-y divide-border/40">
      {rows.map((row, idx) => (
        <li
          key={`${row.from}-${row.to}-${row.relType}-${idx}`}
          className="py-3 first:pt-0 last:pb-0"
        >
          <div className="flex items-baseline justify-between gap-3">
            <div className="flex min-w-0 items-baseline gap-2">
              <Link
                href={quoteHref(row.from)}
                title={`Explore relationships for ${row.from}`}
                className="font-semibold tracking-tight text-foreground transition-colors hover:text-amber-400"
              >
                {row.from}
              </Link>
              <span className="font-mono text-[10px] text-muted-foreground/70">
                →
              </span>
              <Link
                href={quoteHref(row.to)}
                title={`Explore relationships for ${row.to}`}
                className="font-semibold tracking-tight text-foreground transition-colors hover:text-amber-400"
              >
                {row.to}
              </Link>
              <span className="ml-1 rounded-sm border border-border/60 bg-muted/40 px-1.5 py-px font-mono text-[9px] uppercase tracking-wider text-muted-foreground">
                {row.relType}
              </span>
            </div>
            <ScoreText value={row.score} digits={2} />
          </div>
          <ScoreRail value={row.score} className="mt-2 max-w-64" />
          <AnchorCaption anchor={row.anchor} className="mt-1" />
          {row.reason ? (
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              {row.reason}
            </p>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function claimsMeta(rows: KeyPoint[]): string {
  const n = rows.length;
  const parts = [`${n} claim${n === 1 ? "" : "s"}`, "scored −1 bearish … +1 bullish"];
  const fresh = rows.filter((r) => r.novelty === "new").length;
  const known = rows.filter((r) => r.novelty === "priced_in").length;
  if (fresh + known > 0) parts.push(`${fresh} new · ${known} priced in`);
  return parts.join(" · ");
}

function AnalyticsRegion({
  storyKeyPoints,
  tickerSentiment,
  tickerRelationships,
  ctaTickers,
  ctaTags,
  claimLockAfter,
  recommended,
}: {
  storyKeyPoints: KeyPoint[];
  tickerSentiment: TickerScoreRow[];
  tickerRelationships: Array<{
    from: string;
    to: string;
    relType: string;
    score: number;
    reason: string;
    anchor: Anchor | null;
  }>;
  ctaTickers: string[];
  ctaTags: string[];
  /** Gate claims after N (set when the story has 6+ claims). */
  claimLockAfter?: number;
  /** Top related article, shown as a single pick under the ticker section. */
  recommended: RelatedArticle | null;
}) {
  const hasSentiment = tickerSentiment.length > 0;
  const hasRelationships = tickerRelationships.length > 0;
  const hasTickerAttribution = hasSentiment || hasRelationships;
  return (
    <div className="space-y-12">
        {storyKeyPoints.length > 0 ? (
          <section>
            <Eyebrow
              label="What the story claims"
              meta={claimsMeta(storyKeyPoints)}
            />
            <h2 className="mb-5 text-base font-semibold tracking-tight text-foreground/90">
              What matters in this story
            </h2>
            <KeyPointsList rows={storyKeyPoints} lockAfter={claimLockAfter} />
          </section>
        ) : null}

        {hasTickerAttribution ? (
          <section>
            <Eyebrow label="Which stocks this story touches" />
            <div
              className={
                hasSentiment && hasRelationships
                  ? "grid gap-10 md:grid-cols-2"
                  : ""
              }
            >
              {hasSentiment ? (
                <div>
                  <h2 className="mb-5 text-base font-semibold tracking-tight text-foreground/90">
                    How each ticker is affected
                  </h2>
                  <TickerSentimentList rows={tickerSentiment} />
                </div>
              ) : null}
              {hasRelationships ? (
                <div
                  className={
                    hasSentiment
                      ? "md:border-l md:border-border/40 md:pl-10"
                      : ""
                  }
                >
                  <h2 className="mb-5 text-base font-semibold tracking-tight text-foreground/90">
                    Connected tickers
                  </h2>
                  <TickerRelationshipList rows={tickerRelationships} />
                </div>
              ) : null}
            </div>
          </section>
        ) : null}

        {/* One on-site "read next" pick, right after the tickers — the next
            click a reader makes here should stay on the platform. */}
        {recommended ? <RecommendedArticle article={recommended} /> : null}

        <ArticleBriefingCTA tickers={ctaTickers} tags={ctaTags} />
    </div>
  );
}

type ArticleMetaRow = {
  id: number;
  slug: string | null;
  title: string | null;
  image_url: string | null;
  publisher: string | null;
  published_at: string | null;
  created_at: string;
  search_tags: string[] | null;
  has_analysis: boolean | null;
};

function sentimentLabel(score: number): string {
  if (score > 0.05) return "positive";
  if (score < -0.05) return "negative";
  return "neutral";
}

/** Top ticker (by |sentiment|) for an article, from its TICKER_SENTIMENT head. */
function primaryTickerSentiment(
  heads: HeadRow[],
): { ticker: string; score: number } | null {
  const head = heads.find((h) => h.cluster === "TICKER_SENTIMENT");
  const scores = asNumberMap(head?.scores_json ?? {});
  const top = Object.entries(scores).sort(
    (a, b) => Math.abs(b[1]) - Math.abs(a[1]),
  )[0];
  if (!top) return null;
  return { ticker: String(top[0]).toUpperCase().trim(), score: top[1] };
}

/** Highest-impact claim summary for an article, from its STORY_KEY_POINTS head. */
function firstClaimSummary(heads: HeadRow[]): string {
  const head = heads.find((h) => h.cluster === "STORY_KEY_POINTS");
  const scores = asNumberMap(head?.scores_json ?? {});
  const text = asStringMap(head?.reasoning_json ?? {});
  const top = Object.entries(scores)
    .filter(([id]) => (text[id] ?? "").trim())
    .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))[0];
  return top ? (text[top[0]] ?? "").trim() : "";
}

/** The model's one-line reason for a ticker's sentiment score. */
function tickerReason(heads: HeadRow[], ticker: string): string {
  const head = heads.find((h) => h.cluster === "TICKER_SENTIMENT");
  const reasons = asStringMap(head?.reasoning_json ?? {});
  const key = Object.keys(reasons).find((k) => k.trim().toUpperCase() === ticker);
  return key ? reasons[key].trim() : "";
}

// Bing flagged 88 article descriptions as too short. They were 33-88 chars:
// either the bare "BAC scores neutral on this story." (a ticker verdict with no
// claim behind it) or the `News-impact analysis of "<title>"` fallback. Search
// engines show ~155-160; below ~120 the snippet is mostly empty space.
const DESC_MIN = 120;
const DESC_MAX = 158;

/**
 * The meta description, the NewsArticle description and the index decision,
 * from one place so the three never disagree.
 *
 * `thin` = the scorer found neither a ticker verdict nor a single claim. That
 * happens when the feed carried only a teaser — paywalled transcripts and
 * WSJ/Barron's pieces arrive with ~100 chars of body (scored articles: ~4,700)
 * — so the page is a headline and some tags. sitemap_article_urls already
 * leaves these out; the page's robots tag now agrees with it.
 */
function describeArticle(
  article: { title: string | null; publisher: string | null; search_tags: string[] | null },
  heads: HeadRow[],
): { description: string; thin: boolean } {
  const title = (article.title || "Untitled article").trim();
  const primary = primaryTickerSentiment(heads);
  const leadClaim = firstClaimSummary(heads);
  const thin = !primary && !leadClaim;

  const tags = article.search_tags?.length
    ? article.search_tags
    : buildSearchTagsFromHeads(heads);
  const themes = tags
    .filter((t) => !/^[A-Z]{1,6}$/.test(t))
    .slice(0, 4)
    .map(formatTagLabel);
  const tickers = tags.filter((t) => /^[A-Z]{1,6}$/.test(t)).slice(0, 4);

  // Lead with the most specific thing the page can say.
  const lead: string[] = [];
  if (primary) {
    lead.push(`${primary.ticker} scores ${sentimentLabel(primary.score)} on this story.`);
  }
  if (leadClaim) {
    lead.push(leadClaim);
  } else if (primary) {
    const reason = tickerReason(heads, primary.ticker);
    if (reason) lead.push(reason);
  } else {
    lead.push(`${title.replace(/[\s.!?…]+$/, "")}.`);
    if (article.publisher) lead.push(`Via ${article.publisher}.`);
  }

  // Then top up with real context until the snippet is worth showing — each
  // piece only if it fits whole, so nothing is cut mid-phrase to pad.
  const pads = [
    themes.length ? `Themes: ${themes.join(", ")}.` : "",
    !primary && tickers.length ? `Tickers: ${tickers.join(", ")}.` : "",
    "Scored for market impact: which stocks it moves and why.",
    "Scored for market impact.",
  ].filter(Boolean);
  let text = lead.join(" ");
  for (const pad of pads) {
    if (text.length >= DESC_MIN) break;
    if (text.length + 1 + pad.length <= DESC_MAX) text = `${text} ${pad}`;
  }
  return { description: clampText(text, DESC_MAX), thin };
}

/** Company name + listing exchange for the tickers a story is about. Empty on
 *  any failure — the markup degrades to bare ticker symbols, never breaks. */
async function fetchAboutCompanies(
  dataClient: Awaited<ReturnType<typeof createServerDataClient>>,
  tickers: string[],
): Promise<AboutCompany[]> {
  if (tickers.length === 0) return [];
  const { data } = await dataClient
    .schema("swingtrader")
    .from("tickers")
    .select("symbol, exchange, company_name")
    .in("symbol", tickers);
  const bySymbol = new Map(
    (data ?? []).map((r) => [String(r.symbol).toUpperCase(), r]),
  );
  return tickers.map((ticker) => {
    const row = bySymbol.get(ticker);
    const name = typeof row?.company_name === "string" ? row.company_name.trim() : "";
    const exchange = typeof row?.exchange === "string" ? row.exchange.trim() : "";
    return { ticker, name: name || null, exchange: exchange || null };
  });
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug?: string }>;
}): Promise<Metadata> {
  const slug = String((await params)?.slug ?? "").trim();
  if (!slug) return { title: "Article not found" };

  const dataClient = await createServerDataClient();
  const { data: article } = await dataClient
    .schema("swingtrader")
    .from("news_articles")
    .select(
      "id, slug, title, image_url, publisher, published_at, created_at, search_tags, has_analysis",
    )
    .eq("slug", slug)
    .single<ArticleMetaRow>();

  if (!article?.title) {
    return { title: "Article not found" };
  }

  // Scored and found empty (a paywalled teaser): the page has nothing to show,
  // so it is gone, not merely unindexed. Thrown HERE rather than only in the
  // page body because the body renders inside <Suspense> — once the shell has
  // streamed, notFound() there can no longer change the status from 200.
  if (article.has_analysis === false) notFound();

  // Pull the model heads so the title/description can carry the primary ticker's
  // sentiment and the lead claim — the highest-signal copy for SEO snippets.
  const { data: headsData } = await dataClient
    .schema("swingtrader")
    .from("news_impact_heads")
    .select("cluster, scores_json, reasoning_json")
    .eq("article_id", article.id);
  const heads = (headsData ?? []) as HeadRow[];
  const primary = primaryTickerSentiment(heads);

  // Absolute canonical → always the newsimpactscreener.com URL, never the source.
  const canonical = `${SITE_BASE_URL.replace(/\/$/, "")}/articles/${slug}`;

  // Title: "[headline] — WMT +0.80 | NewsImpactScreener", bounded to 60 chars,
  // with the primary ticker + its sentiment score when available.
  const tickerTag = primary
    ? ` — ${primary.ticker} ${signedScore(primary.score)}`
    : "";
  const title = buildBoundedTitle(article.title, tickerTag);

  const { description, thin } = describeArticle(article, heads);

  const publishedTime = article.published_at ?? article.created_at;
  const images = article.image_url ? [{ url: article.image_url }] : undefined;

  return {
    // Uses the root layout's "%s · News Impact Screener" template rather than
    // `absolute`. buildBoundedTitle no longer carries a brand of its own, so
    // there is no double brand to avoid — and going through the template is
    // what makes every article title match the rest of the site.
    title,
    description,
    alternates: { canonical },
    // Nothing to index on a thin page, but its links still lead somewhere.
    // Otherwise indexable everywhere except Google while the site is rebuilt
    // from its non-article pages (see lib/seo-flags.ts) — `googleBot` renders
    // as <meta name="googlebot">, so Bing is unaffected.
    ...(thin
      ? { robots: { index: false, follow: true } }
      : GOOGLE_INDEXES_ARTICLES
        ? {}
        : {
            robots: {
              index: true,
              follow: true,
              googleBot: { index: false, follow: true },
            },
          }),
    openGraph: {
      type: "article",
      title: article.title,
      description,
      url: canonical,
      publishedTime,
      images,
    },
    twitter: {
      card: "summary_large_image",
      title: article.title,
      description,
      images: article.image_url ? [article.image_url] : undefined,
    },
  };
}

async function ArticleData({ params }: { params: Promise<{ slug?: string }> }) {
  const resolvedParams = await params;
  const slug = String(resolvedParams?.slug ?? "").trim();
  if (!slug) return <ArticlePageFallback />;

  // Articles and their impact analytics are fully public — no auth gate.
  // Data is read with the service-role client (createServerDataClient), so an
  // anonymous visitor gets the same content as a member.
  const dataClient = await createServerDataClient();
  const bySlug = await dataClient
    .schema("swingtrader")
    .from("news_articles")
    .select(
      "id, slug, title, url, source, published_at, created_at, image_url, publisher, search_tags, has_analysis",
    )
    .eq("slug", slug)
    .single<ArticleRow>();
  const article = bySlug.data;
  if (!article || bySlug.error || article.has_analysis === false) notFound();

  const [headsRes, articleTopics, scoreDistribution] = await Promise.all([
    dataClient
      .schema("swingtrader")
      .from("news_impact_heads")
      .select("cluster, scores_json, reasoning_json, meta_json")
      .eq("article_id", article.id),
    // Which long-running stories this piece belongs to. Cheap (~37ms) and the
    // upward half of the hub-and-spoke link structure — without it the topic
    // hubs are orphaned from the ~5k article pages that should feed them.
    getTopicsForArticle(article.id).catch(() => []),
    // This week's score histograms → "more negative than 85% of claims".
    // Cached for hours; {} on failure, which drops the captions, not the page.
    getScoreDistribution(7),
  ]);
  const heads = (headsRes.data ?? []) as HeadRow[];
  const keyPointsHead = heads.find((h) => h.cluster === "STORY_KEY_POINTS");
  const sentimentHead = heads.find((h) => h.cluster === "TICKER_SENTIMENT");
  const relationshipHead = heads.find(
    (h) => h.cluster === "TICKER_RELATIONSHIPS",
  );
  // The lead when present: the article read against what each company's price
  // already assumes. Articles scored before the head existed keep the verdict.
  const impactSummary = parseImpactSummary(
    heads.find((h) => h.cluster === "IMPACT_SUMMARY"),
  );

  const keyPointScores = asNumberMap(keyPointsHead?.scores_json ?? {});
  const keyPointReasoning = asStringMap(keyPointsHead?.reasoning_json ?? {});
  const keyPointMeta = asObject(keyPointsHead?.meta_json ?? {});
  const storyKeyPoints: KeyPoint[] = Object.entries(keyPointScores)
    .map(([id, impact]) => {
      const { claim, rationale } = splitClaim(keyPointReasoning[id] ?? "");
      const meta = claimMetaOf(keyPointMeta, id);
      return {
        id,
        impact,
        claim,
        // The scorer gates new rows at write time; rows scored before the
        // gate get the same rule here, so a restatement never renders.
        rationale: rationaleAddsInformation(claim, rationale) ? rationale : "",
        novelty: meta.novelty,
        noveltyBasis: meta.basis,
        anchor: percentileAnchor(scoreDistribution.claim, impact, "claim"),
      };
    })
    .filter((r) => r.claim)
    .sort((a, b) => Math.abs(b.impact) - Math.abs(a.impact))
    .slice(0, 10);

  const sentimentScores = asNumberMap(sentimentHead?.scores_json ?? {});
  const sentimentReasoning = asStringMap(sentimentHead?.reasoning_json ?? {});
  const tickerSentiment: TickerScoreRow[] = Object.entries(sentimentScores)
    .map(([ticker, score]) => ({
      ticker,
      score,
      reason: sentimentReasoning[ticker] ?? "",
      anchor: percentileAnchor(scoreDistribution.ticker, score, "ticker"),
    }))
    .sort((a, b) => Math.abs(b.score) - Math.abs(a.score))
    .slice(0, 12);

  const relationshipScores = asNumberMap(relationshipHead?.scores_json ?? {});
  const relationshipReasoning = asStringMap(
    relationshipHead?.reasoning_json ?? {},
  );
  const tickerRelationships = Object.entries(relationshipScores)
    .map(([key, score]) => {
      const [from = "", to = "", relType = "related"] = key.split("__");
      return {
        from,
        to,
        relType,
        score,
        reason: relationshipReasoning[key] ?? "",
        anchor: percentileAnchor(scoreDistribution.relationship, score, "relationship"),
      };
    })
    .filter((r) => r.from && r.to)
    .sort((a, b) => Math.abs(b.score) - Math.abs(a.score))
    .slice(0, 16);

  const publishedIso = article.published_at ?? article.created_at;
  const searchTags =
    (article.search_tags?.length ? article.search_tags : null) ??
    buildSearchTagsFromHeads(heads);

  // Every ticker the story touches (sentiment heads + ticker search tags),
  // deduped — emitted as schema.org `about` Corporations for entity SEO.
  const aboutTickers = [
    ...new Set([
      ...tickerSentiment.map((t) => t.ticker.toUpperCase()),
      ...searchTags.filter((t) => /^[A-Z]{1,6}$/.test(t)),
    ]),
  ].slice(0, 12);

  // Related articles: shares ≥1 search_tag, within last 30 days, ranked by
  // overlap count + recency. Returns [] when no tags exist or no matches found
  // — the component renders nothing in that case, so no layout shift.
  const [relatedArticles, trendingLookup, aboutCompanies] = await Promise.all([
    fetchRelatedArticles({
      articleId: article.id,
      tags: searchTags,
      limit: 6,
      windowDays: 30,
    }),
    // Which of this story's own tags are hot right now → flame chips that pull
    // SEO arrivals deeper into the platform.
    getTrendingLookup({ windowDays: 7, topN: 40 }),
    fetchAboutCompanies(dataClient, aboutTickers).catch(() =>
      aboutTickers.map((ticker) => ({ ticker, name: null, exchange: null })),
    ),
  ]);
  const siteBaseUrl = SITE_BASE_URL;
  const canonicalUrl = `${siteBaseUrl.replace(/\/$/, "")}/articles/${article.slug ?? slug}`;
  // Tickers carried by this story — drive the conversion CTA's "track these".
  const ctaTickers = [
    ...new Set([
      ...tickerSentiment.map((t) => t.ticker),
      ...searchTags.filter((t) => /^[A-Z]{1,6}$/.test(t)),
    ]),
  ].slice(0, 4);

  // Theme tags this story carries (non-ticker search tags) — seed the briefing
  // CTA so a reader can follow the story's themes, not just its tickers.
  const ctaTags = searchTags.filter((t) => !/^[A-Z]{1,6}$/.test(t)).slice(0, 4);

  // Gate calibration for cold organic traffic. Short stories (≤5 claims) show
  // every claim free; longer stories (6+ claims) gate the claim list from
  // claim 5 onward.
  const claimLockAfter = storyKeyPoints.length <= 5 ? undefined : 4;

  // Whether any blurred block actually renders — mirrors the gate's own
  // condition, so the paywall markup never claims a gate the page doesn't have.
  const hasGatedContent =
    claimLockAfter !== undefined && storyKeyPoints.length > claimLockAfter;

  const sourceLabel = article.source || article.publisher || "feed";

  // One line of stance above the fold. The subject is the ticker the story
  // moves most — the same pick the <title> and meta description lead with.
  const primary = tickerSentiment[0]
    ? { ticker: tickerSentiment[0].ticker.toUpperCase().trim(), score: tickerSentiment[0].score }
    : null;
  const verdict = buildVerdict({
    title: article.title,
    primary,
    claimImpacts: storyKeyPoints.map((k) => k.impact),
  });
  const verdictAnchor = verdict
    ? primary
      ? tickerSentiment[0].anchor
      : percentileAnchor(scoreDistribution.claim, verdict.net, "claim")
    : null;

  // NewsArticle + BreadcrumbList — lets Google render this as a news result,
  // attributes the analysis to us while crediting the original source, and
  // declares the blurred rows as gated rather than cloaked.
  const articleJsonLd = buildArticleJsonLd({
    canonicalUrl,
    headline: clampText(article.title || "Untitled article", 110),
    description: describeArticle(article, heads).description,
    datePublished: publishedIso,
    dateModified: article.created_at ?? publishedIso,
    imageUrl: article.image_url,
    companies: aboutCompanies,
    keywords: searchTags
      .filter((t) => !/^[A-Z]{1,6}$/.test(t))
      .map(formatTagLabel),
    sections: articleTopics.map((t) => t.title),
    sourceUrl: article.url,
    sourceName: article.publisher || article.source,
    hasGatedContent,
  });

  // The top-ranked related article is lifted out as the mid-page "Read next"
  // pick; the grid at the bottom gets the rest so it never repeats.
  const [recommendedArticle = null, ...moreRelated] = relatedArticles;

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-8 sm:px-6 sm:py-10">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(articleJsonLd) }}
      />
      <div className="mb-8">
        <Link
          href="/articles"
          className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.2em] text-muted-foreground transition-colors hover:text-amber-500"
        >
          <ArrowLeft size={12} />
          Back to The Tape
        </Link>
      </div>

      <article className="border-b border-border/60 pb-10">
        <Eyebrow
          label={article.publisher || "Unknown source"}
          meta={`${formatUTC(publishedIso)} UTC · ${formatAgeSince(publishedIso)}`}
        />
        {/* Headline stays on-page (no out-link) so search visitors land in the
            analysis instead of bouncing straight to the third-party source. */}
        <h1 className="text-3xl font-bold leading-[1.05] tracking-tight md:text-5xl">
          {article.title || "Untitled article"}
        </h1>

        {impactSummary ? (
          <ImpactSummaryBanner
            impact={impactSummary}
            priceSlot={(row) => (
              <Suspense fallback={<PricePartSkeleton />}>
                <PricePart
                  ticker={row.ticker}
                  publishedIso={publishedIso}
                  expected={row.score}
                />
              </Suspense>
            )}
          />
        ) : verdict ? (
          <VerdictBanner
            verdict={verdict}
            subject={primary?.ticker ?? null}
            anchor={verdictAnchor}
            priceSlot={
              primary ? (
                <Suspense fallback={<PricePartSkeleton />}>
                  <PricePart
                    ticker={primary.ticker}
                    publishedIso={publishedIso}
                    expected={primary.score}
                  />
                </Suspense>
              ) : null
            }
          />
        ) : null}

        {/* Continuing-story context. Placed directly under the headline because
            it is genuinely useful to a reader landing cold on one dated item —
            and because a link that only exists in a page footer carries far less
            weight than one sitting in the lede. */}
        {articleTopics.length > 0 && (
          <nav
            aria-label="Part of these ongoing stories"
            className="mt-4 flex flex-wrap items-center gap-2"
          >
            <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted-foreground">
              Part of
            </span>
            {articleTopics.map((t) => (
              <Link
                key={t.slug}
                href={`/topics/${t.slug}`}
                className="rounded-full border border-amber-500/30 bg-amber-500/5 px-3 py-1 text-[13px] text-amber-600 transition-colors hover:bg-amber-500/10 dark:text-amber-400"
              >
                {t.title}
              </Link>
            ))}
          </nav>
        )}

        {/* The byline and share row used to sit here. The verdict's own
            credit line ("Scored by the NIS engine · methodology") replaced
            them: the page's claim to trust is the method, and it links to it.
            The "Read original" attribution stays at the very bottom. */}

        {article.image_url ? (
          <div className="relative mt-8 overflow-hidden rounded-xl border border-border/60 bg-muted">
            <img
              src={article.image_url}
              alt={article.title || "Article image"}
              className="h-[240px] w-full object-cover md:h-[420px]"
            />
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-background/40 via-transparent to-transparent" />
          </div>
        ) : null}

        <ArticleTagsRow tags={searchTags} trending={trendingLookup} />
      </article>

      {/* Below the header, not above it: the headline and its priced-in read
          are what a search visitor came for, so they get the first screen. */}
      <div className="mt-10">
        <BriefingBanner />
      </div>

      <div className="mt-12">
        <AnalyticsRegion
          storyKeyPoints={storyKeyPoints}
          tickerSentiment={tickerSentiment}
          tickerRelationships={tickerRelationships}
          ctaTickers={ctaTickers}
          ctaTags={ctaTags}
          claimLockAfter={claimLockAfter}
          recommended={recommendedArticle}
        />
      </div>

      <RelatedArticles related={moreRelated} baseUrl={siteBaseUrl} />

      {/* Source attribution is the last thing on the page: credited, but only
          reached once the reader has been through the analysis. */}
      {article.url ? (
        <footer className="mt-16 border-t border-border/60 pt-6">
          <Link
            href={article.url}
            target="_blank"
            rel="noreferrer"
            className="group inline-flex items-center gap-1.5 rounded-full border border-border/60 bg-muted/20 px-3 py-1 font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground transition-colors hover:border-border hover:text-foreground"
          >
            Read original · {sourceLabel}
            <ArrowUpRight
              size={11}
              className="transition-transform duration-200 group-hover:-translate-y-px group-hover:translate-x-px"
            />
          </Link>
        </footer>
      ) : null}

      <ArticleEngagementTracker
        articleId={article.id}
        slug={article.slug ?? slug}
      />
    </div>
  );
}

function ArticlePageFallback() {
  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-8 sm:px-6 sm:py-10">
      <div className="mb-8 h-3 w-32 animate-pulse rounded bg-muted/60" />
      <div className="border-b border-border/60 pb-10">
        <div className="h-3 w-48 animate-pulse rounded bg-muted/60" />
        <div className="mt-4 h-10 w-3/4 animate-pulse rounded bg-muted/60" />
        <div className="mt-3 h-10 w-1/2 animate-pulse rounded bg-muted/60" />
        <div className="mt-8 h-[240px] w-full animate-pulse rounded-xl bg-muted/60 md:h-[420px]" />
      </div>
      <div className="mt-12 space-y-10">
        {[0, 1, 2].map((i) => (
          <div key={i}>
            <div className="mb-5 h-3 w-32 animate-pulse rounded bg-muted/60" />
            <div className="grid gap-10 md:grid-cols-2">
              <div className="space-y-3">
                {[0, 1, 2, 3].map((j) => (
                  <div key={j} className="h-4 w-full animate-pulse rounded bg-muted/40" />
                ))}
              </div>
              <div className="space-y-3">
                {[0, 1, 2, 3].map((j) => (
                  <div key={j} className="h-4 w-full animate-pulse rounded bg-muted/40" />
                ))}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export default function ArticlePage({
  params,
}: {
  params: Promise<{ slug?: string }>;
}) {
  return (
    <Suspense fallback={<ArticlePageFallback />}>
      <ArticleData params={params} />
    </Suspense>
  );
}
