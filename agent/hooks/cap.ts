import { defineHook } from "eve/hooks";
import { BOARD_AUTHENTICATOR } from "../lib/board-auth";
import { OVER_CAP, TURN_CAP, countTurn } from "../lib/caller";
import { isNoticeTurn, turnClient } from "../lib/keiki";
import { tickWatches } from "../lib/watch-clock";

// A ceiling on how many turns one person can take in the demo, so a single
// enthusiastic phone cannot spend the whole model budget. Past the ceiling the
// person gets one fixed line, sent by code, and the model is never called.
// Game masters are exempt, and notices from Leppy's own server do not count.
//
// A question asked on the board counts against the same ceiling. There the
// line is shown by the page (agent/lib/board.ts sends it with the board), since
// a cancelled turn has no reply and there is no Keiki turn to send it through.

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
      // The same query hands the person to the first model call of the turn (lib/caller.ts).
      const u = await countTurn(phone, ctx.session.auth.current?.authenticator !== BOARD_AUTHENTICATOR);
      if (!u || u.is_gm || u.turns <= TURN_CAP) return;
      const keiki = turnClient(ctx);
      if (keiki) {
        await keiki.message(OVER_CAP, { idempotencyKey: `${ctx.turn!.id}:cap` });
        await keiki.complete({ status: "completed" });
      }
      ctx.cancel("This person has reached the demo's turn limit.");
    },
  },
});
