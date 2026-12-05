import { defineChannel, GET, POST, type InvokeToolFn } from "eve/channels";
import { guide } from "../lib/abilities";
import { boardFor } from "../lib/board";
import { BOARD_AUTHENTICATOR, CLEARED_COOKIE, USED_LINK, boardPhone, endBoardSession, fromOwnSite, linkIsOpen, redeemBoardLink, sessionCookie } from "../lib/board-auth";
import { leppy, type Row } from "../lib/db";
import type { User } from "../lib/identity";
import { DEPLOYMENT_URL } from "../lib/site";

// The board: the web page Leppy texts a link to. The page itself is the
// Next.js app in apps/web; these routes are everything it needs from the
// agent, and they start no agent session and call no model.
//
//   GET  /b/<token>     the link Leppy texts. Serves a tiny page that POSTs the
//                       token. It redeems nothing, because iMessage fetches a
//                       link to draw its preview and would burn the token.
//   POST /b             redeems the token once, sets the session cookie and
//                       sends the person to /board.
//   GET  /board/data    the signed-in person's board as JSON (agent/lib/board.ts).
//   POST /board/act     a button on the board: runs one of Leppy's tools as
//                       the signed-in person, the same tool a text would run.
//   POST /board/leave   ends the session.
//   GET  /board/guide   what Leppy does and how to try it, for the public /guide page.
//
// Who the person is comes from the session row and `users`, read on every
// request. Nothing in the request can name another person, store or region.

const NO_STORE = { "cache-control": "no-store" };
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer"><meta name="robots" content="noindex">
<title>${esc(title)}</title>
<meta property="og:title" content="Your board">
<meta property="og:description" content="Everything waiting on you at FreshyMart, from Leppy. This link opens once.">
<meta property="og:image" content="${DEPLOYMENT_URL}/leppy-avatar.jpg">
<style>
  :root { --green: #17402a; --ink: #17211b; --muted: #5f6b62; --bg: #f7faf7; --card: #fff; --line: #d5ddd6; }
  @media (prefers-color-scheme: dark) { :root { --green: #8fd8a8; --ink: #eef3ef; --muted: #a3b0a7; --bg: #101612; --card: #18211b; --line: #2c3a31; } }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100dvh; display: grid; place-items: center; padding: 24px; font: 17px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; color: var(--ink); background: var(--bg); }
  main { max-width: 360px; text-align: center; }
  img { width: 88px; height: 88px; border-radius: 50%; }
  h1 { font-size: 24px; margin: 16px 0 6px; color: var(--green); }
  p { margin: 0 0 20px; color: var(--muted); }
  button { font: inherit; font-weight: 600; padding: 13px 22px; border-radius: 12px; border: 0; background: var(--green); color: var(--bg); width: 100%; cursor: pointer; }
</style></head><body><main>
<img src="/leppy-avatar.jpg" alt="">
${body}
</main></body></html>`;
}

const html = (status: number, title: string, body: string, headers: Record<string, string> = {}) =>
  new Response(page(title, body), { status, headers: { "content-type": "text/html; charset=utf-8", "referrer-policy": "no-referrer", ...NO_STORE, ...headers } });

const usedLink = () => html(410, "Your board", `<h1>Your board</h1><p>${esc(USED_LINK)}</p>`);
const toBoard = (headers: Record<string, string> = {}) => new Response(null, { status: 303, headers: { location: "/board", ...NO_STORE, ...headers } });
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });
const signedOut = () => json({ ok: false, signed_out: true, says: "Text Leppy 'board' for a link to your board." }, 401);

/** The signed-in person as the database has them now, or null. */
async function person(request: Request): Promise<(User & { turns: number }) | null> {
  const phone = await boardPhone(request);
  if (!phone) return null;
  const [user] = await leppy<User & { turns: number }>("select * from users where phone = $1", [phone]);
  return user ?? null;
}

// ---------------------------------------------------------------------------
// Buttons
// ---------------------------------------------------------------------------

interface Press { act?: unknown; id?: unknown; note?: unknown; item?: unknown; par?: unknown; store?: unknown }

const whole = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v > 0 && v < 1e12 ? v : null);
const words = (v: unknown, max: number): string | undefined => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);

/**
 * Each button on the board, as the tool call the same words by text would
 * make. The page sends the name of a button and the record's number; which
 * tool runs and with what is decided here. The tool then checks, as it does
 * for a text, that this person may do it, and says so when it is a repeat.
 */
const CALLS: Record<string, (p: Press) => [tool: string, input: Row] | null> = {
  approve_claim: (p) => (whole(p.id) ? ["decide_claim", { claim_id: whole(p.id), decision: "approve" }] : null),
  deny_claim: (p) => (whole(p.id) ? ["decide_claim", { claim_id: whole(p.id), decision: "deny", reason: words(p.note, 300) }] : null),
  // Every waiting claim that includes one item: the group a cross-store pattern makes.
  approve_claims_with: (p) => (whole(p.item) ? ["decide_claim", { all_pending: true, item: String(whole(p.item)), decision: "approve" }] : null),
  match_price: (p) => (whole(p.id) ? ["price_reports", { decide: { report_id: whole(p.id), decision: "match", note: words(p.note, 200) } }] : null),
  hold_price: (p) => (whole(p.id) ? ["price_reports", { decide: { report_id: whole(p.id), decision: "hold", note: words(p.note, 200) } }] : null),
  par_request_yes: (p) => (whole(p.id) ? ["answer_par_request", { request_id: whole(p.id), answer: "yes" }] : null),
  par_request_no: (p) => (whole(p.id) ? ["answer_par_request", { request_id: whole(p.id), answer: "no", note: words(p.note, 200) }] : null),
  escalate_par_request: (p) => (whole(p.id) ? ["par_requests", { escalate: whole(p.id) }] : null),
  ask_for_par: (p) => (words(p.item, 60) && whole(p.store) && typeof p.par === "number" && Number.isInteger(p.par) && p.par >= 0 ? ["request_par_change", { item: words(p.item, 60), par: p.par, str_nbr: whole(p.store), reason: words(p.note, 200) }] : null),
  set_par: (p) => (whole(p.item) && typeof p.par === "number" && Number.isInteger(p.par) && p.par >= 0 ? ["set_par", { item: String(whole(p.item)), par: p.par }] : null),
  transfer_yes: (p) => (whole(p.id) ? ["answer_transfer", { transfer_id: whole(p.id), answer: "yes" }] : null),
  transfer_no: (p) => (whole(p.id) ? ["answer_transfer", { transfer_id: whole(p.id), answer: "no", note: words(p.note, 160) }] : null),
  dept_request_yes: (p) => (whole(p.id) ? ["answer_department_request", { request_id: whole(p.id), answer: "yes" }] : null),
  dept_request_no: (p) => (whole(p.id) ? ["answer_department_request", { request_id: whole(p.id), answer: "no", note: words(p.note, 160) }] : null),
  instruction_done: (p) => (whole(p.id) ? ["mark_directive", { directive_id: whole(p.id), status: "done" }] : null),
  instruction_seen: (p) => (whole(p.id) ? ["mark_directive", { directive_id: whole(p.id), status: "seen" }] : null),
  policy_ack: () => ["answer_policy_check", { acknowledge: true }],
  pause_texts: () => ["gm_command", { command: "pause" }],
  resume_texts: () => ["gm_command", { command: "resume" }],
};

const dollars = (n: unknown) => `$${Number(n).toLocaleString("en-US", { minimumFractionDigits: Number.isInteger(Number(n)) ? 0 : 2, maximumFractionDigits: 2 })}`;

/**
 * What the person is told after a press. The tools' own sentences are written
 * for the model to pass on ("their regional manager"); the board speaks to the
 * person, so each tool's result is said here from its facts, and a result that
 * changed nothing says who got there first and when.
 */
const SAYS: Record<string, (out: Row) => string | undefined> = {
  decide_claim(out) {
    if (out.nothing_pending) return "Those claims are no longer waiting. Nothing was changed.";
    const done = (out.decided ?? []) as Row[];
    const before = (out.already_decided ?? []) as Row[];
    if (!done.length && before[0]) return `Nothing changed: claim ${before[0].claim_id} was already ${before[0].status}, by ${before[0].same_person ? "you" : before[0].decided_by}, ${before[0].decided}.`;
    if (!done.length) return undefined;
    const which = done.length === 1 ? `Claim ${done[0]!.claim_id} from ${done[0]!.store}` : `${done.length} claims`;
    const also = before.length ? ` ${before.length} had already been decided and did not change.` : "";
    return String(out.decision).startsWith("approved")
      ? `${which} approved and sent to Accounts Payable, ${dollars(out.decided_total_dollars)}. ${done.length === 1 ? "The store has" : "The stores have"} been told.${also}`
      : `${which} denied. ${done.length === 1 ? "The store has" : "The stores have"} been told why.${also}`;
  },
  price_reports(out) {
    if (out.already_decided) return typeof out.say === "string" ? out.say : undefined;
    if (out.decided !== true) return undefined;
    return out.decision === "match" ? `Matching ${out.competitor} on ${out.item}. The store has been told, and the price change has gone to your stores as a task.` : `Holding the price on ${out.item}. The store has been told.`;
  },
  answer_par_request(out) {
    if (out.changed === true) return `The ${out.item} par at ${out.store} is now ${out.now}, from tomorrow morning. Your regional manager has been told.`;
    if (out.declined) return "Your regional manager has been told the par stays as it is, and why.";
    return typeof out.what_happened === "string" ? out.what_happened : undefined;
  },
  request_par_change(out) {
    if (out.asked === true) return `Asked ${out.store} to change its ${out.item} par from ${out.from} to ${out.to}. ${String(out.sent_to).startsWith("nobody") ? "Nobody holds the deli manager job there yet, so it waits for whoever takes it." : "If the deli manager has not acted in a few minutes it goes to the store manager."}`;
    return typeof out.what_happened === "string" ? out.what_happened : undefined;
  },
  set_par(out) {
    if (out.changed === true) return `The ${out.item} par is now ${out.now}, from ${out.was}. It starts tomorrow morning and is on the next par sheet printed.`;
    return typeof out.what_happened === "string" ? out.what_happened : undefined;
  },
  answer_department_request(out) {
    const told = String(out.told ?? "the manager who asked").replace(/^the /, "");
    if (out.changed === true) return out.answer === "yes" ? `Set aside: ${out.cases} ${out.cases === 1 ? "case" : "cases"} of ${out.item}. The ${told} has been told.` : `Declined. The ${told} has been told.`;
    if (out.changed === false) return "That request has already been answered. Nothing changed.";
    return undefined;
  },
  mark_directive(out) {
    const when = out.directive?.answered ? ` ${out.directive.answered}` : "";
    if (out.result === "marked_done") return "Marked done. Whoever sent it sees that on their roll-up now.";
    if (out.result === "marked_seen") return "Noted that you have read it.";
    if (out.result === "already_done") return `This was already marked done${when}. Nothing was changed.`;
    if (out.result === "already_seen") return `This was already noted as read${when}. Nothing was changed.`;
    return undefined;
  },
  gm_command(out) {
    if (out.result === "paused") return "Unprompted texts are paused. Messages are still kept, and each person hears theirs the next time they text Leppy.";
    if (out.result === "resumed") return "Unprompted texts are back on. Messages held during the pause are read out when each person next texts Leppy.";
    return typeof out.what_happened === "string" ? out.what_happened.replace("Proactive texts", "Unprompted texts") : undefined;
  },
  answer_policy_check(out) {
    const about = ((out.changes ?? []) as Row[]).map((c) => c.about).join(", ");
    if (out.result === "acknowledged") return `Recorded that you have read the ${about} change. Whoever announced it can see that.`;
    if (out.result === "already_acknowledged") return "You had already acknowledged that change. Nothing changed.";
    if (out.result === "nothing_waiting") return "No policy change is waiting for you to acknowledge.";
    return undefined;
  },
};

/** One line for the person from what a tool returned. */
function saysOf(tool: string, out: Row): string {
  const own = out.ok === false ? undefined : SAYS[tool]?.(out);
  if (own) return own;
  for (const key of ["what_happened", "say", "problem", "summary"]) if (typeof out[key] === "string" && out[key]) return out[key] as string;
  return out.ok === false ? "That could not be done just now." : "Done.";
}

/** Whether the press changed anything, so the page can tell a first tap from a repeat. */
function changedBy(out: Row): boolean {
  if (out.ok === false || out.nothing_pending || out.nothing_changed || out.already_decided === true) return false;
  if (typeof out.decided_count === "number") return out.decided_count > 0;
  for (const key of ["changed", "decided", "escalated", "asked"]) if (typeof out[key] === "boolean") return out[key] as boolean;
  if (typeof out.result === "string") return !/^already|^nothing|^nobody/.test(out.result);
  return true;
}

async function press(request: Request, invokeTool: InvokeToolFn): Promise<Response> {
  // Only a page of this site may press a button with the person's cookie.
  if (!fromOwnSite(request)) return json({ ok: false, says: "That request did not come from your board." }, 403);
  const user = await person(request);
  if (!user) return signedOut();
  const body = (await request.json().catch(() => null)) as Press | null;
  const call = body && typeof body.act === "string" ? CALLS[body.act]?.(body) : null;
  if (!call) return json({ ok: false, says: "That button is not one the board knows." }, 400);
  const [tool, input] = call;
  const ran = await invokeTool(tool, input, { auth: { authenticator: BOARD_AUTHENTICATOR, principalId: user.phone, principalType: "user", attributes: {} } });
  // A tool that refuses the person (the wrong job, another store's record) throws. Eve logs the
  // reason and reports only that the call failed, so the person is told the one thing that is
  // certain: nothing changed. Tools turn their other failures into a sentence of their own.
  if (ran.outcome === "failed") return json({ ok: false, changed: false, says: "That is not something the job you hold now can do, so nothing was changed. Ask Leppy if you think it should be." });
  if (ran.outcome === "rejected") return json({ ok: false, changed: false, says: "That cannot be done from the board. Ask Leppy instead." });
  const out = (ran.output ?? {}) as Row;
  return json({ ok: out.ok !== false, changed: changedBy(out), says: saysOf(tool, out) });
}

export default defineChannel({
  routes: [
    GET("/b/:token", async (request, { params }) => {
      const token = params.token ?? "";
      if (!(await linkIsOpen(token))) return (await boardPhone(request)) ? toBoard() : usedLink();
      return html(
        200,
        "Your board",
        `<h1>Your board</h1><p>One tap and you are in. No password, no account.</p>
<form method="post" action="/b"><input type="hidden" name="token" value="${esc(token)}"><button type="submit">Open my board</button></form>
<script>document.forms[0].submit()</script>`,
      );
    }),
    POST("/b", async (request) => {
      const form = await request.formData().catch(() => null);
      const token = form?.get("token");
      const opened = typeof token === "string" ? await redeemBoardLink(token) : null;
      if (opened) return toBoard({ "set-cookie": sessionCookie(opened.sessionId, opened.maxAge) });
      // A second tap on a link from a phone that is already signed in still lands on the board.
      return (await boardPhone(request)) ? toBoard() : usedLink();
    }),
    GET("/board/data", async (request) => {
      const user = await person(request);
      if (!user) return signedOut();
      try {
        return json(await boardFor(user));
      } catch (e) {
        console.error("board: could not be read:", e);
        return json({ ok: false, says: "Your board could not be read just now. It will try again in a moment." }, 503);
      }
    }),
    // The guide is public: a judge may open it before ever opening a board.
    GET("/board/guide", async () => Response.json(guide(), { headers: { "cache-control": "public, max-age=60" } })),
    POST("/board/act", (request, { invokeTool }) => press(request, invokeTool)),
    POST("/board/leave", async (request) => {
      if (!fromOwnSite(request)) return json({ ok: false }, 403);
      await endBoardSession(request);
      return new Response(JSON.stringify({ ok: true }), { headers: { "content-type": "application/json", "set-cookie": CLEARED_COOKIE, ...NO_STORE } });
    }),
  ],
});
