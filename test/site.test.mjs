// Store walk against local fixture pages. Needs Playwright in ~/.meta-pixel-checker/ and internet for Meta's
// public pixel script; every call to facebook.com is aborted by the walk.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { walk, judgeSite } from "../meta-pixel-checker/scripts/site.mjs";

process.env.MPC_SETTLE_MS ||= "3000";
const rules = JSON.parse(fs.readFileSync(new URL("../meta-pixel-checker/rules.json", import.meta.url)));
const read = (f) => fs.readFileSync(new URL(f, import.meta.url));
const PX = "100000000000001", SECOND = "100000000000002";
const ctx = { pixel: PX, otherPixels: new Set(), now: Date.now() };
// In CI the walk tests must run: a missing robot browser fails them instead of skipping.
const installed = !!process.env.CI || fs.existsSync(path.join(os.homedir(), ".meta-pixel-checker", "node_modules", "playwright"));

const SNIPPET = "!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');";
function serve({ blockCheckout = false } = {}) {
  const server = http.createServer((req, res) => {
    const p = new URL(req.url, "http://x").pathname;
    const html = (b, code = 200) => { res.writeHead(code, { "content-type": "text/html" }); res.end(b); };
    if (p === "/apps/second-pixel.js") { res.writeHead(200, { "content-type": "text/javascript" }); return res.end(`(function(){var t=document.createElement('script');t.src='https://connect.facebook.net/en_US/fbevents.js';document.head.appendChild(t);fbq('init','${SECOND}');fbq('trackSingle','${SECOND}','PageView');})();`); }
    if (p.startsWith("/two")) return html(read("./fixture-two-pixels.html"));
    // two copies of the snippet in one window: the second one starts the same pixel again
    if (p.startsWith("/double")) return html(`<html><head><script>${SNIPPET}fbq('init','${PX}');fbq('track','PageView');</script><script>${SNIPPET}fbq('init','${PX}');fbq('track','PageView');</script></head><body>Double</body></html>`);
    if (blockCheckout && p === "/checkout") return html("<html><body>Your connection needs to be verified</body></html>", 429);
    if (p.startsWith("/wall")) return html("<html><body>Your connection needs to be verified</body></html>", 429);
    if (p === "/products/missing") return html("<html><body>Not found</body></html>", 404);
    if (p.startsWith("/plain")) return html("<html><body>A store that is not on Shopify</body></html>");
    // Meta's pixel as seen 2026-12-02: the event's fields posted as a form upload
    if (p.startsWith("/multipart")) return html(`<html><body>Form<script>const f=new FormData();f.append("id","${PX}");f.append("ev","PageView");fetch("https://www.facebook.com/tr/",{method:"POST",body:f,mode:"no-cors"}).catch(()=>{});</script></body></html>`);
    return html(read("./fixture-store.html"));
  });
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r({ server, url: `http://127.0.0.1:${server.address().port}` })));
}
const bad = (rows) => rows.filter((r) => r.mark === "fail" || r.mark === "warn").map((r) => `${r.check}: ${r.title}: ${r.found}`);

test("fixture store: pixel twice and PageView doubled on Home, missing content ids and currency, no InitiateCheckout, nothing else", { skip: !installed && "Playwright not installed" }, async () => {
  const { server, url } = await serve();
  try {
    const site = await walk({ store: url, product: `${url}/products/item`, pixel: PX });
    assert.equal(site.status, "walked");
    assert.equal(site.shop, "fixture-store.myshopify.com");
    const got = bad(judgeSite(site, ctx, rules)).sort();
    assert.deepEqual(got, [
      "event_params: AddToCart on After add: Missing currency",
      "event_params: ViewContent on Product: Missing content ids",
      "page_event: InitiateCheckout on Checkout: Not sent",
      "page_event: PageView on Home: Sent 2 times",
      "pixel_twice: Pixel script on Home: fbevents.js loaded 2 times; pixel 100000000000001 started 2 times",
    ]);
    assert.match(judgeSite(site, ctx, rules).find((r) => r.check === "pixel_twice").fix, /the page itself, a frame/);
  } finally { server.close(); }
});

test("two pixels: script loaded twice and a second pixel id, each with the second script's address, nothing else", { skip: !installed && "Playwright not installed" }, async () => {
  const { server, url } = await serve();
  try {
    const site = await walk({ store: `${url}/two/`, pixel: PX });
    const rows = judgeSite(site, ctx, rules);
    const got = bad(rows);
    assert.equal(got.length, 2, got.join("\n"));
    const stray = rows.find((r) => r.check === "second_pixel");
    assert.match(stray.title, new RegExp(SECOND));
    assert.match(stray.fix, /\/apps\/second-pixel\.js/);
    const twice = rows.find((r) => r.check === "pixel_twice");
    assert.match(twice.fix, /\/apps\/second-pixel\.js/);
    assert.ok(rows.some((r) => r.title === "After add" && r.mark === "not read"), "cart steps not read on a non-Shopify store");
  } finally { server.close(); }
});

test("edges: bot wall is blocked, a missing product page is not found, a non-Shopify store skips the cart", { skip: !installed && "Playwright not installed" }, async () => {
  const { server, url } = await serve();
  try {
    const wall = await walk({ store: `${url}/wall`, pixel: PX });
    assert.equal(wall.status, "blocked");
    assert.equal(judgeSite(wall, ctx, rules)[0].mark, "not read");
    const missing = await walk({ store: url, product: `${url}/products/missing`, pixel: PX });
    assert.ok(judgeSite(missing, ctx, rules).some((r) => r.title === "Product" && r.found === "not found (404)" && r.mark === "not read"));
    const plain = await walk({ store: `${url}/plain`, pixel: PX });
    assert.equal(plain.platform, "other");
    assert.ok(judgeSite(plain, ctx, rules).filter((r) => r.mark === "not read").length >= 2);
  } finally { server.close(); }
});

test("a pixel call posted as a form upload is read: PageView on Home passes", { skip: !installed && "Playwright not installed" }, async () => {
  const { server, url } = await serve();
  try {
    const rows = judgeSite(await walk({ store: `${url}/multipart`, pixel: PX }), ctx, rules);
    assert.equal(rows.find((r) => r.title === "PageView on Home")?.mark, "pass", bad(rows).join(" | "));
  } finally { server.close(); }
});

test("Playwright missing: the walk says to install it and nothing fails", () => {
  const rows = judgeSite({ status: "not installed", steps: [] }, ctx, rules);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].mark, "not read");
  assert.match(rows[0].fix, /npm install --prefix ~\/\.meta-pixel-checker playwright/);
});

test("two snippets in one window: the pixel started twice is a fail, naming the page", { skip: !installed && "Playwright not installed" }, async () => {
  const { server, url } = await serve();
  try {
    const rows = judgeSite(await walk({ store: `${url}/double/`, pixel: PX }), ctx, rules);
    const twice = rows.find((r) => r.check === "pixel_twice");
    assert.ok(twice && twice.mark === "fail", bad(rows).join(" | "));
    assert.match(twice.found, /started 2 times/);
  } finally { server.close(); }
});

test("a bot wall partway through (at checkout) reads not read there, never fail", { skip: !installed && "Playwright not installed" }, async () => {
  const { server, url } = await serve({ blockCheckout: true });
  try {
    const site = await walk({ store: url, product: `${url}/products/item`, pixel: PX });
    assert.equal(site.status, "blocked");
    const rows = judgeSite(site, ctx, rules);
    assert.ok(!rows.some((r) => r.title.endsWith("on Checkout") && r.mark === "fail"), bad(rows).join(" | "));
    assert.ok(rows.some((r) => r.title === "Checkout" && r.mark === "not read"));
  } finally { server.close(); }
});

test("a clean walk says so: 'One pixel, installed once' passes, listing the pages", () => {
  const step = (name) => ({ name, url: "https://x/", status: 200, events: [{ id: PX, ev: name === "Home" ? "PageView" : "PageView" }], fbevents: ["the page itself"], inits: [{ id: PX, by: "the page itself" }], note: "" });
  const rows = judgeSite({ status: "walked", platform: "other", steps: [step("Home")] }, ctx, rules);
  const r = rows.find((x) => x.check === "one_pixel");
  assert.equal(r.mark, "pass");
  assert.match(r.found, /Home/);
});
test("a page answering 500 is not judged: not read, never 'event missing'", () => {
  const rows = judgeSite({ status: "walked", platform: "shopify", shop: "x.myshopify.com", steps: [
    { name: "Home", url: "u", status: 200, events: [{ id: PX, ev: "PageView" }], fbevents: [], inits: [], note: "" },
    { name: "Collection", url: "u", status: 500, events: [], fbevents: [], inits: [], note: "the page answered 500" }] }, ctx, rules);
  assert.ok(!rows.some((r) => r.title.endsWith("on Collection") && r.mark === "fail"));
  assert.ok(rows.some((r) => r.title === "Collection" && r.mark === "not read"));
});
