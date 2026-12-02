// Meta side of the pixel checker: fetch with a key (GET only) or take meta-input.json, then judge against rules.json.
export const API = "v26.0"; // newest version Meta served on 2026-12-02; higher numbers were answered as v26.0
export const NR = "not read";

export class StopRun extends Error {}   // the whole run stops (wrong key, a non-GET request)
export class ShapeError extends Error {} // Meta's reply no longer looks as expected
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The one door to Meta. Anything but GET stops the run: some read keys can also write.
export function makeGet(token, fetchFn = globalThis.fetch, waitMs = 60000) {
  const withKey = (u) => (u.includes("access_token=") ? u : `${u}${u.includes("?") ? "&" : "?"}access_token=${encodeURIComponent(token)}`);
  async function request(url, method = "GET") {
    if (method !== "GET" || /[?&]method=/i.test(url)) throw new StopRun(`Stopped: the checker only reads from Meta, and a ${method !== "GET" ? method : "method-changing"} request was attempted`);
    for (let attempt = 1; ; attempt++) {
      let r;
      try { r = await fetchFn(withKey(url), { method: "GET" }); }
      catch (e) { if (attempt >= 3) throw new Error(`network error: ${e.cause?.code || e.message}`); await sleep(2000 * attempt); continue; }
      const j = await r.json().catch(() => null);
      if (!j || typeof j !== "object") { // an outage page, not data: try twice more, then say so
        if (attempt < 3) { await sleep(2000 * attempt); continue; }
        throw new Error(`Meta answered with status ${r.status ?? "unknown"} and no data; try again later`);
      }
      if (!j.error) return j;
      const c = j.error.code;
      if (c === 190 || c === 102) throw new StopRun("Meta refused the key (wrong, expired or revoked). Make a new one as the README says, with ads_read only.");
      if ([1, 2].includes(c) && attempt < 3) { await sleep(2000 * attempt); continue; } // Meta's "unknown" and "temporary" errors
      if ([4, 17, 32, 613, 80004].includes(c) && attempt < 3) { await sleep(waitMs); continue; } // Meta's rate limits: wait and retry
      throw new Error(`Meta error ${c}: ${j.error.message}`);
    }
  }
  const base = (p) => `https://graph.facebook.com/${API}/${p}`;
  return {
    request,
    one: (p) => request(base(p)),
    all: async (p) => { // every list reply follows paging.next to the end
      const out = [];
      for (let url = base(p), pages = 0; url && pages < 500; pages++) {
        const j = await request(url);
        if (!Array.isArray(j.data)) throw new ShapeError(`${p.split("?")[0]}: no data list in the reply`);
        out.push(...j.data);
        url = j.paging?.next || null;
        if (url && !url.startsWith("https://graph.facebook.com/")) throw new ShapeError("a page link points away from graph.facebook.com"); // the key goes only there
      }
      return out;
    },
  };
}

const bucketsSum = (buckets) => { // stats replies: [{start_time, data:[{value, count}]}] -> {value: total}
  const t = {};
  for (const b of buckets) { if (!Array.isArray(b.data)) throw new ShapeError("stats bucket without data"); for (const d of b.data) t[d.value] = (t[d.value] || 0) + Number(d.count || 0); }
  return t;
};

// Key path: read everything Meta's API gives, in the same shape the AI writes into meta-input.json.
export async function collectMeta(get, { pixel, account, now = Date.now() }) {
  const since = Math.floor(now / 1000) - 7 * 86400;
  const m = { source: "Meta API (key)", pixel: { id: pixel }, events: NR, account_pixels: NR, problems: [] };
  const attempt = async (what, fn) => {
    try { return await fn(); } catch (e) { if (e instanceof StopRun) throw e; m.problems.push({ what, changed: e instanceof ShapeError, message: e.message }); return undefined; }
  };
  const px = await attempt("pixel settings", async () => {
    const p = await get.one(`${pixel}?fields=name,last_fired_time,first_party_cookie_status,enable_automatic_matching,automatic_matching_fields`);
    if (p.id === undefined) throw new ShapeError("pixel reply without id");
    return p;
  });
  if (px) Object.assign(m.pixel, {
    name: px.name ?? NR,
    last_fired_time: px.last_fired_time ?? NR,
    // on or off only; any other status Meta may send (for example "empty") is not read, never a fail
    first_party_cookies: px.first_party_cookie_status === "first_party_cookie_enabled" ? true : px.first_party_cookie_status === "first_party_cookie_disabled" ? false : NR,
    auto_matching: px.enable_automatic_matching ?? NR,
    auto_matching_fields: px.automatic_matching_fields ?? NR,
  });
  const hourly = await attempt("event counts", () => get.all(`${pixel}/stats?aggregation=event&start_time=${since}&limit=500`));
  // last_fired_time updates about once a day (seen 2026-12-02): without the hourly counts it would wrongly warn on a
  // healthy pixel, so it is not read; with them, the newest hour with events counts too
  if (!hourly) m.pixel.last_fired_time = NR;
  {
    const newest = (hourly || []).filter((b) => Array.isArray(b?.data) && b.data.some((d) => d?.count > 0)).map((b) => b.start_time).sort().at(-1);
    if (newest && (!px?.last_fired_time || Date.parse(newest) > Date.parse(px.last_fired_time))) m.pixel.last_fired_time = newest;
    // every reading of Meta's reply sits inside attempt(): an odd shape is a "Meta changed this" line, never a crash
    const names = hourly ? (await attempt("event names", async () => Object.keys(bucketsSum(hourly)))) || [] : [];
    const quality = await attempt("match quality", () => get.one(`dataset_quality?dataset_id=${pixel}&fields=web{event_name,event_match_quality,dedupe_key_feedback,event_coverage,data_freshness}`));
    // A quiet pixel's reply is {} (seen 2026-12-02 on a pixel silent for weeks): no data yet, not a changed reply
    if (quality && quality.web !== undefined && !Array.isArray(quality.web)) m.problems.push({ what: "match quality", changed: true, message: "no web list in the reply" });
    const q = Object.fromEntries((Array.isArray(quality?.web) ? quality.web : []).filter((e) => e && typeof e === "object").map((e) => [e.event_name, e]));
    const funnel = ["PageView", "ViewContent", "AddToCart", "InitiateCheckout", "Purchase"];
    m.events = [];
    for (const name of [...new Set([...funnel, ...names, ...Object.keys(q)])]) {
      const src = await attempt(`${name} browser and server counts`, () => get.all(`${pixel}/stats?aggregation=event_source&event=${encodeURIComponent(name)}&start_time=${since}&limit=500`));
      const t = src ? await attempt(`${name} browser and server counts`, async () => bucketsSum(src)) : null;
      const e = q[name];
      const feedback = Array.isArray(e?.dedupe_key_feedback) ? e.dedupe_key_feedback : null;
      const idKey = feedback?.find((d) => d?.dedupe_key === "event_id");
      const pctOf = (o) => (o?.percentage === undefined || o.percentage === null || o.percentage === "" ? null : Number(o.percentage)); // Number(null) would be a false 0%
      const noIds = !!feedback && feedback.length > 0 && !idKey; // Meta lists match keys for this event, none is an event id
      m.events.push({
        name,
        browser_7d: t ? t.BROWSER || 0 : NR,
        server_7d: t ? t.SERVER || 0 : NR,
        match_quality: e?.event_match_quality?.composite_score ?? null,
        match_keys: Object.fromEntries((Array.isArray(e?.event_match_quality?.match_key_feedback) ? e.event_match_quality.match_key_feedback : []).filter(Boolean).map((k) => [k.identifier, pctOf(k.coverage)])),
        dedup_browser_pct: idKey ? pctOf(idKey.browser_events_with_dedupe_key) : noIds ? 0 : null,
        dedup_server_pct: idKey ? pctOf(idKey.server_events_with_dedupe_key) : noIds ? 0 : null,
        server_match_pct: idKey ? pctOf(idKey.overall_browser_coverage_from_dedupe_key) : noIds ? 0 : null,
      });
    }
  }
  const hostsOf = async (id, withPurchases) => {
    const all = bucketsSum(await get.all(`${id}/stats?aggregation=host&start_time=${since}&limit=500`));
    const pur = withPurchases ? bucketsSum(await get.all(`${id}/stats?aggregation=host&event=Purchase&start_time=${since}&limit=500`)) : {};
    return Object.entries(all).map(([host, events]) => ({ host, events, purchases: withPurchases ? pur[host] || 0 : null }));
  };
  const own = await attempt("websites the pixel fired on", () => hostsOf(pixel, true));
  m.pixel.hosts_7d = own ?? NR;
  if (account) {
    const list = await attempt("pixels on the ad account", () => get.all(`act_${String(account).replace(/^act_/, "")}/adspixels?fields=id,name,last_fired_time&limit=100`));
    if (list) {
      m.account_pixels = [];
      const records = list.filter((x) => x && typeof x === "object");
      if (records.length < list.length) m.problems.push({ what: "pixels on the ad account", changed: true, message: "the list held items that are not pixels" });
      for (const p of records) {
        if (p.id === pixel) continue;
        // last_fired_time lags up to a day: older than 8 days means no fires in the 7-day window
        const quiet = !!p.last_fired_time && Date.parse(p.last_fired_time) < now - 8 * 86400000;
        const hosts = quiet ? [] : await attempt(`websites pixel ${p.id} fired on`, () => hostsOf(p.id, false));
        m.account_pixels.push({ id: p.id, name: p.name, last_fired_time: p.last_fired_time ?? null, hosts_7d: hosts ?? NR });
      }
    }
  }
  // Settings only Events Manager shows: the AI reads them in a signed-in browser, else they stay "not read".
  for (const k of ["core_setup", "automatic_events", "track_events_without_code", "allow_list", "server_connections", "diagnostics"]) m.pixel[k] = NR;
  return m;
}

// Both paths end here: every value becomes {value, source}; "not read" (any case) becomes value null, and so do
// the placeholders an AI may copy instead ("n/a", "unknown", "?", a long dash, "not set up").
const isNR = (x) => typeof x === "string" && (/^\s*not read\b/i.test(x) || /^\s*(n\/?a|unknown|\?+|—|–|not set up|not connected|not shown|not available)\s*$/i.test(x)); // "not read (browser only)" too
const wrap = (x, src) => {
  if (x && typeof x === "object" && !Array.isArray(x) && "value" in x) {
    return x.value === undefined || x.value === null || isNR(x.value) ? { value: null, source: NR } : { value: x.value, source: x.source || src };
  }
  return x === undefined || x === null || isNR(x) ? { value: null, source: NR } : { value: x, source: src };
};
const un = (x) => wrap(x, "").value;
// The AI copies values as shown ("88.4%", "64,3 %", "6,120", "6.120", "10.5K", "On"); a value that does not fit
// its kind becomes not read, never a mark.
const COUNT = (x) => { // whole numbers: thousands may be grouped with , . ' or a space
  if (typeof x === "number") return Number.isInteger(x) && x >= 0 ? x : null; // 2.418 written as a number is not a count
  const s = String(x).trim().replace(/[\s ]/g, "");
  let m = s.match(/^(\d+(?:[.,]\d+)?)([kKmM])$/);
  if (m) return Math.round(Number(m[1].replace(",", ".")) * (/k/i.test(m[2]) ? 1e3 : 1e6));
  if (/^\d{1,3}([.,']\d{3})+$/.test(s)) return Number(s.replace(/[.,']/g, ""));
  return /^\d+$/.test(s) ? Number(s) : null;
};
const DEC = (max) => (x) => { // a share or a score: the decimal mark may be . or ,
  const n = typeof x === "number" ? x : (() => { const s = String(x).trim().replace(/[\s %]/g, ""); return /^\d+(?:[.,]\d+)?$/.test(s) ? Number(s.replace(",", ".")) : NaN; })();
  return Number.isFinite(n) && n >= 0 && n <= max ? n : null;
};
const BOOL = (x) => (typeof x === "boolean" ? x : /^(on|true|yes)$/i.test(String(x).trim()) ? true : /^(off|false|no)$/i.test(String(x).trim()) ? false : null);
const LIST = (x) => (Array.isArray(x) ? x : typeof x === "string" && x.trim() ? [x] : null);
// A list of short texts (matching options, domains, connections, pixel ids): comma text split, items unwrapped.
// Any item that is not a text or a number (a record, "not read") makes the whole list not read.
const hasWord = (s) => /[\p{L}\p{N}]/u.test(String(s)); // "-", "--", "..." carry no value: a placeholder
const STRS = (x) => { if (typeof x === "string" && /^\s*(none|off|no)\s*$/i.test(x)) return []; // "None", "Off", "No": an empty list (not "no-reply.com")
  const l = Array.isArray(x) ? x : typeof x === "string" && x.trim() ? x.split(",") : null;
  if (!l) return null;
  const items = l.map((i) => (isNR(i) ? null : un(i)));
  if (items.some((i) => i === null || (typeof i !== "string" && typeof i !== "number") || (String(i).trim() && !hasWord(i)))) return null;
  const out = items.map((i) => String(i).trim()).filter(Boolean);
  if (out.length === 1 && /^(none|off|no)$/i.test(out[0])) return []; // ["None"] is the same as "None"
  return out.length || !l.length ? out : null; }; // [""] is not a list of nothing: not read
// The matching options as Meta's codes; a label, a record or an unknown code makes the list not read.
const MATCH_KEYS = ["em", "ph", "fn", "ln", "ge", "ct", "st", "zp", "country", "db", "external_id"];
const MATCH = (x) => { const l = STRS(x); if (!l) return null; const k = l.map((i) => i.toLowerCase()); return k.every((i) => MATCH_KEYS.includes(i)) ? k : null; };
const TIME = (x) => (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(String(x)) && !Number.isNaN(Date.parse(x)) ? String(x) : null); // a full date and time, as Meta writes it
const TEXT = (x) => (typeof x === "string" || typeof x === "number" ? String(x).trim() : null);
const typed = (x, src, kind) => { const w = wrap(x, src); if (w.value === null) return w; const v = kind(w.value); return v === null ? { value: null, source: NR } : { value: v, source: w.source }; };
// Lists of records: each item unwrapped. An item that is "not read" or empty makes the whole list not read
// (a list that lost an item is not "none"); a stray text in a list of records is dropped.
const listOf = (x, src, fn, records = true) => { const w = typed(x, src, LIST); if (!w.value) return { value: null, source: NR };
  if (w.value.some((i) => un(i) === null)) return { value: null, source: NR };
  const items = w.value.map((i) => ({ item: un(i), source: i?.source || w.source })).filter(({ item }) => !records || typeof item === "object");
  const out = items.map(({ item, source }) => fn(item, source));
  return out.some((o) => o === null) ? { value: null, source: NR } : { value: out, source: w.source }; }; // an item that could not be read: the list is not read
// A website as Meta lists it: a bare host; an address copied with https:// or a path is cut to its host.
const cleanHost = (h) => h.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/[/:?#].*$/, "");
const hostItem = (h) => { const host = typeof h === "string" ? h : TEXT(un(h.host));
  return host && !isNR(host) ? { host: cleanHost(host), events: typeof h === "object" ? COUNT(un(h.events) ?? NaN) : null, purchases: typeof h === "object" ? COUNT(un(h.purchases) ?? NaN) : null } : null; };
const hostList = (x) => { const v = un(x); return typeof v === "string" ? v.split(",") : x; }; // one comma text, wrapped or not, becomes one host each
// Diagnostics: a list with any item that is "not read" or empty is not read as a whole, like every other list.
const diagUnread = (i) => { const v = un(i); if (v === null) return true;
  if (typeof v === "object" && !Array.isArray(v)) return ![un(v.title), un(v.name), un(v.fix)].some((t) => t !== null && hasWord(t)); // a record with nothing read in it
  return !hasWord(v); };
const DIAGS = (x) => { const l = LIST(x); return l && !l.some(diagUnread) ? l : null; };
const KINDS = { name: TEXT, last_fired_time: TIME, first_party_cookies: BOOL, auto_matching: BOOL, auto_matching_fields: MATCH, core_setup: BOOL, automatic_events: BOOL, track_events_without_code: BOOL, allow_list: STRS, server_connections: STRS, diagnostics: DIAGS };
const EVENT_KINDS = { browser_7d: COUNT, server_7d: COUNT, match_quality: DEC(10), dedup_browser_pct: DEC(100), dedup_server_pct: DEC(100), server_match_pct: DEC(100) };
// Event names as Meta spells them, whatever the case or spacing the AI copied ("purchase", "Add to cart").
const KNOWN_EVENTS = ["PageView", "ViewContent", "AddToCart", "InitiateCheckout", "Purchase", "AddPaymentInfo", "Search", "Lead", "CompleteRegistration", "AddToWishlist", "Subscribe", "Contact"];
const eventName = (n) => { if (!n) return "?"; const k = n.replace(/[\s_-]/g, "").toLowerCase(); return KNOWN_EVENTS.find((e) => e.toLowerCase() === k) || n; };

export function normalize(raw) {
  if (!raw) return null;
  const src = raw.source || "meta-input.json";
  const p = raw.pixel && typeof raw.pixel === "object" ? raw.pixel : {};
  const pixel = { id: String(un(p.id) ?? "").trim() };
  for (const [k, kind] of Object.entries(KINDS)) pixel[k] = typed(p[k], src, kind);
  pixel.hosts_7d = listOf(hostList(p.hosts_7d), src, hostItem, false);
  const events = listOf(raw.events, src, (e, s) => {
    const o = { name: eventName(TEXT(un(e.name))), source: s };
    for (const [k, kind] of Object.entries(EVENT_KINDS)) o[k] = typed(e[k], s, kind);
    o.match_keys = e.match_keys || {};
    return o;
  });
  const account_pixels = listOf(raw.account_pixels, src, (a, s) => ({ id: String(un(a.id) ?? "").trim(), name: TEXT(un(a.name)) || "", source: s, hosts_7d: listOf(hostList(a.hosts_7d), s, hostItem, false) }));
  // A pixel id must be the number; a dataset name copied from a page is not read.
  const said = (x) => isNR(x) || (x && typeof x === "object" && isNR(x.value)); // the AI wrote "not read"
  const pixelId = (x) => { if (said(x)) return NR; const v = un(x); return v === null ? null : /^\d+$/.test(String(v).trim()) ? String(v).trim() : NR; };
  // An ad's pixels must all be pixel numbers; a dataset name, a record or "not read" makes that ad not read.
  const adPixels = (l) => (l && l.every((p) => /^\d+$/.test(p)) ? l : null);
  const adsets = listOf(raw.adsets, src, (a, s) => ({ id: String(un(a.id)), name: TEXT(un(a.name)) || String(un(a.id)), pixel_id: pixelId(a.pixel_id), event: said(a.event) ? NR : TEXT(un(a.event)), source: s }));
  const ads = listOf(raw.ads, src, (a, s) => ({ id: String(un(a.id)), name: TEXT(un(a.name)) || String(un(a.id)), adset_id: TEXT(un(a.adset_id)), pixels: adPixels(said(a.pixels) ? null : typed(a.pixels, s, STRS).value), source: s }));
  return { source: src, pixel, events, account_pixels, adsets, ads, problems: Array.isArray(raw.problems) ? raw.problems.filter((p) => p && typeof p === "object") : [] };
}

// Which websites count as the store. Shared Shopify hosts count for the user's own pixel but never by themselves make a stray.
export function storeHosts({ store, shop, allowList = [], extra = [] }, rules) {
  const clean = (h) => String(h).toLowerCase().replace(/^https?:\/\//, "").replace(/[/:].*$/, "").replace(/^www\./, "");
  const root = store ? clean(store) : null;
  // A platform-wide domain on the allow list ("myshopify.com") would make every store "yours": left out.
  const platform = ["myshopify.com", "shopify.com", "shopifypreview.com", "shop.app"];
  const own = new Set([root, ...(shop ? [clean(shop)] : []), ...allowList.map(clean).filter((d) => !platform.includes(d)), ...extra.map(clean)].filter(Boolean));
  const translated = root ? [root, `www.${root}`].map((d) => `${d.replace(/-/g, "--").replace(/\./g, "-")}.translate.goog`) : [];
  const under = (h, d) => h === d || h.endsWith(`.${d}`);
  const shared = rules.shared_shopify_hosts || [];
  return {
    isStore: (h) => [...own].some((d) => under(h, d)) || translated.includes(h),
    isShared: (h) => shared.some((s) => (s.startsWith("*.") ? h.endsWith(s.slice(1)) : h === s)),
  };
}

export const fill = (text, vars = {}) => String(text).replace(/\{(\w+)\}/g, (m, k) => (vars[k] ?? m));
export const makeRow = (rules) => (area, check, title, mark, found, fixKey, vars = {}, source = "") =>
  ({ area, check, title, mark, found, fix: mark === "pass" || !fixKey ? "" : fill(rules.fixes[fixKey] ?? fixKey, vars), source });
const pct = (n) => `${Math.round(n * 10) / 10}%`;

export function judgeMeta(meta, ctx, rules) {
  const row = makeRow(rules);
  const rows = [];
  if (!meta) {
    rows.push(row("Pixel settings", "no_access", "Meta access", NR, "No Meta access was given, so nothing on Meta's side was read", "no_access"));
    return rows;
  }
  for (const p of meta.problems) {
    rows.push(p.changed
      ? row("Pixel settings", "meta_changed", `Reading ${p.what}`, "fail", `Meta's reply for ${p.what} did not look as expected: ${p.message}`, "meta_changed")
      : row("Pixel settings", "read_error", `Reading ${p.what}`, NR, `${p.what} could not be read: ${p.message}`, ""));
  }
  const px = meta.pixel;
  const byHand = (area, check, title, w, path) => (w.value === null ? (rows.push(row(area, check, title, NR, "Not read on this path", "check_by_hand", { path }, w.source)), true) : false);

  // Last fired
  if (!byHand("Pixel settings", "last_fired", "Last fired", px.last_fired_time, "Events Manager > Overview")) {
    const h = (ctx.now - Date.parse(px.last_fired_time.value)) / 3600000;
    const mark = h > rules.last_fired.fail_hours ? "fail" : h > rules.last_fired.warn_hours ? "warn" : "pass";
    rows.push(row("Pixel settings", "last_fired", "Last fired", mark, `Last event ${h < 1 ? "within the last hour" : `${Math.round(h)} h ago`} (${px.last_fired_time.value})`, "last_fired", {}, px.last_fired_time.source));
  }
  if (!byHand("Pixel settings", "first_party_cookies", "First-party cookies", px.first_party_cookies, "Events Manager > Settings > First-party cookies"))
    rows.push(row("Pixel settings", "first_party_cookies", "First-party cookies", px.first_party_cookies.value ? "pass" : "fail", px.first_party_cookies.value ? "On" : "Off", "first_party_cookies", {}, px.first_party_cookies.source));
  if (!byHand("Pixel settings", "auto_matching", "Automatic website matching", px.auto_matching, "Events Manager > Settings > Automatic website matching")) {
    const fields = new Set(px.auto_matching_fields.value || []);
    const off = Object.entries(rules.matching_options).filter(([, keys]) => keys.some((k) => !fields.has(k))).map(([name]) => name);
    const on = px.auto_matching.value && !off.length;
    if (px.auto_matching.value && px.auto_matching_fields.value === null)
      rows.push(row("Pixel settings", "auto_matching", "Automatic website matching", NR, "The switch is on; its eight options were not read", "check_by_hand", { path: "Events Manager > Settings > Automatic website matching > Show customer information parameters" }, px.auto_matching.source));
    else rows.push(row("Pixel settings", "auto_matching", "Automatic website matching", on ? "pass" : "fail",
      !px.auto_matching.value ? "The switch is off" : on ? "On, all eight options on" : `On, but these options are off: ${off.join(", ")}`, "auto_matching", {}, px.auto_matching.source));
  }
  if (!byHand("Pixel settings", "core_setup", "Core setup", px.core_setup, "Events Manager > Settings > Core setup"))
    rows.push(row("Pixel settings", "core_setup", "Core setup", px.core_setup.value ? "fail" : "pass", px.core_setup.value ? "On: Meta limits what this pixel may send" : "Off", "core_setup", {}, px.core_setup.source));
  if (!byHand("Pixel settings", "track_without_code", "Track events without code", px.track_events_without_code, "Events Manager > Settings > Track events automatically without code"))
    rows.push(row("Pixel settings", "track_without_code", "Track events without code", px.track_events_without_code.value ? "pass" : "warn", px.track_events_without_code.value ? "On" : "Off", "track_without_code", {}, px.track_events_without_code.source));
  if (!byHand("Pixel settings", "automatic_events", "Automatic events", px.automatic_events, "Events Manager > Settings > Automatic events"))
    rows.push(row("Pixel settings", "automatic_events", "Automatic events", "info", px.automatic_events.value ? "On" : "Off", "", {}, px.automatic_events.source));

  // Events, match quality, event ids, Conversions API
  const evs = meta.events.value;
  const EM = "Events Manager > Overview > the event";
  if (!evs) { // no event list: every check that rests on it says so, instead of vanishing
    rows.push(row("Events", "events", "Events, 7 days", NR, "Event counts not read", "check_by_hand", { path: "Events Manager > Overview" }));
    for (const [area, check, title] of [["Events", "purchase_match_quality", "Purchase match quality"], ["Conversions API", "capi_sending", "Conversions API sending"], ["Conversions API", "dedup", "Purchase event id, both sides"], ["Conversions API", "server_match", "Purchase browser events matched by a server copy"], ["Conversions API", "server_ratio", "Purchase, server against browser"]])
      rows.push(row(area, check, title, NR, "Event figures not read", "check_by_hand", { path: "Events Manager > Overview > Purchase" }));
  }
  else {
    const get = (name) => evs.find((e) => e.name === name);
    const num = (w) => (w ? w.value : null);
    const notRead = (area, check, title, what, e) => rows.push(row(area, check, title, NR, `${what} not read`, "check_by_hand", { path: EM }, e?.source || meta.events.source));
    for (const name of rules.funnel_events) {
      const e = get(name), b = num(e?.browser_7d), s = num(e?.server_7d);
      // An event missing from the AI's file was not read; the key path lists every funnel event, 0 included.
      if (!e || (b === null && s === null)) { notRead("Events", "funnel_event", `${name}, 7 days`, e ? "Count" : "Not in the input file; if Meta lists no such event it is not reaching Meta. Count", e); continue; }
      const total = (b || 0) + (s || 0);
      // a zero beside an unread count proves nothing: the other side may carry the events
      if (total === 0 && (b === null || s === null)) { notRead("Events", "funnel_event", `${name}, 7 days`, `One side is 0 and the other was not read; count`, e); continue; }
      rows.push(row("Events", "funnel_event", `${name}, 7 days`, total > 0 ? "pass" : "fail", `${total} events (browser ${b ?? "not read"}, server ${s ?? "not read"})`, "funnel_event", { event: name }, e.source));
    }
    const pq = get("Purchase");
    if (num(pq?.match_quality) === null) notRead("Events", "purchase_match_quality", "Purchase match quality", "Match quality", pq);
    for (const e of evs) {
      const q = num(e.match_quality);
      if (q === null) continue;
      const mq = rules.match_quality;
      if (e.name === "Purchase") rows.push(row("Events", "purchase_match_quality", "Purchase match quality", q < mq.purchase_fail_below ? "fail" : q < mq.purchase_warn_below ? "warn" : "pass", `${q} of 10`, "purchase_match_quality", {}, e.source));
      else rows.push(row("Events", "other_match_quality", `${e.name} match quality`, q < mq.other_warn_below ? "warn" : q < mq.other_info_below ? "info" : "pass", `${q} of 10`, "other_match_quality", { event: e.name }, e.source));
    }
    let serverTotal = 0;
    for (const e of evs) {
      const b = num(e.browser_7d), s = num(e.server_7d), db = num(e.dedup_browser_pct), ds = num(e.dedup_server_pct);
      if (s !== null) serverTotal += s;
      const isP = e.name === "Purchase", funnel = rules.funnel_events.includes(e.name);
      if (db === 0 && b !== 0) { // the browser copies carry no event id at all
        const mark = !isP ? "warn" : s > 0 && b !== null ? "fail" : s === null || b === null ? NR : "warn";
        rows.push(row("Conversions API", "event_id", `${e.name} event id`, mark, `${e.name} browser events carry no event id${s > 0 ? ` while the server sends ${s}` : s === null ? "; server count not read" : ""}`, mark === NR ? "check_by_hand" : "event_id", { path: EM }, e.source));
      } else if (db !== null && ds !== null && b !== 0 && s !== 0) { // both shares read: judge them, even if a count was not read
        const low = Math.min(db, ds) < rules.event_id.min_pct;
        rows.push(row("Conversions API", "dedup", `${e.name} event id, both sides`, low ? (isP ? "fail" : "warn") : "pass", `Event id on ${pct(db)} of browser and ${pct(ds)} of server events`, "dedup", {}, e.source));
      } else if (funnel && b !== 0 && s !== 0) notRead("Conversions API", "dedup", `${e.name} event id, both sides`, "Event id share", e);
    }
    // Purchase missing from the file: its event-id and server checks are not read, never silently gone.
    if (!get("Purchase")) for (const [check, title] of [["dedup", "Purchase event id, both sides"], ["server_match", "Purchase browser events matched by a server copy"], ["server_ratio", "Purchase, server against browser"]])
      notRead("Conversions API", check, title, "Purchase is not in the input file;");
    // "Not sending" needs every funnel event's server count; a partial read is not read.
    const funnelServer = rules.funnel_events.map((n) => num(get(n)?.server_7d));
    if (serverTotal > 0) rows.push(row("Conversions API", "capi_sending", "Conversions API sending", "pass", `${serverTotal} server events in 7 days`, "", {}, meta.events.source));
    else if (funnelServer.every((s) => s === 0)) rows.push(row("Conversions API", "capi_sending", "Conversions API sending", "fail", "0 server events in 7 days", "capi_sending", {}, meta.events.source));
    else notRead("Conversions API", "capi_sending", "Conversions API sending", "Server count");
    if (serverTotal > 0) {
      for (const name of rules.funnel_events.filter((n) => n !== "PageView")) {
        const e = get(name), s = num(e?.server_7d), b = num(e?.browser_7d);
        if (s === null) { notRead("Conversions API", "server_copy", `${name} from the server`, "Server count", e); continue; }
        rows.push(row("Conversions API", "server_copy", `${name} from the server`, s > 0 ? "pass" : name === "Purchase" ? "fail" : "warn", `${s} server events (browser ${b ?? "not read"})`, "server_copy", { event: name }, e.source));
      }
    }
    for (const name of rules.funnel_events) { // judged whenever the share was read and neither side is known to be 0
      const e = get(name), m = num(e?.server_match_pct), s = num(e?.server_7d), b = num(e?.browser_7d);
      if (!e || s === 0 || b === 0) continue;
      if (m === null) { notRead("Conversions API", "server_match", `${name} browser events matched by a server copy`, "Event coverage rate", e); continue; }
      const limit = name === "Purchase" ? rules.server_match.purchase_fail_below : rules.server_match.other_warn_below;
      rows.push(row("Conversions API", "server_match", `${name} browser events matched by a server copy`, m >= limit ? "pass" : name === "Purchase" ? "fail" : "warn", pct(m), "server_match", { event: name }, e.source));
    }
    {
      const p = get("Purchase"), ps = num(p?.server_7d), pb = num(p?.browser_7d);
      if ((ps > 0 && pb === null) || (p && ps === null)) notRead("Conversions API", "server_ratio", "Purchase, server against browser", ps === null ? "Server count" : "Browser count", p);
      else if (ps > 0) {
        const ratio = pb > 0 ? ps / pb : Infinity;
        rows.push(row("Conversions API", "server_ratio", "Purchase, server against browser", ratio >= rules.server_ratio.purchase_warn_at ? "warn" : "pass",
          `Server ${ps}, browser ${pb}${pb > 0 ? ` (${Math.round(ratio * 100) / 100} x)` : ""}`, "server_ratio", { ratio: pb > 0 ? Math.round(ratio * 100) / 100 : "many" }, p.source));
      }
    }
    for (const name of rules.funnel_events.filter((n) => n !== "Purchase")) { // extra server copies inflate that event's counts in Meta's reports
      const e = get(name), s = num(e?.server_7d), b = num(e?.browser_7d);
      // server events with no browser copy at all warn too, as the Purchase row does ("many")
      if (s > 0 && b !== null && (b === 0 || s / b >= rules.server_ratio.other_warn_at)) {
        const ratio = b > 0 ? Math.round((s / b) * 100) / 100 : "many";
        rows.push(row("Conversions API", "server_ratio_event", `${name}, server against browser`, "warn", `Server ${s}, browser ${b}${b > 0 ? ` (${ratio} x)` : ""}`, "server_ratio_event", { event: name, ratio }, e.source));
      }
    }
  }
  const conns = px.server_connections;
  if (conns.value === null) rows.push(row("Conversions API", "server_connections", "Server connections", NR, "Not read on this path", "check_by_hand", { path: "Events Manager > Settings > Conversions API" }));
  else rows.push(row("Conversions API", "server_connections", "Server connections", conns.value.length >= 2 ? "warn" : conns.value.length ? "pass" : "info", conns.value.length ? conns.value.join(", ") : "None listed", "server_connections", { names: conns.value.join(", ") }, conns.source));

  // Other pixels and websites
  const hosts = storeHosts({ store: ctx.store, shop: ctx.shop, allowList: px.allow_list.value || [], extra: ctx.domains || [] }, rules);
  const allow = px.allow_list.value;
  if (allow !== null) rows.push(row("Websites", "allow_list", "Traffic allow list", "info", allow.length ? `On: ${allow.join(", ")}` : "Off (no allow list)", "", {}, px.allow_list.source));
  else rows.push(row("Websites", "allow_list", "Traffic allow list", NR, "Not read on this path", "check_by_hand", { path: "Events Manager > Settings > Traffic permissions" }));
  const own = px.hosts_7d.value;
  if (!ctx.store) rows.push(row("Websites", "own_pixel_outside", "Websites your pixel fired on", NR, "No store address was given, so the store's own websites are not known", "check_by_hand", { path: "run again with the store address" }));
  else if (!own) rows.push(row("Websites", "own_pixel_outside", "Websites your pixel fired on", NR, "Not read", "check_by_hand", { path: "Events Manager > Settings > Traffic permissions" }));
  else {
    const mine = own.filter((h) => hosts.isStore(h.host) || hosts.isShared(h.host));
    if (mine.length) rows.push(row("Websites", "own_pixel_outside", "Your pixel on your store", "pass", mine.map((h) => h.host).join(", "), "", {}, px.hosts_7d.source));
    for (const h of own.filter((x) => !mine.includes(x))) {
      rows.push(row("Websites", "own_pixel_outside", `Your pixel on ${h.host}`, h.purchases > 0 ? "warn" : "info", `${h.events ?? "some"} events${h.purchases > 0 ? `, ${h.purchases} Purchase` : ""} in 7 days on a website that is not your store`, "own_pixel_outside", { host: h.host, count: h.events ?? "some" }, px.hosts_7d.source));
    }
  }
  const others = meta.account_pixels.value;
  if (!others) rows.push(row("Websites", "stray_pixel", "Other pixels on the ad account", NR, "Not read", "check_by_hand", { path: "Events Manager > Data sources" }));
  else {
    let fired = 0, count = 0;
    for (const a of others) {
      if (a.id === ctx.pixel) continue; // the user's own pixel, if the AI listed it
      count++;
      const hs = a.hosts_7d.value, title = `Pixel ${a.name} (${a.id})`, list = (hs || []).map((h) => h.host).join(", ");
      if (hs === null) { rows.push(row("Websites", "stray_pixel", title, NR, "Websites not read", "", {}, a.source)); continue; }
      if (!hs.length) continue;
      fired++;
      if (ctx.otherPixels.has(a.id)) { rows.push(row("Websites", "stray_pixel", title, "pass", `Yours on purpose; fired on ${list}`, "", {}, a.source)); continue; }
      if (!ctx.store) { rows.push(row("Websites", "stray_pixel", title, NR, `No store address was given; this pixel fired on ${list}`, "check_by_hand", { path: "run again with the store address" }, a.source)); continue; }
      // Shared Shopify hosts (shop.app, previews, the admin) never by themselves make a stray, even when allow-listed.
      const onStore = hs.filter((h) => hosts.isStore(h.host) && !hosts.isShared(h.host));
      if (onStore.length) rows.push(row("Websites", "stray_pixel", title, "fail", `A second pixel fired on your store: ${onStore.map((h) => `${h.host}${h.events ? ` (${h.events})` : ""}`).join(", ")}`, "stray_pixel", { pixel: a.id, script: ctx.scriptFor?.(a.id) || "a script on the store (the site walk names it)" }, a.source));
      else rows.push(row("Websites", "stray_pixel", title, "info", `Fired only on websites that are not your store: ${list}`, "", {}, a.source));
    }
    rows.push(row("Websites", "account_pixels", "Pixels on the ad account", "info", `${count} other pixel${count === 1 ? "" : "s"} on the ad account; ${fired} fired in the last 7 days`, "", {}, meta.account_pixels.source));
  }
  // An empty item, "not read" or Meta's "No errors at this time" is not a diagnostic.
  const diagTitle = (d) => { const v = un(d); return String((typeof v === "object" && v ? un(v.title) ?? un(v.name) : v) ?? "").trim(); };
  const diagFix = (d) => { const v = un(d); return typeof v === "object" && v ? String(un(v.fix) ?? "").trim() : ""; };
  const diags = px.diagnostics.value && px.diagnostics.value.filter((d) => { const t = diagTitle(d); return t ? !/^(none|no (active )?(errors|diagnostics)\b.*)$/i.test(t) : !!diagFix(d); });
  if (diags === null) rows.push(row("Pixel settings", "diagnostic", "Events Manager diagnostics", NR, "Not read on this path", "check_by_hand", { path: "Events Manager > Diagnostics" }));
  else if (!diags.length) rows.push(row("Pixel settings", "diagnostic", "Events Manager diagnostics", "pass", "No active diagnostics", "", {}, px.diagnostics.source));
  else for (const d of diags) {
    const title = diagTitle(d) || "untitled", fix = diagFix(d);
    const harmless = rules.harmless_diagnostics.some((h) => title.toLowerCase() === h.toLowerCase()); // exact title only
    rows.push(row("Pixel settings", "diagnostic", `Diagnostic: ${title}`, harmless ? "info" : "warn", title, "diagnostic", { metafix: fix || "Follow Meta's fix in Events Manager > Diagnostics" }, px.diagnostics.source));
  }
  return rows;
}
