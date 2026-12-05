import { defineHook } from "eve/hooks";
import { boardLinkFor } from "../lib/board-auth";
import { leppy } from "../lib/db";
import { callerPhone } from "../lib/identity";
import { isNoticeTurn, messageBody, turnClient } from "../lib/keiki";

// A plain request for the board ("board", "board please", "my dashboard",
// "send me the link") is answered here, in code, before the model runs: the
// answer is always the same link, and the model has other tools that also
// suit the words and sometimes chose one of them. Anything longer than a bare
// request goes to the model as usual, which has `my_board` for it.

const ASKS_FOR_BOARD = /^\s*(?:(?:can i (?:have|see|get)|show me|send me|open|give me|i want|i'd like|get me)\s+)?(?:(?:my|the|a)\s+)?(?:board|dashboard)(?:\s+(?:link|please|pls|plz|now|thanks))*\s*[.!?]*\s*$|^\s*send me the link[.!?]*\s*$/i;

export default defineHook({
  events: {
    async "turn.started"(_event, ctx) {
      if (isNoticeTurn(ctx.turn)) return;
      if (!ASKS_FOR_BOARD.test(messageBody(ctx.turn))) return;
      const keiki = turnClient(ctx);
      // Outside iMessage (the board's own Ask Leppy, the evals) the model answers.
      if (!keiki) return;
      // Someone who has not joined yet is welcomed first: the model handles them.
      const phone = callerPhone(ctx);
      const [known] = await leppy("select 1 from users where phone = $1", [phone]);
      if (!known) return;
      const link = await boardLinkFor({ phone });
      if (!link) return;
      await keiki.message(`Your board: ${link}`, { idempotencyKey: `${ctx.turn!.id}:board` });
      await keiki.complete({ status: "completed" });
      ctx.cancel("The board link was sent by code.");
    },
  },
});
