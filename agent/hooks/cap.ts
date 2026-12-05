import { defineHook } from "eve/hooks";
import { countTurn } from "../lib/caller";
import { isNoticeTurn, turnClient, turnText } from "../lib/keiki";
import { acknowledge } from "../lib/liveness";
import { tickWatches } from "../lib/watch-clock";

// A ceiling on how many turns one person can take in the demo, so a single
// enthusiastic phone cannot spend the whole model budget. Past the ceiling the
// person gets one fixed line, sent by code, and the model is never called.
// Game masters are exempt, and notices from Leppy's own server do not count.

const CAP = Number(process.env.LEPPY_TURN_CAP ?? 40);
const OVER_CAP = "That's the limit for one person in this demo. Thanks for trying Leppy!";

export default defineHook({
  events: {
    async "turn.started"(_event, ctx) {
      if (isNoticeTurn(ctx.turn)) return;
      // Cards take a few seconds to draw. Saying so here, before the model has
      // even been asked, is as early as Leppy can speak. The tools that send
      // cards acknowledge under the same key, so the person hears it once.
      const text = turnText(ctx.turn);
      const hello = /\bhi leppy\b|\bK-[A-Z0-9]{6}\b/i.test(text);
      const ack = !hello && /\bcards?\b|what can you do/i.test(text) ? acknowledge(ctx, "cards", "Putting your cards together.") : null;
      // Every message from anyone also moves the watch clock along.
      void tickWatches();
      const phone = ctx.session.auth.current?.principalId;
      if (!phone) return;
      // Counting the turn also records that the person has replied, which is what
      // lets Leppy text them again. Someone on their first turn has no row yet;
      // my_status creates it.
      // The same query hands the person to the first model call of the turn (lib/caller.ts).
      const u = await countTurn(phone);
      // The acknowledgement was sent alongside the query above; wait for it so it is not cut off.
      await ack;
      // The join message is a hello, so it gets a greeting: a newcomer (no row yet) is being dealt a job.
      if (hello) await acknowledge(ctx, "cards", u ? "Hi again! One moment." : "Hi, I'm Leppy! Welcome to FreshyMart. Finding you a job.");
      if (!u || u.is_gm || u.turns <= CAP) return;
      const keiki = turnClient(ctx);
      if (keiki) {
        await keiki.message(OVER_CAP, { idempotencyKey: `${ctx.turn!.id}:cap` });
        await keiki.complete({ status: "completed" });
      }
      ctx.cancel("This person has reached the demo's turn limit.");
    },
  },
});
