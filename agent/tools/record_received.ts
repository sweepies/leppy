import { defineTool } from "eve/tools";
import { z } from "zod";
import { leppy, leppyTx } from "../lib/db";
import { NotAllowed, requireUser } from "../lib/identity";
import { bestMatch, describeInvoice, findInvoice, requireInvoiceScope, type InvoiceLineView } from "../lib/invoices";

const money = (n: number) => Math.round(n * 100) / 100;

export default defineTool({
  description:
    "Record how many cases actually arrived for lines of a recorded invoice. Call it after read_invoice, when the person says what was received ('only 12 romaine came, 2 were slimy'). Give `received_cases` as the cases that physically arrived, and `bad_cases` as how many of those were unusable. It stores the received numbers and returns per line: cases short (billed minus received) and cases bad, with dollar amounts. It does NOT file a claim; it returns a `claim_suggestion` to pass to the claim tool. Safe to repeat: the same numbers again change nothing, and a different number for a line that already has one replaces it and reports the old and new number. Bad cases are not stored, so include them in the call whose claim_suggestion you will use.",
  inputSchema: z.object({
    invoice_nbr: z.string().optional().describe("The invoice number as printed, e.g. 88412. Leave out to use this store's most recently recorded invoice."),
    invoice_id: z.string().optional().describe("The invoice_id from read_invoice. Only needed when two invoices share a number."),
    lines: z
      .array(
        z.object({
          item: z.string().describe("The item number (e.g. 40001001) or the product's name as the person said it (e.g. romaine)."),
          received_cases: z.number().int().min(0).describe("Cases that physically arrived, good or bad."),
          bad_cases: z.number().int().min(0).optional().describe("Of the cases that arrived, how many were unusable."),
          bad_reason: z.enum(["PQ", "DA"]).optional().describe("PQ poor quality (slimy, rotten, wilted, warm). DA damage (crushed, broken, torn). Default PQ."),
          note: z.string().max(200).optional().describe("A few words on what was wrong, in the person's own words."),
        }),
      )
      .min(1)
      .max(20),
  }),
  async execute(input, ctx) {
    const { user } = await requireUser(ctx);
    try {
      const found = await findInvoice(user, input);
      if (!found.ok) return found;
      const before = await describeInvoice(leppy, found.id, user);
      await requireInvoiceScope(user, before.store, before.dept);

      // Every named item must be one line of the invoice before anything is written.
      const targets = new Map<number, (typeof input.lines)[number]>();
      for (const l of input.lines) {
        const asNumber = /^\d+$/.test(l.item.trim()) ? Number(l.item.trim()) : null;
        const line = asNumber != null ? before.lines.find((x) => x.item === asNumber) : bestMatch(l.item, before.lines, (x: InvoiceLineView) => `${x.description} ${x.as_printed}`);
        const onInvoice = `Invoice ${before.invoice_nbr} has: ${before.lines.map((x) => `${x.item ?? "no number"} ${x.description}`).join("; ")}.`;
        if (!line) return { ok: false, problem: `"${l.item}" does not match one line of the invoice. Nothing was recorded. ${onInvoice}` };
        if (targets.has(line.line)) return { ok: false, problem: `${line.description} was given twice. Nothing was recorded. Send one received number per item.` };
        if ((l.bad_cases ?? 0) > l.received_cases) return { ok: false, problem: `${line.description}: ${l.bad_cases} bad cases is more than the ${l.received_cases} received. Nothing was recorded. Ask which number is right.` };
        targets.set(line.line, l);
      }

      const changes = await leppyTx(async (q) => {
        // The lines are locked so two people reporting the same delivery apply one after the other.
        const rows = await q("select ln_nbr, received_qty from invoice_lines where invoice_id = $1 order by ln_nbr for update", [found.id]);
        const was = new Map<number, number | null>();
        for (const r of rows) {
          const want = targets.get(Number(r.ln_nbr));
          if (!want) continue;
          const old = r.received_qty == null ? null : Number(r.received_qty);
          was.set(Number(r.ln_nbr), old);
          if (old !== want.received_cases) await q("update invoice_lines set received_qty = $3 where invoice_id = $1 and ln_nbr = $2", [found.id, r.ln_nbr, want.received_cases]);
        }
        return was;
      });

      const after = await describeInvoice(leppy, found.id, user);
      const claim: { itm_nbr: number; itm_desc: string; reason_cd: "SS" | "PQ" | "DA"; qty: number; price: number; note: string }[] = [];
      const lines = after.lines.map((l) => {
        const told = targets.get(l.line);
        const old = changes.get(l.line);
        const short = l.received != null ? Math.max(l.billed - l.received, 0) : null;
        const bad = told?.bad_cases ?? 0;
        const price = l.price ?? 0;
        if (l.item != null && l.price != null) {
          if (short) claim.push({ itm_nbr: l.item, itm_desc: l.description, reason_cd: "SS", qty: short, price, note: `Billed ${l.billed}, received ${l.received}` });
          if (bad) claim.push({ itm_nbr: l.item, itm_desc: l.description, reason_cd: told!.bad_reason ?? "PQ", qty: bad, price, note: told!.note ?? ((told!.bad_reason ?? "PQ") === "DA" ? "Damaged on arrival" : "Poor quality on arrival") });
        }
        return {
          item: l.item,
          description: l.description,
          ordered: l.ordered,
          billed: l.billed,
          received: l.received,
          change: !told ? undefined : old == null ? "recorded" : old === told.received_cases ? "unchanged, already recorded" : `replaced: was ${old}, now ${told.received_cases}`,
          short_cases: short,
          short_amount: short != null ? money(short * price) : null,
          bad_cases: told ? bad : undefined,
          bad_amount: told ? money(bad * price) : undefined,
          flags: l.flags.length ? l.flags : undefined,
        };
      });
      const changed = lines.filter((l) => l.change === "recorded" || l.change?.startsWith("replaced")).length;
      const replaced = lines.filter((l) => l.change?.startsWith("replaced"));
      const existing = await leppy<{ id: string; status: string }>("select id, status from claims where org_id = $1 and str_nbr = $2 and invoice_nbr = $3 and vnd_id is not distinct from $4 order by id", [user.org_id, after.store, after.invoice_nbr, after.vendor.id]);
      const claimTotal = money(claim.reduce((s, c) => s + c.qty * c.price, 0));
      const unclaimable = after.lines.filter((l) => (l.item == null || l.price == null) && l.received != null && l.received < l.billed).map((l) => l.description);

      return {
        ok: true,
        invoice_id: after.invoice_id,
        invoice_nbr: after.invoice_nbr,
        store: after.store,
        vendor: after.vendor,
        po_nbr: after.po_nbr,
        anything_changed: changed > 0,
        summary:
          changed === 0
            ? "These received numbers were already recorded. Nothing changed."
            : `Recorded received numbers for ${changed} line${changed === 1 ? "" : "s"}.${replaced.length ? ` ${replaced.length} replaced an earlier number: ${replaced.map((l) => `${l.description} ${l.change}`).join("; ")}.` : ""}`,
        lines,
        not_told_yet: after.lines.filter((l) => l.received == null).map((l) => l.description),
        short_amount: money(lines.reduce((s, l) => s + (l.short_amount ?? 0), 0)),
        bad_amount: money(lines.reduce((s, l) => s + (l.bad_amount ?? 0), 0)),
        claim_amount: claimTotal,
        claim_suggestion: claim.length ? { invoice_nbr: after.invoice_nbr, vnd_id: after.vendor.id, po_nbr: after.po_nbr, lines: claim.slice(0, 10) } : null,
        cannot_claim: unclaimable.length ? `Short on ${unclaimable.join(", ")}, but the item or price is not matched, so it is not in the claim suggestion.` : undefined,
        existing_claims: existing.length ? existing.map((c) => ({ claim_id: String(c.id), status: c.status })) : undefined,
        next: claim.length
          ? `Tell the person what is short and bad in dollars ($${claimTotal.toFixed(2)} in total).${existing.some((c) => c.status === "pending_rm") ? " A claim on this invoice is already waiting for approval: do not open a second one." : existing.length ? " Earlier claims on this invoice are in existing_claims: mention them before offering to file another." : " Offer to file a claim with the claim_suggestion."}`
          : "Nothing is short or bad on the lines reported so far, so there is nothing to claim.",
      };
    } catch (e) {
      if (e instanceof NotAllowed) throw e;
      console.error("record_received failed", e);
      return { ok: false, problem: "The received numbers could not be saved just now. Nothing was changed. Try again in a moment." };
    }
  },
});
