import { defineTool } from "eve/tools";
import { z } from "zod";
import { plainProblems } from "../lib/legacy-data";
import { requireUser } from "../lib/identity";
import { requestParChange } from "../lib/pars";

export default defineTool({
  description:
    "For the deli regional manager: ask a store to change a par. A regional manager cannot change a store's par; this sends the request to that store's deli manager, who replies yes (and the par changes) or says why not. If the deli manager does not act within a few minutes it goes to the store manager by itself. Call it when the regional manager says \"get Point Grey to drop turkey club to 35\", \"tell them to fix that par\", or wants to act on par_review. One open request per store and item: asking again returns the one already out.",
  inputSchema: z.object({
    str_nbr: z.number().int().describe("The store number."),
    item: z.string().describe("The deli item, by name or item number."),
    par: z.number().int().describe("The par they want the store to move to."),
    reason: z.string().optional().describe("Why, in a few words. The store reads this."),
  }),
  async execute(input, ctx) {
    const { user } = await requireUser(ctx);
    return plainProblems(() => requestParChange(user, input));
  },
});
