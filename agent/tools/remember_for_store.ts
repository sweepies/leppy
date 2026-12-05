import { defineTool } from "eve/tools";
import { z } from "zod";
import { NotAllowed, requireUser } from "../lib/identity";
import { rememberForStore } from "../lib/store-notes";

export default defineTool({
  description:
    "Save a lasting tip about how this person's store works, so the next person to take their job there is told it. Call it ONLY when a department or store manager mentions a durable fact about the store itself: a cooler or piece of equipment that misbehaves, how receiving or a dock works, a vendor's or driver's fixed habit, a standing customer pattern ('cooler 2 freezes lettuce on the top shelf', 'the Earthy Boys driver only uses the alley dock before 10'). NEVER call it for something that happened today (a short delivery, a claim, today's sales), for a complaint or opinion about a person, for personal details, for anything that is not store business, or for a phone number. NEVER put a person's name in the note: write 'the Earthy Boys driver', not the driver's name. Restate the tip yourself as one clear sentence that makes sense to a stranger with no context. It returns saved true, or repeat true with who added the same tip and when (then say it was already saved, not that you saved it again), or a problem to pass on. A person may save 5 tips an hour.",
  inputSchema: z.object({
    note: z.string().min(1).max(400).describe("The tip as one clear standalone sentence, 15 to 240 characters, no names of people and no phone numbers. Example: 'Keep romaine off the top shelf of cooler 2, it freezes up there overnight.'"),
    topic: z.string().min(2).max(20).describe("One lower-case word for what it is about: cooler, receiving, vendor, customers, equipment, ordering, display, safety."),
    department: z.enum(["produce", "deli", "store"]).optional().describe("Only for a store manager: 'produce' or 'deli' if the tip is about one department, 'store' if it is about the whole store (the default). Leave out for a department manager: their tip is saved for their own department."),
  }),
  async execute(input, ctx) {
    const { user } = await requireUser(ctx);
    try {
      return await rememberForStore(user, input);
    } catch (e) {
      if (e instanceof NotAllowed) throw e;
      console.error("remember_for_store failed:", e);
      return { ok: false, problem: "The tip could not be saved just now. Call store_know_how to see whether it is there before trying again." };
    }
  },
});
