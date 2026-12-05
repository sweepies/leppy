import { defineChannel, GET } from "eve/channels";
import { claimForm, claimNumber } from "../lib/claim-form";
import { allStores, allVendors, describeLines, loadClaims, money, span, whoDecided } from "../lib/claims";

// The Accounts Payable inbox: a public page listing every claim a regional
// manager has approved, newest first, each with its filled claim form to
// download. This is where "sent to AP" lands. It starts no agent session.

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

async function page(): Promise<string> {
  const [claims, stores, vendors] = await Promise.all([
    loadClaims("c.status = 'sent'", [], "order by c.sent_to_ap_at desc nulls last, c.id desc limit 200"),
    allStores(),
    allVendors(),
  ]);
  const total = claims.reduce((t, c) => t + c.total, 0);
  const rows = claims
    .map((c) => {
      const store = stores.get(c.str_nbr)?.name ?? `Store ${c.str_nbr}`;
      const by = whoDecided(c, stores).replace(/^the /, "");
      return `<a class="claim" href="/ap/claims/${c.id}.xlsx">
  <div class="top"><span class="store">${escape(store)}</span><span class="amount">${escape(money(c.total))}</span></div>
  <div class="what">${escape(vendors.get(c.vnd_id) ?? `Vendor ${c.vnd_id}`)} &middot; invoice ${escape(c.invoice_nbr ?? "none")} &middot; claim ${escape(claimNumber(c))}</div>
  <div class="lines">${escape(describeLines(c.lines))}</div>
  <div class="by">Approved by ${escape(by)}, ${escape(span(c.decided_s ?? 0))} ago <span class="get">Claim form .xlsx</span></div>
</a>`;
    })
    .join("\n");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Accounts Payable inbox</title>
<meta property="og:title" content="Accounts Payable inbox">
<meta property="og:description" content="Vendor credit claims approved by FreshyMart regional managers.">
<noscript><meta http-equiv="refresh" content="5"></noscript>
<style>
  :root { --green: #1f5132; --pale: #eaf3ea; --ink: #17211b; --muted: #5f6b62; --line: #d5ddd6; --bg: #f7faf7; --card: #fff; }
  @media (prefers-color-scheme: dark) { :root { --green: #7fd09a; --pale: #1c2a21; --ink: #eef3ef; --muted: #a3b0a7; --line: #2c3a31; --bg: #101612; --card: #18211b; } }
  * { box-sizing: border-box; }
  body { margin: 0; font: 16px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; color: var(--ink); background: var(--bg); }
  main { max-width: 620px; margin: 0 auto; padding: 24px 16px 48px; }
  h1 { font-size: 26px; margin: 0 0 6px; color: var(--green); }
  .lede { margin: 0 0 18px; color: var(--muted); }
  .total { display: flex; justify-content: space-between; align-items: baseline; background: var(--green); color: var(--bg); padding: 14px 16px; border-radius: 12px; margin-bottom: 18px; font-weight: 600; }
  .total strong { font-size: 24px; font-variant-numeric: tabular-nums; }
  .claim { display: block; background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: 14px 16px; margin-bottom: 12px; color: inherit; text-decoration: none; }
  .top { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; }
  .store { font-size: 17px; font-weight: 600; }
  .amount { font-size: 17px; font-weight: 700; color: var(--green); font-variant-numeric: tabular-nums; }
  .what, .by { color: var(--muted); font-size: 14px; }
  .lines { margin: 6px 0; font-size: 15px; }
  .get { float: right; color: var(--green); font-weight: 600; }
  .empty { text-align: center; color: var(--muted); padding: 40px 0; }
  footer { color: var(--muted); font-size: 13px; text-align: center; margin-top: 26px; }
</style>
</head>
<body>
<main>
  <h1>Accounts Payable inbox</h1>
  <p class="lede">Vendor credit claims approved by a regional manager. Tap one for the filled claim form.</p>
  <div class="total"><span>${claims.length} approved ${claims.length === 1 ? "claim" : "claims"}</span><strong>${escape(money(total))}</strong></div>
${rows || '  <p class="empty">Nothing has been approved yet.</p>'}
  <footer>This page updates itself. FreshyMart is a fictional grocery chain made for this demo.</footer>
</main>
<script>
  // Fetch the page again every few seconds and swap the list in place, so a new approval appears without a reload.
  setInterval(async () => {
    try {
      const html = await (await fetch(location.pathname, { cache: 'no-store' })).text();
      const next = new DOMParser().parseFromString(html, 'text/html').querySelector('main');
      if (next) document.querySelector('main').innerHTML = next.innerHTML;
    } catch (e) { /* offline for a moment: the next round tries again */ }
  }, 4000);
</script>
</body>
</html>`;
}

export default defineChannel({
  routes: [
    GET("/ap", async () => {
      try {
        return new Response(await page(), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
      } catch {
        return new Response("The inbox could not be read just now. Reload in a moment.", { status: 503, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
      }
    }),
    GET("/ap/claims/:file", async (_request, { params }) => {
      const id = /^(\d{1,12})\.xlsx$/.exec(params.file ?? "")?.[1];
      if (!id) return new Response("Not found", { status: 404 });
      try {
        const form = await claimForm(id);
        // Accounts Payable only ever receives approved claims.
        if (!form?.approved) return new Response("Not found", { status: 404 });
        return new Response(new Uint8Array(form.bytes), {
          headers: {
            "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "content-disposition": `attachment; filename="${form.filename}"`,
            "content-length": String(form.bytes.length),
            "cache-control": "no-store",
          },
        });
      } catch {
        return new Response("The claim form could not be made just now. Try again in a moment.", { status: 503 });
      }
    }),
  ],
});
