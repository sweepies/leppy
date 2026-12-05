import { eveChannel, type EveAuthFn } from "eve/channels/eve";
import { ForbiddenError, localDev, placeholderAuth, vercelOidc } from "eve/channels/auth";
import { BOARD_AUTHENTICATOR, boardPhone, fromOwnSite, hasBoardCookie } from "../lib/board-auth";

// The board (apps/web) talks to Leppy from the person's browser. It is on the
// same site, so the browser sends the board's session cookie with every
// request, and this maps a valid one to the person's phone number: the same
// identity a text from them carries, so every tool applies the same checks.
// The browser's conversation is its own Eve session, apart from the iMessage
// one, over the same database.
//
// A request that changes something (anything but a GET) must also come from a
// page of this site. Without that, any other website the person visits could
// send a message as them using the cookie the browser attaches.
const boardVisitor: EveAuthFn = async (request) => {
  if (!hasBoardCookie(request)) return null;
  const phone = await boardPhone(request);
  // An expired or unknown session is not a refusal: the next entries decide.
  if (!phone) return null;
  if (request.method !== "GET" && request.method !== "HEAD" && !fromOwnSite(request)) {
    throw new ForbiddenError({ message: "That request did not come from your board." });
  }
  return { authenticator: BOARD_AUTHENTICATOR, principalId: phone, principalType: "user", attributes: {} };
};

// The evals in evals/ text Leppy as test people. Leppy knows who is texting by
// their phone number, so an eval names the test phone it is texting as in a
// header. Only a caller who is already an operator (this project's own Vercel
// identity, or localhost) may do so, and only for the evals' test phones.
const EVAL_PHONE = /^\+199988800(0[1-9]|[1-9]\d)$/;
const operators = [vercelOidc(), localDev()];

const evalCaller: EveAuthFn = async (request) => {
  const phone = request.headers.get("x-leppy-eval-phone");
  if (!phone || !EVAL_PHONE.test(phone)) return null;
  for (const authenticate of operators) {
    const caller = await authenticate(request);
    if (caller && caller.principalType !== "user") {
      return { ...caller, principalId: phone, principalType: "user", authenticator: "leppy-eval", attributes: {} };
    }
  }
  return null;
};

export default eveChannel({
  auth: [
    // Someone signed in to their board by the link Leppy texted them.
    boardVisitor,
    evalCaller,
    // Lets the eve TUI and your Vercel deployments reach the deployed agent.
    vercelOidc(),
    // Open on localhost for `eve dev` and the REPL; ignored in production.
    localDev(),
    // Refuses every other caller in production: people reach Leppy through Keiki.
    placeholderAuth(),
  ],
});
