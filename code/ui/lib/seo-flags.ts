/**
 * Google-facing article indexing switch.
 *
 * Off (default): Google gets a barebones site. /articles/<slug> carries a
 * Google-only noindex and is left out of the sitemap, so Google is offered the
 * hubs, quote pages, research, corrections, arena and the rest. Bing and other
 * engines are untouched and keep indexing articles (they send the real search
 * traffic).
 *
 * Why: Search Console shows Google indexing only the homepage, with ~226k
 * crawlable article pages (~410 new a day) on a young domain — a scaled-content
 * footprint. Rebuild trust with the pages that are ours, then phase articles
 * back in. See code/analytics/docs/seo-investigation-2026-12.md.
 *
 * Set GOOGLE_INDEX_ARTICLES=1 (and redeploy) to switch articles back on.
 */
export const GOOGLE_INDEXES_ARTICLES = process.env.GOOGLE_INDEX_ARTICLES === "1";
