import { defineTool } from "eve/tools";
import { FORMAT_FIELD, answerWithCards, parReviewCards, sentAsCards } from "../lib/cards";
import { z } from "zod";
import { plainProblems } from "../lib/legacy-data";
import { requireUser } from "../lib/identity";
import { parReview } from "../lib/pars";

export default defineTool({
  description:
    "Which deli pars are costing money and whether the store has done anything about them. For a deli regional manager: every store in their region, worst first, showing which stores have changed the par and which have left it, so they can decide where to nudge and where to step in. For a deli manager or store manager: their own store. Call it for \"which stores need their pars fixed\", \"who hasn't changed their pars\", \"are my pars right\", or before a regional manager changes a store's par.",
  inputSchema: z.object({
    str_nbr: z.number().int().optional().describe("One store, for a regional manager who wants the detail."),
    format: z.enum(["cards", "text"]).default("cards").describe(FORMAT_FIELD),
  }),
  async execute({ str_nbr, format }, ctx) {
    const { user } = await requireUser(ctx);
    const review = await plainProblems(() => parReview(user, str_nbr));
    return answerWithCards(ctx, format, review as object, parReviewCards);
  },
  // Cards are the whole answer: no text follows them.
  endsTurn: sentAsCards,
});
