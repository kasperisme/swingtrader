"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

type Side = { title: string; slug: string } | null | undefined;

// Ebook-style page turns: a tall edge button on each side of the viewport and
// ←/→ keys. Left = older post, right = newer post. Real <a> links, so crawlers
// and no-JS visitors still get the prev/next relationship.
export function PostPager({ prev, next }: { prev: Side; next: Side }) {
  const router = useRouter();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (e.key === "ArrowLeft" && prev) router.push(`/blog/${prev.slug}`);
      if (e.key === "ArrowRight" && next) router.push(`/blog/${next.slug}`);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [prev, next, router]);

  const base =
    "group fixed top-1/2 z-30 flex h-40 w-10 -translate-y-1/2 items-center justify-center " +
    "text-muted-foreground/60 transition-colors hover:bg-muted/70 hover:text-foreground sm:w-14 " +
    "focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary";

  return (
    <nav aria-label="Turn the page">
      {prev && (
        <Link
          href={`/blog/${prev.slug}`}
          rel="prev"
          aria-label={`Previous post: ${prev.title}`}
          title={prev.title}
          className={`${base} left-0 rounded-r-2xl`}
        >
          <span aria-hidden className="text-3xl leading-none">‹</span>
        </Link>
      )}
      {next && (
        <Link
          href={`/blog/${next.slug}`}
          rel="next"
          aria-label={`Next post: ${next.title}`}
          title={next.title}
          className={`${base} right-0 rounded-l-2xl`}
        >
          <span aria-hidden className="text-3xl leading-none">›</span>
        </Link>
      )}
    </nav>
  );
}
