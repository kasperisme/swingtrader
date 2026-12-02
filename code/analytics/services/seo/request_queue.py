"""Daily "Request indexing" queue for Search Console.

Google exposes no API for the manual Request-indexing button (the Indexing API
is for JobPosting/livestream pages only), and the UI allows ~10 a day. This keeps
an ordered queue of the sitemap's URLs and hands out the next N that Google does
NOT already index, so a browser run (Claude in Chrome) can submit them.

State lives in output/seo/request_queue.json (gitignored with output/).

    python -m services.seo.request_queue build --sitemap-file sitemap.xml
    python -m services.seo.request_queue next --n 10      # inspect + pick
    python -m services.seo.request_queue mark URL requested|failed|quota [--note ..]
    python -m services.seo.request_queue status
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse

QUEUE = Path(__file__).resolve().parents[2] / "output" / "seo" / "request_queue.json"

# Pages we most want Google to see first. /terms, /pricing and /articles also
# double as the canary for "did the canonical/quality problem clear".
CORE_FIRST = ["/terms", "/pricing", "/articles"]
CORE = {"/", "/privacy", "/about", "/quote", "/topics", "/research", "/correction",
        "/arena", "/ceos", "/blog", "/docs", "/traders", "/briefings",
        "/marketscreenings", "/agent"}


def _tier(path: str) -> int:
    if path in CORE_FIRST:
        return 0
    if path in CORE:
        return 1
    if path.startswith("/quote/"):
        return 2
    if path.startswith("/correction/"):
        return 3
    if path.startswith(("/docs/", "/blog/", "/research/", "/topics/")):
        return 4
    return 5


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _load() -> dict:
    return json.loads(QUEUE.read_text()) if QUEUE.exists() else {"items": []}


def _save(q: dict) -> None:
    QUEUE.parent.mkdir(parents=True, exist_ok=True)
    QUEUE.write_text(json.dumps(q, indent=1))


def cmd_build(a) -> int:
    xml = Path(a.sitemap_file).read_text()
    urls = re.findall(r"<loc>([^<]+)</loc>", xml)
    old = {i["url"]: i for i in _load()["items"]}
    items = []
    for pos, u in enumerate(urls):
        path = urlparse(u).path.rstrip("/") or "/"
        if path in CORE_FIRST:
            order = (0, CORE_FIRST.index(path), pos)
        else:
            order = (_tier(path), 0, pos)
        prev = old.get(u, {})
        items.append({"url": u, "order": list(order), "status": prev.get("status", "pending"),
                      "note": prev.get("note"), "updated": prev.get("updated")})
    items.sort(key=lambda i: i["order"])
    _save({"built": _now(), "items": items})
    print(f"queue: {len(items)} urls ({sum(i['status']=='pending' for i in items)} pending)")
    return 0


def cmd_next(a) -> int:
    from services.google_analytics.url_inspection import inspect

    q = _load()
    picked, looked = [], 0
    for it in q["items"]:
        if it["status"] != "pending":
            continue
        if len(picked) >= a.n or looked >= a.max_inspect:
            break
        looked += 1
        row = inspect(it["url"])
        cov = (row.get("coverage") or "")
        if row.get("verdict") == "PASS" or cov.startswith(("Submitted and indexed", "Indexed")):
            it.update(status="skipped_indexed", note=cov, updated=_now())
            continue
        if row.get("bucket") == "error":
            it.update(note=row.get("error"), updated=_now())  # stays pending, retried next run
            continue
        it.update(note=cov or None, updated=_now())
        picked.append({"url": it["url"], "gsc_link": row.get("gsc_link")})
    _save(q)
    print(json.dumps({"inspected": looked, "urls": picked}, indent=1))
    return 0


def cmd_mark(a) -> int:
    q = _load()
    for it in q["items"]:
        if it["url"] == a.url:
            it.update(status=a.status, note=a.note, updated=_now())
            _save(q)
            print(f"{a.url} -> {a.status}")
            return 0
    print("url not in queue", file=sys.stderr)
    return 1


def cmd_status(_a) -> int:
    q = _load()
    from collections import Counter
    c = Counter(i["status"] for i in q["items"])
    print(dict(c), f"total={len(q['items'])}", "built", q.get("built"))
    nxt = [i["url"] for i in q["items"] if i["status"] == "pending"][:5]
    print("next:", *nxt, sep="\n  ")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(prog="request_queue")
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build"); b.add_argument("--sitemap-file", required=True); b.set_defaults(f=cmd_build)
    n = sub.add_parser("next"); n.add_argument("--n", type=int, default=10)
    n.add_argument("--max-inspect", type=int, default=60); n.set_defaults(f=cmd_next)
    m = sub.add_parser("mark"); m.add_argument("url")
    m.add_argument("status", choices=["requested", "failed", "quota", "pending"])
    m.add_argument("--note"); m.set_defaults(f=cmd_mark)
    s = sub.add_parser("status"); s.set_defaults(f=cmd_status)
    a = ap.parse_args()
    return a.f(a)


if __name__ == "__main__":
    raise SystemExit(main())
