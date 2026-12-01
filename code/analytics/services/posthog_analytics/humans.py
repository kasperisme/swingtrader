"""The "Humans" dashboard in PostHog: site behaviour with the bot farms removed.

After the Nov 2026 firewall rules, ~95% of what PostHog still counted was farm
traffic (one pageview per brand-new person, 0-second sessions). This builds a
session-level definition of a human and a small dashboard over it, so setups
(article CTA placement, next-step modules, …) can be compared on real visitors.

A session counts as HUMAN when it is not a known farm signature AND shows at
least one sign of a person:
  - arrived from an external referrer (search, email, social), or
  - an article_heartbeat fired (tab visible and read), or
  - an autocapture click, a lead/promo/download event or an identify, or
  - more than one pageview, or lasted 10s or more.

Known farm signatures (keep in step with the Vercel firewall rules):
  - Chrome/154 on Windows (residential-proxy farm, since 2026-11-26)
  - Linux Chrome/158 with a google referrer and no heartbeat (fake search landings)
EXCLUDE_COUNTRIES drops the owner's own browsing.

    cd code/analytics
    .venv/bin/python -m services.posthog_analytics.humans          # create/update dashboard
    .venv/bin/python -m services.posthog_analytics.humans --print  # print the session SQL
"""

from __future__ import annotations

import sys

from .funnels import HOST, KEY, _project_id, _upsert

DASHBOARD_NAME = "Humans (bot-filtered)"
DAYS = 28
# Clean baseline: before this the old farm (Chrome <=135, forged own-site referrer)
# passes the human test, and article_heartbeat only shipped ~2026-11-18.
BASELINE = "2026-11-26"
EXCLUDE_COUNTRIES = ("DK",)  # owner

_CONV = "('lead_form_viewed','lead_form_submitted','lead_subscribed','market_screening_downloaded'," \
        "'correction_promo_clicked','$identify')"
_OWN = "('$direct','newsimpactscreener.com','www.newsimpactscreener.com')"

# One row per human session. Every insight below selects FROM this.
SESSIONS_SQL = f"""
SELECT * FROM (
  SELECT properties.$session_id AS sid,
    any(person_id) AS pid,
    toDate(min(timestamp)) AS day,
    argMin(properties.$browser, timestamp) AS br,
    argMin(toString(properties.$browser_version), timestamp) AS bv,
    argMin(properties.$os, timestamp) AS os,
    argMin(properties.$device_type, timestamp) AS device,
    argMin(properties.$geoip_country_code, timestamp) AS country,
    argMin(properties.$referring_domain, timestamp) AS ref,
    argMin(properties.$pathname, timestamp) AS landing,
    countIf(event = '$pageview') AS pageviews,
    countIf(event = 'article_heartbeat') AS heartbeats,
    countIf(event = '$autocapture') AS clicks,
    countIf(event IN {_CONV}) AS conversions,
    countIf(event = 'correction_promo_shown') AS promo_shown,
    countIf(event = 'lead_form_viewed') AS lead_form_viewed,
    dateDiff('second', min(timestamp), max(timestamp)) AS duration_s
  FROM events
  WHERE timestamp >= greatest(now() - INTERVAL {DAYS} DAY, toDateTime('{BASELINE}'))
    AND properties.$session_id IS NOT NULL
  GROUP BY sid
)
WHERE pageviews > 0
  AND NOT (br = 'Chrome' AND startsWith(bv, '154') AND os = 'Windows')
  AND NOT (os = 'Linux' AND startsWith(bv, '158') AND ref = 'www.google.com' AND heartbeats = 0)
  AND coalesce(country, '') NOT IN ({",".join(f"'{c}'" for c in EXCLUDE_COUNTRIES)})
  AND (ref NOT IN {_OWN} OR heartbeats > 0 OR clicks > 0 OR conversions > 0
       OR pageviews > 1 OR duration_s >= 10)
"""


def _hogql(sql: str, display: str = "ActionsTable") -> dict:
    return {"kind": "DataVisualizationNode",
            "source": {"kind": "HogQLQuery", "query": sql},
            "display": display}


INSIGHTS = [
    ("Humans · daily sessions by source", _hogql(f"""
SELECT day,
  count() AS sessions,
  countIf(ref IN ('duckduckgo.com','www.bing.com','search.yahoo.com','www.msn.com')) AS bing_ddg,
  countIf(ref LIKE '%google%') AS google,
  countIf(ref IN {_OWN}) AS direct,
  countIf(heartbeats > 0) AS readers,
  countIf(conversions > 0) AS converting
FROM ({SESSIONS_SQL}) GROUP BY day ORDER BY day""")),

    ("Humans · article-landing funnel (weekly)", _hogql(f"""
SELECT toStartOfWeek(day, 1) AS week,
  count() AS article_landings,
  countIf(heartbeats > 0) AS read,
  countIf(pageviews > 1) AS second_page,
  countIf(promo_shown > 0) AS saw_promo,
  countIf(lead_form_viewed > 0) AS saw_lead_form,
  round(100 * countIf(pageviews > 1) / count(), 1) AS second_page_pct,
  round(100 * countIf(lead_form_viewed > 0) / count(), 1) AS lead_form_pct,
  quantileIf(0.5)(duration_s, heartbeats > 0) AS median_read_s
FROM ({SESSIONS_SQL}) WHERE startsWith(landing, '/articles/')
GROUP BY week ORDER BY week""")),

    ("Humans · landing pages", _hogql(f"""
SELECT replaceRegexpOne(landing, '^/(\\\\w+)/.+', '/\\\\1/*') AS landing_group,
  count() AS sessions, countIf(heartbeats > 0) AS readers,
  countIf(pageviews > 1) AS second_page, countIf(conversions > 0) AS converting
FROM ({SESSIONS_SQL}) GROUP BY landing_group ORDER BY sessions DESC LIMIT 20""")),

    ("Humans · share of all sessions", _hogql(f"""
SELECT a.day AS day, a.all_sessions AS all_sessions, coalesce(h.humans, 0) AS humans,
  round(100 * coalesce(h.humans, 0) / a.all_sessions, 1) AS human_pct
FROM (SELECT toDate(timestamp) AS day, uniq(properties.$session_id) AS all_sessions
      FROM events WHERE event = '$pageview'
        AND timestamp >= greatest(now() - INTERVAL {DAYS} DAY, toDateTime('{BASELINE}')) GROUP BY day) a
LEFT JOIN (SELECT day, count() AS humans FROM ({SESSIONS_SQL}) GROUP BY day) h ON a.day = h.day
ORDER BY day""")),
]


def main() -> int:
    if "--print" in sys.argv:
        print(SESSIONS_SQL)
        return 0
    if not KEY:
        raise SystemExit("POSTHOG_API_KEY not set in code/analytics/.env")
    pid = _project_id()
    dash = _upsert(pid, "dashboards", DASHBOARD_NAME, {
        "description": "Real visitors only: farm signatures removed, needs a human signal "
                       "(external referrer, heartbeat, click, conversion, 2+ pages or 10s+). "
                       "Source: code/analytics/services/posthog_analytics/humans.py"})
    for name, query in INSIGHTS:
        ins = _upsert(pid, "insights", name, {"query": query, "dashboards": [dash["id"]]})
        print(f"  ✓ {name}  → {HOST}/project/{pid}/insights/{ins.get('short_id')}")
    print(f"\nDashboard → {HOST}/project/{pid}/dashboard/{dash['id']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
