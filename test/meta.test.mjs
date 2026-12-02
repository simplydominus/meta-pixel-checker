// One canned case per row of the checks table, plus the known-bad replays. Made-up ids only.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { normalize, judgeMeta, collectMeta, makeGet, StopRun } from "../meta-pixel-checker/scripts/meta.mjs";
import { judgeAds, collectAds } from "../meta-pixel-checker/scripts/ads.mjs";
import { cutKey } from "../meta-pixel-checker/scripts/report.mjs";

const rules = JSON.parse(fs.readFileSync(new URL("../meta-pixel-checker/rules.json", import.meta.url)));
const example = () => JSON.parse(fs.readFileSync(new URL("./example-meta-input.json", import.meta.url)));
const PX = "100000000000001", OTHER = "100000000000002";
const NOW = Date.parse("2026-01-15T12:00:00Z");
const ctx = (extra = {}) => ({ pixel: PX, store: "https://www.example-store.com", shop: "example-store.myshopify.com", domains: [], otherPixels: new Set(), now: NOW, ...extra });
const run = (edit, c = ctx()) => { const raw = example(); edit?.(raw); const m = normalize(raw); return [...judgeMeta(m, c, rules), ...judgeAds(m, c, rules)]; };
const ev = (raw, name) => raw.events.find((e) => e.name === name);
const mark = (rows, check, titleHas = "") => { const r = rows.filter((x) => x.check === check && x.title.includes(titleHas)); assert.ok(r.length, `no ${check} row${titleHas ? ` for ${titleHas}` : ""}`); return r.map((x) => x.mark); };
const one = (rows, check, titleHas) => { const m = mark(rows, check, titleHas); assert.equal(m.length, 1, `${check} ${titleHas}: ${m}`); return m[0]; };

test("the example is all pass, warn-free", () => {
  const rows = run();
  assert.deepEqual(rows.filter((r) => r.mark === "fail" || r.mark === "warn" || r.mark === "not read"), []);
});
test("last fired 8 h ago warns, 3 days ago fails", () => {
  assert.equal(one(run((r) => { r.pixel.last_fired_time = "2026-01-15T04:00:00Z"; }), "last_fired"), "warn");
  assert.equal(one(run((r) => { r.pixel.last_fired_time = "2026-01-12T12:00:00Z"; }), "last_fired"), "fail");
});
test("first-party cookies off fails", () => assert.equal(one(run((r) => { r.pixel.first_party_cookies = false; }), "first_party_cookies"), "fail"));
test("automatic matching off fails, and date of birth alone off fails", () => {
  assert.equal(one(run((r) => { r.pixel.auto_matching = false; }), "auto_matching"), "fail");
  const rows = run((r) => { r.pixel.auto_matching_fields = r.pixel.auto_matching_fields.filter((f) => f !== "db"); });
  assert.equal(one(rows, "auto_matching"), "fail");
  assert.match(rows.find((x) => x.check === "auto_matching").found, /date of birth/);
});
test("core setup on fails", () => assert.equal(one(run((r) => { r.pixel.core_setup = true; }), "core_setup"), "fail"));
test("track events without code off warns", () => assert.equal(one(run((r) => { r.pixel.track_events_without_code = false; }), "track_without_code"), "warn"));
test("AddToCart match quality 5 is info, 3 warns", () => {
  assert.equal(one(run((r) => { ev(r, "AddToCart").match_quality = 5; }), "other_match_quality", "AddToCart"), "info");
  assert.equal(one(run((r) => { ev(r, "AddToCart").match_quality = 3; }), "other_match_quality", "AddToCart"), "warn");
});
test("no server events at all fails", () => assert.equal(one(run((r) => { for (const e of r.events) e.server_7d = 0; }), "capi_sending"), "fail"));
test("Purchase with 0 server events fails, AddToCart with 0 warns", () => {
  assert.equal(one(run((r) => { ev(r, "Purchase").server_7d = 0; }), "server_copy", "Purchase"), "fail");
  assert.equal(one(run((r) => { ev(r, "AddToCart").server_7d = 0; }), "server_copy", "AddToCart"), "warn");
});
test("Purchase matched 85% fails, ViewContent 70% warns", () => {
  assert.equal(one(run((r) => { ev(r, "Purchase").server_match_pct = 85; }), "server_match", "Purchase"), "fail");
  assert.equal(one(run((r) => { ev(r, "ViewContent").server_match_pct = 70; }), "server_match", "ViewContent"), "warn");
});
test("two server connections warn", () => assert.equal(one(run((r) => { r.pixel.server_connections = ["Shopify", "Conversions API Gateway"]; }), "server_connections"), "warn"));
test("Purchase match quality 8 warns, 5 fails", () => {
  assert.equal(one(run((r) => { ev(r, "Purchase").match_quality = 8; }), "purchase_match_quality"), "warn");
  assert.equal(one(run((r) => { ev(r, "Purchase").match_quality = 5; }), "purchase_match_quality"), "fail");
});
test("event id on 85% of Purchase fails, of AddToCart warns", () => {
  assert.equal(one(run((r) => { ev(r, "Purchase").dedup_browser_pct = 85; }), "dedup", "Purchase"), "fail");
  assert.equal(one(run((r) => { ev(r, "AddToCart").dedup_server_pct = 85; }), "dedup", "AddToCart"), "warn");
});
test("missing event ids: browser-only event warns, Purchase with server copies fails, AddToCart with server copies warns", () => {
  assert.equal(one(run((r) => { r.events.push({ name: "Search", browser_7d: 50, server_7d: 0, dedup_browser_pct: 0, dedup_server_pct: 0 }); }), "event_id", "Search"), "warn");
  assert.equal(one(run((r) => { ev(r, "Purchase").dedup_browser_pct = 0; }), "event_id", "Purchase"), "fail");
  assert.equal(one(run((r) => { ev(r, "AddToCart").dedup_browser_pct = 0; }), "event_id", "AddToCart"), "warn");
});
const strayOn = (...hosts) => run((r) => { r.account_pixels = [{ id: OTHER, name: "Second", hosts_7d: hosts.map((host) => ({ host, events: 30 })) }]; });
test("another pixel on the store's domain or subdomain fails; elsewhere it is info", () => {
  assert.equal(one(strayOn("example-store.com"), "stray_pixel", OTHER), "fail");
  assert.equal(one(strayOn("compte.example-store.com"), "stray_pixel", OTHER), "fail");
  assert.equal(one(strayOn("another-store.myshopify.com"), "stray_pixel", OTHER), "info");
  assert.equal(one(strayOn("shop.app"), "stray_pixel", OTHER), "info");
  assert.equal(one(strayOn("outside-site.net"), "stray_pixel", OTHER), "info");
});
test("a second pixel the user named is a pass", () => {
  const rows = run((r) => { r.account_pixels = [{ id: OTHER, name: "Second store", hosts_7d: [{ host: "example-store.com", events: 5 }] }]; }, ctx({ otherPixels: new Set([OTHER]) }));
  assert.equal(one(rows, "stray_pixel", OTHER), "pass");
});
const ownOn = (host, purchases = 0) => run((r) => { r.pixel.hosts_7d.push({ host, events: 87, purchases }); });
test("the user's own pixel: own myshopify and translate host pass; other hosts info; outside host sending Purchase warns", () => {
  const rows = run((r) => { r.pixel.hosts_7d.push({ host: "example-store.myshopify.com", events: 3, purchases: 0 }, { host: "www-example--store-com.translate.goog", events: 2, purchases: 0 }); });
  assert.deepEqual(mark(rows, "own_pixel_outside"), ["pass"]);
  assert.match(rows.find((x) => x.check === "own_pixel_outside").found, /translate\.goog/);
  assert.equal(one(ownOn("another-store.myshopify.com"), "own_pixel_outside", "another-store"), "info");
  assert.equal(one(ownOn("outside-site.net"), "own_pixel_outside", "outside-site"), "info");
  assert.equal(one(ownOn("outside-site.net", 4), "own_pixel_outside", "outside-site"), "warn");
});
test("an allow list with two domains is info", () => assert.equal(one(run((r) => { r.pixel.allow_list = ["example-store.com", "shop.app"]; }), "allow_list"), "info"));
test("diagnostics: Confirm domains is info, any other warns", () => {
  assert.equal(one(run((r) => { r.pixel.diagnostics = ["Confirm domains that belong to you"]; }), "diagnostic"), "info");
  assert.equal(one(run((r) => { r.pixel.diagnostics = [{ title: "Missing parameter: currency", fix: "Add currency to Purchase" }]; }), "diagnostic"), "warn");
});
test("ad sets: another pixel fails, AddToCart warns, no promoted object is info", () => {
  assert.equal(one(run((r) => { r.adsets.push({ id: "200000000000002", name: "Wrong", pixel_id: OTHER, event: "PURCHASE" }); }), "adset_pixel", "Wrong"), "fail");
  assert.equal(one(run((r) => { r.adsets.push({ id: "200000000000002", name: "Carts", pixel_id: PX, event: "ADD_TO_CART" }); }), "adset_pixel", "Carts"), "warn");
  assert.equal(one(run((r) => { r.adsets.push({ id: "200000000000002", name: "Reach", pixel_id: null }); }), "adset_no_promoted"), "info");
});
test("an ad without the pixel fails", () => assert.equal(one(run((r) => { r.ads.push({ id: "300000000000002", name: "No tracking", pixels: [] }); }), "ad_tracking", "No tracking"), "fail"));
test("Purchase at 0 fails", () => assert.equal(one(run((r) => { Object.assign(ev(r, "Purchase"), { browser_7d: 0, server_7d: 0 }); }), "funnel_event", "Purchase"), "fail"));
test("server 12 against browser 6 warns", () => assert.equal(one(run((r) => { Object.assign(ev(r, "Purchase"), { browser_7d: 6, server_7d: 12 }); }), "server_ratio"), "warn"));
test("InitiateCheckout server 480 against browser 30 warns; 2 x does not; browser 0 warns; unread browser gives no mark", () => {
  assert.equal(one(run((r) => { Object.assign(ev(r, "InitiateCheckout"), { browser_7d: 30, server_7d: 480 }); }), "server_ratio_event", "InitiateCheckout"), "warn");
  assert.equal(run((r) => { Object.assign(ev(r, "InitiateCheckout"), { browser_7d: 40, server_7d: 80 }); }).filter((x) => x.check === "server_ratio_event").length, 0);
  assert.equal(one(run((r) => { Object.assign(ev(r, "InitiateCheckout"), { browser_7d: 0, server_7d: 480 }); }), "server_ratio_event", "InitiateCheckout"), "warn");
  assert.equal(run((r) => { Object.assign(ev(r, "InitiateCheckout"), { browser_7d: "not read", server_7d: 480 }); }).filter((x) => x.check === "server_ratio_event").length, 0);
  const atc = run((r) => { Object.assign(ev(r, "AddToCart"), { browser_7d: 30, server_7d: 480 }); }).find((x) => x.check === "server_ratio_event");
  assert.equal(atc.mark, "warn");
  assert.doesNotMatch(atc.fix, /abandoned/);
});
test("a not-read value shows not read, never pass", () => {
  const rows = run((r) => { r.pixel.first_party_cookies = { value: "not read", source: "Events Manager > Settings" }; r.pixel.core_setup = "not read"; });
  assert.equal(one(rows, "first_party_cookies"), "not read");
  assert.equal(one(rows, "core_setup"), "not read");
  assert.equal(one(run((r) => { r.pixel.auto_matching_fields = "not read"; }), "auto_matching"), "not read");
});
test("no Meta access at all: one not-read row, no crash", () => {
  const rows = judgeMeta(normalize(null), ctx(), rules);
  assert.deepEqual(rows.map((r) => [r.check, r.mark]), [["no_access", "not read"]]);
});

// Fake Meta: answers by path, pages lists, records every method used.
function fakeMeta(routes) {
  const seen = [];
  const fetchFn = async (url, init) => {
    seen.push(init?.method || "GET");
    const u = new URL(url);
    const key = u.pathname.replace(/^\/v[\d.]+\//, "") + (u.searchParams.get("aggregation") ? `:${u.searchParams.get("aggregation")}` : "") + (u.searchParams.get("event") ? `:${u.searchParams.get("event")}` : "");
    const page = Number(u.searchParams.get("page") || 0);
    const body = typeof routes[key] === "function" ? routes[key](page, u) : routes[key] ?? { data: [] };
    return { json: async () => body };
  };
  return { fetchFn, seen };
}
const paged = (items, size, base) => (page) => ({ data: items.slice(page * size, page * size + size), ...((page + 1) * size < items.length ? { paging: { next: `${base}?page=${page + 1}` } } : {}) });

test("30 account pixels over two pages are all read", async () => {
  const pixels = Array.from({ length: 30 }, (_, i) => ({ id: String(100000000000100 + i), name: `P${i}`, last_fired_time: "2020-01-01T00:00:00+0000" }));
  const { fetchFn } = fakeMeta({
    [PX]: { id: PX, name: "x", first_party_cookie_status: "first_party_cookie_enabled", enable_automatic_matching: true, automatic_matching_fields: ["em"] },
    "act_100000000000009/adspixels": paged(pixels, 25, "https://graph.facebook.com/v26.0/act_100000000000009/adspixels"),
  });
  const m = await collectMeta(makeGet("k", fetchFn), { pixel: PX, account: "100000000000009", now: NOW });
  assert.equal(m.account_pixels.length, 30);
});
test("250 ads over two pages are all judged", async () => {
  const ads = Array.from({ length: 250 }, (_, i) => ({ id: String(300000000000100 + i), name: `Ad ${i}`, adset_id: "1", effective_status: "ACTIVE", tracking_specs: [{ "action.type": ["offsite_conversion"], fb_pixel: [PX] }] }));
  ads.push({ id: "300000000000999", name: "Paused campaign", adset_id: "1", effective_status: "CAMPAIGN_PAUSED", tracking_specs: [] });
  const { fetchFn } = fakeMeta({ "act_100000000000009/ads": paged(ads, 200, "https://graph.facebook.com/v26.0/act_100000000000009/ads") });
  const got = await collectAds(makeGet("k", fetchFn), "100000000000009");
  assert.equal(got.ads.length, 250);
  const rows = judgeAds(normalize({ ...got, source: "test" }), ctx(), rules);
  assert.equal(rows.find((r) => r.check === "ad_tracking").found, "250 of 250");
});
test("an unknown reply shape gives the 'Meta changed this' fail", async () => {
  const { fetchFn } = fakeMeta({ [PX]: { id: PX }, [`${PX}/stats:event`]: { rows: [] } });
  const m = await collectMeta(makeGet("k", fetchFn), { pixel: PX, now: NOW });
  const rows = judgeMeta(normalize(m), ctx(), rules);
  assert.ok(rows.some((r) => r.check === "meta_changed" && r.mark === "fail"));
});
test("a non-GET request stops the run, and only GET is ever sent", async () => {
  const { fetchFn, seen } = fakeMeta({ [PX]: { id: PX } });
  const get = makeGet("k", fetchFn);
  await assert.rejects(() => get.request("https://graph.facebook.com/v26.0/x", "POST"), StopRun);
  await collectMeta(get, { pixel: PX, now: NOW });
  assert.ok(seen.length > 0 && seen.every((m) => m === "GET"));
});
test("a wrong key stops with a clear message that holds no part of the key", async () => {
  const key = "EA" + "A" + "examplekey".repeat(3) + "123"; // built here so no key-shaped text sits in the file
  const fetchFn = async () => ({ json: async () => ({ error: { code: 190, message: "Invalid OAuth access token" } }) });
  await assert.rejects(() => collectMeta(makeGet(key, fetchFn), { pixel: PX, now: NOW }), (e) => e instanceof StopRun && /refused the key/.test(e.message) && !e.message.includes(key));
  assert.equal(cutKey(`{"next":"https://x/?a=1&access_token=${key}&b=2","k":"${key}"}`, key).includes(key), false);
  assert.equal(cutKey(`token ${key} end`, ""), "token [redacted] end");
});

// Known-bad replays (test 10): the shapes of known faults, with made-up figures and ids.
test("known-bad: a double server send (12 vs 6, two connections) warns on both rows", () => {
  const rows = run((r) => { Object.assign(ev(r, "Purchase"), { browser_7d: 6, server_7d: 12 }); r.pixel.server_connections = ["Store platform", "Second server connection"]; });
  assert.equal(one(rows, "server_ratio"), "warn");
  assert.equal(one(rows, "server_connections"), "warn");
});
test("known-bad: Core setup on fails", () => assert.equal(one(run((r) => { r.pixel.core_setup = true; }), "core_setup"), "fail"));
test("known-bad: a second pixel firing Purchase on the store fails", () => {
  const rows = run((r) => { r.account_pixels = [{ id: OTHER, name: "Second pixel", hosts_7d: [{ host: "example-store.com", events: 900 }] }]; });
  assert.equal(one(rows, "stray_pixel", OTHER), "fail");
});

// Review fixes (2026-12-02): each one a case that used to give a false mark.
test("another pixel on an allow-listed shared Shopify host is info, not a stray", () => {
  const rows = run((r) => { r.pixel.allow_list = ["example-store.com", "shop.app", "admin.shopify.com"]; r.account_pixels = [{ id: OTHER, name: "Second", hosts_7d: [{ host: "shop.app", events: 9 }, { host: "admin.shopify.com", events: 2 }] }]; });
  assert.equal(one(rows, "stray_pixel", OTHER), "info");
});
test("values copied as shown are read: '96.2%', '6,120', '5.1K', 'Off', 'On'", () => {
  const rows = run((r) => { Object.assign(ev(r, "Purchase"), { browser_7d: "6,120", server_7d: "5.1K", match_quality: "9.3", dedup_browser_pct: "85%", server_match_pct: "96.2%" }); r.pixel.first_party_cookies = "Off"; r.pixel.track_events_without_code = "On"; });
  assert.equal(one(rows, "first_party_cookies"), "fail");
  assert.equal(one(rows, "track_without_code"), "pass");
  assert.equal(one(rows, "dedup", "Purchase"), "fail");
  assert.equal(one(rows, "server_match", "Purchase"), "pass");
  assert.equal(one(rows, "server_ratio"), "pass");
  assert.match(rows.find((x) => x.check === "funnel_event" && x.title.startsWith("Purchase")).found, /browser 6120, server 5100/);
});
test("a value that cannot be read becomes not read, never pass or fail", () => {
  const rows = run((r) => { Object.assign(ev(r, "Purchase"), { match_quality: "—", dedup_browser_pct: "n/a" }); r.pixel.first_party_cookies = "maybe"; r.pixel.last_fired_time = "yesterday"; r.pixel.server_connections = "Shopify"; });
  assert.equal(one(rows, "purchase_match_quality"), "not read");
  assert.equal(one(rows, "dedup", "Purchase"), "not read");
  assert.equal(one(rows, "first_party_cookies"), "not read");
  assert.equal(one(rows, "last_fired"), "not read");
  assert.equal(one(rows, "server_connections"), "pass"); // one connection written as plain text
});
test("every value may be wrapped as {value, source}, inside list items too", () => {
  const w = (value) => ({ value, source: "Ads Manager" });
  const rows = run((r) => {
    r.adsets = [{ id: w("200000000000001"), name: w("Prospecting"), pixel_id: w(PX), event: w("PURCHASE") }];
    r.ads = [{ id: w("300000000000001"), name: w("Video 1"), adset_id: w("200000000000001"), pixels: w([PX]) }];
    r.events = r.events.map((e) => ({ ...e, name: w(e.name) }));
    r.account_pixels = [{ id: w(OTHER), name: w("Old"), hosts_7d: w([]) }];
  });
  assert.deepEqual(rows.filter((x) => x.mark === "fail" || x.mark === "warn" || x.mark === "not read"), []);
});
test("an ad set whose pixel is a dataset name, and ads whose tracking was not read, read not read", () => {
  const rows = run((r) => { r.adsets.push({ id: "200000000000002", name: "Named", pixel_id: "Example Store Pixel", event: "PURCHASE" }); r.ads.push({ id: "300000000000002", name: "Unread", pixels: "not read" }); });
  assert.equal(one(rows, "adset_pixel", "Named"), "not read");
  assert.equal(one(rows, "ad_tracking", "not read"), "not read");
});
test("ads reporting to a pixel the user named are not failed", () => {
  const rows = run((r) => { r.ads.push({ id: "300000000000002", name: "Second store ad", pixels: [OTHER] }); }, ctx({ otherPixels: new Set([OTHER]) }));
  assert.equal(rows.filter((x) => x.check === "ad_tracking" && x.mark === "fail").length, 0);
});
test("figures that were not read show as not read lines instead of vanishing", () => {
  const rows = run((r) => { for (const e of r.events) { e.server_7d = "not read"; e.match_quality = null; } r.events = r.events.filter((e) => e.name !== "AddToCart"); });
  assert.equal(one(rows, "purchase_match_quality"), "not read");
  assert.equal(one(rows, "capi_sending"), "not read");
  assert.equal(one(rows, "funnel_event", "AddToCart"), "not read");
});
test("no store address: other pixels and the own pixel's websites are not read, not info", () => {
  const rows = run((r) => { r.account_pixels = [{ id: OTHER, name: "Second", hosts_7d: [{ host: "example-store.com", events: 5 }] }]; }, ctx({ store: null }));
  assert.equal(one(rows, "stray_pixel", OTHER), "not read");
  assert.equal(one(rows, "own_pixel_outside"), "not read");
});
test("the user's own pixel listed among the account's pixels is not a stray", () => {
  const rows = run((r) => { r.account_pixels.push({ id: PX, name: "Mine", hosts_7d: [{ host: "example-store.com", events: 5 }] }); });
  assert.equal(rows.filter((x) => x.check === "stray_pixel" && x.title.includes(PX)).length, 0);
});
test("a diagnostic without a title does not crash", () => assert.equal(one(run((r) => { r.pixel.diagnostics = [{ fix: "Do something" }]; }), "diagnostic"), "warn"));
test("an address that tries to change the method is refused, before anything is sent", async () => {
  const { fetchFn, seen } = fakeMeta({});
  await assert.rejects(() => makeGet("k", fetchFn).request("https://graph.facebook.com/v26.0/act_1/ads?method=post"), StopRun);
  assert.equal(seen.length, 0);
});
test("a reply that is not JSON reads not read (an outage), not 'Meta changed this'", async () => {
  const fetchFn = async () => ({ status: 503, json: async () => { throw new Error("html"); } });
  const m = await collectMeta(makeGet("k", fetchFn), { pixel: PX, now: NOW });
  const rows = judgeMeta(normalize(m), ctx(), rules);
  assert.ok(!rows.some((r) => r.check === "meta_changed"));
  assert.ok(rows.some((r) => r.check === "read_error" && /503/.test(r.found)));
});

// Review round 2 fixes (2026-12-02).
test("decimal commas and dotted thousands are read as shown: '7,9' warns, '64,3 %' fails Purchase, '2.418' is 2418", () => {
  const rows = run((r) => { Object.assign(ev(r, "Purchase"), { match_quality: "7,9", dedup_browser_pct: "64,3 %", server_7d: "2.418", browser_7d: "2.300" }); });
  assert.equal(one(rows, "purchase_match_quality"), "warn");
  assert.equal(one(rows, "dedup", "Purchase"), "fail");
  assert.match(rows.find((x) => x.check === "server_ratio").found, /Server 2418, browser 2300/);
});
test("a share above 100 or a score above 10 is not read", () => {
  const rows = run((r) => { Object.assign(ev(r, "Purchase"), { match_quality: 91, server_match_pct: 974 }); });
  assert.equal(one(rows, "purchase_match_quality"), "not read");
  assert.equal(one(rows, "server_match", "Purchase"), "not read");
});
test("lists written as comma text, or with wrapped items, are read item by item", () => {
  const w = (value) => ({ value, source: "Events Manager" });
  const rows = run((r) => {
    r.pixel.auto_matching_fields = "em, ph, fn, ln, ge, ct, st, zp, country, db, external_id";
    r.pixel.allow_list = [w("example-store.com"), w("shop.app")];
    r.pixel.diagnostics = [w("Confirm domains that belong to you")];
    r.account_pixels = [{ id: OTHER, name: "Second", hosts_7d: [w("example-store.com")] }];
    r.ads.push({ id: "300000000000002", name: "Two pixels", pixels: `${PX}, ${OTHER}` });
  });
  assert.equal(one(rows, "auto_matching"), "pass");
  assert.equal(one(rows, "diagnostic"), "info");
  assert.equal(one(rows, "stray_pixel", OTHER), "fail");
  assert.match(rows.find((x) => x.check === "allow_list").found, /example-store\.com, shop\.app/);
  assert.equal(rows.filter((x) => x.check === "ad_tracking" && x.mark === "fail").length, 0);
});
test("event-id lines stay when a count is not read: judged when both shares were read, not read otherwise", () => {
  const rows = run((r) => { ev(r, "Purchase").browser_7d = "not read"; ev(r, "Purchase").dedup_browser_pct = 80; for (const e of r.events) e.server_7d = "not read"; });
  assert.equal(one(rows, "dedup", "Purchase"), "fail");
  assert.equal(one(rows, "server_match", "Purchase"), "pass");
  assert.equal(one(rows, "capi_sending"), "not read");
});
test("Purchase browser events with no event id while the server count is not read: not read", () => {
  const rows = run((r) => { Object.assign(ev(r, "Purchase"), { dedup_browser_pct: 0, server_7d: "not read" }); });
  assert.equal(one(rows, "event_id", "Purchase"), "not read");
});
test("Conversions API 'not sending' needs every funnel server count; a partial read of zeros is not read", () => {
  const rows = run((r) => { for (const e of r.events) e.server_7d = 0; ev(r, "Purchase").server_7d = "not read"; });
  assert.equal(one(rows, "capi_sending"), "not read");
});
test("no ad's tracking read: no pass on 0 of 0", () => {
  const rows = run((r) => { r.ads = [{ id: "300000000000001", name: "Video 1", pixels: "not read" }]; });
  assert.equal(rows.filter((x) => x.check === "ad_tracking" && x.mark === "pass").length, 0);
});
test("ad sets whose pixel ids were not read are not counted as '0 of N' on your pixel", () => {
  const rows = run((r) => { r.adsets = [{ id: "200000000000002", name: "Named", pixel_id: "Example Store Pixel", event: "PURCHASE" }]; });
  assert.ok(!rows.some((x) => x.title === "Active conversion ad sets"));
});
test("a date without a year is not read, and null items in lists do not crash", () => {
  const rows = run((r) => { r.pixel.last_fired_time = "Dec 1"; r.events.push(null); r.adsets.push(null); r.ads.push(null); r.pixel.hosts_7d.push(null); });
  assert.equal(one(rows, "last_fired"), "not read");
});

test("an ad set written as 'not read' (pixel or event) reads not read, never 'not a conversion ad set'", () => {
  const rows = run((r) => { r.adsets = [{ id: "200000000000002", name: "Unread pixel", pixel_id: "not read", event: "PURCHASE" }, { id: "200000000000003", name: "Unread event", pixel_id: PX, event: { value: "not read", source: "Ads Manager" } }]; });
  assert.equal(one(rows, "adset_pixel", "Unread pixel"), "not read");
  assert.equal(one(rows, "adset_pixel", "Unread event"), "not read");
  assert.ok(!rows.some((x) => x.check === "adset_no_promoted"));
});
test("an ad whose tracking pixel is a dataset name or 'not read' reads not read, never fail", () => {
  const rows = run((r) => { r.ads = [{ id: "300000000000001", name: "Named", pixels: ["Example Store Pixel"] }, { id: "300000000000002", name: "Unread", pixels: ["not read"] }]; });
  assert.equal(rows.filter((x) => x.check === "ad_tracking" && x.mark === "fail").length, 0);
  assert.match(rows.find((x) => x.check === "ad_tracking" && x.mark === "not read").found, /2 ads/);
});
test("a page link that leaves graph.facebook.com is refused, so the key is never sent elsewhere", async () => {
  const seen = [];
  const fetchFn = async (url) => { seen.push(new URL(url).host); return { json: async () => ({ data: [{ id: "1" }], paging: { next: "https://evil.example/next" } }) }; };
  const m = await collectMeta(makeGet("k", fetchFn), { pixel: PX, account: "100000000000009", now: NOW });
  assert.ok(seen.every((h) => h === "graph.facebook.com"));
  assert.ok(m.problems.some((p) => p.changed && /away from graph/.test(p.message)));
});

// Review round 3 fixes (2026-12-02).
test("'Not read' in any case, labels and records in list fields read not read, never a mark", () => {
  const a = run((r) => { r.pixel.auto_matching_fields = "Not read"; });
  assert.equal(one(a, "auto_matching"), "not read");
  const b = run((r) => { r.pixel.auto_matching_fields = ["Email", "Phone"]; });
  assert.equal(one(b, "auto_matching"), "not read");
  const c = run((r) => { r.pixel.auto_matching_fields = ["EM", "PH", "FN", "LN", "GE", "CT", "ST", "ZP", "COUNTRY", "DB", "EXTERNAL_ID"]; });
  assert.equal(one(c, "auto_matching"), "pass");
  const d = run((r) => { r.pixel.server_connections = [{ name: "A" }, { name: "B" }]; });
  assert.equal(one(d, "server_connections"), "not read");
  const e = run((r) => { r.pixel.server_connections = "NOT READ"; });
  assert.equal(one(e, "server_connections"), "not read");
  const f = run((r) => { r.ads = [{ id: "300000000000001", name: "Records", pixels: [{ id: PX }] }]; });
  assert.equal(f.filter((x) => x.check === "ad_tracking" && x.mark === "fail").length, 0);
});
test("a zero beside an unread count is not read; Purchase missing from the file keeps its checks as not read", () => {
  const a = run((r) => { Object.assign(ev(r, "AddToCart"), { browser_7d: 0, server_7d: "not read" }); });
  assert.equal(one(a, "funnel_event", "AddToCart"), "not read");
  const b = run((r) => { r.events = r.events.filter((e) => e.name !== "Purchase"); });
  assert.equal(one(b, "dedup", "Purchase"), "not read");
  assert.equal(one(b, "server_ratio"), "not read");
});
test("hosts written as an address or one comma text, own ids with spaces, odd diagnostics, lower-case event names", () => {
  const a = run((r) => { r.account_pixels = [{ id: ` ${OTHER} `, name: "Second", hosts_7d: "https://www.example-store.com/, outside-site.net" }]; });
  assert.equal(one(a, "stray_pixel", OTHER), "fail");
  const b = run((r) => { r.account_pixels.push({ id: ` ${PX}`, name: "Mine", hosts_7d: ["example-store.com"] }); });
  assert.equal(b.filter((x) => x.check === "stray_pixel" && x.title.includes(PX)).length, 0);
  const c = run((r) => { r.pixel.diagnostics = ["No errors at this time"]; });
  assert.equal(one(c, "diagnostic"), "pass");
  assert.equal(one(run((r) => { r.pixel.diagnostics = [null, "not read"]; }), "diagnostic"), "not read");
  const d = run((r) => { r.pixel.diagnostics = ["Confirm domains that belong to you, and a missing currency"]; });
  assert.equal(one(d, "diagnostic"), "warn");
  const e = run((r) => { ev(r, "Purchase").name = "purchase"; });
  assert.equal(one(e, "purchase_match_quality"), "pass");
});
test("automatic events not read gives a check-by-hand line", () => assert.equal(one(run((r) => { r.pixel.automatic_events = "not read"; }), "automatic_events"), "not read"));
test("odd top-level input does not crash: problems as a number, pixel as text", () => {
  const raw = example(); raw.problems = 5; raw.pixel.name = { value: "x" };
  assert.ok(judgeMeta(normalize(raw), ctx(), rules).length > 0);
});
test("round 3: a count written as 2.418 (a number) is not read; 'None' connections is an empty list; myshopify.com on the allow list is not the store", () => {
  const a = run((r) => { ev(r, "AddToCart").browser_7d = 2.418; ev(r, "AddToCart").server_7d = "not read"; });
  assert.equal(one(a, "funnel_event", "AddToCart"), "not read");
  assert.equal(one(run((r) => { r.pixel.server_connections = "None"; }), "server_connections"), "info");
  const c = run((r) => { r.pixel.allow_list = ["example-store.com", "myshopify.com"]; r.account_pixels = [{ id: OTHER, name: "Other", hosts_7d: [{ host: "another-store.myshopify.com", events: 9 }] }]; });
  assert.equal(one(c, "stray_pixel", OTHER), "info");
  assert.equal(one(run((r) => { r.pixel.allow_list = "not read"; }), "allow_list"), "not read");
});

// Review round 4 fixes (2026-12-02).
test("placeholders read not read: 'n/a' connections, 'unknown' allow list, a dash", () => {
  assert.equal(one(run((r) => { r.pixel.server_connections = "n/a"; }), "server_connections"), "not read");
  assert.equal(one(run((r) => { r.pixel.allow_list = "unknown"; }), "allow_list"), "not read");
  assert.equal(one(run((r) => { r.pixel.server_connections = "—"; }), "server_connections"), "not read");
});
test("a list of records holding 'not read' is not read, never 'none'", () => {
  const a = run((r) => { r.account_pixels = ["not read"]; });
  assert.equal(one(a, "stray_pixel"), "not read");
  const b = run((r) => { r.adsets = ["not read"]; r.ads = [null]; });
  assert.equal(one(b, "adset_pixel"), "not read");
  assert.equal(one(b, "ad_tracking"), "not read");
  const c = run((r) => { r.account_pixels = [{ id: OTHER, name: "Second", hosts_7d: ["not read"] }]; });
  assert.equal(one(c, "stray_pixel", OTHER), "not read");
});
test("wrapped comma text of hosts is split", () => {
  const rows = run((r) => { r.account_pixels = [{ id: OTHER, name: "Second", hosts_7d: { value: "example-store.com, outside-site.net", source: "Meta connector" } }]; });
  assert.equal(one(rows, "stray_pixel", OTHER), "fail");
});
test("an odd Meta reply (a bucket without data, web as an object) gives 'Meta changed this', never a crash", async () => {
  const { fetchFn } = fakeMeta({ [PX]: { id: PX }, [`${PX}/stats:event`]: { data: [{ start_time: "2026-01-15T10:00:00+0000" }] }, dataset_quality: { web: {} } });
  const m = await collectMeta(makeGet("k", fetchFn), { pixel: PX, now: NOW });
  assert.ok(judgeMeta(normalize(m), ctx(), rules).some((r) => r.check === "meta_changed" && r.mark === "fail"));
});

test("no event list at all: the Purchase and Conversions API checks read not read, never vanish", () => {
  const rows = run((r) => { r.events = "not read"; });
  for (const c of ["purchase_match_quality", "capi_sending", "server_ratio"]) assert.equal(one(rows, c), "not read");
});
test("hourly counts not read on the key path: last fired is not read (Meta's own time lags a day)", async () => {
  const { fetchFn } = fakeMeta({ [PX]: { id: PX, last_fired_time: "2026-01-14T23:59:00+0000" }, [`${PX}/stats:event`]: { error: { code: 100, message: "x" } } });
  const m = await collectMeta(makeGet("k", fetchFn), { pixel: PX, now: NOW });
  assert.equal(one(judgeMeta(normalize(m), ctx(), rules), "last_fired"), "not read");
});
test("'no-reply.com' is a domain, not 'no'; 'No active diagnostics' is none", () => {
  assert.match(run((r) => { r.pixel.allow_list = "no-reply.com"; }).find((x) => x.check === "allow_list").found, /no-reply.com/);
  assert.equal(one(run((r) => { r.pixel.diagnostics = ["No active diagnostics"]; }), "diagnostic"), "pass");
});

// Review round 5 fixes (2026-12-02).
test("diagnostics written as records holding nothing read are not read, never a pass", () => {
  assert.equal(one(run((r) => { r.pixel.diagnostics = [{ title: "not read", fix: "not read" }]; }), "diagnostic"), "not read");
  assert.equal(one(run((r) => { r.pixel.diagnostics = [{}]; }), "diagnostic"), "not read");
});
test("dashes are placeholders: '--' and '-' read not read, never a value or 'none'", () => {
  assert.equal(one(run((r) => { r.pixel.server_connections = "--"; }), "server_connections"), "not read");
  assert.equal(one(run((r) => { r.pixel.auto_matching_fields = "-"; }), "auto_matching"), "not read");
  assert.equal(run((r) => { r.ads = [{ id: "300000000000001", name: "Dash", pixels: "-" }]; }).filter((x) => x.check === "ad_tracking" && x.mark === "fail").length, 0);
});
test("a null item in Meta's list of account pixels gives 'Meta changed this', not a crash", async () => {
  const { fetchFn } = fakeMeta({ [PX]: { id: PX }, "act_100000000000009/adspixels": { data: [null] } });
  const m = await collectMeta(makeGet("k", fetchFn), { pixel: PX, account: "100000000000009", now: NOW });
  assert.ok(judgeMeta(normalize(m), ctx(), rules).some((r) => r.check === "meta_changed"));
});
test("a host record whose host was not read makes that pixel's websites not read", () => {
  assert.equal(one(run((r) => { r.account_pixels = [{ id: OTHER, name: "Second", hosts_7d: [{ host: "not read", events: 5 }] }]; }), "stray_pixel", OTHER), "not read");
});
test("['None'] is none; 'not read (browser only)' is not read; a date without a time is not read", () => {
  assert.equal(one(run((r) => { r.pixel.server_connections = ["None"]; }), "server_connections"), "info");
  assert.equal(one(run((r) => { r.pixel.server_connections = "not read (browser only)"; }), "server_connections"), "not read");
  assert.equal(one(run((r) => { r.pixel.last_fired_time = "2026-01-15"; }), "last_fired"), "not read");
});

// After round 6, on probed Meta replies (2026-12-02).
test("a quiet pixel's empty match-quality reply ({}) is no data yet: not read, not 'Meta changed this'", async () => {
  const { fetchFn } = fakeMeta({ [PX]: { id: PX, first_party_cookie_status: "empty" }, dataset_quality: {} });
  const rows = judgeMeta(normalize(await collectMeta(makeGet("k", fetchFn), { pixel: PX, now: NOW })), ctx(), rules);
  assert.ok(!rows.some((r) => r.check === "meta_changed"));
  assert.equal(one(rows, "first_party_cookies"), "not read");
});
