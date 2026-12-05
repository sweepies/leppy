import { defineTool } from "eve/tools";
import { z } from "zod";
import { createBoardLink } from "../lib/board-auth";
import { requireUser } from "../lib/identity";

export default defineTool({
  description:
    "Make a link to the person's board: one web page, already scoped to their job, with everything waiting on them, their numbers as tables and grids, and buttons to decide. Call it when they say 'board', 'dashboard', 'show me my board' or 'send me the link', or when the answer they asked for is a table too wide for a text (figures for several stores and several measures at once, a full par table, a queue of decisions): then give the one number that matters and the link. Send `say` as one short line with the link exactly as returned, on its own, with no punctuation touching it. Call it 'your board', never a dashboard or an app. The link opens once and only for the next 15 minutes, so make a new one every time they ask; never repeat a link from earlier in the conversation.",
  inputSchema: z.object({}),
  async execute(_input, ctx) {
    const { user } = await requireUser(ctx);
    try {
      const link = await createBoardLink(user.phone);
      return { ok: true, link: link.url, opens: "once", good_for_minutes: link.minutes, say: `Your board: ${link.url}` };
    } catch (e) {
      console.error("my_board failed:", e);
      return { ok: false, problem: "The link could not be made just now. Try once more." };
    }
  },
});
