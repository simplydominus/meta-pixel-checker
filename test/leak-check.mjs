#!/usr/bin/env node
// Leak check: no real ids, keys or the maker's client words in any file or anywhere in the git history.
// The client words are never in the repo or on GitHub: they come from MPC_LEAK_WORDS (comma list) or the file
// named by MPC_LEAK_WORDS_FILE, on the maker's own computer, where a pre-push hook runs this check before every
// push. On GitHub it checks ids and keys only. Prints the number of hits; exits 1 when there is any.
import fs from "node:fs";
import { execSync } from "node:child_process";
import { pathToFileURL } from "node:url";

// The repo's made-up ids, and the id of Meta's public help page the README links to; any other number of
// 10 or more digits is a hit.
const MADE_UP = new Set(["503306463479099","100000000000001", "100000000000002", "100000000000009", "100000000000100", "200000000000001", "200000000000002", "200000000000003","300000000000001", "300000000000002", "300000000000100", "300000000000999"]);

export function scan(text, where, words = new Set()) {
  const hits = [];
  text.split("\n").forEach((line, i) => {
    const at = `${where}:${i + 1}`;
    for (const n of line.match(/\d{10,}/g) || []) if (!MADE_UP.has(n)) hits.push(`${at}: a ${n.length}-digit number`);
    if (/(?<![A-Za-z0-9])EAA[A-Za-z0-9]{20,}/.test(line)) hits.push(`${at}: a Meta key`);
    if (/access_token=[A-Za-z0-9]{10,}/.test(line)) hits.push(`${at}: an access token`);
    const low = line.toLowerCase();
    for (const w of words) if (low.includes(w)) hits.push(`${at}: a client word`); // inside longer words too
  });
  return hits;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const sh = (c) => execSync(c, { encoding: "utf8", maxBuffer: 1 << 30 });
  const list = process.env.MPC_LEAK_WORDS || (process.env.MPC_LEAK_WORDS_FILE ? fs.readFileSync(process.env.MPC_LEAK_WORDS_FILE, "utf8") : "");
  const words = new Set(list.split(/[,\n]/).map((w) => w.trim().toLowerCase()).filter(Boolean));
  const hits = [];
  if (!words.size) console.log("note: no client word list given (MPC_LEAK_WORDS or MPC_LEAK_WORDS_FILE): ids and keys checked only");
  for (const f of sh("git ls-files --cached --others --exclude-standard").split("\n").filter(Boolean)) hits.push(...scan(fs.readFileSync(f, "utf8"), f, words));
  // the whole history of this repo (HEAD, its branches and tags; not copies of a remote): every commit message and change; a git error fails the check
  const lines = sh("git log -p HEAD --branches --tags --format=commit-message:%B --no-color").split("\n").filter((l) => !/^(index |diff --git |@@ )/.test(l));
  hits.push(...scan(lines.join("\n"), "git history", words));
  for (const h of hits) console.log(h);
  console.log(hits.length);
  process.exitCode = hits.length ? 1 : 0;
}
