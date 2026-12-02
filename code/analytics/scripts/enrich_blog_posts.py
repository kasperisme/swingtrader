"""Backfill excerpt, relatedTickers and /quote links on auto-generated News Impact posts.
Dry-run by default; --apply writes. Titles/slugs untouched."""
import argparse, re, sys
import httpx
sys.path.insert(0, "scripts")
import generate_blog_post as g

API = f"https://{g.SANITY_PROJECT_ID}.api.sanity.io/v{g.SANITY_API_VER}/data"
H = {"Authorization": f"Bearer {g.SANITY_TOKEN}", "Content-Type": "application/json"}
TK = re.compile(r"^([A-Z]{1,5}(?:\.[A-Z])?)(:?)$")


def span_text(b): return "".join(c.get("text", "") for c in b.get("children", []))


def candidates(blocks):
    out = []
    for b in blocks or []:
        for c in b.get("children", []):
            m = TK.match(c.get("text", ""))
            if m and "strong" in c.get("marks", []):
                out.append(m.group(1))
    return out


def link_blocks(blocks, valid):
    new = []
    for b in blocks or []:
        kids, defs = [], list(b.get("markDefs", []))
        for c in b.get("children", []):
            m = TK.match(c.get("text", ""))
            if m and "strong" in c.get("marks", []) and m.group(1) in valid and len(c["marks"]) == 1:
                k = g._key()
                defs.append({"_key": k, "_type": "link", "href": f"/quote/{m.group(1)}"})
                kids.append({**c, "text": m.group(1), "marks": ["strong", k]})
                if m.group(2):
                    kids.append({**c, "_key": g._key(), "text": m.group(2)})
            else:
                kids.append(c)
        new.append({**b, "children": kids, "markDefs": defs} if b.get("_type") == "block" else b)
    return new


def lead(blocks):
    for b in blocks or []:
        if b.get("_type") == "block" and b.get("style") == "normal" and not b.get("listItem"):
            t = span_text(b).strip()
            if len(t) > 40:
                return g._excerpt_from(t)
    return ""


def main(a):
    q = '*[_type=="post" && _id match "blog-auto-*" && !(_id in path("drafts.**"))] | order(publishedAt desc){_id,body,cavemanBody,excerpt,relatedTickers}'
    docs = httpx.get(f"{API}/query/{g.SANITY_DATASET}", params={"query": q}, headers=H, timeout=60).json()["result"]
    if a.limit: docs = docs[: a.limit]
    n = 0
    for d in docs:
        if d.get("excerpt") and d.get("relatedTickers"):
            continue
        cands = list(dict.fromkeys(candidates(d.get("body"))))
        valid = g._valid_symbols(cands)
        related = [t for t in cands if t in valid][:6]
        sets = {"body": link_blocks(d.get("body"), valid), "cavemanBody": link_blocks(d.get("cavemanBody"), valid),
                "excerpt": lead(d.get("body")), "relatedTickers": related}
        print(d["_id"], related, "|", sets["excerpt"][:70])
        if a.apply:
            httpx.post(f"{API}/mutate/{g.SANITY_DATASET}", headers=H, timeout=60,
                       json={"mutations": [{"patch": {"id": d["_id"], "set": sets}}]}).raise_for_status()
        n += 1
    print(("applied" if a.apply else "dry-run"), n, "posts")


p = argparse.ArgumentParser(); p.add_argument("--apply", action="store_true"); p.add_argument("--limit", type=int)
main(p.parse_args())
