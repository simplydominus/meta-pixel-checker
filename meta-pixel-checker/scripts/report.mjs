// Writes report.json and report.html. The Meta key is cut from every saved string.
import fs from "node:fs";
import path from "node:path";

export function cutKey(s, token) {
  s = s.replace(/([?&])access_token=[^&"\\\s]*(&?)/gi, (m, sep, amp) => (amp ? sep : ""));
  s = s.replace(/(?<![A-Za-z0-9])EAA[A-Za-z0-9]{20,}/g, "[redacted]"); // any Meta key shape
  return token ? s.split(token).join("[redacted]") : s;
}

const ORDER = { fail: 0, warn: 1, "not read": 2, pass: 3, info: 4 };
// The to-do list order inside fails and inside warns: what costs money or hides sales first.
const PRIORITY = ["no_access", "last_fired", "meta_changed", "adset_pixel", "ad_tracking", "pixel_twice", "stray_pixel", "capi_sending",
  "funnel_event", "dedup", "server_ratio", "server_match", "server_connections", "page_event", "event_params", "core_setup",
  "auto_matching", "purchase_match_quality", "first_party_cookies", "track_without_code", "own_pixel_outside", "diagnostic",
  "server_copy", "event_id", "other_match_quality"];
const rank = (r) => { const i = PRIORITY.indexOf(r.check); return i < 0 ? PRIORITY.length : i; };
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
// Click paths such as "Events Manager > Settings > Conversions API" are shown as one highlighted path.
const withPaths = (s) => esc(s).replace(/(?!(?:Read|Check|Open|Turn) )[A-Z][\w&;'-]*(?: [\w&;'-]+)?(?: &gt; [\w&;'-]+(?: [\w&;'-]+)*)+/g, (m) => `<span class="path">${m}</span>`);
const LABEL = { fail: "Fix", warn: "Check", "not read": "Not read", pass: "Pass", info: "Info" };

export function summarise(rows) {
  const s = { fail: 0, warn: 0, pass: 0, "not read": 0, info: 0 };
  for (const r of rows) s[r.mark]++;
  return s;
}

function when(iso) {
  const d = new Date(iso);
  return isNaN(d) ? String(iso ?? "") : d.toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC";
}

export function writeReport(outDir, data, token, rules = {}) {
  fs.mkdirSync(outDir, { recursive: true });
  const why = rules.why || {};
  const rows = [...data.checks].sort((a, b) => ORDER[a.mark] - ORDER[b.mark] || rank(a) - rank(b));
  const json = cutKey(JSON.stringify({ ...data, checks: rows.map((r) => ({ ...r, why: r.mark === "fail" || r.mark === "warn" ? why[r.check] || "" : "" })) }, null, 2), token);
  fs.writeFileSync(path.join(outDir, "report.json"), json);
  const s = data.summary;
  const todo = rows.filter((r) => r.mark === "fail" || r.mark === "warn");
  const byHand = rows.filter((r) => r.mark === "not read");
  const areas = [...new Set(rows.map((r) => r.area))];
  const verdict = s.fail ? `${s.fail} ${s.fail === 1 ? "thing" : "things"} to fix` : s.warn ? "No breaks found" : "All clear";
  const verdictSub = s.fail
    ? `${s.warn ? `plus ${s.warn} worth a look. ` : ""}Work down the list below: the ones at the top cost the most.`
    : s.warn ? `${s.warn} ${s.warn === 1 ? "thing is" : "things are"} worth a look.` : "Every check that could be read passed.";
  const tone = s.fail ? "bad" : s.warn ? "mid" : "good";

  const card = (r, i) => `<li class="todo ${r.mark === "fail" ? "fail" : "warn"}">
  <label class="tick"><input type="checkbox" data-i="${i}"><span></span></label>
  <div class="body">
    <div class="top"><span class="n">${i + 1}</span><span class="chip ${r.mark === "fail" ? "c-fail" : "c-warn"}">${r.mark === "fail" ? "Fix now" : "Worth a look"}</span><span class="area">${esc(r.area)}</span></div>
    <h3>${esc(r.title)}</h3>
    <p class="found"><b>Found:</b> ${esc(r.found)}</p>
    ${why[r.check] ? `<p class="why"><b>Why it matters:</b> ${esc(why[r.check])}</p>` : ""}
    ${r.fix ? `<div class="fix"><b>What to do</b><p>${withPaths(r.fix)}</p></div>` : ""}
  </div>
</li>`;
  const line = (r) => `<tr class="${r.mark.replace(" ", "-")}"><td><span class="dot"></span>${esc(LABEL[r.mark])}</td><td class="t">${esc(r.title)}</td><td>${esc(r.found)}${r.fix && r.mark !== "fail" && r.mark !== "warn" ? `<div class="sm">${withPaths(r.fix)}</div>` : ""}</td><td class="src">${esc(r.source)}</td></tr>`;
  const areaBlock = (a, i) => {
    const list = rows.filter((r) => r.area === a);
    const c = summarise(list), bad = c.fail + c.warn;
    return `<details class="area-box" id="area-${i}"${bad ? " open" : ""}>
<summary><span class="name">${esc(a)}</span><span class="counts">${c.fail ? `<span class="chip c-fail">${c.fail} fix</span>` : ""}${c.warn ? `<span class="chip c-warn">${c.warn} check</span>` : ""}${c["not read"] ? `<span class="chip c-nr">${c["not read"]} not read</span>` : ""}<span class="chip c-pass">${c.pass} pass</span></span></summary>
<table>${list.map(line).join("\n")}</table>
</details>`;
  };
  const tile = (a, i) => {
    const c = summarise(rows.filter((r) => r.area === a));
    const st = c.fail ? "bad" : c.warn ? "mid" : c["not read"] && !c.pass ? "nr" : "good";
    const txt = c.fail ? `${c.fail} to fix` : c.warn ? `${c.warn} to check` : st === "nr" ? "Not read" : "All good";
    return `<a class="tile t-${st}" href="#area-${i}"><span class="tn">${esc(a)}</span><span class="tv">${txt}</span><span class="tp">${c.pass} passed</span></a>`;
  };

  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Meta pixel check ${esc(data.pixel)}</title>
<style>
:root{--bg:#f6f7f9;--card:#fff;--ink:#16181d;--mute:#667085;--line:#e6e8ec;--fail:#d92d20;--fail-bg:#fef3f2;--warn:#b54708;--warn-bg:#fffaeb;--pass:#067647;--pass-bg:#ecfdf3;--nr:#475467;--nr-bg:#f2f4f7;--accent:#3d5afe}
@media (prefers-color-scheme:dark){:root{--bg:#0f1115;--card:#171a21;--ink:#e8eaef;--mute:#98a2b3;--line:#2a2f3a;--fail:#f97066;--fail-bg:#2a1615;--warn:#fdb022;--warn-bg:#2a2010;--pass:#47cd89;--pass-bg:#10241a;--nr:#98a2b3;--nr-bg:#20242d;--accent:#8c9eff}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 Inter,system-ui,-apple-system,"Segoe UI",sans-serif}
.wrap{max-width:980px;margin:0 auto;padding:32px 20px 60px}
.meta{color:var(--mute);font-size:13px;display:flex;flex-wrap:wrap;gap:6px 16px;margin:0 0 18px}.meta b{color:var(--ink);font-weight:600}
.hero{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:26px 28px;display:flex;flex-wrap:wrap;gap:20px;align-items:center;justify-content:space-between}
.hero h1{margin:0;font-size:28px;letter-spacing:-.02em}.hero p{margin:6px 0 0;color:var(--mute)}
.hero.bad h1{color:var(--fail)}.hero.mid h1{color:var(--warn)}.hero.good h1{color:var(--pass)}
.nums{display:flex;gap:10px;flex-wrap:wrap}.num{min-width:76px;text-align:center;padding:10px 12px;border-radius:12px;background:var(--nr-bg)}
.num b{display:block;font-size:22px;line-height:1.1}.num span{font-size:12px;color:var(--mute)}
.num.f b{color:var(--fail)}.num.w b{color:var(--warn)}.num.p b{color:var(--pass)}
.safe{margin:12px 0 0;font-size:13px;color:var(--mute)}
h2{font-size:18px;margin:34px 0 12px;display:flex;align-items:center;gap:12px}
.progress{margin-left:auto;font-size:13px;color:var(--mute);font-weight:500}
.bar{height:6px;background:var(--line);border-radius:6px;overflow:hidden;margin:-4px 0 14px}.bar i{display:block;height:100%;width:0;background:var(--pass);transition:width .3s}
.tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:10px}
.tile{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px 14px;text-decoration:none;color:inherit;display:flex;flex-direction:column;border-top:4px solid var(--line)}
.tile:hover{border-color:var(--accent)}.tn{font-weight:600}.tv{font-size:14px;margin-top:2px}.tp{font-size:12px;color:var(--mute)}
.t-bad{border-top-color:var(--fail)}.t-bad .tv{color:var(--fail)}.t-mid{border-top-color:var(--warn)}.t-mid .tv{color:var(--warn)}.t-good{border-top-color:var(--pass)}.t-good .tv{color:var(--pass)}.t-nr .tv{color:var(--nr)}
ol.list{list-style:none;margin:0;padding:0;display:grid;gap:12px}
.todo{background:var(--card);border:1px solid var(--line);border-left:4px solid var(--fail);border-radius:12px;padding:16px 18px;display:flex;gap:14px}
.todo.warn{border-left-color:var(--warn)}.todo.done{opacity:.5}.todo.done h3{text-decoration:line-through}
.tick{flex:none;cursor:pointer;padding-top:2px}.tick input{position:absolute;opacity:0}.tick span{display:block;width:22px;height:22px;border:2px solid var(--line);border-radius:7px}
.tick input:checked+span{background:var(--pass);border-color:var(--pass)}.tick input:checked+span::after{content:"";display:block;width:6px;height:11px;border:solid #fff;border-width:0 2px 2px 0;transform:translate(6px,2px) rotate(45deg)}
.tick input:focus-visible+span{outline:2px solid var(--accent);outline-offset:2px}
.body{flex:1;min-width:0}.top{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.n{font-weight:700;color:var(--mute);font-size:13px}.area{font-size:12px;color:var(--mute)}
.todo h3{margin:6px 0 6px;font-size:16px}.found,.why{margin:0 0 6px;font-size:14px}.why{color:var(--mute)}
.fix{background:var(--bg);border-radius:10px;padding:10px 12px;margin-top:8px}.fix b{font-size:12px;text-transform:uppercase;letter-spacing:.05em;color:var(--accent)}.fix p{margin:2px 0 0;font-size:14px}
.path{font-weight:600;background:var(--card);border:1px solid var(--line);border-radius:6px;padding:0 5px;white-space:normal}
.chip{display:inline-block;font-size:12px;font-weight:600;padding:2px 8px;border-radius:999px}
.c-fail{color:var(--fail);background:var(--fail-bg)}.c-warn{color:var(--warn);background:var(--warn-bg)}.c-pass{color:var(--pass);background:var(--pass-bg)}.c-nr{color:var(--nr);background:var(--nr-bg)}
.hand{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:6px 18px}.hand li{padding:10px 0;border-bottom:1px solid var(--line)}.hand li:last-child{border:0}.hand ul{list-style:none;margin:0;padding:0}.hand p{margin:2px 0 0;font-size:14px;color:var(--mute)}
.area-box{background:var(--card);border:1px solid var(--line);border-radius:12px;margin-bottom:10px;overflow:hidden}
.area-box summary{cursor:pointer;padding:14px 18px;display:flex;align-items:center;gap:10px;list-style:none}.area-box summary::-webkit-details-marker{display:none}
.area-box summary::before{content:"\\25B8";color:var(--mute);transition:transform .2s}.area-box[open] summary::before{transform:rotate(90deg)}
.name{font-weight:600}.counts{margin-left:auto;display:flex;gap:6px;flex-wrap:wrap}
table{width:100%;border-collapse:collapse;font-size:14px}td{padding:9px 12px;border-top:1px solid var(--line);vertical-align:top}td:first-child{white-space:nowrap;padding-left:18px;font-weight:600;font-size:12px}
.t{font-weight:500}.src{color:var(--mute);font-size:12px}.sm{color:var(--mute);font-size:13px;margin-top:2px}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px;background:var(--nr)}
.fail .dot{background:var(--fail)}.warn .dot{background:var(--warn)}.pass .dot{background:var(--pass)}.info td{color:var(--mute)}.info .dot{background:var(--line)}
.legend{color:var(--mute);font-size:13px;margin-top:24px}
@media (max-width:640px){.hero{padding:20px}.hero h1{font-size:23px}td.src{display:none}}
@media print{body{background:#fff}.area-box{break-inside:avoid}details:not([open]) table{display:none}.tick{display:none}}
</style></head><body><div class="wrap">
<p class="meta"><span>Pixel <b>${esc(data.pixel)}</b></span>${data.store ? `<span>Store <b>${esc(data.store)}</b></span>` : ""}${data.account ? `<span>Ad account <b>${esc(data.account)}</b></span>` : ""}<span>Checked <b>${esc(when(data.run_at))}</b></span><span>Meta read through <b>${esc(data.meta_path)}</b></span></p>
<section class="hero ${tone}"><div><h1>${verdict}</h1><p>${verdictSub}</p><p class="safe">This check only read. Nothing was changed in your pixel, ads or store.</p></div>
<div class="nums"><div class="num f"><b>${s.fail}</b><span>to fix</span></div><div class="num w"><b>${s.warn}</b><span>to check</span></div><div class="num p"><b>${s.pass}</b><span>passed</span></div><div class="num"><b>${s["not read"]}</b><span>not read</span></div></div></section>
<h2>Where things stand</h2>
<div class="tiles">${areas.map(tile).join("")}</div>
${todo.length ? `<h2>Your to-do list<span class="progress" id="prog">0 of ${todo.length} done</span></h2><div class="bar"><i id="bar"></i></div>
<ol class="list">${todo.map(card).join("\n")}</ol>` : ""}
${byHand.length ? `<h2>Check these by hand</h2><div class="hand"><ul>${byHand.map((r) => `<li><b>${esc(r.title)}</b> <span class="area">${esc(r.area)}</span><p>${esc(r.found)}${r.fix ? ` ${withPaths(r.fix)}` : ""}</p></li>`).join("")}</ul></div>` : ""}
<h2>Every check, by area</h2>
${areas.map(areaBlock).join("\n")}
<p class="legend">Fix: broken or below the mark. Check: worth looking at, not proven broken. Not read: this run could not get it. Info: a figure shown for you, never counted as a pass. Your ticks are saved in this browser only.</p>
</div>
<script>
(function(){var k="mpc-${esc(data.pixel)}-${esc(data.run_at)}",box=[].slice.call(document.querySelectorAll(".tick input")),saved={};
try{saved=JSON.parse(localStorage.getItem(k)||"{}")}catch(e){}
function draw(){var d=0;box.forEach(function(b){b.closest(".todo").classList.toggle("done",b.checked);if(b.checked)d++});
var p=document.getElementById("prog"),bar=document.getElementById("bar");if(p){p.textContent=d+" of "+box.length+" done";bar.style.width=(box.length?100*d/box.length:0)+"%"}}
box.forEach(function(b){b.checked=!!saved[b.dataset.i];b.addEventListener("change",function(){saved[b.dataset.i]=b.checked;try{localStorage.setItem(k,JSON.stringify(saved))}catch(e){}draw()})});draw()})();
</script></body></html>`;
  fs.writeFileSync(path.join(outDir, "report.html"), cutKey(html, token));
  return outDir;
}
