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
            if "strong" in c.get("marks", []):
                lt = g._label_tickers(c.get("text", ""))
                if lt:
                    out += [g._norm_symbol(x) for x in lt[0]]
    return out


def link_blocks(blocks, valid):
    new = []
    for b in blocks or []:
        kids, defs = [], list(b.get("markDefs", []))
        for c in b.get("children", []):
            lt = g._label_tickers(c.get("text", "")) if c.get("marks") == ["strong"] else None
            if lt and all(g._norm_symbol(x) in valid for x in lt[0]):
                syms, colon = lt
                for j, sym in enumerate(syms):
                    if j:
                        kids.append({**c, "_key": g._key(), "text": " & " if len(syms) == 2 else ", "})
                    k = g._key()
                    defs.append({"_key": k, "_type": "link", "href": f"/quote/{g._norm_symbol(sym)}"})
                    kids.append({**c, "_key": g._key(), "text": sym, "marks": ["strong", k]})
                if colon:
                    kids.append({**c, "_key": g._key(), "text": colon})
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
    global CEOS
    CEOS = g._ceo_index()
    q = '*[_type=="post" && _id match "blog-auto-*" && !(_id in path("drafts.**"))] | order(publishedAt desc){_id,body,cavemanBody,excerpt,relatedTickers}'
    docs = httpx.get(f"{API}/query/{g.SANITY_DATASET}", params={"query": q}, headers=H, timeout=60).json()["result"]
    if a.limit: docs = docs[: a.limit]
    n = 0
    for d in docs:
        cands = list(dict.fromkeys(candidates(d.get("body"))))
        valid = g._valid_symbols(cands)
        related = [t for t in cands if t in valid][:6]
        names = g._company_names(related)
        sets = {"body": g._link_company_names(link_blocks(d.get("body"), valid), names),
                "cavemanBody": g._link_company_names(link_blocks(d.get("cavemanBody"), valid), names),
                "excerpt": lead(d.get("body")), "relatedTickers": related}
        pv = g._valid_symbols(g._paren_candidates(d.get("body")) + g._paren_candidates(d.get("cavemanBody")))
        sets["body"] = g._link_paren_tickers(sets["body"], pv)
        sets["cavemanBody"] = g._link_paren_tickers(sets["cavemanBody"], pv)
        related = list(dict.fromkeys(related + [t for t in g._paren_candidates(d.get("body")) if t in pv]))[:8]
        sets["relatedTickers"] = related
        sets["body"] = g._link_ceos(sets["body"], CEOS, related)
        sets["cavemanBody"] = g._link_ceos(sets["cavemanBody"], CEOS, related)
        print(d["_id"], related, "|", sets["excerpt"][:70])
        if a.apply:
            httpx.post(f"{API}/mutate/{g.SANITY_DATASET}", headers=H, timeout=60,
                       json={"mutations": [{"patch": {"id": d["_id"], "set": sets}}]}).raise_for_status()
        n += 1
    print(("applied" if a.apply else "dry-run"), n, "posts")


p = argparse.ArgumentParser(); p.add_argument("--apply", action="store_true"); p.add_argument("--limit", type=int)
main(p.parse_args())
