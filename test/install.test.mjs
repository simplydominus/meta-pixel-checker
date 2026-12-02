// install.mjs on a made-up empty home folder: the right copies, a linked folder skipped and named.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), ".."); // works in folders with spaces
const run = (home) => execFileSync(process.execPath, [path.join(repo, "install.mjs")], { env: { ...process.env, HOME: home, USERPROFILE: home }, encoding: "utf8" });

test("installs into the fewest folders that cover every AI found, and replaces an older copy", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "mpc-home-"));
  for (const d of [".claude", ".codex", ".grok", ".gemini", ".cursor"]) fs.mkdirSync(path.join(home, d));
  const out = run(home);
  for (const rel of [".claude/skills", ".agents/skills", ".gemini/config/skills"]) assert.ok(fs.existsSync(path.join(home, rel, "meta-pixel-checker", "SKILL.md")), rel);
  assert.ok(!fs.existsSync(path.join(home, ".codex", "skills")), "Codex reads ~/.agents/skills");
  assert.ok(!fs.existsSync(path.join(home, ".cursor", "skills")), "Cursor is unconfirmed; ~/.agents/skills covers it if its docs are right");
  assert.equal((out.match(/Installed/g) || []).length, 3);
  assert.equal((run(home).match(/Replaced/g) || []).length, 3);
  fs.rmSync(home, { recursive: true, force: true });
});

test("Grok alone gets ~/.agents/skills; Grok with Claude gets only ~/.claude/skills; Cursor alone gets nothing", () => {
  const only = (dirs) => { const home = fs.mkdtempSync(path.join(os.tmpdir(), "mpc-home-")); for (const d of dirs) fs.mkdirSync(path.join(home, d)); let out = ""; try { out = run(home); } catch (e) { out = String(e.stdout); } const r = [".claude/skills", ".agents/skills"].filter((x) => fs.existsSync(path.join(home, x, "meta-pixel-checker"))); fs.rmSync(home, { recursive: true, force: true }); return { r, out }; };
  assert.deepEqual(only([".grok"]).r, [".agents/skills"]);
  assert.deepEqual(only([".grok", ".claude"]).r, [".claude/skills"]);
  assert.match(only([".cursor"]).out, /No AI folder found/);
});

test("a folder on the way that is a link (~/.gemini/config) is skipped too", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "mpc-home-"));
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), "mpc-shared-"));
  fs.mkdirSync(path.join(home, ".gemini"));
  fs.symlinkSync(shared, path.join(home, ".gemini", "config"), "junction");
  assert.match(run(home), /Skipped .*config.skills.meta-pixel-checker .*is a link/);
  assert.deepEqual(fs.readdirSync(shared), []);
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(shared, { recursive: true, force: true });
});

test("a skills folder that is a link is skipped and named, never written through", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "mpc-home-"));
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), "mpc-shared-"));
  fs.mkdirSync(path.join(home, ".claude"));
  fs.symlinkSync(shared, path.join(home, ".claude", "skills"), "junction");
  const out = run(home);
  assert.match(out, /Skipped .*\.claude.skills.meta-pixel-checker .*is a link/);
  assert.deepEqual(fs.readdirSync(shared), []);
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(shared, { recursive: true, force: true });
});

test("an update keeps the user's changed marks as rules.json.bak", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "mpc-home-"));
  fs.mkdirSync(path.join(home, ".claude"));
  run(home);
  const rules = path.join(home, ".claude", "skills", "meta-pixel-checker", "rules.json");
  fs.writeFileSync(rules, fs.readFileSync(rules, "utf8").replace('"purchase_warn_below": 9', '"purchase_warn_below": 8.5'));
  assert.match(run(home), /previous rules.json was kept/);
  assert.match(fs.readFileSync(rules + ".bak", "utf8"), /8\.5/);
  fs.rmSync(home, { recursive: true, force: true });
});

test("Grok with a linked ~/.claude/skills still gets a copy in ~/.agents/skills", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "mpc-home-"));
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), "mpc-shared-"));
  fs.mkdirSync(path.join(home, ".claude")); fs.mkdirSync(path.join(home, ".grok"));
  fs.symlinkSync(shared, path.join(home, ".claude", "skills"), "junction");
  run(home);
  assert.ok(fs.existsSync(path.join(home, ".agents", "skills", "meta-pixel-checker", "SKILL.md")));
  assert.deepEqual(fs.readdirSync(shared), []);
  fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(shared, { recursive: true, force: true });
});

test("a second update keeps the earlier rules.json.bak", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "mpc-home-"));
  fs.mkdirSync(path.join(home, ".claude"));
  run(home);
  const dir = path.join(home, ".claude", "skills", "meta-pixel-checker");
  fs.writeFileSync(path.join(dir, "rules.json.bak"), "earlier backup");
  run(home);
  assert.equal(fs.readFileSync(path.join(dir, "rules.json.bak"), "utf8"), "earlier backup");
  fs.rmSync(home, { recursive: true, force: true });
});
