#!/usr/bin/env node
// Meta pixel checker. Reads only; changes nothing anywhere.
// node check.mjs --pixel <id> [--account <ad account id>] [--store <https://store>] [--product <product page url>]
//   [--other-pixels <id,id>] [--shop <name.myshopify.com>] [--domains <host,host>] [--input meta-input.json] [--out <folder>] [--no-walk]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { makeGet, collectMeta, normalize, judgeMeta, makeRow, StopRun, ShapeError, NR } from "./meta.mjs";
import { collectAds, judgeAds } from "./ads.mjs";
import { writeReport, summarise, cutKey } from "./report.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (name, dflt = null) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : dflt; };
const list = (s) => (s ? s.split(",").map((x) => x.trim()).filter(Boolean) : []);

const pixel = opt("--pixel");
if (!pixel || !/^\d+$/.test(pixel)) { console.error("Usage: node check.mjs --pixel <pixel id> [--account <id>] [--store <url>] [--product <url>] [--input meta-input.json] [--out <folder>]"); process.exit(2); }
const account = opt("--account")?.replace(/^act_/, "") || null;
if (account && !/^\d+$/.test(account)) { console.error("The ad account id must be its number, for example 123456789 or act_123456789."); process.exit(2); }
const store = opt("--store");
const product = opt("--product");
const input = opt("--input");
const token = process.env.META_ADS_READ_TOKEN || "";
const rules = JSON.parse(fs.readFileSync(path.join(here, "..", "rules.json"), "utf8"));
const now = Date.now();
const date = new Date(now).toISOString().slice(0, 10);
const outDir = path.resolve(opt("--out") || path.join(process.cwd(), "pixel-reports", `${date}-${pixel}`));

const ctx = { pixel, store, shop: opt("--shop"), domains: list(opt("--domains")), otherPixels: new Set(list(opt("--other-pixels"))), now };
const rows = [];
const row = makeRow(rules);

async function main() {
  // 0. The AI's file is read and checked first, so a bad file stops the run before the walk is spent.
  let raw = null, metaPath = "none", refused = false;
  if (input) {
    try { raw = JSON.parse(fs.readFileSync(input, "utf8").replace(/^﻿/, "")); } // Windows PowerShell adds a byte-order mark
    catch (e) { throw new StopRun(`${input} could not be read as JSON (${e.message.split("\n")[0]}): write it again`); }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new StopRun(`${input} must hold one JSON object (SKILL.md, "meta-input.json shape"): write it again`);
    metaPath = raw.source || "meta-input.json";
    const idv = raw.pixel?.id, fileId = String((idv && typeof idv === "object" ? idv.value : idv) ?? "").trim();
    if (fileId && fileId !== pixel) throw new StopRun(`${input} is for pixel ${fileId}, not ${pixel}: write it again for this pixel`);
  }
  // 1. Store walk: it can name the store's myshopify host and the script that loads a second pixel.
  let site = null;
  if (store && !argv.includes("--no-walk")) {
    const { walk, judgeSite } = await import("./site.mjs");
    try { site = await walk({ store, product, pixel }); }
    catch (e) { site = { status: "error", error: e.message.split("\n")[0], steps: [] }; } // the Meta checks still run
    if (site.shop && !ctx.shop) ctx.shop = site.shop;
    ctx.scriptFor = (id) => site.pixelScripts?.[id];
    rows.push(...judgeSite(site, ctx, rules));
  } else rows.push(row("Store walk", "walk", "Store walk", NR, store ? "Skipped on request (--no-walk)" : "No store address was given", "check_by_hand", { path: "run again with --store and --product" }));
  // 2. Meta: the AI's file (connector or browser path), else the key, else nothing.
  if (!input && token) {
    metaPath = "Meta API (key)";
    const get = makeGet(token);
    try {
      raw = await collectMeta(get, { pixel, account, now });
      if (account) {
        try { Object.assign(raw, await collectAds(get, account)); }
        catch (e) { if (e instanceof StopRun) throw e; raw.problems.push({ what: "active ad sets and ads", changed: e instanceof ShapeError, message: e.message }); }
      }
    } catch (e) {
      if (!(e instanceof StopRun)) throw e;
      refused = true; raw = null; // the report is still written, with the store walk if it ran
      rows.push(row("Pixel settings", "no_access", "Meta access", NR, e.message, "no_access"));
    }
  }
  const meta = normalize(raw);
  if (!refused) rows.push(...judgeMeta(meta, ctx, rules));
  if (meta && (account || input)) rows.push(...judgeAds(meta, ctx, rules));
  else if (meta) rows.push(row("Ads", "adset_pixel", "Active ad sets and ads", NR, "No ad account id was given", "check_by_hand", { path: "run again with --account" }));
  const summary = summarise(rows);
  writeReport(outDir, { pixel, account, store, product, run_at: new Date(now).toISOString(), meta_path: metaPath, walk: site ? site.status : "not run", summary, checks: rows }, token, rules);
  const say = (s) => console.log(cutKey(s, token));
  say(`Report: ${path.join(outDir, "report.html")}`);
  say(`fail ${summary.fail} · warn ${summary.warn} · pass ${summary.pass} · not read ${summary["not read"]} · info ${summary.info}`);
  for (const r of rows.filter((x) => x.mark === "fail" || x.mark === "warn")) say(`${r.mark.toUpperCase()} ${r.title}: ${r.found}${r.fix ? ` -> ${r.fix}` : ""}`);
  if (refused) { say("The Meta read stopped (see the Meta access line): the Meta lines were not read."); process.exitCode = 1; }
}

main().catch((e) => {
  console.error(cutKey(String(e.message || e), token));
  process.exitCode = e instanceof StopRun ? 1 : 3; // not process.exit(): on Windows it can crash while network handles close
});
