---
name: meta-pixel-checker
description: Use on "check my Meta pixel", "audit my Facebook pixel", "is my pixel set up right", "check my Conversions API", "do my ads use the right pixel": checks a Meta pixel's settings, its Conversions API, that the store runs one pixel installed once, and that the ads report to it, then writes a report with a fix for each problem. Reads only.
---

# Meta pixel checker

Checks a Meta pixel from three sides and writes `report.html` and `report.json`: what Meta reports
about the pixel, what the live store sends when a robot browser walks it, and which pixel the running
ads use. The judging is done by the scripts in this folder; your job is to collect, run and explain.

The check reads and never changes anything:
- Change no pixel, ad, ad set, campaign or setting, even when the fix looks obvious. Give the fix to the
  user; they make it.
- On Meta's pages, read and scroll only. Leave every toggle, Save, Publish, Confirm and Request button
  untouched; if a panel opens for editing, close it with its X or Escape.
- Keep the Meta key private: read it only from `META_ADS_READ_TOKEN`; never print it, write it into a
  file or a message, or pass it on the command line.

## Step 1. Ask the inputs, in one message
1. The pixel id (Events Manager > Data sources, the number under the pixel's name).
2. The ad account id (Ads Manager, the number in the account menu), for the ads check.
3. The store's address and one product page address.
4. Any other Meta pixel they run on purpose (for example on another store), so it is not flagged.

Done when you have the pixel id; every other input is optional and its checks read "not read" without it.

## Step 2. Pick the Meta access: the first one that works
a. **A Meta ads connector** with dataset tools (Claude's lists `ads_get_datasets`,
   `ads_get_dataset_details`, `ads_get_dataset_stats`, `ads_get_dataset_quality`, `ads_get_ad_entities`):
   fill `meta-input.json` as in "Path a" below. If you can also use a browser signed in to Meta, fill the
   Events Manager fields as in "Path b".
b. **A browser where the user is signed in to Meta**: fill `meta-input.json` from the pages, as in
   "Path b".
c. **Neither**: ask the user to set a key as `META_ADS_READ_TOKEN` (the README's "Make a read key"
   steps, `ads_read` only), then run without `--input`; the script reads Meta itself.

If the user already has a `meta-input.json` for this pixel from an earlier read, use it with `--input`.
If the user has none of the three, run the store walk alone: every Meta line reads "not read".
Done when you know the path, and on paths a and b `meta-input.json` is written in the working folder.

## Step 3. Install the robot browser, once per computer
```
npm install --prefix ~/.meta-pixel-checker playwright
npx --prefix ~/.meta-pixel-checker playwright install chromium
```
Skip this when `~/.meta-pixel-checker/node_modules/playwright` already exists. If it fails, run Step 4
with `--no-walk` and tell the user the store walk was skipped and why. Done when the folder exists or
the user knows the walk is skipped.

## Step 4. Run the check
From the user's working folder, with this skill's folder as `<skill>`:
```
node <skill>/scripts/check.mjs --pixel <id> --account <ad account id> --store <store address> --product <product page address> [--other-pixels <id,id>] [--input meta-input.json]
```
`--input` only on paths a and b. The walk opens the store's public pages only and makes one visit,
which may send a few events to Meta from the store's server. Done when it prints `Report:` and a line
of counts. On "Meta refused the key", ask for a new key; on any other error, show it to the user.

## Step 5. Explain the report
Open `report.html` for the user. Then, in plain words:
1. Each **fail**, with what was found and its fix, most important first.
2. Each **warn**: worth a look, not proven broken; give its fix.
3. Each **not read**: what to check by hand, with the click path the report gives.
Say how many lines passed. Info lines are figures for the user, never passes. Report only what the
report says; a line it does not hold is not checked. Done when every fail, warn and not-read line has
been named to the user with its fix or click path.

## Path a: meta-input.json from a connector
Plain values are fine; a value you could not get is `"not read"`. Stats replies come in time buckets:
ask for `granularity` `day` over the last 7 days and add up every bucket.
- `pixel`: `ads_get_dataset_details` gives `name`, `last_fired_time` (use the later of it and
  `server_last_fired_time`), `first_party_cookies` (true when `first_party_cookie_status` is
  `first_party_cookie_enabled`, false when it is `first_party_cookie_disabled`, otherwise `"not read"`), `auto_matching` (`enable_automatic_matching`) and
  `auto_matching_fields`.
- `events`: list the events with `ads_get_dataset_stats` (aggregation `event`); then for each one call it
  with aggregation `event_source` and that `event_name`, and add up `BROWSER` into `browser_7d` and
  `SERVER` into `server_7d` (these two, not the event totals, which count differently).
  From `ads_get_dataset_quality` (`web`, one entry per event): `match_quality` = `composite_score`;
  `match_keys` = each `identifier`'s coverage percentage. In `dedupe_key_feedback`, the entry whose
  `dedupe_key` is `event_id`: `browser_events_with_dedupe_key` into `dedup_browser_pct`,
  `server_events_with_dedupe_key` into `dedup_server_pct`, `overall_browser_coverage_from_dedupe_key`
  into `server_match_pct`. No `event_id` entry while other keys are listed: write 0 for all three.
- `pixel.hosts_7d`: `ads_get_dataset_stats` with aggregation `host`, each host's counts added up into
  `events`; again with `event_name` Purchase into `purchases`.
- `account_pixels`: every pixel `ads_get_datasets` lists for the ad account (all pages), except the
  user's, each with `hosts_7d` from `ads_get_dataset_stats` aggregation `host`.
- `adsets`: `ads_get_ad_entities`, level `adset`, fields `name`, `effective_status`,
  `promoted_object`, every page; keep those whose `effective_status` is `ACTIVE`; `pixel_id` and `event`
  (`custom_event_type`) from `promoted_object`.
- `ads`: the connector does not give the pixel an ad reports to: read it as in Path b, or write
  `"not read"`.
- Events Manager settings (`core_setup`, `automatic_events`, `track_events_without_code`,
  `allow_list`, `server_connections`, `diagnostics`): no connector tool gives them; read them as in
  Path b, or write `"not read"`.

## Path b: meta-input.json from Meta's pages
Every page opens by its address; `<id>` is the pixel id, `<act>` the ad account id, and `<dates>` the
last 7 full days as `YYYY-MM-DD_YYYY-MM-DD`. If a page lands on the business overview instead, its
address now holds `business_id=<number>`: open the page again with `&business_id=<number>` added. Copy figures as shown; a figure you cannot find is
`"not read"`, never estimated. Give each value its page as `source`, for example
`{"value": true, "source": "Events Manager > Settings"}`.
- `https://business.facebook.com/events_manager2/list/dataset/<id>/settings?act=<act>`: First-party
  cookies; Automatic website matching, and every option under Show customer information parameters
  (`auto_matching_fields`: em, ph, fn, ln, ge, ct, st, zp, country, db, external_id for the options that
  are on); Core setup (under Data restrictions); Track events automatically without code; Automatic
  events, where shown; the allow list under Traffic permissions (`allow_list`, one domain each);
  Connected partners under Conversions API (`server_connections`). Each allow-list domain has a Close
  button that removes it: leave it alone.
- `.../dataset/<id>/diagnostics?act=<act>`: every active item, its title and Meta's fix, into
  `diagnostics`; "No errors at this time" is an empty list.
- `.../dataset/<id>/overview?act=<act>&date=<dates>`: each event's Event match quality.
- `.../dataset/<id>/overview/<Event>/event_overview?act=<act>&date=<dates>` for PageView, ViewContent,
  AddToCart, InitiateCheckout and Purchase: "Total browser events received" and "Total server events
  received". `.../overview/<Event>/event_deduplication?act=<act>&date=<dates>`: the Event ID row's
  browser and server percentages and its event coverage rate (`server_match_pct`).
- **Ads Manager**, Ad sets filtered to Active: each ad set's dataset and conversion event; Ads: each
  active ad's Tracking > Website events pixel. Open an editing panel only to read it, then close it.
  If this is too many to read, write `"not read"`.

## meta-input.json shape
```json
{
  "source": "Meta connector",
  "pixel": { "id": "123", "name": {"value": "Store pixel", "source": "ads_get_dataset_details"},
    "last_fired_time": "...", "first_party_cookies": true, "auto_matching": true,
    "auto_matching_fields": ["em","ph","fn","ln","ge","ct","st","zp","country","db","external_id"],
    "core_setup": false, "automatic_events": false, "track_events_without_code": true,
    "allow_list": [], "server_connections": ["Shopify"], "diagnostics": [{"title": "...", "fix": "..."}],
    "hosts_7d": [{"host": "store.com", "events": 9000, "purchases": 120}] },
  "events": [{"name": "Purchase", "browser_7d": 100, "server_7d": 110, "match_quality": 9.4,
    "match_keys": {"email": 100}, "dedup_browser_pct": 100, "dedup_server_pct": 100, "server_match_pct": 97}],
  "account_pixels": [{"id": "456", "name": "Old pixel", "hosts_7d": []}],
  "adsets": [{"id": "789", "name": "Prospecting", "pixel_id": "123", "event": "PURCHASE"}],
  "ads": [{"id": "101", "name": "Video 1", "adset_id": "789", "pixels": ["123"]}]
}
```
Any value may be plain or `{"value": ..., "source": ...}`; a top-level `source` applies to every
value that does not carry its own.
