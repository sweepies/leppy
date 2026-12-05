import { defineChannel, GET } from "eve/channels";
import { LOGO_PNG_BASE64 } from "../lib/brand";
import { allStores } from "../lib/claims";
import { legacy, storyToday } from "../lib/db";
import { demoOrgId } from "../lib/identity";
import { parReport, prettyItem } from "../lib/legacy-data";
import { currentPars } from "../lib/pars";

// A store's deli par sheet, drawn from the pars in force right now, so a par
// changed by text is on the next sheet printed:
//
//   GET /par-sheet/12     the sheet for store 12, for the week ahead
//   GET /brand/logo.png   the logo it uses
//
// It is a printable landscape page with the same layout as the sheet Leppy
// reads from photos. It starts no agent session.

const DAYS = ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"];
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const title = (s: string) => prettyItem(s).replace(/\b\p{L}/gu, (c) => c.toUpperCase());

/** The Monday after the story's today, as "Dec 7". */
function nextMonday(): string {
  const d = new Date(`${storyToday().date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + ((8 - d.getUTCDay()) % 7 || 7));
  return d.toLocaleDateString("en-CA", { month: "short", day: "numeric", timeZone: "UTC" });
}

async function sheet(store: number): Promise<string | null> {
  const stores = await allStores();
  const s = stores.get(store);
  if (!s) return null;
  const orgId = await demoOrgId();
  const [items, report, changed] = await Promise.all([
    legacy<{ itm_nbr: string; itm_desc: string }>("select itm_nbr, itm_desc from legacy.itm_mstr where dept_cd = 'DLI' and stat_cd = 'A' order by itm_nbr"),
    parReport(orgId, [store]),
    currentPars(orgId, [store]),
  ]);
  const printed = new Map((report.byStore.get(store) ?? []).map((l) => [l.itm_nbr, l.par]));
  let anyChanged = false;
  const rows = items
    .map((i) => {
      const n = Number(i.itm_nbr);
      const set = changed.get(`${store}:${n}`);
      const par = set?.par ?? printed.get(n);
      if (set) anyChanged = true;
      const cell = par == null || par === 0 ? "" : `${par}${set ? '<sup title="changed">●</sup>' : ""}`;
      return `<tr><td class="code">${n}</td><td class="item">${esc(title(i.itm_desc))}</td>${DAYS.map(() => `<td class="par">${cell}</td><td class="made"></td>`).join("")}</tr>`;
    })
    .concat(Array.from({ length: 2 }, () => `<tr class="blank"><td class="code"></td><td class="item"></td>${DAYS.map(() => '<td class="par"></td><td class="made"></td>').join("")}</tr>`))
    .join("\n");

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Deli par sheet, ${esc(s.name)}</title>
<style>
  @page { size: letter landscape; margin: 0.4in; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: Helvetica, Arial, sans-serif; color: #111; background: #fff; }
  .sheet { width: 10.2in; margin: 0 auto; padding: 0.1in 0; }
  header { display: flex; align-items: flex-end; justify-content: space-between; gap: 0.3in; }
  .logo { height: 0.48in; flex: none; }
  h1 { font-size: 20pt; margin: 0; letter-spacing: 0.02em; }
  .sub { font-size: 9pt; color: #444; margin-top: 2pt; }
  .fields { display: grid; grid-template-columns: repeat(4, 1fr); gap: 0.25in; margin: 0.18in 0 0.12in; font-size: 10pt; }
  .field { border-bottom: 1.2pt solid #111; padding-bottom: 3pt; min-height: 0.3in; display: flex; align-items: flex-end; gap: 6pt; }
  .field b { font-size: 8pt; text-transform: uppercase; letter-spacing: 0.06em; color: #444; white-space: nowrap; }
  .field span { font-size: 12pt; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  th, td { border: 1pt solid #111; text-align: center; padding: 0; }
  thead th { font-size: 10pt; background: #e8f1e8; height: 0.26in; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  thead .sm th { font-size: 7.5pt; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em; height: 0.2in; background: #f5f8f5; }
  col.code { width: 0.85in; } col.item { width: 2.05in; }
  td { height: 0.5in; font-size: 15pt; }
  td.code { font-size: 9pt; color: #333; }
  td.item { text-align: left; padding-left: 7pt; font-size: 12pt; font-weight: 600; }
  td.par { background: #f5f8f5; font-weight: 700; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  td.par sup { font-size: 7pt; color: #1f7a45; margin-left: 1pt; }
  th.day { border-left-width: 2pt; } td.par, th.parh { border-left-width: 2pt; }
  footer { display: flex; justify-content: space-between; margin-top: 0.12in; font-size: 8.5pt; color: #444; }
  .bar { display: none; }
  @media screen {
    body { background: #ddd; }
    .sheet { background: #fff; padding: 0.4in; width: 11in; margin: 0.3in auto; box-shadow: 0 2px 12px rgba(0,0,0,.2); }
    .bar { display: flex; gap: 12px; align-items: center; justify-content: center; padding: 10px; font-size: 14px; color: #333; }
    .bar button { font: inherit; font-weight: 600; padding: 7px 16px; border-radius: 8px; border: 0; background: #1f5132; color: #fff; }
  }
</style></head><body>
<div class="bar"><span>Pars as they stand right now${anyChanged ? "; ● marks a par changed through Leppy" : ""}.</span><button onclick="print()">Print</button></div>
<div class="sheet">
  <header>
    <div><h1>DELI PRODUCTION PAR SHEET</h1><div class="sub">Write the number made beside each par. One sheet per week. Text a photo of the sheet to Leppy at close.</div></div>
    <img class="logo" alt="FreshyMart" src="/brand/logo.png">
  </header>
  <div class="fields">
    <div class="field"><b>Store</b><span>#${store} ${esc(s.name)}</span></div>
    <div class="field"><b>Dept</b><span>DELI</span></div>
    <div class="field"><b>Week of (Mon)</b><span>${nextMonday()}</span></div>
    <div class="field"><b>Prepared by</b><span></span></div>
  </div>
  <table>
    <colgroup><col class="code"><col class="item">${DAYS.map(() => "<col><col>").join("")}</colgroup>
    <thead>
      <tr><th rowspan="2">Item #</th><th rowspan="2">Product</th>${DAYS.map((d) => `<th class="day" colspan="2">${d}</th>`).join("")}</tr>
      <tr class="sm">${DAYS.map(() => '<th class="parh">Par</th><th>Made</th>').join("")}</tr>
    </thead>
    <tbody>
${rows}
    </tbody>
  </table>
  <footer><span>PAR = how many to make. MADE = how many were actually made. Leave MADE blank if the item was not produced that day.${anyChanged ? " ● = par changed since the last sheet." : ""}</span><span>Form FM-DLI-PAR rev. 1</span></footer>
</div></body></html>`;
}

export default defineChannel({
  routes: [
    GET("/par-sheet/:store", async (_request, { params }) => {
      const store = Number(params.store);
      const html = Number.isInteger(store) ? await sheet(store) : null;
      if (!html) return new Response("There is no store with that number.", { status: 404 });
      return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
    }),
    GET("/brand/logo.png", async () => new Response(Buffer.from(LOGO_PNG_BASE64, "base64"), { headers: { "content-type": "image/png", "cache-control": "public, max-age=3600" } })),
  ],
});
