#!/usr/bin/env node
// Copies the meta-pixel-checker skill into the home skill folder of each AI found on this computer.
// Folders confirmed against each vendor's docs on 2026-12-02 (README, "Where it installs").
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), "meta-pixel-checker");
const home = os.homedir();
const has = (d) => fs.existsSync(path.join(home, d));
const isLink = (p) => { try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; } };

// The link on the way to <home>/<rel>/meta-pixel-checker, if any: never written through.
const linkOn = (rel) => { const parts = rel.split("/"), steps = parts.map((_, i) => path.join(home, ...parts.slice(0, i + 1)));
  return [...steps, path.join(home, rel, "meta-pixel-checker")].find(isLink); };
const targets = [];
if (has(".claude")) targets.push([".claude/skills", "Claude Code, Grok Build"]);
// Grok Build reads ~/.claude/skills too, so it needs ~/.agents/skills only when no copy can land in ~/.claude/skills.
// Cursor's own docs could not be read (2026-12-02): it is not a reason to write anywhere.
const claudeCopy = has(".claude") && !linkOn(".claude/skills");
if ([".agents", ".codex", ".gemini"].some(has) || (has(".grok") && !claudeCopy)) targets.push([".agents/skills", "Codex, Gemini CLI, Grok Build"]);
if (has(".gemini")) targets.push([".gemini/config/skills", "Antigravity"]);

if (!targets.length) {
  console.log("No AI folder found in your home folder (.claude, .agents, .codex, .grok, .gemini).");
  console.log(`Copy the folder ${SRC} into your AI's skills folder by hand (README, "Where it installs").`);
  process.exit(1);
}
for (const [rel, who] of targets) {
  const dir = path.join(home, rel), dest = path.join(dir, "meta-pixel-checker");
  // A linked folder points somewhere shared (another drive, another tool's folder): never write through it.
  const link = linkOn(rel); // any folder on the way, not only the last one
  if (link) { console.log(`Skipped ${dest} (${who}): ${link} is a link; copy the skill there by hand if you want it.`); continue; }
  // The repo itself cloned into this skills folder: it already is the skill there; deleting it would delete the source.
  if ((path.resolve(SRC) + path.sep).toLowerCase().startsWith((path.resolve(dest) + path.sep).toLowerCase())) { console.log(`Skipped ${dest} (${who}): this download sits inside it; move the download elsewhere and run install.mjs again.`); continue; }
  fs.mkdirSync(dir, { recursive: true });
  const had = fs.existsSync(dest);
  // Marks the user changed are kept beside the new copy, never lost on an update.
  const oldRules = had && fs.existsSync(path.join(dest, "rules.json")) ? fs.readFileSync(path.join(dest, "rules.json"), "utf8") : null;
  const oldBak = had && fs.existsSync(path.join(dest, "rules.json.bak")) ? fs.readFileSync(path.join(dest, "rules.json.bak"), "utf8") : null;
  if (had) fs.rmSync(dest, { recursive: true, force: true }); // only this skill's own older copy
  // only the skill's own files: no report or input file a run may have left in the source folder
  fs.cpSync(SRC, dest, { recursive: true, filter: (p) => !/(^|[\\/])(pixel-reports|node_modules|meta-input\.json|report\.(html|json))$/.test(p) });
  console.log(`${had ? "Replaced" : "Installed"} ${dest} (${who})`);
  if (oldBak) fs.writeFileSync(path.join(dest, "rules.json.bak"), oldBak); // an earlier backup survives this update
  if (oldRules && oldRules !== fs.readFileSync(path.join(SRC, "rules.json"), "utf8")) {
    fs.writeFileSync(path.join(dest, "rules.json.bak"), oldRules);
    console.log(`  Your previous rules.json was kept as ${path.join(dest, "rules.json.bak")}: copy any numbers you changed into the new rules.json.`);
  }
}
console.log('Done. In your AI, say "check my Meta pixel".');
