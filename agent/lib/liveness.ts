import { messageIdIn, turnClient, turnText } from "./keiki";
import type { TurnCtx } from "./identity";

// Some work takes long enough that silence feels like nothing happened:
// reading a photo is about ten seconds. Before starting it, Leppy tells the
// person it has their photo and is on it.

/**
 * Send a short "got it, working on it" text in the current turn. Best effort:
 * outside a Keiki turn, or if the send fails, it does nothing. Sent at most
 * once per turn and kind, so a retried tool call does not repeat it.
 */
export async function acknowledge(ctx: TurnCtx, kind: string, text: string): Promise<void> {
  const client = turnClient(ctx);
  if (!client) return;
  const turnId = String(ctx.session.auth.current?.attributes?.keikiTurnId ?? "");
  try {
    await Promise.race([
      client.message(text, { idempotencyKey: `${turnId}:ack:${kind}` }),
      new Promise((resolve) => setTimeout(resolve, 3000)), // never hold the real work up for the courtesy
    ]);
  } catch {
    // The acknowledgement is a courtesy. The answer still follows.
  }
}

/** The text of the person's latest message on this turn, wherever this code is running (a hook or a tool). */
function latestInbound(ctx: TurnCtx): string {
  const c = ctx as unknown as { turn?: Parameters<typeof turnText>[0]; messages?: readonly { role?: string; content?: unknown }[] };
  const fromTurn = turnText(c.turn);
  if (fromTurn) return fromTurn;
  for (const m of [...(c.messages ?? [])].reverse()) {
    if (m.role !== "user") continue;
    if (typeof m.content === "string") return m.content;
    if (Array.isArray(m.content)) return m.content.map((p) => (p && typeof p === "object" && "text" in p ? String((p as { text?: unknown }).text ?? "") : "")).join("\n");
  }
  return "";
}

/**
 * React to the person's message with a tapback, the way a colleague would to
 * say "on it". It costs none of the three texts Leppy may send before the
 * person replies. Best effort: returns whether the reaction went out.
 */
export async function tapback(ctx: TurnCtx, emoji = "👍"): Promise<boolean> {
  const client = turnClient(ctx);
  const messageId = messageIdIn(latestInbound(ctx));
  if (!client || !messageId) return false;
  try {
    const res = (await Promise.race([client.action({ action: "react", messageId, emoji }), new Promise((resolve) => setTimeout(() => resolve({ ok: false }), 3000))])) as { ok?: boolean };
    return res.ok === true;
  } catch {
    return false;
  }
}

/**
 * Text the person a finished line as the turn's whole reply, from a tool. True
 * only when Keiki took it: the tool then marks its result `sent_as_reply` and
 * ends the turn (`endsTurn: sentAsReply`), which saves the model call that
 * would only have repeated the line, about 1.4 seconds. False outside a Keiki
 * turn (the board, the evals) or if the send fails: the model then writes the
 * reply as usual. Sent at most once per turn and kind.
 */
export async function replyFromTool(ctx: TurnCtx, kind: string, text: string): Promise<boolean> {
  const client = turnClient(ctx);
  if (!client) return false;
  const turnId = String(ctx.session.auth.current?.attributes?.keikiTurnId ?? "");
  try {
    return (await client.message(text, { idempotencyKey: `${turnId}:reply:${kind}` })).ok;
  } catch {
    return false;
  }
}

export const sentAsReply = (output: unknown) => (output as { sent_as_reply?: boolean } | null)?.sent_as_reply === true;
