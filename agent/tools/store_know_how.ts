import { defineTool } from "eve/tools";
import { z } from "zod";
import { NotAllowed, requireUser } from "../lib/identity";
import { retireNote, storeKnowHow } from "../lib/store-notes";

export default defineTool({
  description:
    "Read the lasting tips saved about how a store works (quirks of coolers and equipment, receiving, vendor habits, customer patterns), or retire one. Call it when someone asks what they should know about their store, what the last manager left behind, or about a topic there ('anything about the cooler?'). With no input it returns up to 8 tips for the person's own store, newest first: their department's and the store-wide ones for a department manager, all of them for a store manager. Each has note_id, topic, the note, and who it is from as a job ('a previous produce manager'), never a name. A regional manager must give a store number in their region, and gets their own department's tips and the store-wide ones. To retire a tip that is wrong or out of date, pass retire with its note_id: only the store manager of that store or the person who added it may, and retiring one that is already retired changes nothing and says so.",
  inputSchema: z.object({
    store: z.number().int().optional().describe("Store number. Only for a regional manager, who must name one store in their region. Leave out for everyone else."),
    about: z.string().max(30).optional().describe("One word to narrow the list, such as 'cooler', 'receiving' or 'romaine'."),
    retire: z.number().int().optional().describe("The note_id of a tip to retire. When given, nothing is listed."),
  }),
  async execute(input, ctx) {
    const { user } = await requireUser(ctx);
    try {
      return input.retire !== undefined ? await retireNote(user, input.retire) : await storeKnowHow(user, input);
    } catch (e) {
      if (e instanceof NotAllowed) throw e;
      console.error("store_know_how failed:", e);
      return { ok: false, problem: "The store tips could not be read just now. Try once more." };
    }
  },
});
