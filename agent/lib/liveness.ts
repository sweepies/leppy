import { turnClient } from "./keiki";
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
