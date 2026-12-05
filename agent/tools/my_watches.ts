import { defineTool } from "eve/tools";
import { z } from "zod";
import { requireUser } from "../lib/identity";
import { plainProblems } from "../lib/legacy-data";
import { listWatches, removeWatch } from "../lib/watches";

export default defineTool({
  description:
    "The person's standing watches, each checked against the figures right now: its id, their label, what it watches for, and whether it is triggering. Call it for 'what am I watching', 'my watches', 'is anything triggering'. To stop one ('stop watching romaine', 'remove watch 12', 'cancel that'), pass remove with its id or words from its label; removing one that is already removed changes nothing and says so. With no input it only lists.",
  inputSchema: z.object({
    remove: z.string().max(120).optional().describe("The id of the watch to stop, or words from its label such as 'romaine'. Leave out to list."),
  }),
  async execute({ remove }, ctx) {
    const { user } = await requireUser(ctx);
    return plainProblems<object>(() => (remove?.trim() ? removeWatch(user, remove) : listWatches(user)));
  },
});
