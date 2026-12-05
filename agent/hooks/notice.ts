import { defineHook } from "eve/hooks";
import { noticeBody, turnClient } from "../lib/keiki";

// Delivers a notice from Leppy's own server (lib/notify.ts) without the model.
//
// Keiki starts a silent turn for a notice: the extension throws away the
// turn's final answer, so nothing the model writes reaches the person. This
// hook sends the notice's words itself, exactly once, closes the turn with
// Keiki and cancels it before the model is called. The notice stays in the
// conversation's history, so later turns know what the person was told.
export default defineHook({
  events: {
    async "turn.started"(_event, ctx) {
      const body = noticeBody(ctx.turn);
      if (body === null) return;
      const keiki = turnClient(ctx);
      if (!keiki) throw new Error("A notice arrived outside a Keiki turn, so it cannot be delivered.");
      // The key makes a retried hook run send nothing new.
      const sent = await keiki.message(body, { idempotencyKey: `${ctx.turn!.id}:notice` });
      // Failing the turn makes the extension report the failure to Keiki.
      if (!sent.ok) throw new Error(`Keiki refused the notice: ${sent.code} (${sent.status}).`);
      await keiki.complete({ status: "completed" });
      ctx.cancel("Notice delivered by code; no model reply is needed.");
    },
  },
});
