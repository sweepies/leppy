import { defineTool } from "eve/tools";
import { z } from "zod";
import { leppy, leppyTx } from "../lib/db";
import { NotAllowed, requireUser } from "../lib/identity";
import { applySheet, assessSheet, sayWhen, sayWho, sheetSchema } from "../lib/par-sheets";

export default defineTool({
  description:
    "Record a par sheet that read_par_sheet has just read. Pass the sheet_token it returned. It writes the new numbers, leaves identical ones alone, and replaces numbers that differ from what is recorded ONLY when overwrite_different is true, so set that only after the person agreed. Returns exactly what was added, what was changed (with the old number) and what was left alone. Safe to call again: a repeat changes nothing and says `nothing_to_do`.",
  inputSchema: z.object({
    sheet_token: z.string().describe("The sheet_token from read_par_sheet, copied exactly."),
    overwrite_different: z.boolean().default(false).describe("True only when the person agreed to replace recorded numbers with the sheet's numbers."),
    accept_flagged_values: z.boolean().default(false).describe("True only when the person confirmed the flagged numbers are right as read."),
  }),
  async execute({ sheet_token, overwrite_different, accept_flagged_values }, ctx) {
    const { user } = await requireUser(ctx);
    try {
      const token = sheet_token.trim().toUpperCase();
      const [kept] = await leppy("select reading from paperwork_reads where token = $1 and org_id = $2 and kind = 'par_sheet'", [token, user.org_id]);
      const parsed = kept && sheetSchema.safeParse(kept.reading);
      if (!parsed?.success) return { ok: false, problem: "That sheet_token is not one I have. Read the photo again with read_par_sheet and use the token it returns." };

      return await leppyTx(async (q) => {
        // Saves of the same store and week take turns, so two managers sending one sheet cannot both add it.
        await q("select pg_advisory_xact_lock(hashtext($1))", [`par_sheet:${user.org_id}:${parsed.data.store_number}:${parsed.data.week_of}`]);
        const [read] = await q(
          `select r.image_ref, r.saved_at, u.id, u.name, u.role, u.dept_cd, u.str_nbr, u.rgn_cd, u.phone
           from paperwork_reads r left join users u on u.id = r.saved_by where r.token = $1 for update of r`,
          [token],
        );
        const a = await assessSheet(q, user, parsed.data);
        // The same checks as the read, made again for the person saving: a token does not carry permission.
        if (a.problems.length) return { ok: false, saved: false, problem: a.problems[0], problems: a.problems };

        const result = await applySheet(q, user, a, {
          overwriteDifferent: overwrite_different,
          acceptFlagged: accept_flagged_values,
          imageRef: read!.image_ref,
          firstSaveOfReading: !read!.saved_at,
        });
        const wrote = result.added.length + result.changed.length;
        if (wrote > 0 && !read!.saved_at) await q("update paperwork_reads set saved_at = now(), saved_by = $2 where token = $1", [token, user.id]);

        const header = { store: a.header.store, week_of: a.header.week_of };
        if (wrote === 0) {
          const same = a.cells.filter((c) => c.status === "same");
          const kept_different = result.left_alone.different_not_overwritten.length;
          return {
            ok: true,
            saved: false,
            nothing_to_do: true,
            ...header,
            reason:
              (read!.saved_at
                ? `This reading was already saved by ${sayWho(read, user)}, ${sayWhen(read!.saved_at)}. Nothing was added.`
                : same.length
                  ? `The sheet is already recorded (${[...new Set(same.map((c) => `${c.stored!.by}${c.stored!.when ? `, ${c.stored!.when}` : ""}`))].join("; ")}). Nothing was added.`
                  : "The sheet has no numbers that can be recorded.") +
              (kept_different ? ` ${kept_different} number${kept_different === 1 ? "" : "s"} on the sheet differ${kept_different === 1 ? "s" : ""} from what is recorded and stay${kept_different === 1 ? "s" : ""} as recorded unless the person agrees (overwrite_different true).` : ""),
            ...result,
          };
        }
        return {
          ok: true,
          saved: true,
          ...header,
          summary: `Added ${result.added.length}, changed ${result.changed.length}, left ${result.left_alone.same} identical alone, ${result.left_alone.different_not_overwritten.length} different not replaced, ${result.left_alone.flagged_not_saved.length} flagged not saved.`,
          ...result,
        };
      });
    } catch (e) {
      if (e instanceof NotAllowed) throw e;
      console.error("save_par_sheet failed", e);
      return { ok: false, problem: "The par sheet could not be saved just now. Nothing was changed. Try again in a moment." };
    }
  },
});
