// Store walk: a robot browser opens the public store, records every call to Meta's pixel and aborts it,
// so nothing reaches Meta from the browser. Playwright lives in ~/.meta-pixel-checker/, never in the skill folder.
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { makeRow, NR } from "./meta.mjs";

const INSTALL = "npm install --prefix ~/.meta-pixel-checker playwright, then npx --prefix ~/.meta-pixel-checker playwright install chromium";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SETTLE_MS = Number(process.env.MPC_SETTLE_MS || 6000); // pixels on Shopify load late; pace the walk (Shopify blocks fast robots)

function loadPlaywright() {
  try { return createRequire(path.join(os.homedir(), ".meta-pixel-checker", "package.json"))("playwright"); }
  catch { return null; }
}

// Records who called fbq('init'| 'trackSingle', id): the stack names the script that started each pixel.
const INIT_HOOK = `(() => { let real;
  const wrap = (fn) => new Proxy(fn, { apply(t, self, args) {
    try { if ((args[0] === "init" || args[0] === "trackSingle") && window.__mpcNote) window.__mpcNote(String(args[1]), String(new Error().stack), args[0]); } catch (e) {}
    return Reflect.apply(t, self, args); } });
  try { Object.defineProperty(window, "fbq", { configurable: true, get() { return real; }, set(v) { real = typeof v === "function" ? wrap(v) : v; } }); } catch (e) {}
  // Every insertion of Meta's pixel script, cached or not: by a script (with its stack) or by the page's HTML.
  const isPixel = (n) => n && n.tagName === "SCRIPT" && (n.src || "").includes("connect.facebook.net") && (n.src || "").includes("fbevents.js");
  for (const name of ["appendChild", "insertBefore"]) { const orig = Node.prototype[name];
    Node.prototype[name] = function (n, ...rest) { try { if (isPixel(n) && !n.__mpc) { n.__mpc = 1; window.__mpcScript && window.__mpcScript(String(new Error().stack)); } } catch (e) {} return orig.call(this, n, ...rest); }; }
  try { new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (isPixel(n) && !n.__mpc) { n.__mpc = 1; window.__mpcScript && window.__mpcScript("parser"); } }).observe(document, { childList: true, subtree: true }); } catch (e) {}
})();`;
const firstScript = (stack, pageUrl) => (String(stack).match(/https?:\/\/[^\s)]+?(?=:\d+:\d+)/g) || []).find((u) => !u.includes("connect.facebook.net")) || pageUrl;

const BLOCK_WORDS = /your connection needs to be verified|verify you are human|checking your browser|just a moment\.\.\.|access denied|captcha/i;

export async function walk({ store, product, pixel, headless = true }) {
  const pw = loadPlaywright();
  if (!pw) return { status: "not installed", steps: [] };
  const result = { status: "walked", platform: "other", shop: null, steps: [], pixelScripts: {} };
  let browser;
  try {
    const base = new URL(store.includes("://") ? store : `https://${store}`);
    // Second guard: facebook.com resolves nowhere, so no pixel call can reach Meta even if one escaped the abort below.
    browser = await pw.chromium.launch({ headless, args: ["--host-resolver-rules=MAP *.facebook.com 127.0.0.1:9, MAP facebook.com 127.0.0.1:9"] })
      .catch((e) => { if (/Executable doesn't exist|playwright install/i.test(e.message)) return null; throw e; });
    if (!browser) return { status: "not installed", steps: [] }; // the package is there, the browser download is not
    // Meta's pixel ignores browsers that call themselves HeadlessChrome (seen 2026-12-02), so the walk uses Chrome's usual name.
    const probe = await browser.newPage();
    const userAgent = (await probe.evaluate(() => navigator.userAgent)).replace("HeadlessChrome", "Chrome");
    await probe.close();
    // Service workers are blocked so every request stays visible to the route below.
    const context = await browser.newContext({ locale: "en-US", userAgent, serviceWorkers: "block" });
    let step = null;
    await context.exposeBinding("__mpcNote", (src, id, stack, method) => {
      const by = firstScript(stack, src.frame?.url?.() || "");
      if (!result.pixelScripts[id]) result.pixelScripts[id] = by;
      if (step && method === "init") step.inits.push({ id, by: by === step.url ? "the page itself" : by });
    });
    await context.addInitScript(INIT_HOOK);
    // Every request to facebook.com (the pixel's /tr endpoint and its relatives) is recorded, then aborted.
    await context.route((u) => /(^|\.)facebook\.com$/.test(u.hostname), async (route) => {
      const req = route.request(), u = new URL(req.url());
      if (/^\/tr\/?$/.test(u.pathname) && step) {
        const p = new URLSearchParams(u.search);
        const body = req.postData() || "";
        // Meta's pixel posts its fields as a form upload (multipart, seen 2026-12-02); older versions URL-encode them
        const fields = /multipart\/form-data/i.test(req.headers()["content-type"] || "") || /^--\S+\r?\nContent-Disposition: form-data/i.test(body) ? [...body.matchAll(/name="([^"]+)"[^\r\n]*\r?\n(?:[^\r\n]+\r?\n)*\r?\n([^\r\n]*)/g)].map((m) => [m[1], m[2]]) : body.trim().startsWith("{") ? [] : new URLSearchParams(body);
        for (const [k, v] of fields) if (!p.has(k)) p.set(k, v);
        step.events.push({ id: p.get("id"), ev: p.get("ev"), eid: p.get("eid"), value: p.get("cd[value]"), currency: p.get("cd[currency]"), content_ids: p.get("cd[content_ids]") });
      }
      await route.abort();
    });
    await context.exposeBinding("__mpcScript", (src, stack) => {
      if (!step) return;
      const frameUrl = src.frame?.url?.() || "";
      const by = stack === "parser" ? frameUrl : firstScript(stack, frameUrl);
      step.fbevents.push(by === step.url ? "the page itself" : src.frame !== src.page?.mainFrame?.() && by === frameUrl ? `a frame at ${frameUrl.slice(0, 120)}` : by);
    });
    const page = await context.newPage();

    const open = async (name, url) => {
      step = { name, url, status: null, events: [], fbevents: [], inits: [], note: "" };
      result.steps.push(step);
      const resp = await page.goto(url, { waitUntil: "load", timeout: 45000 }).catch((e) => ({ err: e.message }));
      step.url = page.url();
      step.status = resp?.status?.() ?? null;
      if (resp?.err) step.note = `did not load: ${resp.err.split("\n")[0]}`;
      await sleep(SETTLE_MS);
      const text = await page.locator("body").innerText({ timeout: 5000 }).catch(() => "");
      if (step.status === 403 || step.status === 429 || (BLOCK_WORDS.test(text) && text.length < 3000)) { result.status = "blocked"; step.note = "the store's bot check stopped the walk"; return false; }
      if (step.status >= 400 && step.status !== 404) step.note = `the page answered ${step.status}`; // its events are not judged
      return true;
    };

    if (!(await open("Home", base.href))) return result;
    const shop = await page.evaluate(() => window.Shopify?.shop || null).catch(() => null);
    if (shop) { result.platform = "shopify"; result.shop = shop; }
    if (result.platform === "shopify" && !(await open("Collection", new URL("/collections/all", base).href))) return result;
    if (product) {
      if (!(await open("Product", product))) return result;
      if (step.status === 404) { step.note = "not found (404)"; return result; }
      if (result.platform === "shopify") {
        const productStep = step;
        step = { name: "After add", url: page.url(), status: productStep.status, events: [], fbevents: [], inits: [], note: "" };
        result.steps.push(step);
        const add = page.locator('form[action*="/cart/add"] button[type="submit"]:visible, form[action*="/cart/add"] input[type="submit"]:visible, form[action*="/cart/add"] button[name="add"]:visible').first();
        // A popup can cover the button: then press the button itself, as a visitor's click would.
        const clicked = (await add.count()) > 0 && (await add.click({ timeout: 5000 }).then(() => true, () => add.evaluate((b) => b.click()).then(() => true, () => false)));
        if (!clicked) { step.note = "the add-to-cart button was not found"; return result; }
        await sleep(SETTLE_MS);
        // A sold-out product or a variant still to pick leaves the cart empty: then checkout is not judged.
        const items = await Promise.race([page.evaluate(() => fetch("/cart.js").then((r) => r.json()).then((c) => c.item_count)), sleep(10000).then(() => null)]).catch(() => null); // never hang on the cart
        if (items === 0) { step.note = "the cart stayed empty after the click"; return result; }
        if (!(await open("Checkout", new URL("/checkout", base).href))) return result;
        if (!/checkout/i.test(new URL(page.url()).pathname)) step.note = `checkout did not open (landed on ${new URL(page.url()).pathname})`;
      }
    }
    return result;
  } catch (e) {
    result.status = "error"; result.error = e.message.split("\n")[0];
    const last = result.steps.at(-1);
    if (last && !last.note) last.note = `stopped: ${result.error}`; // what was seen before the error is still judged
    return result;
  } finally { await browser?.close(); }
}

const EXPECT = { // page -> events expected once each, and the fields each must carry
  Home: { PageView: [] }, Collection: { PageView: [] },
  Product: { PageView: [], ViewContent: ["value", "currency", "content_ids"] },
  "After add": { AddToCart: ["value", "currency", "content_ids"] },
  Checkout: { PageView: [], InitiateCheckout: [] },
};
const FIELD_NAMES = { value: "value", currency: "currency", content_ids: "content ids" };

export function judgeSite(site, ctx, rules) {
  const row = makeRow(rules);
  const A = "Store walk";
  if (site.status === "not installed") return [row(A, "walk", "Store walk", NR, "The robot browser is not installed yet", "check_by_hand", { path: `run once: ${INSTALL}` })];
  if (site.status === "error" && !site.steps.length) return [row(A, "walk", "Store walk", NR, `The walk stopped: ${site.error}`, "")];
  const rows = [];
  const mine = (e) => e.id === ctx.pixel;
  const all = site.steps.flatMap((s) => s.events);
  if (site.status === "error") rows.push(row(A, "walk", "Store walk", NR, `The walk stopped on ${site.steps.at(-1).name}: ${site.error}. What it saw before is judged below.`, ""));
  else if (site.status === "blocked") rows.push(row(A, "walk", "Store walk", NR, `Blocked on ${site.steps.at(-1)?.name || "the first page"}: the store's bot check stopped the robot. Meta's side was still checked.`, ""));
  else rows.push(row(A, "walk", "Store walk", "info", `${site.steps.map((s) => `${s.name}${s.note ? ` (${s.note})` : ""}`).join(", ")}${site.platform === "shopify" ? `; Shopify store ${site.shop}` : "; not a Shopify store: cart and checkout not walked"}`, ""));
  if (site.platform !== "shopify" && site.status === "walked") {
    if (!site.steps.some((s) => s.name === "Product")) rows.push(row(A, "page_event", "Product", NR, "Not walked: no product page was given", ""));
    for (const name of ["After add", "Checkout"]) rows.push(row(A, "page_event", `${name}`, NR, "Cart steps are walked on Shopify stores only", ""));
  }

  // Second pixel id on the store
  const strays = [...new Set(all.map((e) => e.id).filter((id) => id && id !== ctx.pixel && !ctx.otherPixels.has(id)))];
  for (const id of strays) {
    const where = site.steps.filter((s) => s.events.some((e) => e.id === id)).map((s) => s.name).join(", ");
    rows.push(row(A, "second_pixel", `Second pixel ${id} on the store`, "fail", `Pixel ${id} sent events on: ${where}`, "stray_pixel", { pixel: id, script: site.pixelScripts?.[id] || "an unknown script" }));
  }
  // The pixel's script loaded twice, or one pixel started twice, on one page
  for (const s of site.steps) {
    const starts = (s.inits || []).filter((i) => i.id === ctx.pixel);
    const found = [s.fbevents.length > 1 && `fbevents.js loaded ${s.fbevents.length} times`, starts.length > 1 && `pixel ${ctx.pixel} started ${starts.length} times`].filter(Boolean);
    if (found.length) rows.push(row(A, "pixel_twice", `Pixel script on ${s.name}`, "fail", found.join("; "), "pixel_twice", { scripts: [...new Set([...s.fbevents, ...starts.map((i) => i.by)])].join(", ") }));
  }
  // The headline check on a clean store: say it passed, on the pages where your pixel was seen.
  const seen = site.steps.filter((s) => s.events.some(mine)).map((s) => s.name);
  if (!strays.length && !rows.some((r) => r.check === "pixel_twice"))
    rows.push(seen.length ? row(A, "one_pixel", "One pixel, installed once", "pass", `Only your pixel, loaded once per page, on: ${seen.join(", ")}`, "")
      : row(A, "one_pixel", "One pixel, installed once", NR, "Your pixel was not seen on any page walked", ""));
  // Expected events per page
  if (!all.some(mine)) {
    if (site.steps.length && site.status !== "blocked") rows.push(row(A, "page_event", "Your pixel on the walk", NR, "Your pixel sent no event on any page: a cookie banner may hold it until a visitor agrees, or the pixel is not on the store. Check one page by hand with Meta Pixel Helper.", ""));
    return rows;
  }
  for (const s of site.steps) {
    const want = EXPECT[s.name];
    if (!want || s.note) { // blocked, not loaded, not found, no add button, empty cart: its events are not judged
      if (s.note) rows.push(row(A, "page_event", s.name, NR, s.note, ""));
      continue;
    }
    for (const [ev, fields] of Object.entries(want)) {
      const got = s.events.filter((e) => mine(e) && e.ev === ev);
      if (got.length !== 1) rows.push(row(A, "page_event", `${ev} on ${s.name}`, "fail", got.length ? `Sent ${got.length} times` : "Not sent", got.length ? "page_event_doubled" : "page_event_missing", { event: ev, problem: got.length ? "doubled" : "missing", page: s.name }));
      else {
        const missing = fields.filter((f) => !got[0][f]);
        if (missing.length) rows.push(row(A, "event_params", `${ev} on ${s.name}`, "fail", `Missing ${missing.map((f) => FIELD_NAMES[f]).join(", ")}`, "event_params", { event: ev, page: s.name, field: missing.map((f) => FIELD_NAMES[f]).join(", ") }));
        else rows.push(row(A, "page_event", `${ev} on ${s.name}`, "pass", `Sent once${fields.length ? ", with value, currency and content ids" : ""}`, ""));
      }
    }
  }
  // Pages the walk never reached (no product page given, or it stopped before them)
  if (site.platform === "shopify") for (const name of Object.keys(EXPECT).filter((n) => !site.steps.some((s) => s.name === n)))
    rows.push(row(A, "page_event", name, NR, site.steps.some((s) => s.note) ? "Not reached: the walk stopped earlier" : "Not walked: no product page was given", ""));
  return rows;
}
