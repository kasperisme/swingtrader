import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { cacheLife, cacheTag, unstable_noStore as noStore } from "next/cache";
import {
  ArrowRight,
  BarChart3,
  Bell,
  Check,
  Compass,
  Download,
  FileText,
  Filter,
  Newspaper,
  ScanSearch,
  Target,
  Workflow,
  TrendingUp,
  Zap,
  Shield,
  type LucideProps,
} from "lucide-react";

import { createClient } from "@/lib/supabase/server";
import { getNarrativeShowcase } from "@/lib/quote/priced-in";
import {
  NarrativeTradingPreviewCard,
  NarrativeTradingSection,
} from "@/components/narrative-trading";
import { EarlyAccessSignupForm } from "@/components/early-access-signup-form";
import { InstagramSection } from "@/components/instagram-section";
import { ArenaLeaderboardSection } from "@/components/arena-leaderboard-section";
import { CorrectionStressTestSection } from "@/components/correction-stress-test-section";
import { isSanityConfigured, sanityFetch } from "@/lib/sanity/client";
import { landingPageQuery } from "@/lib/sanity/queries";
import type { LandingPage, LandingCardItem, LandingStep } from "@/lib/sanity/types";
import { listMarketScreenings, getLatestMarketScreeningResultRows } from "@/app/actions/market-screenings";
import { listCoveredTickers, type CoveredTicker } from "@/app/actions/quotes";

// Self-canonical. The root layout deliberately no longer sets one, because
// `alternates` is inherited by every child route that doesn't override it.
export const metadata: Metadata = {
  alternates: { canonical: "/" },
  openGraph: { url: "/" },
};
import {
  collectAllRowDataKeys,
  orderedDataColumnKeys,
} from "@/app/protected/workspace/screenings-row-data";

// Sample briefing PDF served from /public — offered as a direct download in
// the hero so visitors can grab a real example without signing up.
const SAMPLE_BRIEFING_PDF = "/sample-news-briefing.pdf";
const SAMPLE_BRIEFING_DATE = "Jun 11, 2026";

// ── Screening preview cell formatting (server-rendered, read-only) ─────────────

function formatScreeningHeader(key: string): string {
  return key
    .replace(/_/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

function renderScreeningCell(v: unknown): React.ReactNode {
  if (v === null || v === undefined || v === "") {
    return <span className="text-muted-foreground/40">—</span>;
  }
  if (typeof v === "boolean") {
    return v ? (
      <Check className="h-3.5 w-3.5 text-emerald-400" />
    ) : (
      <span className="text-muted-foreground/40">—</span>
    );
  }
  if (typeof v === "number") {
    return (
      <span className="tabular-nums">
        {Number.isInteger(v)
          ? v.toLocaleString()
          : v.toLocaleString(undefined, { maximumFractionDigits: 2 })}
      </span>
    );
  }
  const s = String(v);
  return <span>{s.length > 18 ? `${s.slice(0, 17)}…` : s}</span>;
}
import { humanizeCron } from "@/lib/cron-format";

// ── Icon mapping ──────────────────────────────────────────────────────────────

type IconComponent = React.ComponentType<LucideProps & { className?: string }>;

const ICON_MAP: Record<string, IconComponent> = {
  Newspaper,
  Target,
  Workflow,
  BarChart3,
  Compass,
  Filter,
  Shield,
  TrendingUp,
  Zap,
};

function resolveIcon(name: string | null | undefined, fallback: IconComponent): IconComponent {
  return (name && ICON_MAP[name]) ? ICON_MAP[name] : fallback;
}

// ── Hardcoded fallbacks ───────────────────────────────────────────────────────

const DEFAULT_BENEFIT_CARDS: LandingCardItem[] = [
  {
    title: "Spend time on news that actually moves your watchlist",
    description:
      "Cut through endless headlines. See which stories and themes are gaining traction so you know what to read first—without a terminal or a research team.",
    iconName: "Newspaper",
  },
  {
    title: "Link headlines to stocks and sectors you care about",
    description:
      `Turn \u201cwhat\u2019s everyone talking about?\u201d into \u201cwhat might affect the names in my brokerage or IRA?\u201d\u2014before the connection is obvious everywhere else.`,
    iconName: "Target",
  },
  {
    title: "A simpler way to do your own homework",
    description:
      "Whether you check in daily or on weekends, get a steadier rhythm: less noise, clearer next steps, and fewer rabbit holes.",
    iconName: "Workflow",
  },
];

const DEFAULT_HOW_IT_WORKS_STEPS: LandingStep[] = [
  {
    label: "Follow the themes heating up",
    detail:
      "Track narratives as they build—AI infrastructure, rate expectations, energy policy—before they become headlines everywhere.",
  },
  {
    label: "See which stocks and sectors are most exposed",
    detail:
      "Get a clear picture of which companies sit closest to a story so you know where to look, not just what happened.",
  },
  {
    label: "Narrow ideas that match how you invest",
    detail:
      "Filter by the factors you care about—growth, value, sector, risk—and keep your process consistent without manual spreadsheets.",
  },
];

const DEFAULT_PRODUCT_VALUE_ITEMS: LandingCardItem[] = [
  {
    title: "Themes, not just tickers",
    description:
      "Watch how narratives build over time so you're not reacting to every single headline in isolation.",
    iconName: "BarChart3",
  },
  {
    title: "Exposure, in plain terms",
    description:
      "Get a clearer picture of which companies and industries sit closest to a story—helpful context for any self-directed investor.",
    iconName: "Compass",
  },
  {
    title: "Screen the way you think",
    description:
      "Focus on the factors that matter to you—growth, value, risk, sectors—and keep your process consistent without spreadsheets you maintain by hand.",
    iconName: "Filter",
  },
];

const DEFAULT_TRUST_ITEMS: LandingCardItem[] = [
  {
    title: "Who it's for",
    iconName: "Shield",
    description:
      "Retail and self-directed investors who manage their own accounts—taxable brokerage, IRA, or both—and want news tied to opportunities, not noise.",
  },
  {
    title: "How it's different",
    iconName: "TrendingUp",
    description:
      "Most screeners start with static filters. News Impact Screener starts with what's happening in the world and shows what it might push on in the market.",
  },
  {
    title: "Why it helps",
    iconName: "Zap",
    description:
      `Less doom-scrolling, fewer \u201cwhat did I miss?\u201d moments, and a shorter path from a headline to a watchlist you actually understand.`,
  },
];

const DEFAULT_TICKER_THEMES = [
  "AI chip demand surge",
  "Rate cut expectations",
  "Energy supply pressure",
  "China EV competition",
  "Cloud hyperscaler capex",
  "Reshoring manufacturing",
  "Defense spending outlook",
  "Consumer credit stress",
  "Biotech regulatory cycle",
  "Dollar strength impact",
];

/**
 * The landing page's two rarely-changing reads, cached across requests.
 *
 * `noStore()` below keeps the ROUTE dynamic — the screenings preview is meant to
 * be live — but that is no reason to re-fetch a hand-edited CMS document and a
 * nightly reconstruction on every anonymous hit. The two mechanisms are
 * independent: an uncached route may still read cached values.
 *
 * The CMS gets minutes rather than hours so an edit in the Studio shows up in a
 * reasonable time without a deploy; the showcase gets hours because the batch
 * that produces it runs once a night.
 */
async function cachedLandingCms(): Promise<LandingPage | null> {
  "use cache";
  cacheLife("minutes");
  cacheTag("landing-cms");
  try {
    return await sanityFetch<LandingPage>(landingPageQuery);
  } catch {
    return null;
  }
}

async function cachedNarrativeShowcase() {
  "use cache";
  cacheLife("hours");
  cacheTag("narrative-showcase");
  return getNarrativeShowcase();
}

/**
 * Featured content for SEO: direct links to deep article and quote pages.
 *
 * Every page on the site now links to discovery hubs via the footer, but the
 * homepage is the only place where specific articles and tickers get direct
 * equity. This is the signal that tells crawlers which deep pages matter most.
 */
type FeaturedArticle = {
  slug: string;
  title: string;
  source: string | null;
  publishedAt: string | null;
};

async function loadFeaturedContent(): Promise<{
  articles: FeaturedArticle[];
  tickers: CoveredTicker[];
}> {
  "use cache";
  cacheLife("minutes");
  cacheTag("featured-content");

  const [articlesResult, tickersResult] = await Promise.all([
    // Recent articles from the sitemap's gated set (names a real, covered
    // ticker; no litigation wire) — the same pages we ask Google to index.
    // Raw newest news_articles would hand homepage equity to wire filler.
    (async () => {
      try {
        const { createServiceClient } = await import("@/lib/supabase/service");
        const supabase = createServiceClient();
        const { data: picks, error: pickErr } = await supabase
          .schema("swingtrader")
          .from("sitemap_article_urls")
          .select("slug")
          .order("published_at", { ascending: false })
          .limit(6);
        if (pickErr || !picks?.length) return [];
        const slugs = picks.map((r) => r.slug as string);
        const { data, error } = await supabase
          .schema("swingtrader")
          .from("news_articles")
          .select("slug, title, source, published_at")
          .in("slug", slugs)
          .not("has_analysis", "is", false);
        if (error || !data) return [];
        const bySlug = new Map(data.map((r) => [r.slug as string, r]));
        return slugs.flatMap((slug) => {
          const r = bySlug.get(slug);
          if (!r?.title) return [];
          return [{
            slug,
            title: r.title as string,
            source: r.source as string | null,
            publishedAt: r.published_at as string | null,
          }];
        });
      } catch {
        return [];
      }
    })(),
    // Top covered tickers by recent news volume
    (async () => {
      try {
        const page = await listCoveredTickers({ days: 14, limit: 8 });
        return page.items;
      } catch {
        return [];
      }
    })(),
  ]);

  return { articles: articlesResult, tickers: tickersResult };
}

/**
 * Market screenings preview for the landing page.
 *
 * Extracted so it can be started alongside the CMS and narrative reads rather
 * than after them. The two calls INSIDE it stay sequential because the second
 * genuinely needs the first's id; the win is that this whole unit now overlaps
 * with the other two reads instead of queueing behind them.
 *
 * `momentumExportHref` / `momentumPreview` are only set when the screening
 * exists AND has published rows, so the download never lands on the export
 * route's "no results" 404. Any failure degrades to an empty preview — every
 * surface below is conditional on it.
 */
async function loadScreeningsPreview(): Promise<{
  marketScreeningsPreview: Awaited<ReturnType<typeof listMarketScreenings>>;
  momentumExportHref: string | null;
  momentumPreview: {
    slug: string;
    name: string;
    runAt: string | null;
    rows: { symbol: string | null; rowData: Record<string, unknown> }[];
  } | null;
}> {
  // Cached for minutes, not because staleness is desirable but because this is
  // the landing page's whole server cost: two Supabase reads that ran on every
  // anonymous hit, ~600ms of the ~650ms total. A screening preview that is a few
  // minutes behind is indistinguishable to a first-time visitor; the live view
  // is one click away on /marketscreenings, which is not cached.
  "use cache";
  cacheLife("minutes");
  cacheTag("landing-screenings");
  try {
    const all = await listMarketScreenings();
    const momentum = all.find(
      (s) => /momentum/i.test(s.slug) || /momentum/i.test(s.name),
    );
    if (momentum) {
      const { rows, runAt } = await getLatestMarketScreeningResultRows(momentum.id);
      if (rows.length > 0) {
        return {
          marketScreeningsPreview: all.slice(0, 3),
          momentumExportHref: `/marketscreenings/${momentum.slug}/export`,
          momentumPreview: {
            slug: momentum.slug,
            name: momentum.name,
            runAt,
            rows: rows.map((r) => ({ symbol: r.symbol, rowData: r.rowData })),
          },
        };
      }
    }
    return {
      marketScreeningsPreview: all.slice(0, 3),
      momentumExportHref: null,
      momentumPreview: null,
    };
  } catch {
    return { marketScreeningsPreview: [], momentumExportHref: null, momentumPreview: null };
  }
}

// ── Page ──────────────────────────────────────────────────────────────────────

export default async function Home() {
  noStore(); // live arena standings and screening rows — never serve stale

  const supabase = await createClient();
  const { data: claims } = await supabase.auth.getClaims();
  if (claims?.claims?.sub) {
    redirect("/protected");
  }

  // The three independent reads below — the CMS document, the narrative
  // showcase, and the screenings preview — used to run one after another, and
  // that serialisation was most of this page's server time: nothing renders
  // until the last one lands, and `noStore()` means it happens on every single
  // request. None of them needs another's result, so they go together.
  const [cms, narrative, screenings, featured] = await Promise.all([
    isSanityConfigured ? cachedLandingCms() : Promise.resolve<LandingPage | null>(null),
    cachedNarrativeShowcase(),
    loadScreeningsPreview(),
    loadFeaturedContent(),
  ]);
  const { marketScreeningsPreview, momentumExportHref, momentumPreview } = screenings;
  const { articles: featuredArticles, tickers: featuredTickers } = featured;

  const heroBadgeText = cms?.heroBadgeText ?? "Narrative trading · for self-directed investors";
  const heroHeadlinePart1 = cms?.heroHeadlinePart1 ?? "Every price is a story.";
  const heroHeadlineHighlight = cms?.heroHeadlineHighlight ?? "Read it before you trade.";

  const benefitsSectionLabel = cms?.benefitsSectionLabel ?? "Why it works";
  const benefitsHeading = cms?.benefitsHeading ?? "Built for how retail investors actually research";
  const benefitsSubheading =
    cms?.benefitsSubheading ??
    "You don't need a desk full of monitors. Follow themes, see exposure, and narrow ideas in one place.";
  const benefitCards = cms?.benefitCards?.length ? cms.benefitCards : DEFAULT_BENEFIT_CARDS;

  const howItWorksSectionLabel = cms?.howItWorksSectionLabel ?? "How it works";
  const howItWorksHeading = cms?.howItWorksHeading ?? "Three steps, no terminal";
  const howItWorksSteps = cms?.howItWorksSteps?.length ? cms.howItWorksSteps : DEFAULT_HOW_IT_WORKS_STEPS;

  const productValuesSectionLabel = cms?.productValuesSectionLabel ?? "What you get";
  const productValuesHeading = cms?.productValuesHeading ?? "Signal, not noise";
  const productValueItems = cms?.productValueItems?.length ? cms.productValueItems : DEFAULT_PRODUCT_VALUE_ITEMS;

  const trustSectionLabel = cms?.trustSectionLabel ?? "Straight answers";
  const trustHeading = cms?.trustHeading ?? "Common questions";
  const trustItems = cms?.trustItems?.length ? cms.trustItems : DEFAULT_TRUST_ITEMS;

  const ctaSectionLabel = cms?.ctaSectionLabel ?? "Early access";
  const ctaHeading = cms?.ctaHeading ?? "Smarter homework for your portfolio.";
  const ctaDescription =
    cms?.ctaDescription ??
    "Join the list for product updates and early access. Built for people who invest their own money and want context, not chaos.";
  const ctaFootnote = cms?.ctaFootnote ?? "No credit card. No terminal subscription.";


  const offerSectionLabel = cms?.offerSectionLabel ?? null;
  const offerHeading = cms?.offerHeading ?? null;
  const offerSubheading = cms?.offerSubheading ?? null;
  const offerBadge = cms?.offerBadge ?? null;
  const offerOriginalPrice = cms?.offerOriginalPrice ?? null;
  const offerDiscountedPrice = cms?.offerDiscountedPrice ?? null;
  const offerSavingsText = cms?.offerSavingsText ?? null;
  const offerDescription = cms?.offerDescription ?? null;
  const offerFeatures = cms?.offerFeatures ?? null;
  const offerCtaLabel = cms?.offerCtaLabel ?? "Claim Early Access";
  const offerUrgencyText = cms?.offerUrgencyText ?? null;
  const offerExpiryText = cms?.offerExpiryText ?? null;
  const showOffer = !!(offerHeading || offerDiscountedPrice);

  const tickerThemes = cms?.tickerThemes?.length ? cms.tickerThemes : DEFAULT_TICKER_THEMES;
  const doubledTicker = [...tickerThemes, ...tickerThemes];


  // Derived preview shape for the momentum results "document": top picks + the
  // first few priority-ordered data columns.
  const momentumPreviewRows = momentumPreview?.rows.slice(0, 8) ?? [];
  const momentumPreviewCols = momentumPreview
    ? orderedDataColumnKeys(collectAllRowDataKeys(momentumPreview.rows)).slice(0, 3)
    : [];
  const momentumDate = momentumPreview?.runAt
    ? momentumPreview.runAt.slice(0, 10)
    : null;

  return (
    <main className="min-h-screen bg-background text-foreground">
      {/* ── CORRECTION STRESS TEST ───────────────────────────────────
          Leads the page while a drawdown is on. Its own boundary: the board is
          cached for hours, but a cold read must not hold up the hero. Renders
          nothing when no complete run exists. */}
      <Suspense fallback={null}>
        <CorrectionStressTestSection />
      </Suspense>

      {/* ── HERO ─────────────────────────────────────────────────── */}
      <section className="relative overflow-hidden pb-0 pt-10 md:pt-16">
        {/* Ambient amber glow — single accent, soft, behind the choice panel. */}
        <div
          aria-hidden
          className="pointer-events-none absolute -top-32 right-[-10%] h-[34rem] w-[34rem] rounded-full bg-amber-500/10 blur-[120px]"
        />
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-amber-500/30 to-transparent"
        />

        <div className="relative mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <div className="grid items-center gap-x-12 gap-y-12 py-8 lg:grid-cols-12 lg:py-16">
            {/* ── Pitch (editorial, left) ───────────────────────────── */}
            <div className="lg:col-span-5">
              <div className="inline-flex items-center gap-2 rounded-full border border-amber-500/25 bg-amber-500/10 px-3 py-1.5 text-xs font-semibold text-amber-400">
                <span className="relative flex h-1.5 w-1.5">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-amber-400 opacity-75" />
                  <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-amber-400" />
                </span>
                {heroBadgeText}
              </div>

              <h1 className="mt-6 text-balance text-4xl font-bold leading-[0.95] tracking-tighter sm:text-5xl lg:text-6xl">
                {heroHeadlinePart1}{" "}
                <span className="text-amber-500">{heroHeadlineHighlight}</span>
              </h1>
              <p className="mt-5 max-w-md text-base leading-7 text-muted-foreground">
                See what a share price already pays for — and what it refuses to
                pay for — before you take the other side. Free, no account. Plus
                two tools that bring the signals to you.
              </p>

              <div className="mt-7 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
                <span className="inline-flex items-center gap-2 font-semibold text-emerald-400">
                  <Check className="h-3.5 w-3.5" />
                  Free — no card required
                </span>
                <span className="inline-flex items-center gap-2 font-semibold text-foreground/80">
                  <Bell className="h-3.5 w-3.5" />
                  Telegram &amp; email delivery
                </span>
                <Link
                  href="#how-it-works"
                  className="font-medium text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline"
                >
                  See how it works →
                </Link>
              </div>
            </div>

            {/* ── Choice panel (the decision, right) ────────────────── */}
            <div className="lg:col-span-7">
              <div className="rounded-3xl border border-border bg-card/40 p-5 shadow-[0_24px_80px_-32px_rgba(0,0,0,0.6)] backdrop-blur-sm sm:p-6">
                <p className="px-1 text-[11px] font-semibold uppercase tracking-[0.2em] text-muted-foreground">
                  Start free in seconds —{" "}
                  <span className="text-amber-500">pick one, or all three</span>
                </p>

                <div className="mt-4 grid gap-3">
                  {/* Path A — Narrative trading. First because it is the one
                      that needs no subscription at all: it is readable on the
                      next click, which makes it the cheapest yes on the page. */}
                  <div className="group relative rounded-2xl border border-amber-500/30 bg-amber-500/[0.04] p-5 transition duration-300 hover:-translate-y-0.5 hover:border-amber-400/60 hover:bg-amber-500/[0.09] hover:shadow-[0_16px_50px_-20px_rgba(245,158,11,0.35)]">
                    <div className="flex items-start gap-4">
                      <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-amber-400/40 bg-amber-500/10 transition-colors duration-300 group-hover:border-amber-400/60">
                        <ScanSearch className="h-5 w-5 text-amber-400" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <h2 className="text-[15px] font-semibold tracking-tight transition-colors group-hover:text-amber-400">
                            Narrative trading
                          </h2>
                          <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider text-amber-400">
                            No account
                          </span>
                        </div>
                        <p className="mt-1.5 text-sm leading-6 text-muted-foreground">
                          Open any ticker and read the story its price already
                          tells: what the market is paying for, what it declines
                          to pay for, and the one question that settles it.
                        </p>
                        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
                          {/* Stretched primary action — covers the whole card. */}
                          <Link
                            href="/quote"
                            className="inline-flex items-center gap-1.5 text-sm font-semibold text-amber-400 after:absolute after:inset-0 after:content-['']"
                          >
                            Read a price narrative
                            <ArrowRight className="h-4 w-4 transition-transform duration-300 group-hover:translate-x-1" />
                          </Link>
                          {narrative.featured && (
                            <Link
                              href={`/quote/${narrative.featured.ticker}`}
                              className="relative z-10 inline-flex items-center gap-1.5 rounded-lg border border-border bg-background/60 px-2.5 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:border-amber-400/60 hover:bg-amber-500/10 hover:text-amber-400"
                            >
                              <ScanSearch className="h-3.5 w-3.5" />
                              Start with {narrative.featured.ticker}
                            </Link>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* OR — make the either/or unmistakable */}
                  <div className="relative flex items-center justify-center py-0.5">
                    <span aria-hidden className="absolute inset-x-2 h-px bg-border" />
                    <span className="relative rounded-full border border-border bg-card px-3 py-1 text-[10px] font-bold uppercase tracking-[0.25em] text-muted-foreground">
                      or
                    </span>
                  </div>

                  {/* Path B — Market screenings */}
                  <div className="group relative rounded-2xl border border-border bg-background/50 p-5 transition duration-300 hover:-translate-y-0.5 hover:border-amber-400/60 hover:bg-amber-500/[0.06] hover:shadow-[0_16px_50px_-20px_rgba(245,158,11,0.35)]">
                    <div className="flex items-start gap-4">
                      <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-border bg-background/80 transition-colors duration-300 group-hover:border-amber-400/50 group-hover:bg-amber-500/10">
                        <Filter className="h-5 w-5 text-amber-400" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <h2 className="text-[15px] font-semibold tracking-tight transition-colors group-hover:text-amber-400">
                            Free market screenings
                          </h2>
                          <span className="rounded-full border border-border px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                            Curated screeners
                          </span>
                        </div>
                        <p className="mt-1.5 text-sm leading-6 text-muted-foreground">
                          Platform-run Stage 2 setups, breakouts and
                          fundamentals. Subscribe once; results hit your inbox.
                        </p>
                        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
                          {/* Stretched primary action — covers the whole card. */}
                          <Link
                            href="/marketscreenings"
                            className="inline-flex items-center gap-1.5 text-sm font-semibold text-amber-400 after:absolute after:inset-0 after:content-['']"
                          >
                            Set up screenings
                            <ArrowRight className="h-4 w-4 transition-transform duration-300 group-hover:translate-x-1" />
                          </Link>
                          {momentumExportHref && (
                            <a
                              href={momentumExportHref}
                              download
                              className="relative z-10 inline-flex items-center gap-1.5 rounded-lg border border-border bg-background/60 px-2.5 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:border-amber-400/60 hover:bg-amber-500/10 hover:text-amber-400"
                            >
                              <Download className="h-3.5 w-3.5" />
                              Download latest momentum picks (CSV)
                            </a>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* OR — make the either/or unmistakable */}
                  <div className="relative flex items-center justify-center py-0.5">
                    <span aria-hidden className="absolute inset-x-2 h-px bg-border" />
                    <span className="relative rounded-full border border-border bg-card px-3 py-1 text-[10px] font-bold uppercase tracking-[0.25em] text-muted-foreground">
                      or
                    </span>
                  </div>

                  {/* Path C — News briefings */}
                  <div className="group relative rounded-2xl border border-border bg-background/50 p-5 transition duration-300 hover:-translate-y-0.5 hover:border-amber-400/60 hover:bg-amber-500/[0.06] hover:shadow-[0_16px_50px_-20px_rgba(245,158,11,0.35)]">
                    <div className="flex items-start gap-4">
                      <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-border bg-background/80 transition-colors duration-300 group-hover:border-amber-400/50 group-hover:bg-amber-500/10">
                        <Newspaper className="h-5 w-5 text-amber-400" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <h2 className="text-[15px] font-semibold tracking-tight transition-colors group-hover:text-amber-400">
                            Your own personal briefing
                          </h2>
                          <span className="rounded-full border border-border px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                            Daily PDF · pre-open
                          </span>
                        </div>
                        <p className="mt-1.5 text-sm leading-6 text-muted-foreground">
                          You choose the exact tickers and tags — we send a daily
                          PDF of just their news, summaries and market impact, an
                          hour before the open. Built around your watchlist, no one
                          else&rsquo;s.
                        </p>
                        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
                          {/* Stretched primary action — covers the whole card. */}
                          <Link
                            href="/briefings"
                            className="inline-flex items-center gap-1.5 text-sm font-semibold text-amber-400 after:absolute after:inset-0 after:content-['']"
                          >
                            Build my briefing
                            <ArrowRight className="h-4 w-4 transition-transform duration-300 group-hover:translate-x-1" />
                          </Link>
                          <a
                            href={SAMPLE_BRIEFING_PDF}
                            download
                            className="relative z-10 inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
                          >
                            <Download className="h-3.5 w-3.5" />
                            Download a sample (PDF)
                          </a>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* News ticker — full-width band, visible above the fold */}
          <div className="overflow-hidden border-t border-border py-3">
            <div className="flex animate-news-roll gap-0 whitespace-nowrap">
              {doubledTicker.map((item, i) => (
                <span
                  key={`${item}-${i}`}
                  className="inline-flex items-center gap-3 px-6 text-xs font-medium text-muted-foreground"
                >
                  <span className="h-1 w-1 rounded-full bg-amber-500/60" />
                  {item}
                </span>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* ── DOCUMENT PREVIEWS ────────────────────────────────────── */}
      <section className="border-t border-border py-14 md:py-20">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <p className="font-mono text-xs uppercase tracking-[0.2em] text-amber-500">
            See it first
          </p>
          <h2 className="mt-3 text-balance text-2xl font-bold tracking-tight sm:text-3xl">
            Real output, before you sign up
          </h2>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted-foreground">
            {narrative.featured
              ? "A genuine sample of each free tool — the morning briefing PDF, the latest momentum screening, and a live price narrative. No account needed."
              : "A genuine sample of each free tool — the morning briefing PDF and the latest momentum screening. Download either, no account needed."}
          </p>

          {/* Horizontally stacked document previews. Three-up once the narrative
              card has a reconstruction to show, two-up when it does not. */}
          <div
            className={`mt-10 grid gap-6 md:grid-cols-2 ${
              narrative.featured ? "lg:grid-cols-3" : ""
            }`}
          >
            {/* Briefing PDF — live prerender */}
            <div className="group relative flex flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-[0_24px_80px_-32px_rgba(0,0,0,0.6)]">
              <div className="flex items-center gap-2 border-b border-border bg-background/60 px-4 py-2.5">
                <span className="h-2.5 w-2.5 rounded-full bg-border" />
                <span className="h-2.5 w-2.5 rounded-full bg-border" />
                <span className="h-2.5 w-2.5 rounded-full bg-border" />
                <span className="ml-2 truncate font-mono text-xs text-muted-foreground">
                  news-briefing-{SAMPLE_BRIEFING_DATE}.pdf
                </span>
                <span className="ml-auto shrink-0 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-amber-400">
                  Daily PDF
                </span>
              </div>

              <div className="relative h-[360px] overflow-hidden">
                <a
                  href={SAMPLE_BRIEFING_PDF}
                  download
                  aria-label="Download the sample briefing PDF"
                  className="absolute inset-0 z-10"
                />
                {/* Desktop: real first-page render */}
                <iframe
                  title="Sample briefing preview"
                  src={`${SAMPLE_BRIEFING_PDF}#view=FitH&toolbar=0&navpanes=0`}
                  loading="lazy"
                  className="pointer-events-none hidden h-full w-full sm:block"
                />
                {/* Mobile: PDFs render poorly in iframes — show a doc card */}
                <div className="flex h-full items-center justify-center sm:hidden">
                  <div className="flex flex-col items-center gap-2 text-center">
                    <FileText className="h-8 w-8 text-amber-400" />
                    <p className="text-sm font-semibold">Sample briefing</p>
                    <p className="text-xs text-muted-foreground">Tap to view the PDF</p>
                  </div>
                </div>
                <div className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-card to-transparent" />
                <span className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full border border-amber-500/30 bg-background/90 px-4 py-1.5 text-xs font-semibold text-amber-400 opacity-0 shadow-lg transition-opacity duration-300 group-hover:opacity-100">
                  Open full briefing →
                </span>
              </div>

              <div className="flex items-center justify-between gap-3 border-t border-border px-4 py-3">
                <Link
                  href="/briefings"
                  className="relative z-20 inline-flex items-center gap-1.5 text-sm font-semibold text-amber-400 transition-colors hover:text-amber-300"
                >
                  Build my briefing
                  <ArrowRight className="h-4 w-4" />
                </Link>
                <a
                  href={SAMPLE_BRIEFING_PDF}
                  download
                  className="relative z-20 inline-flex items-center gap-1.5 rounded-lg border border-border bg-background/60 px-2.5 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:border-amber-400/60 hover:bg-amber-500/10 hover:text-amber-400"
                >
                  <Download className="h-3.5 w-3.5" />
                  PDF
                </a>
              </div>
            </div>

            {/* Momentum screening — live prerender of the latest results */}
            <div className="group relative flex flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-[0_24px_80px_-32px_rgba(0,0,0,0.6)]">
              <div className="flex items-center gap-2 border-b border-border bg-background/60 px-4 py-2.5">
                <span className="h-2.5 w-2.5 rounded-full bg-border" />
                <span className="h-2.5 w-2.5 rounded-full bg-border" />
                <span className="h-2.5 w-2.5 rounded-full bg-border" />
                <span className="ml-2 truncate font-mono text-xs text-muted-foreground">
                  {momentumPreview
                    ? `${momentumPreview.slug}${momentumDate ? `-${momentumDate}` : ""}.csv`
                    : "momentum-screening.csv"}
                </span>
                <span className="ml-auto shrink-0 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-amber-400">
                  Live screen
                </span>
              </div>

              <div className="relative h-[360px] overflow-hidden">
                <a
                  href={
                    momentumPreview
                      ? `/marketscreenings/${momentumPreview.slug}`
                      : "/marketscreenings"
                  }
                  aria-label="Open the momentum screening"
                  className="absolute inset-0 z-10"
                />
                {momentumPreview ? (
                  <div className="pointer-events-none overflow-hidden">
                    <table className="w-full border-collapse text-left text-xs">
                      <thead>
                        <tr className="border-b border-border bg-background/40 text-[10px] uppercase tracking-wider text-muted-foreground">
                          <th className="px-3 py-2 font-medium">Symbol</th>
                          {momentumPreviewCols.map((k) => (
                            <th key={k} className="px-3 py-2 font-medium">
                              {formatScreeningHeader(k)}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {momentumPreviewRows.map((row, i) => (
                          <tr
                            key={`${row.symbol ?? "row"}-${i}`}
                            className="border-b border-border/50"
                          >
                            <td className="px-3 py-2 font-semibold text-foreground">
                              {row.symbol ?? "—"}
                            </td>
                            {momentumPreviewCols.map((k) => (
                              <td key={k} className="px-3 py-2 text-muted-foreground">
                                {renderScreeningCell(row.rowData[k])}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="flex h-full items-center justify-center">
                    <div className="flex flex-col items-center gap-2 text-center">
                      <BarChart3 className="h-8 w-8 text-amber-400" />
                      <p className="text-sm font-semibold">Latest picks publishing soon</p>
                      <p className="text-xs text-muted-foreground">
                        Browse the screening gallery
                      </p>
                    </div>
                  </div>
                )}
                <div className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-card to-transparent" />
                <span className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full border border-amber-500/30 bg-background/90 px-4 py-1.5 text-xs font-semibold text-amber-400 opacity-0 shadow-lg transition-opacity duration-300 group-hover:opacity-100">
                  Open screening →
                </span>
              </div>

              <div className="flex items-center justify-between gap-3 border-t border-border px-4 py-3">
                <Link
                  href="/marketscreenings"
                  className="relative z-20 inline-flex items-center gap-1.5 text-sm font-semibold text-amber-400 transition-colors hover:text-amber-300"
                >
                  Set up screenings
                  <ArrowRight className="h-4 w-4" />
                </Link>
                {momentumExportHref && (
                  <a
                    href={momentumExportHref}
                    download
                    className="relative z-20 inline-flex items-center gap-1.5 rounded-lg border border-border bg-background/60 px-2.5 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:border-amber-400/60 hover:bg-amber-500/10 hover:text-amber-400"
                  >
                    <Download className="h-3.5 w-3.5" />
                    CSV
                  </a>
                )}
              </div>
            </div>

            {/* Narrative reconstruction — the shape only. What it SAYS is the
                worked example in the narrative-trading section below; putting
                the same prose in both would read as the page repeating itself. */}
            {narrative.featured && (
              <NarrativeTradingPreviewCard
                featured={narrative.featured}
                totalCovered={narrative.totalCovered}
              />
            )}
          </div>
        </div>
      </section>

      {/* ── NARRATIVE TRADING ────────────────────────────────────── */}
      <NarrativeTradingSection showcase={narrative} />

      {/* ── INSTAGRAM ────────────────────────────────────────────── */}
      <InstagramSection />

      {/* ── DISCOVER (SEO: direct links to deep content) ──────────── */}
      {(featuredArticles.length > 0 || featuredTickers.length > 0) && (
        <section className="border-t border-border py-14 md:py-20">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <p className="font-mono text-xs uppercase tracking-[0.2em] text-amber-500">
              Discover
            </p>
            <h2 className="mt-3 text-balance text-2xl font-bold tracking-tight sm:text-3xl">
              Trending coverage
            </h2>
            <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted-foreground">
              The latest headlines and most-covered tickers in the past two weeks.
            </p>

            <div className="mt-10 grid gap-10 lg:grid-cols-2">
              {/* Recent articles */}
              {featuredArticles.length > 0 && (
                <div>
                  <h3 className="mb-4 flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-muted-foreground">
                    <Newspaper className="h-4 w-4 text-amber-400" />
                    Recent Articles
                  </h3>
                  <ul className="space-y-3">
                    {featuredArticles.map((article) => (
                      <li key={article.slug}>
                        <Link
                          href={`/articles/${article.slug}`}
                          className="group block rounded-lg border border-border/60 bg-card/40 px-4 py-3 transition-colors hover:border-amber-400/60 hover:bg-amber-500/5"
                        >
                          <p className="line-clamp-2 text-sm font-medium leading-snug group-hover:text-amber-400">
                            {article.title}
                          </p>
                          <p className="mt-1 text-xs text-muted-foreground">
                            {article.source ?? "News"}
                            {article.publishedAt && (
                              <> · {new Date(article.publishedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}</>
                            )}
                          </p>
                        </Link>
                      </li>
                    ))}
                  </ul>
                  <Link
                    href="/articles"
                    className="mt-4 inline-flex items-center gap-1.5 text-sm font-medium text-amber-400 hover:underline"
                  >
                    View all articles
                    <ArrowRight className="h-4 w-4" />
                  </Link>
                </div>
              )}

              {/* Top tickers */}
              {featuredTickers.length > 0 && (
                <div>
                  <h3 className="mb-4 flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-muted-foreground">
                    <TrendingUp className="h-4 w-4 text-amber-400" />
                    Top Covered Tickers
                  </h3>
                  <ul className="grid grid-cols-2 gap-3">
                    {featuredTickers.map((ticker) => (
                      <li key={ticker.ticker}>
                        <Link
                          href={`/quote/${ticker.ticker}`}
                          className="group flex min-w-0 items-center gap-3 rounded-lg border border-border/60 bg-card/40 px-4 py-3 transition-colors hover:border-amber-400/60 hover:bg-amber-500/5"
                        >
                          <span className="text-base font-bold tracking-tight group-hover:text-amber-400">
                            {ticker.ticker}
                          </span>
                          {ticker.companyName && (
                            <span className="ml-auto truncate text-xs text-muted-foreground">
                              {ticker.companyName}
                            </span>
                          )}
                        </Link>
                      </li>
                    ))}
                  </ul>
                  <Link
                    href="/quote"
                    className="mt-4 inline-flex items-center gap-1.5 text-sm font-medium text-amber-400 hover:underline"
                  >
                    Browse all tickers
                    <ArrowRight className="h-4 w-4" />
                  </Link>
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* ── HOW IT WORKS ─────────────────────────────────────────── */}
      <section id="how-it-works" className="border-t border-border py-16 md:py-24">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <p className="text-xs font-semibold uppercase tracking-widest text-amber-500">
            {howItWorksSectionLabel}
          </p>
          <h2 className="mt-3 text-2xl font-bold tracking-tight sm:text-3xl">{howItWorksHeading}</h2>

          <ol className="mt-12">
            {howItWorksSteps.map((step, index) => (
              <li
                key={step.label}
                className="group grid grid-cols-[3rem_1fr] items-baseline gap-x-5 gap-y-1 border-t border-border py-8 transition-colors last:border-b hover:bg-amber-500/[0.03] md:grid-cols-[6rem_minmax(0,16rem)_1fr] md:gap-x-10"
              >
                <span
                  aria-hidden
                  className="font-mono text-3xl font-semibold tabular-nums text-amber-500/35 transition-colors group-hover:text-amber-500/70 md:text-5xl"
                >
                  {String(index + 1).padStart(2, "0")}
                </span>
                <h3 className="col-start-2 self-baseline text-lg font-semibold tracking-tight md:text-xl">
                  {step.label}
                </h3>
                <p className="col-span-2 col-start-1 mt-1 max-w-prose text-sm leading-6 text-muted-foreground md:col-span-1 md:col-start-3 md:mt-0">
                  {step.detail}
                </p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* ── BENTO FEATURES ───────────────────────────────────────── */}
      <section className="py-16 md:py-24">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <p className="text-xs font-semibold uppercase tracking-widest text-amber-500">
            {benefitsSectionLabel}
          </p>
          <h2 className="mt-3 text-2xl font-bold tracking-tight sm:text-3xl">
            {benefitsHeading}
          </h2>
          <p className="mt-3 max-w-2xl text-sm leading-6 text-muted-foreground">
            {benefitsSubheading}
          </p>

          {/* Bento grid */}
          <div className="mt-10 grid gap-4 md:grid-cols-3">
            {benefitCards[0] && (() => {
              const Icon = resolveIcon(benefitCards[0].iconName, Newspaper);
              return (
                <article className="cursor-default p-2 md:col-span-2">
                  <div className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-border bg-background/80">
                    <Icon className="h-5 w-5 text-amber-400" />
                  </div>
                  <h3 className="mt-4 text-lg font-semibold tracking-tight">{benefitCards[0].title}</h3>
                  <p className="mt-2 text-sm leading-6 text-muted-foreground">
                    {benefitCards[0].description}
                  </p>
                </article>
              );
            })()}

            {benefitCards[1] && (() => {
              const Icon = resolveIcon(benefitCards[1].iconName, Target);
              return (
                <article className="cursor-default p-2">
                  <div className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-border bg-background/80">
                    <Icon className="h-5 w-5 text-amber-400" />
                  </div>
                  <h3 className="mt-4 text-base font-semibold tracking-tight">
                    {benefitCards[1].title}
                  </h3>
                  <p className="mt-2 text-sm leading-6 text-muted-foreground">
                    {benefitCards[1].description}
                  </p>
                </article>
              );
            })()}

            {benefitCards[2] && (() => {
              const Icon = resolveIcon(benefitCards[2].iconName, Workflow);
              return (
                <article className="cursor-default p-2 md:col-span-3 md:flex md:items-center md:gap-8">
                  <div className="shrink-0">
                    <div className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-border bg-background/80">
                      <Icon className="h-5 w-5 text-amber-400" />
                    </div>
                  </div>
                  <div className="mt-4 md:mt-0">
                    <h3 className="text-base font-semibold tracking-tight">{benefitCards[2].title}</h3>
                    <p className="mt-1 text-sm leading-6 text-muted-foreground">
                      {benefitCards[2].description}
                    </p>
                  </div>
                </article>
              );
            })()}
          </div>
        </div>
      </section>

      {/* ── PRODUCT VALUES ───────────────────────────────────────── */}
      <section className="py-16 md:py-24">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <p className="text-xs font-semibold uppercase tracking-widest text-amber-500">
            {productValuesSectionLabel}
          </p>
          <h2 className="mt-3 text-2xl font-bold tracking-tight sm:text-3xl">
            {productValuesHeading}
          </h2>
          <div className="mt-10 grid gap-4 sm:grid-cols-2 md:grid-cols-3">
            {productValueItems.map((item) => {
              const Icon = resolveIcon(item.iconName, BarChart3);
              return (
                <article key={item.title} className="cursor-default p-2">
                  <div className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-border bg-background/80">
                    <Icon className="h-5 w-5 text-amber-400" />
                  </div>
                  <h3 className="mt-4 text-base font-semibold">{item.title}</h3>
                  <p className="mt-2 text-sm leading-6 text-muted-foreground">{item.description}</p>
                </article>
              );
            })}
          </div>
        </div>
      </section>

      {/* ── MARKET SCREENINGS ────────────────────────────────────── */}
      <section id="market-screenings" className="border-t border-border py-16 md:py-24">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <p className="text-xs font-semibold uppercase tracking-widest text-amber-500">
            Free market screenings
          </p>
          <h2 className="mt-3 text-2xl font-bold tracking-tight sm:text-3xl">
            Curated screenings, free to subscribe
          </h2>
          <p className="mt-3 max-w-xl text-sm leading-6 text-muted-foreground">
            Platform-managed screenings — Stage 2 setups, technicals, fundamentals — run on a schedule. Subscribe once and the results land in your inbox and Telegram, no setup required.
          </p>

          {marketScreeningsPreview.length > 0 ? (
            <div className="mt-10 grid gap-4 sm:grid-cols-2 md:grid-cols-3">
              {marketScreeningsPreview.map((s) => (
                <Link
                  key={s.id}
                  href={`/marketscreenings/${s.slug}`}
                  className="group flex flex-col rounded-2xl border border-border bg-background/60 p-5 transition-colors hover:border-amber-400/60 hover:bg-amber-500/5"
                >
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    {s.category && (
                      <span className="rounded-full border border-border px-2 py-0.5">
                        {s.category}
                      </span>
                    )}
                    <span className="truncate">
                      {humanizeCron(s.schedule, s.timezone)}
                    </span>
                  </div>
                  <h3 className="mt-3 text-base font-semibold leading-snug group-hover:text-amber-400">
                    {s.name}
                  </h3>
                  {s.description && (
                    <p className="mt-2 line-clamp-3 text-sm leading-6 text-muted-foreground">
                      {s.description}
                    </p>
                  )}
                  <span className="mt-4 text-xs font-medium text-amber-400">
                    View screening →
                  </span>
                </Link>
              ))}
            </div>
          ) : (
            <p className="mt-8 text-sm text-muted-foreground">
              New screenings publishing soon.
            </p>
          )}

          <div className="mt-10">
            <Link
              href="/marketscreenings"
              className="inline-flex items-center gap-1.5 text-sm font-medium text-amber-400 hover:underline"
            >
              Browse all market screenings →
            </Link>
          </div>
        </div>
      </section>

      {/* ── THE ARENA ────────────────────────────────────────────── */}
      {/* Renders only while a championship is actually running. */}
      <Suspense fallback={null}>
        <ArenaLeaderboardSection />
      </Suspense>

      {/* ── OFFER ────────────────────────────────────────────────── */}
      {showOffer && (
        <section className="border-t border-border py-16 md:py-24">
          <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8">
            <div className="relative overflow-hidden rounded-2xl border border-amber-500/25 bg-amber-500/5 p-8 md:p-10">
              {/* Glow */}
              <div aria-hidden className="pointer-events-none absolute -right-16 -top-16 h-64 w-64 rounded-full bg-amber-500/10 blur-3xl" />

              <div className="relative">
                <div className="flex flex-wrap items-center gap-3">
                  {offerSectionLabel && (
                    <p className="text-xs font-semibold uppercase tracking-widest text-amber-500">
                      {offerSectionLabel}
                    </p>
                  )}
                  {offerBadge && (
                    <span className="inline-flex items-center rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-0.5 text-xs font-semibold text-amber-400">
                      {offerBadge}
                    </span>
                  )}
                </div>

                {offerHeading && (
                  <h2 className="mt-3 text-2xl font-bold tracking-tight sm:text-3xl">
                    {offerHeading}
                  </h2>
                )}
                {offerSubheading && (
                  <p className="mt-2 text-sm leading-6 text-muted-foreground">{offerSubheading}</p>
                )}

                <div className="mt-6 flex flex-wrap items-end gap-3">
                  {offerDiscountedPrice && (
                    <span className="text-5xl font-bold tracking-tight text-amber-400">
                      {offerDiscountedPrice}
                    </span>
                  )}
                  {offerOriginalPrice && (
                    <span className="mb-1 text-xl text-muted-foreground line-through">{offerOriginalPrice}</span>
                  )}
                  {offerSavingsText && (
                    <span className="mb-1 inline-flex items-center rounded-full bg-green-500/15 px-2.5 py-0.5 text-sm font-semibold text-green-400">
                      {offerSavingsText}
                    </span>
                  )}
                </div>

                {offerDescription && (
                  <p className="mt-4 text-sm leading-6 text-muted-foreground">{offerDescription}</p>
                )}

                {offerFeatures && offerFeatures.length > 0 && (
                  <ul className="mt-6 grid gap-2 sm:grid-cols-2">
                    {offerFeatures.map((f) => (
                      <li key={f} className="flex items-center gap-2.5 text-sm">
                        <Check className="h-4 w-4 shrink-0 text-amber-400" />
                        <span>{f}</span>
                      </li>
                    ))}
                  </ul>
                )}

                <div className="mt-8 flex flex-wrap items-center gap-4">
                  <Link
                    href="#final-cta"
                    className="inline-flex items-center gap-2 rounded-xl bg-amber-500 px-6 py-3 text-sm font-semibold text-black shadow-lg shadow-amber-500/20 transition-all hover:bg-amber-400"
                  >
                    {offerCtaLabel}
                    <ArrowRight className="h-4 w-4" />
                  </Link>
                  <div className="flex flex-col gap-0.5">
                    {offerUrgencyText && (
                      <p className="text-xs font-medium text-amber-400">{offerUrgencyText}</p>
                    )}
                    {offerExpiryText && (
                      <p className="text-xs text-muted-foreground">{offerExpiryText}</p>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* ── STRAIGHT ANSWERS ─────────────────────────────────────── */}
      <section className="py-16 md:py-24">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <p className="text-xs font-semibold uppercase tracking-widest text-amber-500">
            {trustSectionLabel}
          </p>
          <h2 className="mt-3 text-2xl font-bold tracking-tight sm:text-3xl">
            {trustHeading}
          </h2>
          <div className="mt-10 grid gap-4 sm:grid-cols-2 md:grid-cols-3">
            {trustItems.map((item) => {
              const Icon = resolveIcon(item.iconName, Shield);
              return (
                <article key={item.title} className="p-2">
                  <div className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-border bg-background/80">
                    <Icon className="h-5 w-5 text-amber-400" />
                  </div>
                  <h3 className="mt-4 text-base font-semibold">{item.title}</h3>
                  <p className="mt-2 text-sm leading-6 text-muted-foreground">{item.description}</p>
                </article>
              );
            })}
          </div>
        </div>
      </section>

      {/* ── FINAL CTA ────────────────────────────────────────────── */}
      <section id="final-cta" className="border-t border-border py-20 md:py-28">
        <div className="mx-auto max-w-2xl px-4 text-center">
          <p className="text-xs font-semibold uppercase tracking-widest text-amber-500">
            {ctaSectionLabel}
          </p>
          <h2 className="mt-3 text-3xl font-bold tracking-tight sm:text-4xl">
            {ctaHeading}
          </h2>
          <p className="mt-4 text-base leading-7 text-muted-foreground">
            {ctaDescription}
          </p>

          <EarlyAccessSignupForm />
          <p className="mt-4 text-xs text-muted-foreground">
            {ctaFootnote}
          </p>
        </div>
      </section>
    </main>
  );
}
