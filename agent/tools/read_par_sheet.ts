import { defineTool } from "eve/tools";
import { acknowledge } from "../lib/liveness";
import { z } from "zod";
import { leppy } from "../lib/db";
import { NotAllowed, requireUser } from "../lib/identity";
import { assessSheet, DAYS, addDays, describeComparison, sayWhen, sayWho, sheetPrompt, sheetSchema } from "../lib/par-sheets";
import { imageInput, keepReading, loadImage, readPaperwork } from "../lib/vision";

export default defineTool({
  description:
    "Read a photo of a deli par sheet (the weekly sheet of PAR and handwritten MADE numbers). Call it when someone sends a photo of a par sheet or a link to one. It SAVES NOTHING. It returns the header, every item's par and made numbers for MON to SUN, and a comparison with what is already recorded: `new` (not recorded yet), `same` (already recorded with the same number), `different` (recorded with another number, with who recorded it and when), and `flagged` (numbers that look misread). `problems` lists reasons the sheet cannot be saved at all. When `can_save` is true it returns a `sheet_token`: tell the person what you read, then call save_par_sheet with that token. If `already_recorded` is true there is nothing to save: tell them it is already recorded, by whom and when (`sheet_on_file`).",
  inputSchema: z.object(imageInput),
  async execute(input, ctx) {
    const { user } = await requireUser(ctx);
    try {
      const image = await loadImage(ctx, input);
      if (!image.ok) return image;
      const read = await readPaperwork(user, "par_sheet", image, sheetSchema, sheetPrompt(), () => acknowledge(ctx, "par_sheet", "Got the par sheet. Reading it now, give me a few seconds."));
      if (!read.ok) return read;
      const reading = read.reading;
      // Every fresh reading is kept, so the same photo is never sent to the reader twice.
      const firstToken = read.fresh ? await keepReading(user, "par_sheet", image, reading) : null;
      if (reading.document !== "par_sheet")
        return { ok: false, problem: reading.document === "invoice" ? "That photo is an invoice, not a par sheet. Use read_invoice for it." : "That photo does not look like a par sheet. Ask for a clear photo of the whole sheet." };

      const a = await assessSheet(leppy, user, reading);
      const week = a.header.week_of;
      const base = {
        ok: true,
        header: a.header,
        days: week && /^\d{4}-\d{2}-\d{2}$/.test(week) ? DAYS.map((d, i) => `${d} ${addDays(week, i)}`) : undefined,
        sheet: reading.items.filter((it) => it.item != null).slice(0, 20).map((it) => ({ item: it.item, product: it.product, par: it.par, made: it.made })),
      };
      if (a.problems.length) return { ...base, can_save: false, problems: a.problems, next: "Nothing can be saved from this sheet. Tell the person the problem in one sentence." };

      const cmp = describeComparison(a);
      const savable = cmp.new.length + cmp.different.length + cmp.flagged.filter((f) => f.can_be_confirmed).length;
      const already = savable === 0 && cmp.same.count > 0;
      const token = savable > 0 ? (firstToken ?? (await keepReading(user, "par_sheet", image, reading))) : undefined;
      const [onFile] = await leppy(
        `select s.submissions, s.updated_at, u.id, u.name, u.role, u.dept_cd, u.str_nbr, u.rgn_cd, u.phone
         from par_sheets s left join users u on u.id = s.submitted_by
         where s.org_id = $1 and s.str_nbr = $2 and s.dept_cd = 'DLI' and s.week_of = $3::date`,
        [user.org_id, a.header.store, week],
      );
      return {
        ...base,
        comparison: cmp,
        problems: [],
        summary: `${cmp.new.length} new, ${cmp.same.count} already recorded with the same number, ${cmp.different.length} different from what is recorded, ${cmp.flagged.length} flagged, ${cmp.not_filled_in_yet} cells not filled in yet.`,
        sheet_on_file: onFile ? { last_saved_by: sayWho(onFile, user), last_saved_when: sayWhen(onFile.updated_at), photos_saved: onFile.submissions } : "no photo of this week's sheet has been saved before",
        already_recorded: already,
        can_save: savable > 0,
        sheet_token: token,
        next: already
          ? "Everything on this sheet is already recorded. Say so, with who saved it and when (sheet_on_file). Do not call save_par_sheet."
          : savable === 0
            ? "The sheet has nothing filled in that can be recorded yet."
            : `Call save_par_sheet with this sheet_token to record the new numbers.${cmp.different.length ? " Numbers that differ from what is recorded are only replaced if the person says yes: ask them first, then pass overwrite_different true." : ""}${cmp.flagged.length ? " Flagged numbers are saved only with accept_flagged_values true: ask the person about each one first." : ""}`,
      };
    } catch (e) {
      if (e instanceof NotAllowed) throw e;
      console.error("read_par_sheet failed", e);
      return { ok: false, problem: "The par sheet could not be checked just now. Try again in a moment." };
    }
  },
});
