import { leppy } from "./db";
import { sendNotice } from "./keiki";

// Telling someone something they did not ask for: a claim to approve, a
// decision, a directive. The row is the record. The text is a best effort.

export interface Notification {
  kind: string;
  ref?: string;
  body: string;
  urgent?: boolean;
}

// Keiki allows three sends to a person between their replies. Ordinary
// messages use two and leave one for something urgent, such as a recall.
const ORDINARY_LIMIT = 2;
const URGENT_LIMIT = 3;

/** Added to the last text a person can be sent before they reply. */
export const LAST_SEND_NOTE = "That's the last text I can send until you reply. Text me anything and I'll catch you up on what's waiting.";

/**
 * Record a notification for a user and text it if the send budget allows.
 * A second call with the same kind and ref for the same user changes nothing,
 * so retries and repeated tool calls do not notify twice.
 */
export async function notifyUser(userId: string, n: Notification): Promise<{ recorded: boolean; texted: boolean; reason?: string }> {
  if (n.ref) {
    const dup = await leppy("select 1 from notifications where user_id = $1 and kind = $2 and ref = $3 limit 1", [userId, n.kind, n.ref]);
    if (dup.length) return { recorded: false, texted: false, reason: "already notified" };
  }
  const [row] = await leppy<{ id: string }>(
    "insert into notifications (user_id, kind, ref, body, urgent) values ($1, $2, $3, $4, $5) returning id",
    [userId, n.kind, n.ref ?? null, n.body, n.urgent ?? false],
  );
  const [u] = await leppy<{ phone: string; is_bot: boolean; last_seen_at: string | null }>("select phone, is_bot, last_seen_at from users where id = $1", [userId]);
  if (!u || u.is_bot) return { recorded: true, texted: false, reason: "not a real phone" };
  // The game master can stop all unprompted texts. The row above still exists,
  // so the person hears it on their next turn.
  const paused = await leppy("select 1 from settings where key = 'texts_paused' and value = 'true'::jsonb");
  if (paused.length) return { recorded: true, texted: false, reason: "paused by the game master" };
  // Count what has already been texted since this person last wrote.
  const [{ sent }] = await leppy<{ sent: string }>(
    "select count(*) as sent from notifications where user_id = $1 and sent_at is not null and sent_at > coalesce($2::timestamptz, '-infinity')",
    [userId, u.last_seen_at],
  );
  if (Number(sent) >= (n.urgent ? URGENT_LIMIT : ORDINARY_LIMIT)) return { recorded: true, texted: false, reason: "held until they next text" };
  // When this text uses up what may be sent, it says so, so the person knows
  // that silence afterwards means "reply", not "nothing is happening".
  const lastOne = Number(sent) + 1 >= (n.urgent ? URGENT_LIMIT : ORDINARY_LIMIT);
  const res = await sendNotice(u.phone, lastOne ? `${n.body}\n\n${LAST_SEND_NOTE}` : n.body);
  if (!res.ok) return { recorded: true, texted: false, reason: res.detail };
  await leppy("update notifications set sent_at = now() where id = $1", [row!.id]);
  return { recorded: true, texted: true };
}

/** Everything a user has not yet heard, oldest first, marked as heard. */
export async function takeUnseen(userId: string): Promise<{ kind: string; ref: string | null; body: string; texted: boolean; created_at: string }[]> {
  return leppy(
    `update notifications set seen_at = now() where user_id = $1 and seen_at is null
     returning kind, ref, body, sent_at is not null as texted, created_at`,
    [userId],
  );
}
