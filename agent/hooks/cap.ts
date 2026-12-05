import { defineHook } from "eve/hooks";
import { leppy } from "../lib/db";
import { isNoticeTurn, turnClient } from "../lib/keiki";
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
      // Every message from anyone also moves the watch clock along.
      void tickWatches();
      const phone = ctx.session.auth.current?.principalId;
      if (!phone) return;
      // Counting the turn also records that the person has replied, which is what
      // lets Leppy text them again. Someone on their first turn has no row yet;
      // my_status creates it.
      const [u] = await leppy<{ turns: number; is_gm: boolean }>("update users set turns = turns + 1, last_seen_at = now() where phone = $1 returning turns, is_gm", [phone]);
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
