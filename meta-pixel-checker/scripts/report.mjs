// Writes report.json and report.html. The Meta key is cut from every saved string.
import fs from "node:fs";
import path from "node:path";

export function cutKey(s, token) {
  s = s.replace(/([?&])access_token=[^&"\\\s]*(&?)/gi, (m, sep, amp) => (amp ? sep : ""));
  s = s.replace(/(?<![A-Za-z0-9])EAA[A-Za-z0-9]{20,}/g, "[redacted]"); // any Meta key shape
  return token ? s.split(token).join("[redacted]") : s;
}

const ORDER = { fail: 0, warn: 1, "not read": 2, pass: 3, info: 4 };
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

export function summarise(rows) {
  const s = { fail: 0, warn: 0, pass: 0, "not read": 0, info: 0 };
  for (const r of rows) s[r.mark]++;
  return s;
}

export function writeReport(outDir, data, token) {
  fs.mkdirSync(outDir, { recursive: true });
  const rows = [...data.checks].sort((a, b) => ORDER[a.mark] - ORDER[b.mark]);
  const json = cutKey(JSON.stringify({ ...data, checks: rows }, null, 2), token);
  fs.writeFileSync(path.join(outDir, "report.json"), json);
  const s = data.summary;
  const areas = [...new Set(rows.map((r) => r.area))];
  const table = (list) => list.map((r) => `<tr class="${r.mark.replace(" ", "-")}"><td class="m">${esc(r.mark)}</td><td>${esc(r.title)}</td><td>${esc(r.found)}</td><td>${esc(r.fix)}</td><td class="src">${esc(r.source)}</td></tr>`).join("\n");
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Meta pixel check ${esc(data.pixel)}</title>
<style>
body{font:15px/1.45 system-ui,sans-serif;max-width:1100px;margin:2rem auto;padding:0 1rem;color:#1d1d1f}
h1{font-size:1.4rem;margin:0 0 .2rem}.sub{color:#666;margin:0 0 1rem}
.sum span{display:inline-block;margin:0 .6rem .4rem 0;padding:.25rem .6rem;border-radius:6px;font-weight:600}
table{width:100%;border-collapse:collapse;margin:.4rem 0 1.6rem}td{padding:.45rem .5rem;border-bottom:1px solid #e5e5e5;vertical-align:top}
h2{font-size:1.1rem;margin:1.4rem 0 .2rem}.m{font-weight:700;white-space:nowrap;text-transform:uppercase;font-size:.8rem}.src{color:#888;font-size:.8rem}
.fail .m,.s-fail{color:#b3261e}.s-fail{background:#fde7e5}.warn .m,.s-warn{color:#8a5a00}.s-warn{background:#fff3d6}
.pass .m,.s-pass{color:#1e7b34}.s-pass{background:#e3f5e8}.not-read .m,.s-nr{color:#555}.s-nr{background:#eee}
.info td{color:#777}.info .m{color:#999}.s-info{background:#f2f2f2;color:#777}
@media (prefers-color-scheme:dark){body{background:#161616;color:#eee}td{border-color:#333}.info td{color:#999}}
</style></head><body>
<h1>Meta pixel check: ${esc(data.pixel)}</h1>
<p class="sub">${esc(data.run_at)} · Meta read through ${esc(data.meta_path)} · store ${esc(data.store || "not given")} · nothing was changed</p>
<p class="sum"><span class="s-fail">${s.fail} fail</span><span class="s-warn">${s.warn} warn</span><span class="s-pass">${s.pass} pass</span><span class="s-nr">${s["not read"]} not read</span><span class="s-info">${s.info} info</span></p>
${areas.map((a) => { const list = rows.filter((r) => r.area === a); return `<h2>${esc(a)}</h2><table>${table(list.filter((r) => r.mark !== "info"))}${table(list.filter((r) => r.mark === "info"))}</table>`; }).join("\n")}
<p class="sub">Fail: broken or against the mark. Warn: worth looking at, not proven broken. Info: a figure shown for you, never counted as a pass. Not read: this path could not get it.</p>
</body></html>`;
  fs.writeFileSync(path.join(outDir, "report.html"), cutKey(html, token));
  return outDir;
}
