import { defineTool } from "eve/tools";
import { z } from "zod";
import { plainProblems } from "../lib/legacy-data";
import { requireUser } from "../lib/identity";
import { setPar } from "../lib/pars";

export default defineTool({
  description:
    "Change the par (how many to make each day) for one deli item at the person's own store. Only the store changes its pars: the deli manager, or the store manager. Call it when they say \"set turkey club to 31\", \"drop the par\", or agree to a suggested par. A regional manager cannot use this; they ask the store with request_par_change. Returns the old and new par, what it should save, who was told, and `updated_par_sheet`, the link to the store's updated par sheet: say the old and new par and the saving, and give the link on its own line. Setting the par it already has changes nothing.",
  inputSchema: z.object({
    item: z.string().describe("The deli item, by name or item number, e.g. turkey club."),
    par: z.number().int().describe("The new par: how many to make each day."),
    reason: z.string().optional().describe("Why, in a few words, if they said."),
  }),
  async execute(input, ctx) {
    const { user } = await requireUser(ctx);
    return plainProblems(() => setPar(user, input));
  },
});
