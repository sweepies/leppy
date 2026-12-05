import { defineHook } from "eve/hooks";
import { hasClearMark, requestClear } from "../lib/fresh-start";

// After a turn in which the person swapped jobs, clear the old conversation
// (see agent/lib/fresh-start.ts). The turn has ended and its reply is on its
// way, so the clear cancels nothing.
export default defineHook({
  events: {
    async "turn.settled"(_event, ctx) {
      if (await hasClearMark(ctx.session.id)) await requestClear(ctx.session.id);
    },
  },
});
