import { defineTool } from "eve/tools";
import { acknowledge } from "../lib/liveness";
import { z } from "zod";
import { leppyTx } from "../lib/db";
import { NotAllowed, requireUser } from "../lib/identity";
import { describeInvoice, invoicePrompt, invoiceSchema, matchInvoice, requireInvoiceScope } from "../lib/invoices";
import { imageInput, keepReading, loadImage, readPaperwork } from "../lib/vision";

export default defineTool({
  description:
    "Read a photo of a vendor invoice and record it. Call it when someone sends a photo of an invoice or a link to one. It reads the vendor, invoice number, date, PO number and lines, matches them to FreshyMart's vendor, items and the PO, and saves the invoice. Each line returns `ordered` (from the PO), `billed` (on the invoice) and `received` (null until the person says how many arrived), plus `flags` such as billed differs from ordered, item not on the PO, or price differs from the PO. If this invoice was recorded before, nothing new is created: it returns the stored one with `already_recorded: true`, who sent it and when, and what has been recorded as received since. After it, ask how many cases of each item actually arrived, then call record_received.",
  inputSchema: z.object(imageInput),
  async execute(input, ctx) {
    const { user } = await requireUser(ctx);
    try {
      const image = await loadImage(ctx, input);
      if (!image.ok) return image;
      const read = await readPaperwork(user, "invoice", image, invoiceSchema, invoicePrompt(), () => acknowledge(ctx, "invoice", "Got the invoice. Reading it now, give me a few seconds."));
      if (!read.ok) return read;
      if (read.fresh) await keepReading(user, "invoice", image, read.reading);
      if (read.reading.document !== "invoice")
        return { ok: false, problem: read.reading.document === "par_sheet" ? "That photo is a par sheet, not an invoice. Use read_par_sheet for it." : "That photo does not look like an invoice. Ask for a clear photo of the whole invoice." };

      const matched = await matchInvoice(user, read.reading);
      if (!matched.ok) return matched;
      const m = matched.invoice;
      await requireInvoiceScope(user, m.store, m.dept);

      const out = await leppyTx(async (q) => {
        // The same invoice arriving twice at once is recorded once: the second waits, then finds the first.
        await q("select pg_advisory_xact_lock(hashtext($1))", [`invoice:${user.org_id}:${m.store}:${m.vendor.id}:${m.invoice_nbr}`]);
        const [existing] = await q<{ id: string }>("select id from invoices where org_id = $1 and str_nbr = $2 and vnd_id = $3 and invoice_nbr = $4", [user.org_id, m.store, m.vendor.id, m.invoice_nbr]);
        if (existing) return { already: true, view: await describeInvoice(q, existing.id, user) };
        const [created] = await q<{ id: string }>(
          `insert into invoices (org_id, str_nbr, vnd_id, po_nbr, invoice_nbr, invoice_date, total_amt, image_ref, submitted_by)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
          [user.org_id, m.store, m.vendor.id, m.po_nbr, m.invoice_nbr, m.invoice_date, m.total, image.ref, user.id],
        );
        for (const l of m.lines)
          await q("insert into invoice_lines (invoice_id, ln_nbr, itm_nbr, raw_desc, billed_qty, cs_cst_amt) values ($1, $2, $3, $4, $5, $6)", [created!.id, l.ln_nbr, l.itm_nbr, l.raw_desc, l.billed_qty, l.cs_cst_amt]);
        return { already: false, view: await describeInvoice(q, created!.id, user) };
      });

      const v = out.view;
      // A repeat photo that reads differently from the stored invoice is reported, never applied.
      const differs = out.already
        ? m.lines.flatMap((l) => {
            const s = v.lines.find((x) => x.line === l.ln_nbr);
            if (!s) return [`line ${l.ln_nbr} (${l.raw_desc}) is not on the stored invoice`];
            return s.billed !== l.billed_qty || (s.price ?? null) !== (l.cs_cst_amt ?? null) ? [`${s.description}: stored ${s.billed} cases at $${s.price ?? "?"}, this photo reads ${l.billed_qty} at $${l.cs_cst_amt ?? "?"}`] : [];
          })
        : [];
      const told = v.lines.filter((l) => l.received != null);
      return {
        ok: true,
        already_recorded: out.already,
        recorded_by: v.recorded_by,
        recorded_when: v.recorded_when,
        invoice_id: v.invoice_id,
        invoice_nbr: v.invoice_nbr,
        store: v.store,
        vendor: v.vendor,
        po_nbr: v.po_nbr,
        invoice_date: v.invoice_date,
        billed_total: v.total ?? v.lines.reduce((s, l) => s + (l.billed_amount ?? 0), 0),
        lines: v.lines.slice(0, 40).map(({ as_printed: _as_printed, ...l }) => l),
        ordered_not_billed: v.ordered_not_billed.length ? v.ordered_not_billed : undefined,
        notes: m.notes.length ? m.notes : undefined,
        differs_from_stored: differs.length ? differs : undefined,
        received_so_far: told.length === 0 ? "nothing recorded as received yet" : `${told.length} of ${v.lines.length} lines have a received number`,
        next: out.already
          ? `This invoice was already recorded by ${v.recorded_by}, ${v.recorded_when}. Say so; nothing new was created.${told.length < v.lines.length ? " Received numbers are still missing: ask how many cases of each item arrived." : ""}`
          : "The invoice is recorded. Ask how many cases of each item actually arrived, then call record_received.",
      };
    } catch (e) {
      if (e instanceof NotAllowed) throw e;
      console.error("read_invoice failed", e);
      return { ok: false, problem: "The invoice could not be recorded just now. Try again in a moment." };
    }
  },
});
