import Link from "next/link";
import { TickerLogo } from "@/components/ticker-logo";

// Tickers a post covers, each with the company mark, linking to its quote page.
export function TickerChips({
  tickers,
  size = 20,
  className = "",
}: {
  tickers: string[] | undefined;
  size?: number;
  className?: string;
}) {
  if (!tickers?.length) return null;
  return (
    <ul
      data-no-swipe
      className={`-mx-4 flex snap-x snap-proximity gap-2 overflow-x-auto px-4 pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 ${className}`}
      aria-label="Tickers mentioned"
    >
      {tickers.map((t) => (
        <li key={t} className="shrink-0 snap-start">
          <Link
            href={`/quote/${t}`}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-border py-1 pl-1.5 pr-3 sm:min-h-0 text-sm font-medium hover:bg-muted transition-colors"
          >
            <TickerLogo symbol={t} size={size} className="rounded-full" />
            {t}
          </Link>
        </li>
      ))}
    </ul>
  );
}
