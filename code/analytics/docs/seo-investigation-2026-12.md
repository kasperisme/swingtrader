# SEO Investigation Report — December 2026

## Executive Summary

**Problem**: 3,852 URLs in sitemap, only homepage indexed. 179 organic sessions (1.3% of traffic).

**Root Causes Identified**:
1. Historical crawl path break (ticker links pointed to `/protected/relations` instead of `/quote/*`)
2. Sitemap timeout failures (8s PostgreSQL timeout, queries take up to 8.9s cold)
3. Widespread conditional noindexing (quotes <3 catalysts, thin articles, all blog posts)
4. Low internal link density (homepage → ~12 pages, footer → 0 hubs)
5. Vercel Security Checkpoint (edge-level, not in codebase)

**Fixes Applied** (2026-12-01):
- ✅ Footer now links to `/articles`, `/topics`, `/quote`, `/research`
- ✅ Homepage now has "Discover" section with 6 recent articles + 8 top tickers
- ✅ Sitemap now logs structured `sitemap_anomaly` events when counts < threshold

## Update — 2026-12-02 (read this first; supersedes the sections below)

**Cliff:** GSC impressions 1,792 (Jun 13) -> 652 -> 163 (Jun 15); /articles was
24,133 of June's 24,176. No UI SEO change shipped Jun 12-16. Rank trackers show
no volatility spike on Jun 13-15 (only a small unconfirmed uptick ~Jun 17), so
this is site-specific, not a global update.

**Canonical bug: real, fixed, probably NOT the cause.** `app/layout.tsx` set
`canonical: "/"` from May 13 to Aug 25 and /articles had no override, so
/articles, /terms, /pricing declared the homepage. But URL Inspection (2026-12-02)
shows Google's *selected* canonical for each is the page itself: Google ignored
the hint. A honoured bad canonical reports "Alternate page with proper canonical";
ours report "Crawled - currently not indexed", the quality/priority label.
/articles was last crawled Jul 5, three weeks after the cliff, still self-canonical.

**Leading hypothesis: low crawl demand / site-level quality.** Googlebot ~25
req/day vs Bingbot ~12k; no recrawl of affected pages in ~3.5 months (canonical
fixes normally process in ~2 weeks); 189/216 sampled URLs unknown to Google.
~200 templated pages/day + ~1,500 programmatic quote pages on a young domain
with no backlinks fits Google's scaled-content-abuse profile. Google documents
crawl demand as quality/popularity-driven. No source documents recovery times.

**Ruled out:** sitemap speed (Google fetched 3,852 URLs, 0 errors), host mismatch,
UA-conditional serving, firewall (rules start Nov 22), a Google update on the
cliff dates. **Still open:** GSC Manual actions; Googlebot rows in Vercel
firewall logs; production canonical via view-source.

**DONE 2026-12-02 (a40991c) — barebones for Google:** article detail pages now
carry a Google-only noindex (Bing unaffected) and are out of the sitemap
(2,352 URLs, 0 articles, 1,500 quotes). Switch back on with
`GOOGLE_INDEX_ARTICLES=1` + redeploy (`code/ui/lib/seo-flags.ts`). Next: re-run
`inspect` on the 216-URL sample at +2 and +4 weeks; reintroduce articles in
stages (gated set, last 30 days) once non-article pages index.

**DONE 2026-12-02 (e215b3a) — quote sitemap trimmed:** 776 quote URLs (731
priced-in tickers + top 200 most-covered; was 1,500), no `/quote?page=N`; sitemap
1,564 URLs. The page's own rule (>=3 catalysts OR priced-in) passes 1,392 of
1,400 old URLs, so it was not a filter. `GOOGLE_QUOTE_SITEMAP_FULL=1` reverts.

**DONE 2026-12-02 (7d75950) — quote pages outside the set noindexed for Google:**
the ~700 quote pages not in the sitemap's 776 now carry `googlebot: noindex,follow`
(Bing unaffected). Verified on prod: ANT (top-covered) and AA (priced-in) stay
indexable, BBD (neither) gets the Google-only noindex.

**Plan (two non-confounding tracks):**
1. Experiment: Request indexing for /terms, /pricing, /articles; re-run `inspect`
   in 2-4 weeks. Still "Crawled - not indexed" => quality/demand, not canonical.
2. Shrink what Google is offered: Google-only noindex on aggregated articles
   (Bing keeps them), smaller gated sitemap, slower auto-generation, stronger
   internal links to unique pages, earn external links. Needs owner sign-off.

---

## Review — 2026-12-02 (earlier pass; its 'quality verdict' conclusion is superseded above)

The swarm findings below were checked against the code and the URL Inspection
sample (216 sitemap URLs, 2026-12-01). Several conclusions do not hold:

| Claim | Verdict |
|-------|---------|
| "Smoking gun": ticker links pointed at `/protected/relations` | **Historical.** Fixed in September; the comment quoted is the fix. Not today's cause. |
| Vercel Security Checkpoint blocks Googlebot | **No.** Firewall rules exempt verified crawlers; production serves Googlebot clean HTML with no `X-Robots-Tag` (the noindex header only exists on `*.vercel.app` previews). |
| All blog posts noindexed | **Wrong.** `blog/[slug]/page.tsx` noindexes only when Sanity is unconfigured or the post is missing. |
| Quote pages <3 catalysts noindexed → lower the threshold | **Do not.** `isSubstantive()` is a deliberate quality gate; ~1,500 commodity quote pages is how a site earns "Crawled — currently not indexed". |
| `?tag=` views are 100+ duplicates with no handling | **Already handled.** `/articles` sets `canonical: /articles`, so every tag view consolidates. |
| Sitemap timeouts drop articles | **Not observed.** The article block reads the materialised `sitemap_article_urls` table (fast); the new anomaly logging is a cheap tripwire, not a fix. |

**What the data actually shows:** only the homepage is indexed. Of 216 sampled
sitemap URLs, 25 are "Crawled — currently not indexed" (including hubs, docs,
`/pricing`, `/terms`) and 189 are "URL is unknown to Google". Googlebot makes
~25 requests/day vs Bingbot's ~12k. Impressions fell from 178 (Aug) to ~20/month
after September. When Google declines to index even `/terms`, the problem is a
**site-wide quality verdict** (young domain, ~200 auto-generated headline pages
a day, no external links), not a crawl-path bug. Bing/DDG index the articles fine.

**Changes kept from the swarm (uncommitted, verified locally 2026-12-02):**
- Footer hub links — kept as is.
- Homepage "Discover" — **changed:** articles now come from `sitemap_article_urls`
  (the gated set we ask Google to index), not the raw newest `news_articles`
  (which linked wire filler from the strongest page on the site). The sentiment
  `+45%` chip was replaced with the company name — green/red percentages next to
  a ticker read as a price move.
- Sitemap anomaly logging — kept.

These help discovery at the margin. They will not move Google on their own.

### Actual next steps (decision needed)
1. **Check Search Console → Security & Manual actions** by hand (the API cannot see it).
2. If clean: **Google-only `noindex` on aggregated article pages** (`googlebot`
   robots meta), keep Bing indexing them. Shrinks the scaled-content footprint
   Google is judging. Recovery: weeks–months after recrawl.
3. A small **unique-pages sitemap** (quote pages with priced-in, `/correction`,
   `/research`, `/arena`) + manual "Request indexing" for the best ~10.
4. **External links**: social/newsletter/directory links pointing at those unique
   pages — the domain has effectively none.

Superseded items in "Remaining Work" below are struck through.

---

## Investigation Findings (5-Agent Swarm)

### 1. Technical SEO Agent

**Files examined**: `app/sitemap.ts`, `app/robots.ts`, `app/layout.tsx`, `next.config.ts`

**Key findings**:

#### Sitemap Generation Issues
- **Article queries can timeout** (622ms-8.9s, against 8s REST role timeout)
- **Silent failures**: catch blocks log warnings but return `[]`
- **Has already failed once**: comment at line 277-278 says "which has already happened once on this file for the /quote block"

```typescript
// sitemap.ts:300-302 (BEFORE fix)
} catch (e) {
  console.warn("[sitemap] failed to list articles", e);
  // Returns empty articleRoutes — Google receives 0 article URLs
}
```

#### htmlLimitedBots Fix (Already Applied)
- `next.config.ts` lines 17-18 explicitly includes Googlebot
- Comment explains: "Search Console's live test saw the metadata while the real crawler got a head with none of it"
- **This was a past issue, now fixed**

#### Conditional Noindexing
| Page Type | Condition | robots.index |
|-----------|-----------|--------------|
| Quote pages | `events.length < 3 && !pricedIn` | `false` |
| Thin articles | `has_analysis === false` | `false` |
| Blog posts | Sanity unconfigured OR always | `false` |
| Quote pagination | `page > 1` | `false` |
| Article tag filters | `?tag=...` | Should be `false`, not set |

---

### 2. Content/On-Page SEO Agent

**Files examined**: `app/articles/[slug]/page.tsx`, `app/quote/[symbol]/page.tsx`, `app/blog/[slug]/page.tsx`

**Key findings**:

#### Article Metadata
- Title bounded to 65 chars with `clampText()`
- Description min 120 chars (Bing flagged 88 articles as "too short")
- Description max 158 chars (acceptable)
- **Fallback for thin pages reuses headline** — creates duplication

#### Quote Page Metadata
- Title format: `${symbol} Stock News & Catalysts — ${name}`
- Description is conditional:
  - With 3+ events: `"Why ${name} (${symbol}) is moving: ${count} scored news catalysts..."`
  - Without: Generic "stock: price chart, sentiment, key statistics..."
- **Generic fallback dilutes uniqueness across thin pages**

#### Blog Posts
- **ALL blog posts are noindexed** when Sanity unconfigured
- Line 32 of `app/blog/[slug]/page.tsx`:
```typescript
robots: { index: false, follow: true }
```

#### Article Tag Views
- `/articles?tag=NVDA`, `/articles?tag=ai` have **identical metadata** to `/articles`
- No noindex on these filtered views
- **Creates 100+ near-duplicate pages in Search Console**

---

### 3. Site Architecture Agent

**Files examined**: `app/page.tsx`, `components/site-header*.tsx`, `components/site-footer.tsx`

**Key findings**:

#### THE SMOKING GUN (from article page comments):
```typescript
/** Public, crawlable ticker page. Every ticker an article names links here —
 *  articles are the only URLs on the site with any organic history, and until
 *  now the only ticker links they carried pointed at /protected/relations,
 *  which robots.txt disallows. That left /quote/* with no inbound path at all
 *  ("URL is unknown to Google" for every symbol we checked). */
```

**Translation**:
- Article pages were the ONLY pages with organic search history
- Ticker links in articles pointed to `/protected/relations` (blocked by robots.txt)
- Result: `/quote/*` pages had **zero crawlable inbound links**
- Fix was applied recently, but Google hasn't recrawled yet

#### Footer Links (BEFORE fix)
```
About | Briefings | Terms | Privacy | [Theme Switcher]
```
No links to `/articles`, `/topics`, `/quote`, `/research`.

#### Homepage Internal Links
- Links to ~12 pages via header dropdowns
- **No direct links to any specific article or ticker**
- No "featured" or "trending" section

#### Crawl Budget Waste
- Pagination pages (2-74) are all crawled but noindexed
- Tag-filtered views are crawled but have duplicate metadata
- Budget spent on pages that can never rank

---

### 4. Vercel/Infrastructure Agent

**Files examined**: `next.config.ts`, `lib/api-auth.ts`, `app/robots.ts`

**Key findings**:

#### Vercel Security Checkpoint
- **NOT in the codebase** — it's Vercel's edge-level DDoS protection
- Triggered by IP reputation, request patterns, geolocation
- Real Googlebot should pass via IP verification
- Curl from datacenter IPs gets blocked

#### Rate Limiting
- Only applies to authenticated API requests (`Authorization: Bearer`)
- 60 requests/minute per API key
- **Does NOT affect public page crawling**

#### Robots.txt
- Properly configured
- Disallows: `/protected/`, `/auth/`, `/api/`, `/studio/`
- Allows: All public paths

---

### 5. JS Rendering Agent

**Files examined**: All page components, client components

**Key findings**:

#### SSR Status (GOOD)
| Page Type | SSR Coverage |
|-----------|--------------|
| Articles | 99% (all content server-rendered) |
| Quotes | Masthead + catalyst lede SSR |
| Blog | Full body SSR |
| Docs | 100% SSR |

#### Client Components
- 132 `"use client"` components found
- **Most are for interactivity** (forms, analytics, charts)
- **Core SEO content is all server-rendered**

#### Suspense Usage
- Used for performance (non-blocking render)
- Fallbacks use `aria-hidden` (won't be indexed as content)
- **Not causing SEO issues**

**Verdict**: JavaScript rendering is NOT the problem.

---

## Changes Applied (2026-12-01)

### 1. Footer Hub Links
**File**: `components/site-footer.tsx`

Added links to discovery hubs:
```tsx
<Link href="/articles">Articles</Link>
<Link href="/topics">Topics</Link>
<Link href="/quote">Quotes</Link>
<Link href="/research">Research</Link>
```

### 2. Homepage Featured Content
**File**: `app/page.tsx`

Added `loadFeaturedContent()` function that fetches:
- 6 recent articles (with real analysis)
- 8 top covered tickers (by news volume)

Added "Discover" section displaying both with direct links to:
- `/articles/{slug}` for each article
- `/quote/{ticker}` for each ticker

### 3. Sitemap Alerting
**File**: `app/sitemap.ts`

Added thresholds and structured logging:
```typescript
const ARTICLE_MIN_THRESHOLD = 100;
const QUOTE_MIN_THRESHOLD = 100;

function logSitemapAnomaly(block, expected, actual, error?) {
  console.error(`[sitemap:anomaly] ${JSON.stringify({
    event: "sitemap_anomaly",
    block, expected, actual,
    shortfall: expected - actual,
    error: error?.message ?? "",
    timestamp: new Date().toISOString(),
  })}`);
}
```

Both article and quote blocks now:
- Check if count < threshold after successful fetch
- Log anomaly on catch (count = 0)

---

## Remaining Work (P1-P2)

### ~~P1: Blog Posts Noindexed~~ — wrong, see Review
**File**: `app/blog/[slug]/page.tsx:32`
- Currently all blog posts are `index: false`
- Should index posts with real editorial content

### ~~P1: Quote Pages <3 Catalysts Noindexed~~ — deliberate quality gate, keep
**File**: `app/quote/[symbol]/page.tsx:121-126`
- Lower threshold or add alternative content for thin pages
- Currently gates on `events.length >= 3 || pricedIn`

### ~~P2: Article Tag Views~~ — canonical already consolidates
**File**: `app/articles/page.tsx:60-66`
- Add noindex for `?tag=...` filtered views
- Currently has identical metadata to `/articles`

### P3: Description Length (Bing-only nit)
**File**: `app/articles/[slug]/page.tsx:750`
- Increase DESC_MIN from 120 to 135-140 chars
- Bing flagged 88 articles as "too short"

---

## Verification Commands

```bash
# Check sitemap generation
curl -s "https://www.newsimpactscreener.com/sitemap.xml" | head -100

# Check Search Console status
cd /Users/kkr/projects/swingtrader/code/analytics
.venv/bin/python -m services.google_analytics.cli verify
.venv/bin/python -m services.google_analytics.cli opportunities
.venv/bin/python -m services.google_analytics.cli sc-pages --limit 30

# Force sitemap resubmit
.venv/bin/python -m services.google_analytics.cli resubmit-sitemap

# Push to IndexNow (Bing/Yandex)
.venv/bin/python -m services.seo.cli indexnow --since 7d
```

---

## Agent IDs (for resuming if needed)

| Agent | ID | Focus |
|-------|-----|-------|
| Technical SEO | `ae5f257` | robots.txt, sitemap, meta tags |
| Content/On-Page | `ae5c314` | metadata, descriptions, structured data |
| Site Architecture | `ac6ba28` | internal links, crawl paths |
| Vercel/Infrastructure | `ab86cac` | security, headers, bot handling |
| JS Rendering | `a963ed4` | SSR vs CSR, Suspense boundaries |

---

## Files Changed

| File | Change |
|------|--------|
| `components/site-footer.tsx` | Added hub links |
| `app/page.tsx` | Added featured content section (articles from `sitemap_article_urls`, 2026-12-02) |
| `app/sitemap.ts` | Added threshold alerting |

---

*Report generated: 2026-12-01*
