"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

type Side = { title: string; slug: string; publishedAt?: string } | null | undefined;

// "Pre-Market Dec 2: Growth gets sold…" -> "Pre · Dec 2"; falls back to the date.
function shortLabel(s: NonNullable<Side>): string {
  const m = /^(Pre|Intra)-Market\s+([A-Z][a-z]{2}\s+\d{1,2})/.exec(s.title);
  if (m) return `${m[1]} · ${m[2]}`;
  if (s.publishedAt) {
    const d = new Date(s.publishedAt);
    if (!Number.isNaN(d.getTime())) {
      return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(d);
    }
  }
  return "";
}

const iconBtn =
  "grid h-12 w-12 place-items-center rounded-full text-2xl leading-none text-foreground " +
  "active:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary";

// Persistent previous/next, two layouts:
//  - <lg: a floating pill above the iOS Safari toolbar. It hides on scroll-down and
//    returns on scroll-up, near the top/bottom and on focus. 48px targets.
//  - >=lg: tall arrows parked in the free margin OUTSIDE the 3xl column, so they never
//    cover text. Left = older post, right = newer. Arrow keys work everywhere.
// All are real <a rel=prev|next> links, so crawlers and no-JS visitors keep them.
export function PostPager({ prev, next, current }: { prev: Side; next: Side; current: string }) {
  const router = useRouter();
  const pill = useRef<HTMLDivElement>(null);
  const [hidden, setHidden] = useState(false);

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

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let last = window.scrollY;
    let raf = 0;
    const tick = () => {
      raf = 0;
      const y = window.scrollY;
      const dy = y - last;
      const nearBottom = window.innerHeight + y > document.documentElement.scrollHeight - 240;
      if (pill.current?.contains(document.activeElement)) setHidden(false);
      else if (y < 200 || nearBottom || dy < -8) setHidden(false);
      else if (dy > 8) setHidden(true);
      if (Math.abs(dy) > 8) last = y;
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(tick);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);

  if (!prev && !next) return null;

  const edge =
    "group fixed top-1/2 z-40 hidden h-40 w-14 -translate-y-1/2 flex-col items-center justify-center gap-1 " +
    "rounded-2xl text-muted-foreground/70 transition-colors hover:bg-muted/70 hover:text-foreground " +
    "focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary lg:flex";

  return (
    <nav aria-label="Browse briefs">
      {/* Desktop: arrows in the margin, outside the column */}
      {prev && (
        <Link
          href={`/blog/${prev.slug}`}
          rel="prev"
          aria-label={`Older brief: ${prev.title}`}
          title={prev.title}
          className={`${edge} left-[max(0.5rem,calc(50%-384px-4.5rem))]`}
        >
          <span aria-hidden className="text-3xl leading-none">‹</span>
          <span aria-hidden className="text-[10px] leading-tight">{shortLabel(prev)}</span>
        </Link>
      )}
      {next && (
        <Link
          href={`/blog/${next.slug}`}
          rel="next"
          aria-label={`Newer brief: ${next.title}`}
          title={next.title}
          className={`${edge} right-[max(0.5rem,calc(50%-384px-4.5rem))]`}
        >
          <span aria-hidden className="text-3xl leading-none">›</span>
          <span aria-hidden className="text-[10px] leading-tight">{shortLabel(next)}</span>
        </Link>
      )}

      {/* Mobile / tablet: floating pill above the Safari toolbar */}
      <div
        ref={pill}
        data-hidden={hidden}
        className="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex justify-center pb-[calc(env(safe-area-inset-bottom)+4.5rem)] transition-transform duration-300 data-[hidden=true]:translate-y-[calc(100%+5rem)] motion-reduce:transition-none lg:hidden"
      >
        <div className="pointer-events-auto flex h-14 items-center rounded-full border border-border bg-background/85 px-1 shadow-lg shadow-black/10 ring-1 ring-transparent backdrop-blur-xl supports-[not(backdrop-filter)]:bg-background dark:bg-card/80 dark:shadow-black/40 dark:ring-white/5">
          {prev ? (
            <Link href={`/blog/${prev.slug}`} rel="prev" aria-label={`Older brief: ${prev.title}`} title={prev.title} className={iconBtn}>
              <span aria-hidden>‹</span>
            </Link>
          ) : (
            <span aria-disabled="true" className={`${iconBtn} opacity-30`}><span aria-hidden>‹</span></span>
          )}
          <div className="flex min-w-[9.5rem] flex-col items-center px-1 text-center font-mono tabular-nums leading-tight">
            <span className="text-xs text-foreground">{current}</span>
            <span className="text-[10px] text-muted-foreground">
              {prev ? shortLabel(prev) : "—"} ‹ › {next ? shortLabel(next) : "—"}
            </span>
          </div>
          {next ? (
            <Link href={`/blog/${next.slug}`} rel="next" aria-label={`Newer brief: ${next.title}`} title={next.title} className={iconBtn}>
              <span aria-hidden>›</span>
            </Link>
          ) : (
            <span aria-disabled="true" className={`${iconBtn} opacity-30`}><span aria-hidden>›</span></span>
          )}
        </div>
      </div>
    </nav>
  );
}
