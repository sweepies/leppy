import { defineTool } from "eve/tools";
import { z } from "zod";
import { plainProblems } from "../lib/legacy-data";
import { requireUser } from "../lib/identity";
import { setPar } from "../lib/pars";

export default defineTool({
  description:
    "Change the par (how many to make each day) for one deli item at one store. The deli manager or store manager changes their own store's pars: call this when they say \"set turkey club to 31\", \"drop the par\", or agree to a suggested par. The deli regional manager can change a par at a store in their region, which is stepping in over the store: only do that when they clearly ask to change it themselves, and they must name the store. Returns the old and new par, what it should save, and who was told. Setting the par it already has changes nothing.",
  inputSchema: z.object({
    item: z.string().describe("The deli item, by name or item number, e.g. turkey club."),
    par: z.number().int().describe("The new par: how many to make each day."),
    str_nbr: z.number().int().optional().describe("The store number. Only for a regional manager; leave out for someone at a store."),
    reason: z.string().optional().describe("Why, in a few words, if they said."),
  }),
  async execute(input, ctx) {
    const { user } = await requireUser(ctx);
    return plainProblems(() => setPar(user, input));
  },
});
