import { defineTool } from "eve/tools";
import { z } from "zod";
import { fileClaim } from "../lib/claims";
import { requireUser } from "../lib/identity";

export default defineTool({
  description:
    "File a vendor credit claim for the person's own store: product that arrived short (SS), damaged (DA) or in poor quality (PQ). Call it once the person has confirmed the vendor, the invoice number, and for each problem the item, the reason and how many cases. One claim per invoice: if the invoice already has an open claim, this adds the new lines to it and reports lines that were 'already on the claim', so it is safe to call again. Prices come from the item file; never pass a price. It tells the regional manager for that department itself. Returns the claim with its dollar total, what happened to each line, any cross-store `pattern`, and who it is waiting on. `result` says what really happened: `already_filed` means the claim was already in and nothing changed (say who filed it and when); `added_to_existing` or `updated_existing` means read `line_report` and say which lines were added, which were already on the claim, and any quantity that changed from what to what. Never say 'filed' for a line that was already there. If ok is false, pass the problem on in plain words: an invoice whose claim was already approved or denied cannot be claimed again, so say who decided and when. Only a department manager or store manager can file.",
  inputSchema: z.object({
    vnd_id: z.number().int().describe("Vendor number from the invoice or the vendor file, e.g. 400100 for Earthy Boys Produce."),
    invoice_nbr: z.string().min(1).max(40).describe("The invoice number as printed on the invoice."),
    po_nbr: z.number().int().optional().describe("Purchase order number, if the person or the invoice gave one. Leave out if unknown."),
    lines: z
      .array(
        z.object({
          itm_nbr: z.number().int().describe("Item number, e.g. 40001001 for romaine hearts."),
          reason_cd: z.enum(["PQ", "DA", "SS"]).describe("PQ poor quality, DA damaged, SS short shipped."),
          qty: z.number().describe("Whole cases affected. Must be more than zero."),
          note: z.string().max(200).optional().describe("What happened, in one plain sentence, for the claim form."),
        }),
      )
      .min(1)
      .max(10)
      .describe("One line per item and reason. Three cases short and two cases slimy of the same item are two lines."),
    photo_refs: z.array(z.string().max(300)).max(10).optional().describe("References to photos the person sent as evidence, if any."),
  }),
  async execute(input, ctx) {
    const { user } = await requireUser(ctx);
    return fileClaim(user, input);
  },
});
