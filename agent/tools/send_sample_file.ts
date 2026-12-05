import { defineTool } from "eve/tools";
import { z } from "zod";
import { requireUser } from "../lib/identity";
import { turnClient } from "../lib/keiki";
import { sampleFiles } from "../lib/sample-files";
import { SITE_URL } from "../lib/site";

const SLUGS = {
  par_sheet: "par-sheet-photo.jpg",
  par_sheet_sideways: "par-sheet-photo-sideways.jpg",
  invoice: "earthy-boys-invoice.png",
  claim_form: "claim-form-example.xlsx",
} as const;

export default defineTool({
  description:
    "Send one of the bundled sample files to the person as a real attachment in the conversation: a deli par sheet photo, the same sheet shot sideways, the Earthy Boys invoice, or a filled claim form. Call it when someone asks for a sample or example of one of these, or has nothing to send. (Only when they want to see every sample there is: find `sample_files` with eve__search.) Returns `sent: true` when the file went out; then just tell them to save it and text it back. Returns `sent: false` with a `link` when it could not be sent: put that link on its own line in your reply instead.",
  inputSchema: z.object({
    which: z.enum(["par_sheet", "par_sheet_sideways", "invoice", "claim_form"]).describe("Which sample to send."),
  }),
  async execute({ which }, ctx) {
    await requireUser(ctx);
    const file = sampleFiles[SLUGS[which]]!;
    const link = `${SITE_URL}/samples/${file.slug}`;
    const about = { title: file.title, about: file.blurb };
    const client = turnClient(ctx);
    if (!client) return { sent: false, link, ...about, reason: "Files can only be sent inside a live conversation." };
    try {
      const turnId = String(ctx.session.auth.current?.attributes?.keikiTurnId ?? "");
      const res = await client.sendFile({
        data: Buffer.from(file.base64, "base64"),
        filename: file.slug,
        contentType: file.type,
        // A retry inside the same turn sends the file once.
        idempotencyKey: `sample:${turnId}:${file.slug}`,
      });
      if (!res.ok) return { sent: false, link, ...about, reason: `The file could not be sent (${res.code}).` };
      // The file goes without a caption: the turn's answer is the only text beside it.
      return { sent: true, already_sent_this_turn: res.duplicate === true, title: file.title, say: "One short line only, such as: Here's a sample. Save it and text it back to me. Do not describe what is in the file and do not send a link." };
    } catch (e) {
      console.error("send_sample_file failed", e);
      return { sent: false, link, ...about, reason: "The file could not be sent." };
    }
  },
});
