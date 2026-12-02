import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { PostPager } from "./post-pager";
import { TickerChips } from "../ticker-chips";
import { ShareButtons } from "./share-buttons";
import { CavemanContent } from "@/components/caveman-content";
import { isSanityConfigured, sanityFetch } from "@/lib/sanity/client";
import { blogPostBySlugQuery } from "@/lib/sanity/queries";
import { SITE_URL } from "@/lib/site";
import type { BlogPost } from "@/lib/sanity/types";

// First normal paragraph of the body, plain text, for posts with no excerpt.
function leadFromBody(body: BlogPost["body"] | undefined): string {
  for (const b of body ?? []) {
    if (b?._type !== "block" || b.style !== "normal" || b.listItem) continue;
    const t = (b.children ?? []).map((c: { text?: string }) => c.text ?? "").join("").replace(/\s+/g, " ").trim();
    if (t.length > 40) return t.length > 155 ? t.slice(0, 155).replace(/\s\S*$/, "") + "…" : t;
  }
  return "";
}

function shortDate(date: string): string {
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(d);
}

// Auto-generated posts open with an "…Edition — <date>" heading that repeats the page
// title, then a summary paragraph that repeats the lede. Drop the heading and promote
// that first paragraph to a highlighted TL;DR (style "tldr"). Render-time only: the
// stored content is untouched.
const blockText = (b: { children?: { text?: string }[] }) =>
  (b.children ?? []).map((c) => c.text ?? "").join("").trim();

function prepareBody(body: BlogPost["body"] | undefined): BlogPost["body"] {
  const blocks = [...(body ?? [])];
  while (
    blocks.length &&
    blocks[0]?._type === "block" &&
    /^h[1-4]$/.test(blocks[0].style ?? "") &&
    /(Pre|Intra)-Market Edition|Edition\s*[—–-]/i.test(blockText(blocks[0]))
  ) {
    blocks.shift();
  }
  const i = blocks.findIndex((b) => b?._type === "block" && b.style === "normal" && !b.listItem && blockText(b).length > 40);
  if (i === 0) {
    blocks[i] = { ...blocks[i], style: "tldr" };
  }
  return blocks;
}

function formatDate(date: string): string {
  const parsed = new Date(date);
  if (Number.isNaN(parsed.getTime())) return "Unscheduled";
  return new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "long",
    day: "2-digit",
  }).format(parsed);
}

type Props = {
  params: Promise<{ slug: string }>;
};

// Without this every post inherited the site-wide title/description AND the
// root canonical, so all of /blog/* declared the homepage as their canonical.
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const canonical = `/blog/${slug}`;
  if (!isSanityConfigured) {
    return { alternates: { canonical }, robots: { index: false, follow: true } };
  }

  const post = await sanityFetch<BlogPost | null>(blogPostBySlugQuery, { slug });
  if (!post) {
    return { alternates: { canonical }, robots: { index: false, follow: true } };
  }

  const description =
    post.excerpt?.trim() || leadFromBody(post.body) || undefined;
  const images = [{ url: "/opengraph-image.png", width: 1200, height: 630, alt: post.title }];
  return {
    title: post.title,
    description,
    alternates: { canonical },
    openGraph: {
      type: "article",
      url: canonical,
      title: post.title,
      description,
      publishedTime: post.publishedAt ?? undefined,
      modifiedTime: post.updatedAt ?? undefined,
      authors: post.authorName ? [post.authorName] : undefined,
      images,
    },
    twitter: { card: "summary_large_image", title: post.title, description, images: ["/opengraph-image.png"] },
  };
}

export default async function BlogPostPage({ params }: Props) {
  if (!isSanityConfigured) {
    return (
      <div className="mx-auto max-w-3xl px-6 py-20">
        <h1 className="text-3xl font-semibold tracking-tight">Blog post unavailable</h1>
        <p className="mt-4 text-sm leading-6 text-muted-foreground">
          Sanity is not configured yet. Add `NEXT_PUBLIC_SANITY_PROJECT_ID` and
          `NEXT_PUBLIC_SANITY_DATASET` in `code/ui/.env.local`.
        </p>
      </div>
    );
  }

  const { slug } = await params;
  const post = await sanityFetch<BlogPost | null>(blogPostBySlugQuery, { slug });

  if (!post) {
    notFound();
  }

  const canonicalUrl = `${SITE_URL}/blog/${slug}`;
  const description =
    post.excerpt?.trim() || leadFromBody(post.body);
  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "BlogPosting",
        headline: post.title,
        description,
        datePublished: post.publishedAt,
        dateModified: post.updatedAt ?? post.publishedAt,
        mainEntityOfPage: canonicalUrl,
        url: canonicalUrl,
        image: `${SITE_URL}/opengraph-image.png`,
        author: post.authorName
          ? { "@type": "Person", name: post.authorName }
          : { "@type": "Organization", name: "News Impact Screener", url: SITE_URL },
        publisher: { "@type": "Organization", name: "News Impact Screener", url: SITE_URL },
        about: (post.relatedTickers ?? []).map((t) => ({
          "@type": "Corporation",
          tickerSymbol: t,
          url: `${SITE_URL}/quote/${t}`,
        })),
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Home", item: SITE_URL },
          { "@type": "ListItem", position: 2, name: "Blog", item: `${SITE_URL}/blog` },
          { "@type": "ListItem", position: 3, name: post.title, item: canonicalUrl },
        ],
      },
    ],
  };

  return (
    <div className="mx-auto max-w-3xl px-4 py-12 pb-36 sm:px-6 md:py-20 lg:pb-20">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }}
      />
      {/* Back link */}
      <Link
        href="/blog"
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors"
      >
        ← All posts
      </Link>

      <article className="mt-8">
        {/* Meta */}
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <time dateTime={post.publishedAt}>{formatDate(post.publishedAt)}</time>
          {post.readingTimeMinutes != null && post.readingTimeMinutes > 0 && (
            <>
              <span aria-hidden>·</span>
              <span>{post.readingTimeMinutes} min read</span>
            </>
          )}
          {post.authorName && (
            <>
              <span aria-hidden>·</span>
              <span>{post.authorName}</span>
            </>
          )}
        </div>

        {/* Title */}
        <h1 className="mt-4 text-3xl font-bold tracking-tight leading-tight md:text-4xl">
          {post.title}
        </h1>

        {/* Tickers covered, up front */}
        <div className="mt-6">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Tickers in this post
          </p>
          <TickerChips tickers={post.relatedTickers} />
        </div>

        {/* Divider + share */}
        <div className="my-8 flex items-center gap-4">
          <hr className="flex-1 border-border" />
          <ShareButtons title={post.title} url={canonicalUrl} />
        </div>

        {/* Body */}
        <div className="prose-custom space-y-5">
          <Suspense
            fallback={
              <div className="animate-pulse space-y-3">
                <div className="h-4 rounded bg-muted w-3/4" />
                <div className="h-4 rounded bg-muted w-full" />
                <div className="h-4 rounded bg-muted w-5/6" />
              </div>
            }
          >
            <CavemanContent
              body={prepareBody(post.body)}
              cavemanBody={post.cavemanBody ? prepareBody(post.cavemanBody) : post.cavemanBody}
              emptyFallback="Post content is not available yet."
            />
          </Suspense>
        </div>
      </article>

      <p className="mt-10 text-sm text-muted-foreground">
        Explore more: <Link className="underline underline-offset-4" href="/research">priced-in research</Link>
        {" · "}
        <Link className="underline underline-offset-4" href="/arena">the Arena</Link>
        {" · "}
        <Link className="underline underline-offset-4" href="/marketscreenings">market screener</Link>
      </p>

      <PostPager prev={post.prev} next={post.next} current={shortDate(post.publishedAt)} />

      {(post.prev || post.next) && (
        <nav aria-label="More briefs" className="mt-12 grid gap-3 sm:grid-cols-2">
          {post.prev ? (
            <Link
              href={`/blog/${post.prev.slug}`}
              rel="prev"
              className="flex min-h-[88px] flex-col justify-center gap-1 rounded-2xl border border-border bg-card p-4 transition-colors hover:bg-muted active:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
            >
              <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">← Earlier</span>
              <span className="line-clamp-2 text-base font-semibold leading-snug">{post.prev.title}</span>
            </Link>
          ) : <span />}
          {post.next ? (
            <Link
              href={`/blog/${post.next.slug}`}
              rel="next"
              className="flex min-h-[88px] flex-col justify-center gap-1 rounded-2xl border border-border bg-card p-4 transition-colors hover:bg-muted active:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary sm:text-right"
            >
              <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Later →</span>
              <span className="line-clamp-2 text-base font-semibold leading-snug">{post.next.title}</span>
            </Link>
          ) : <span />}
        </nav>
      )}

      {/* Footer nav */}
      <div className="mt-16 pt-8 border-t border-border flex items-center justify-between gap-4 flex-wrap">
        <Link
          href="/blog"
          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors"
        >
          ← Back to all posts
        </Link>
        <ShareButtons title={post.title} url={canonicalUrl} />
      </div>
    </div>
  );
}
