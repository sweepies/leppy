import { defineTool } from "eve/tools";
import { z } from "zod";
import { plainProblems } from "../lib/legacy-data";
import { requireUser } from "../lib/identity";
import { regionStock } from "../lib/stock";

export default defineTool({
  description:
    "For a regional manager: where an item stands at every store in their region. Cases on hand, how many days that lasts, and how many each store could spare. Call it for \"does Point Grey have extra romaine for Kerrisdale?\", \"who's low on avocados?\", \"which of my stores has spare?\". It covers items in the regional manager's own department. It only reads: stores move stock between themselves.",
  inputSchema: z.object({ item: z.string().min(1).max(60).describe("The item as they said it, or an item number.") }),
  async execute(input, ctx) {
    const { user } = await requireUser(ctx);
    return plainProblems(() => regionStock(user, input));
  },
});
