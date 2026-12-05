import { defineTool } from "eve/tools";
import { z } from "zod";
import { requireUser } from "../lib/identity";
import { plainProblems } from "../lib/legacy-data";
import { DEFAULT_DAYS, wasteAudit } from "../lib/waste-audit";

export default defineTool({
  description:
    "Finds deli product that is going missing without being recorded. It sets the production sheets (how many were made) against the tills (sold) and the thrown-out log, per deli item over the last 14 days: made, sold, logged thrown out, and the unaccounted rest per day and in dollars per day and per month, with the items where the gap is material flagged. Use it for 'does my waste add up', 'is anything going missing', 'do the sheets match the tills', 'unaccounted waste', 'is all our waste being logged'. For a deli or store manager it covers their store. For a deli regional manager it returns only the stores with a material gap, biggest first; pass str_nbr for one store in full. A produce manager or produce regional manager is refused: this is the deli's. It is not par_advice: par_advice is about waste that was logged and what to make.",
  inputSchema: z.object({
    str_nbr: z.number().int().optional().describe("Deli regional managers only: one store in their region to see item by item. Leave out otherwise."),
    days: z.number().int().min(3).max(28).optional().describe("How many days back to look, ending yesterday. Leave out for 14."),
  }),
  async execute({ str_nbr, days }, ctx) {
    const { user } = await requireUser(ctx);
    return plainProblems(() => wasteAudit(user, str_nbr, days ?? DEFAULT_DAYS));
  },
});
