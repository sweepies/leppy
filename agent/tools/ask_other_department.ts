import { defineTool } from "eve/tools";
import { z } from "zod";
import { plainProblems } from "../lib/legacy-data";
import { requireUser } from "../lib/identity";
import { askOtherDepartment } from "../lib/stock";

export default defineTool({
  description:
    "For a department manager who needs product that belongs to the other department at their own store: a deli manager who needs cases of romaine or tomatoes from produce for a catering order or a big day. It checks what the store has on hand and has arriving today, then asks that department's manager to set the cases aside. Call it for \"does produce have enough romaine for my catering order?\", \"I need 6 cases of tomatoes from produce\". If they have not said how many cases, ask first. One open request per item: asking again returns the one already out.",
  inputSchema: z.object({
    item: z.string().min(1).max(60).describe("The item as they said it, or an item number."),
    cases: z.number().int().describe("How many cases they need."),
    needed_for: z.string().optional().describe("What it is for, in a few words, e.g. Saturday's catering order. The other manager reads this."),
  }),
  async execute(input, ctx) {
    const { user } = await requireUser(ctx);
    return plainProblems(() => askOtherDepartment(user, input));
  },
});
