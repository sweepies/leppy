import { defineChannel, GET } from "eve/channels";
import { sampleFiles } from "../lib/sample-files";
import { LEPPY_JOIN_CODE, LEPPY_NUMBER } from "../lib/site";

// A public page of sample files for people trying Leppy: /samples lists them
// and /samples/<file> serves each one. It starts no agent session.

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function page(): string {
  const cards = Object.values(sampleFiles)
    .map((f) => {
      const url = `/samples/${f.slug}`;
      const isImage = f.type.startsWith("image/");
      return `<article>
  ${isImage ? `<a href="${url}"><img src="${url}" alt="${escape(f.title)}" loading="lazy"></a>` : `<a class="doc" href="${url}">XLSX</a>`}
  <div class="body">
    <h2>${escape(f.title)}</h2>
    <p>${escape(f.blurb)}</p>
    <div class="actions">
      <button data-url="${url}" data-name="${escape(f.slug)}" data-type="${f.type}">Send to Leppy</button>
      <a href="${url}" download="${escape(f.slug)}">Save</a>
    </div>
  </div>
</article>`;
    })
    .join("\n");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Leppy samples</title>
<meta property="og:title" content="Leppy sample files">
<meta property="og:description" content="Par sheets, an invoice and a claim form to text to Leppy.">
<style>
  :root { --green: #1f5132; --pale: #eaf3ea; --ink: #17211b; --muted: #5f6b62; --line: #d5ddd6; --bg: #f7faf7; --card: #fff; }
  @media (prefers-color-scheme: dark) { :root { --green: #7fd09a; --pale: #1c2a21; --ink: #eef3ef; --muted: #a3b0a7; --line: #2c3a31; --bg: #101612; --card: #18211b; } }
  * { box-sizing: border-box; }
  body { margin: 0; font: 16px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; color: var(--ink); background: var(--bg); }
  main { max-width: 560px; margin: 0 auto; padding: 24px 16px 48px; }
  h1 { font-size: 26px; margin: 0 0 6px; color: var(--green); }
  .lede { margin: 0 0 18px; color: var(--muted); }
  .start { display: block; text-align: center; background: var(--green); color: var(--bg); font-weight: 600; text-decoration: none; padding: 13px; border-radius: 12px; margin-bottom: 22px; }
  article { background: var(--card); border: 1px solid var(--line); border-radius: 14px; overflow: hidden; margin-bottom: 16px; }
  article img { display: block; width: 100%; max-height: 300px; object-fit: cover; object-position: top; background: var(--pale); }
  .doc { display: grid; place-items: center; height: 110px; background: var(--pale); color: var(--green); font-weight: 700; letter-spacing: 0.15em; text-decoration: none; }
  .body { padding: 14px 16px 16px; }
  h2 { font-size: 17px; margin: 0 0 4px; }
  .body p { margin: 0 0 12px; color: var(--muted); font-size: 15px; }
  .actions { display: flex; gap: 10px; }
  button, .actions a { flex: 1; font: inherit; font-weight: 600; text-align: center; padding: 10px; border-radius: 10px; border: 1px solid var(--green); cursor: pointer; text-decoration: none; }
  button { background: var(--green); color: var(--bg); }
  .actions a { background: transparent; color: var(--green); }
  footer { color: var(--muted); font-size: 13px; text-align: center; margin-top: 26px; }
</style>
</head>
<body>
<main>
  <h1>Leppy samples</h1>
  <p class="lede">Files to try with Leppy, FreshyMart's operations assistant. Tap <strong>Send to Leppy</strong>, pick Messages, and choose your Leppy thread.</p>
  <a class="start" href="sms:${LEPPY_NUMBER}&body=${encodeURIComponent(`Hi Leppy (K-${LEPPY_JOIN_CODE})`)}">New here? Text Leppy to join</a>
${cards}
  <footer>FreshyMart is a fictional grocery chain made for this demo.</footer>
</main>
<script>
  // Safari on iPhone only opens the share sheet while the tap still counts as
  // its cause, and a download in between loses that. So each file is fetched
  // when the page loads, and the tap shares the copy already held.
  const held = new Map();
  for (const b of document.querySelectorAll('button[data-url]')) {
    const { url, name, type } = b.dataset;
    fetch(url).then((r) => r.blob()).then((blob) => held.set(url, new File([blob], name, { type }))).catch(() => {});
    b.addEventListener('click', () => {
      const file = held.get(url);
      if (file && navigator.canShare && navigator.canShare({ files: [file] })) { navigator.share({ files: [file] }).catch(() => {}); return; }
      location.href = url; // no share sheet here: open the file to save it
    });
  }
</script>
</body>
</html>`;
}

export default defineChannel({
  routes: [
    GET("/samples", async () => new Response(page(), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=60" } })),
    GET("/samples/:file", async (_request, { params }) => {
      const f = sampleFiles[params.file ?? ""];
      if (!f) return new Response("Not found", { status: 404 });
      return new Response(Buffer.from(f.base64, "base64"), {
        headers: { "content-type": f.type, "content-length": String(f.size), "cache-control": "public, max-age=300" },
      });
    }),
  ],
});
