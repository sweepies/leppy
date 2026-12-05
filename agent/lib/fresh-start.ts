import { leppy } from "./db";
import { SITE_URL } from "./site";

// When a person swaps jobs, their old conversation is cleared so the new job
// starts clean: the model otherwise carries every earlier job's chatter and
// answers from it. Clearing cancels a running turn, so it cannot happen inside
// the swap's own turn. The swap marks the session, the turn finishes and its
// reply is sent, and then a hook asks the /session-clear route to clear it.
// Everything Leppy has to remember is in the database, so nothing is lost
// except the wording of the old thread.

const key = (sessionId: string) => `clear:${sessionId}`;

/** Marks this session's history to be cleared once the current turn has ended. */
export async function clearHistoryAfterThisTurn(orgId: number | string, sessionId: string | undefined): Promise<void> {
  // A tool run outside a conversation (a test) has no session to clear.
  if (!sessionId) return;
  await leppy("insert into settings (org_id, key, value) values ($1, $2, 'true'::jsonb) on conflict (org_id, key) do update set updated_at = now()", [orgId, key(sessionId)]);
}

/** True, once, when the session was marked: the mark is removed as it is read. */
export async function takeClearMark(sessionId: string): Promise<boolean> {
  const rows = await leppy("delete from settings where key = $1 returning key", [key(sessionId)]);
  return rows.length > 0;
}

/** True when the session is marked, without removing the mark. */
export async function hasClearMark(sessionId: string): Promise<boolean> {
  const rows = await leppy("select 1 from settings where key = $1", [key(sessionId)]);
  return rows.length > 0;
}

/** Asks the /session-clear route to clear a marked session. Never throws. */
export async function requestClear(sessionId: string): Promise<void> {
  try {
    await fetch(`${SITE_URL}/session-clear`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId }) });
  } catch (error) {
    console.error("could not ask for the session to be cleared", error);
  }
}
