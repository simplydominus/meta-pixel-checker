// Ads side: do the active ad sets optimise on the pixel and Purchase, and do the active ads report to it.
import { makeRow, NR } from "./meta.mjs";

const active = encodeURIComponent('["ACTIVE"]');

export async function collectAds(get, account) {
  const act = `act_${String(account).replace(/^act_/, "")}`;
  const adsets = await get.all(`${act}/adsets?fields=id,name,effective_status,promoted_object&effective_status=${active}&limit=200`);
  const ads = await get.all(`${act}/ads?fields=id,name,adset_id,effective_status,tracking_specs&effective_status=${active}&limit=200`);
  // Meta's filter also returns ads and ad sets of paused campaigns (seen 2026-12-02): keep only what really runs
  const live = (x) => x.effective_status === "ACTIVE";
  return {
    adsets: adsets.filter(live).map((a) => ({ id: a.id, name: a.name, pixel_id: a.promoted_object?.pixel_id ?? null, event: a.promoted_object?.custom_event_type ?? null })),
    ads: ads.filter(live).map((a) => ({ id: a.id, name: a.name, adset_id: a.adset_id, pixels: (a.tracking_specs || []).flatMap((t) => t.fb_pixel || []) })),
  };
}

export function judgeAds(meta, ctx, rules) {
  const row = makeRow(rules);
  const rows = [];
  const sets = meta?.adsets?.value, ads = meta?.ads?.value;
  if (!sets) rows.push(row("Ads", "adset_pixel", "Active ad sets", NR, "Ad sets not read", "check_by_hand", { path: "Ads Manager > Ad sets > Conversion > Dataset and event" }));
  else {
    let good = 0;
    const notConversion = [];
    for (const s of sets) {
      if (!s.pixel_id) { notConversion.push(s.name); continue; }
      if (s.pixel_id === NR) { rows.push(row("Ads", "adset_pixel", `Ad set ${s.name}`, NR, "Its pixel id was not read (a dataset name is not enough)", "check_by_hand", { path: "Ads Manager > the ad set > Conversion > Dataset" }, s.source)); continue; }
      const ours = s.pixel_id === ctx.pixel || ctx.otherPixels.has(s.pixel_id);
      const purchase = String(s.event || "").toUpperCase() === "PURCHASE";
      if (!ours) rows.push(row("Ads", "adset_pixel", `Ad set ${s.name}`, "fail", `Optimises on pixel ${s.pixel_id}, not yours`, "adset_pixel", { name: s.name, pixel: ctx.pixel }, s.source));
      else if (s.event === NR || !s.event) rows.push(row("Ads", "adset_pixel", `Ad set ${s.name}`, NR, "Its conversion event was not read", "check_by_hand", { path: "Ads Manager > the ad set > Conversion > Conversion event" }, s.source));
      else if (!purchase) rows.push(row("Ads", "adset_pixel", `Ad set ${s.name}`, "warn", `Optimises on ${s.event || "no event"}, not Purchase`, "adset_pixel", { name: s.name, pixel: s.pixel_id }, s.source));
      else good++;
    }
    const conv = sets.filter((s) => s.pixel_id && s.pixel_id !== NR).length; // ad sets whose pixel id was read
    if (conv) rows.push(row("Ads", "adset_pixel", "Active conversion ad sets", good === conv ? "pass" : "info", `${good} of ${conv} optimise on your pixel and Purchase`, "", {}, meta.adsets.source));
    else if (!sets.some((s) => s.pixel_id === NR)) rows.push(row("Ads", "adset_pixel", "Active conversion ad sets", "info", sets.length ? "None of the active ad sets optimises on a pixel" : "No active ad sets", "", {}, meta.adsets.source));
    if (notConversion.length) rows.push(row("Ads", "adset_no_promoted", "Ad sets without a conversion event", "info", `Not conversion ad sets: ${notConversion.join(", ")}`, "", {}, meta.adsets.source));
  }
  if (!ads) rows.push(row("Ads", "ad_tracking", "Active ads", NR, "Ads not read", "check_by_hand", { path: "Ads Manager > Ads > Tracking > Website events" }));
  else {
    const unread = ads.filter((a) => a.pixels === null);
    if (unread.length) rows.push(row("Ads", "ad_tracking", "Ads whose tracking was not read", NR, `${unread.length} ads`, "check_by_hand", { path: "Ads Manager > the ad > Tracking > Website events" }, meta.ads.source));
    const read = ads.filter((a) => a.pixels !== null);
    // an ad may report to the user's pixel or to a pixel the user runs on purpose
    const missing = read.filter((a) => !a.pixels.some((p) => p === ctx.pixel || ctx.otherPixels.has(p)));
    for (const a of missing) rows.push(row("Ads", "ad_tracking", `Ad ${a.name}`, "fail", a.pixels.length ? `Reports to pixel ${a.pixels.join(", ")}, not yours` : "Reports to no pixel", "ad_tracking", { name: a.name, pixel: ctx.pixel }, a.source));
    if (read.length || !ads.length) rows.push(row("Ads", "ad_tracking", "Active ads tracking your pixel", missing.length ? "info" : read.length ? "pass" : "info", read.length ? `${read.length - missing.length} of ${read.length}` : "No active ads", "", {}, meta.ads.source)); // never a pass on 0 read
  }
  return rows;
}
