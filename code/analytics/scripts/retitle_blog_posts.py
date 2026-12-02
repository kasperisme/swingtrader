"""Backfill: key-message headlines + real bullets for auto-generated News Impact posts.

Slugs are never touched (indexed URLs, X links). Dry-run by default; --apply writes.
    .venv/bin/python scripts/retitle_blog_posts.py --limit 3
    .venv/bin/python scripts/retitle_blog_posts.py --apply
"""
import argparse, asyncio, json, re, sys
import httpx
sys.path.insert(0, "scripts")
import generate_blog_post as g

API = f"https://{g.SANITY_PROJECT_ID}.api.sanity.io/v{g.SANITY_API_VER}/data"
H = {"Authorization": f"Bearer {g.SANITY_TOKEN}", "Content-Type": "application/json"}
BUL = re.compile(r"^[*\-•]\s+")


def fix_bullets(blocks):
    out, changed = [], False
    for b in blocks or []:
        ch = b.get("children") or []
        if b.get("_type") == "block" and ch and not b.get("listItem") and BUL.match(ch[0].get("text", "")):
            ch = [dict(c) for c in ch]
            ch[0]["text"] = BUL.sub("", ch[0]["text"])
            if not ch[0]["text"]:
                ch = ch[1:]
            b = {**b, "children": ch, "listItem": "bullet", "level": 1}
            changed = True
        out.append(b)
    return out, changed


async def main(a):
    q = '*[_type=="post" && _id match "blog-auto-*" && !(_id in path("drafts.**"))] | order(publishedAt desc){_id,title,body,cavemanBody}'
    docs = httpx.get(f"{API}/query/{g.SANITY_DATASET}", params={"query": q}, headers=H, timeout=60).json()["result"]
    if a.limit: docs = docs[: a.limit]
    done = 0
    for d in docs:
        m = re.match(r"(Pre-Market|Intra-Market) News Impact: (.+)$", d["title"])
        if not m:
            continue  # already retitled or not ours
        period, date_str = m.groups()
        body, c1 = fix_bullets(d.get("body"))
        cave, c2 = fix_bullets(d.get("cavemanBody"))
        text = "\n".join("".join(c.get("text", "") for c in b.get("children", [])) for b in body if b.get("_type") == "block")
        title = await g._make_headline(text, period, date_str, d["title"])
        print(f"{d['_id']}: {d['title']}  ->  {title}  (bullets fixed: {c1 or c2})")
        if a.apply:
            patch = {"patch": {"id": d["_id"], "set": {"title": title, "body": body, "cavemanBody": cave}}}
            httpx.post(f"{API}/mutate/{g.SANITY_DATASET}", headers=H, json={"mutations": [patch]}, timeout=60).raise_for_status()
        done += 1
    print(f"{'applied' if a.apply else 'dry-run'}: {done} posts")

p = argparse.ArgumentParser(); p.add_argument("--apply", action="store_true"); p.add_argument("--limit", type=int)
asyncio.run(main(p.parse_args()))
