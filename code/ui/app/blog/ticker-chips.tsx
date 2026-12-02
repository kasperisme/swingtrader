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
    <ul className={`flex flex-wrap gap-2 ${className}`} aria-label="Tickers mentioned">
      {tickers.map((t) => (
        <li key={t}>
          <Link
            href={`/quote/${t}`}
            className="inline-flex items-center gap-1.5 rounded-full border border-border py-1 pl-1.5 pr-3 text-sm font-medium hover:bg-muted transition-colors"
          >
            <TickerLogo symbol={t} size={size} className="rounded-full" />
            {t}
          </Link>
        </li>
      ))}
    </ul>
  );
}
