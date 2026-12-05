import { createHash, randomBytes } from "node:crypto";
import { leppy } from "./db";
import { DEPLOYMENT_URL, SITE_URL } from "./site";

// Signing in to the board by text.
//
// Leppy texts a link holding a single-use token. Opening the link (a GET)
// redeems nothing, because iMessage fetches links to draw their previews. The
// page it serves POSTs the token; that POST redeems it once and sets a cookie
// holding an opaque session id. The cookie says nothing about the person: the
// session row gives their phone number, and `users` is read on every request,
// so the board follows a job swap made by text.
//
// Only hashes are stored. Tokens and session ids are 128 random bits.

export const LINK_MINUTES = 15;
export const SESSION_HOURS = 12;
/** `__Host-` makes the browser refuse the cookie unless it is Secure, for this host only, on path /. */
export const COOKIE = "__Host-leppy-board";
/** What Eve's caller record names the board as. Hooks and instructions tell a board turn by it. */
export const BOARD_AUTHENTICATOR = "leppy-board";

export const USED_LINK = "This link has been used. Text Leppy 'board' for a new one.";

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const fresh = () => randomBytes(16).toString("base64url");
const WELL_FORMED = /^[A-Za-z0-9_-]{22}$/;

/** A new single-use link for this phone. */
export async function createBoardLink(phone: string): Promise<{ url: string; minutes: number }> {
  const token = fresh();
  await leppy(`insert into board_links (token_hash, phone, expires_at) values ($1, $2, now() + make_interval(mins => $3))`, [hash(token), phone, LINK_MINUTES]);
  // Old rows are of no use to anyone; clearing them here keeps the tables small without a job of its own.
  void leppy("delete from board_links where expires_at < now() - interval '1 day'").catch(() => {});
  void leppy("delete from board_sessions where expires_at < now() - interval '1 day'").catch(() => {});
  return { url: `${DEPLOYMENT_URL}/b/${token}`, minutes: LINK_MINUTES };
}

/**
 * A fresh single-use link to a person's board, exactly as the `my_board` tool
 * makes one, for any tool that wants to send it along. Never throws: null
 * when the link could not be made.
 */
export async function boardLinkFor(user: { phone: string }): Promise<string | null> {
  try {
    return (await createBoardLink(user.phone)).url;
  } catch (e) {
    console.error("board link could not be made:", e);
    return null;
  }
}

/** Whether a link could still be redeemed. Reads only: a link preview may ask as often as it likes. */
export async function linkIsOpen(token: string): Promise<boolean> {
  if (!WELL_FORMED.test(token)) return false;
  const rows = await leppy("select 1 from board_links where token_hash = $1 and used_at is null and expires_at > now()", [hash(token)]);
  return rows.length > 0;
}

/** Redeem a link once and open a session. Null when it was already used, has expired or never existed. */
export async function redeemBoardLink(token: string): Promise<{ sessionId: string; maxAge: number } | null> {
  if (!WELL_FORMED.test(token)) return null;
  // One statement decides the winner, so two POSTs of the same token open one session.
  const [link] = await leppy<{ phone: string }>("update board_links set used_at = now() where token_hash = $1 and used_at is null and expires_at > now() returning phone", [hash(token)]);
  if (!link) return null;
  const sessionId = fresh();
  await leppy(`insert into board_sessions (id_hash, phone, expires_at) values ($1, $2, now() + make_interval(hours => $3))`, [hash(sessionId), link.phone, SESSION_HOURS]);
  return { sessionId, maxAge: SESSION_HOURS * 3600 };
}

function cookieValue(request: Request): string | null {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === COOKIE) return part.slice(at + 1).trim();
  }
  return null;
}

/** True when the request carries a board cookie at all, valid or not. */
export function hasBoardCookie(request: Request): boolean {
  return cookieValue(request) !== null;
}

/** The phone number of the person a request's board cookie belongs to, or null. */
export async function boardPhone(request: Request): Promise<string | null> {
  const id = cookieValue(request);
  if (!id || !WELL_FORMED.test(id)) return null;
  const [row] = await leppy<{ phone: string }>("select phone from board_sessions where id_hash = $1 and expires_at > now()", [hash(id)]);
  return row?.phone ?? null;
}

/** End the session a request's cookie names. */
export async function endBoardSession(request: Request): Promise<void> {
  const id = cookieValue(request);
  if (id && WELL_FORMED.test(id)) await leppy("delete from board_sessions where id_hash = $1", [hash(id)]);
}

export function sessionCookie(sessionId: string, maxAge: number): string {
  return `${COOKIE}=${sessionId}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

export const CLEARED_COOKIE = `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;

/**
 * True when a request that changes something was made by a page of this site.
 * A browser always sends Origin with such a request, and another site cannot
 * forge it, so a page elsewhere cannot use the person's cookie to act as them.
 */
export function fromOwnSite(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  let host: string;
  try {
    host = new URL(origin).host;
  } catch {
    return false;
  }
  // The address the request itself was made to: a page of the same site is, by definition, on it.
  // A page elsewhere cannot make these match, since the browser sets both Origin and the host.
  const own = new Set<string>([new URL(SITE_URL).host, new URL(DEPLOYMENT_URL).host]);
  for (const name of [request.headers.get("x-forwarded-host"), request.headers.get("host"), process.env.VERCEL_URL, process.env.VERCEL_BRANCH_URL]) if (name) own.add(name.split(",")[0]!.trim());
  return own.has(host);
}
