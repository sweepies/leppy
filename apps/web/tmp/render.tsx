// Draws the board's real components to a static page from data captured from the preview, to look at them.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { conversationOf } from "eve/client";
import { AskPanel } from "../app/board/ask";
import { BoardView } from "../app/board/board";
import { BoardContext } from "../app/board/ui";

const [, , dataPath, outPath, streamPath] = process.argv;
const root = new URL("../../../", import.meta.url).pathname;
const b64 = (p: string) => readFileSync(root + p).toString("base64");
const board = JSON.parse(readFileSync(dataPath!, "utf8"));
const stub = { me: board.me, samples: board.samples ?? [], act: async () => ({ ok: true, changed: true, says: "" }), ask: () => {} };

let ask = "";
if (streamPath && existsSync(streamPath)) {
  const events = readFileSync(streamPath, "utf8").split("\n").filter(Boolean).flatMap((l) => { const j = JSON.parse(l); return (j.facts ?? []).map((f: object) => ({ ...f, at: j.at })); });
  let messages: any[] = [];
  try { messages = [...(conversationOf(events as never) as any).messages]; } catch (e) { console.error("conversationOf failed:", e); }
  console.error("messages:", messages.length, messages.map((m) => `${m.role}:${m.parts.map((p: any) => p.type + (p.type === "tool" ? `(${p.name},${p.state})` : "")).join("+")}`).join(" | "));
  ask = renderToStaticMarkup(
    <AskPanel me={board.me} open chips={board.ask.chips} messages={messages} abouts={{ 0: "pars at Brentwood" }} busy={false} blocked={false} looking={false} said={null} failed={false} overCap={false} draft="" onDraft={() => {}} onSend={() => {}} onClose={() => {}} />,
  );
} else if (streamPath === "empty") {
  ask = renderToStaticMarkup(<AskPanel me={board.me} open chips={board.ask.chips} messages={[]} abouts={{}} busy={false} blocked={false} looking={false} said={null} failed={false} overCap={false} draft="" onDraft={() => {}} onSend={() => {}} onClose={() => {}} />);
}

const body = renderToStaticMarkup(
  <BoardContext.Provider value={stub}>
    <BoardView board={board} trouble={null} updated={false} askOpen={ask !== ""} />
    {ask ? null : (
      <button type="button" className="ask-open">
        <img src="/leppy-avatar.jpg" alt="" width={38} height={38} />
        Ask Leppy
      </button>
    )}
  </BoardContext.Provider>,
);
// The snapshot tool refuses viewport-height units, so the two places that use them get fixed heights here only.
const css = readFileSync(root + "apps/web/app/globals.css", "utf8").replace("min(86dvh, 720px)", "620px").replaceAll("100dvh", "600px").replace('url("/fonts/AlloVariableFriendly.woff2")', `url(data:font/woff2;base64,${b64("apps/web/public/fonts/AlloVariableFriendly.woff2")})`);
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body>${body}${ask}</body></html>`
  .replaceAll('src="/leppy-avatar.jpg"', `src="data:image/jpeg;base64,${b64("apps/web/public/leppy-avatar.jpg")}"`)
  .replaceAll('src="/brand/logo.png"', `src="data:image/png;base64,${b64("assets/freshymart-logo.png")}"`);
const withSamples = html.replace(/src="\/samples\/([^"]+)"/g, (_m, slug) => { const map: Record<string, string> = { "par-sheet-photo.jpg": "assets/photos/par-sheet-photo-1.jpg", "par-sheet-photo-sideways.jpg": "assets/photos/par-sheet-photo-2-sideways.jpg", "earthy-boys-invoice.png": "assets/photos/earthy-boys-invoice.png" }; return map[slug] ? `src="${root}${map[slug]}"` : `src=""`; });
writeFileSync(outPath!, withSamples);
console.error("wrote", outPath, html.length);
