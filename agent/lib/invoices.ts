import { sampleInvoiceForStore } from "./demo-samples";
import { z } from "zod";
import { legacy, leppy, storyToday, type Row } from "./db";
import { describeRole, NotAllowed, type User } from "./identity";
import { sayWhen, sayWho, storesInScope } from "./par-sheets";

// A vendor invoice names a purchase order. Three numbers matter per line:
// ordered (the PO, in the legacy database), billed (the invoice) and received
// (only the person at the dock knows). This file matches an invoice to the
// legacy data and describes it the same way whether it was just read or
// recorded earlier.

/** What the vision model returns for an invoice photo. */
export const invoiceSchema = z.object({
  document: z.enum(["invoice", "par_sheet", "other"]).describe("What the photo shows."),
  vendor_name: z.string().nullable().describe("The company that issued the invoice."),
  vendor_number: z.number().int().nullable().describe("The 'Vendor no.' printed on the invoice, if any."),
  invoice_number: z.string().nullable(),
  invoice_date: z.string().nullable().describe("Invoice date as YYYY-MM-DD."),
  po_number: z.number().int().nullable().describe("The customer PO number."),
  store_number: z.number().int().nullable().describe("The store number in 'Sold to', e.g. 12 for 'FreshyMart Kitsilano, Store 12'."),
  store_name: z.string().nullable(),
  lines: z.array(
    z.object({
      item: z.number().int().nullable().describe("The item number printed on the line, if any."),
      description: z.string(),
      cases: z.number().nullable().describe("Cases billed."),
      price_per_case: z.number().nullable(),
      amount: z.number().nullable().describe("The line's amount."),
    }),
  ),
  total: z.number().nullable().describe("The total due."),
});
export type InvoiceReading = z.infer<typeof invoiceSchema>;

export function invoicePrompt(): string {
  return `This is a photo or scan of a vendor invoice sent to a FreshyMart grocery store. It may be rotated.
Read the vendor, the invoice number, the invoice date, the customer PO number, the store it was sold to, every line of the table and the total due.
Copy numbers exactly as printed. Use null for anything that is not on the page; do not guess.
Today is ${storyToday().date}; give the invoice date as YYYY-MM-DD.
If the photo is not an invoice, set document to "par_sheet" or "other" and return no lines.`;
}

const money = (n: number) => Math.round(n * 100) / 100;
const num = (v: unknown): number | null => (v == null ? null : Number(v));

/** Refuse unless the person may act on an invoice for this store and department. */
export async function requireInvoiceScope(user: User, store: number, dept: string | null): Promise<void> {
  if (!(await storesInScope(user)).includes(store))
    throw new NotAllowed(`This invoice is for store ${store}, but this person is a ${describeRole(user)}. They can only handle invoices for their own store${user.role === "regional_manager" ? "s" : ""}.`);
  // Only a store manager, who has no department of their own, handles both departments' invoices.
  if (user.role !== "store_manager" && dept && dept !== user.dept_cd)
    throw new NotAllowed(`This is a ${dept === "PRD" ? "produce" : "deli"} invoice, but this person is a ${describeRole(user)}. The ${dept === "PRD" ? "produce" : "deli"} manager or the store manager handles it.`);
}

/** The department an invoice belongs to: the one most of its items are in. */
async function invoiceDept(items: number[]): Promise<string | null> {
  if (!items.length) return null;
  const [top] = await legacy<{ dept_cd: string }>("select dept_cd from legacy.itm_mstr where itm_nbr = any($1::numeric[]) group by dept_cd order by count(*) desc limit 1", [items]);
  return top ? top.dept_cd.trim() : null;
}

/**
 * How well two descriptions name the same product: 2 for each shared word,
 * 1 for a word that is a short form of the other ("avocado", "avocados").
 */
export function wordScore(a: string, b: string): number {
  const words = (s: string) => s.toUpperCase().replace(/[^A-Z ]/g, " ").split(/\s+/).filter((w) => w.length >= 3);
  const common = (x: string, y: string) => {
    let n = 0;
    while (n < x.length && n < y.length && x[n] === y[n]) n++;
    return n;
  };
  const theirs = words(b);
  return words(a).reduce((sum, w) => sum + Math.max(0, ...theirs.map((t) => (t === w ? 2 : common(t, w) >= Math.min(5, Math.max(4, Math.min(t.length, w.length))) ? 1 : 0))), 0);
}

/** The one candidate whose wording best matches, or null when none matches or two tie. */
export function bestMatch<T>(text: string, candidates: T[], wording: (c: T) => string): T | null {
  const scored = candidates.map((c) => ({ c, score: wordScore(text, wording(c)) })).filter((s) => s.score > 0).sort((x, y) => y.score - x.score);
  if (!scored[0] || (scored[1] && scored[1].score === scored[0].score)) return null;
  return scored[0].c;
}

export interface MatchedInvoice {
  store: number;
  vendor: { id: number; name: string };
  po_nbr: number | null;
  invoice_nbr: string;
  invoice_date: string | null;
  total: number | null;
  dept: string | null;
  lines: { ln_nbr: number; itm_nbr: number | null; raw_desc: string; billed_qty: number; cs_cst_amt: number | null }[];
  /** Things about the header worth telling the person. They do not stop the invoice being recorded. */
  notes: string[];
}

/**
 * Match a reading against the legacy vendor, item and PO tables.
 * Returns a problem sentence when the invoice cannot be recorded as read.
 */
export async function matchInvoice(user: User, reading: InvoiceReading): Promise<{ ok: true; invoice: MatchedInvoice } | { ok: false; problem: string }> {
  const r = sampleInvoiceForStore(user, reading);
  const invoiceNbr = r.invoice_number?.trim().replace(/^#/, "");
  if (!invoiceNbr) return { ok: false, problem: "The invoice number could not be read. Ask for a clearer photo of the whole invoice." };
  if (!r.lines.length) return { ok: false, problem: "No invoice lines could be read. Ask for a clearer photo of the whole invoice." };
  const unread = r.lines.findIndex((l) => l.cases == null || !Number.isFinite(l.cases) || l.cases < 0);
  if (unread >= 0) return { ok: false, problem: `The number of cases on line ${unread + 1} (${r.lines[unread]!.description}) could not be read. Ask for a clearer photo.` };
  const notes: string[] = [];

  const [po] = r.po_number != null ? await legacy("select po_nbr, str_nbr, vnd_id from legacy.po_hdr where po_nbr = $1", [r.po_number]) : [];
  if (r.po_number == null) notes.push("No PO number is on the invoice, so the lines cannot be compared with what was ordered.");
  else if (!po) notes.push(`PO ${r.po_number} is not in FreshyMart's system, so the lines cannot be compared with what was ordered.`);

  // Vendor: by the printed vendor number, then by name, then from the PO.
  let [vendor] = r.vendor_number != null ? await legacy("select vnd_id, vnd_nm from legacy.vnd_mstr where vnd_id = $1", [r.vendor_number]) : [];
  if (!vendor && r.vendor_name) {
    const word = r.vendor_name.trim().split(/\s+/)[0]!.replace(/[%_]/g, "");
    const byName = word.length >= 3 ? await legacy("select vnd_id, vnd_nm from legacy.vnd_mstr where vnd_nm ilike $1", [`${word}%`]) : [];
    if (byName.length === 1) vendor = byName[0];
  }
  if (!vendor && po) [vendor] = await legacy("select vnd_id, vnd_nm from legacy.vnd_mstr where vnd_id = $1", [po.vnd_id]);
  if (!vendor) return { ok: false, problem: `The vendor "${r.vendor_name ?? "unreadable"}" is not one of FreshyMart's vendors, so the invoice was not recorded.` };
  if (po && Number(po.vnd_id) !== Number(vendor.vnd_id)) notes.push(`PO ${po.po_nbr} was placed with a different vendor than this invoice is from.`);

  // Store: as printed, checked against the PO's store.
  const store = r.store_number ?? num(po?.str_nbr) ?? (user.role === "regional_manager" ? null : num(user.str_nbr));
  if (store == null) return { ok: false, problem: "The invoice does not say which store it is for. Ask which store it was delivered to." };
  if (!(await legacy("select 1 from legacy.str_mstr where str_nbr = $1", [store])).length) return { ok: false, problem: `The invoice says store ${store}, which is not a FreshyMart store.` };
  if (po && Number(po.str_nbr) !== store) notes.push(`PO ${po.po_nbr} is for store ${Number(po.str_nbr)}, but the invoice is made out to store ${store}.`);

  const vendorItems = await legacy("select itm_nbr, itm_desc from legacy.itm_mstr where vnd_id = $1", [vendor.vnd_id]);
  const printed = r.lines.map((l) => l.item).filter((n): n is number => n != null);
  const known = new Set((await legacy("select itm_nbr from legacy.itm_mstr where itm_nbr = any($1::numeric[])", [printed])).map((i) => Number(i.itm_nbr)));
  const lines = r.lines.map((l, i) => ({
    ln_nbr: i + 1,
    itm_nbr: l.item != null && known.has(l.item) ? l.item : num(bestMatch(l.description, vendorItems, (i) => i.itm_desc)?.itm_nbr),
    raw_desc: l.description.slice(0, 200),
    billed_qty: Math.round(l.cases!),
    cs_cst_amt: l.price_per_case ?? (l.amount != null && l.cases ? money(l.amount / l.cases) : null),
  }));
  const twice = lines.find((l, i) => l.itm_nbr != null && lines.findIndex((o) => o.itm_nbr === l.itm_nbr) !== i);
  if (twice) notes.push(`Item ${twice.itm_nbr} is billed on more than one line.`);

  const sum = money(lines.reduce((s, l) => s + l.billed_qty * (l.cs_cst_amt ?? 0), 0));
  if (r.total != null && Math.abs(sum - r.total) > 0.01) notes.push(`The lines add up to $${sum.toFixed(2)} but the invoice total reads $${r.total.toFixed(2)}. A number may have been misread, or the total includes tax or fees.`);
  const date = r.invoice_date && /^\d{4}-\d{2}-\d{2}$/.test(r.invoice_date) && !Number.isNaN(Date.parse(r.invoice_date)) ? r.invoice_date : null;
  if (date && date > storyToday().date) notes.push(`The invoice is dated ${date}, which is after today.`);

  return {
    ok: true,
    invoice: {
      store,
      vendor: { id: Number(vendor.vnd_id), name: String(vendor.vnd_nm).trim() },
      po_nbr: r.po_number,
      invoice_nbr: invoiceNbr.slice(0, 40),
      invoice_date: date,
      total: r.total,
      dept: await invoiceDept(lines.map((l) => l.itm_nbr).filter((n): n is number => n != null)),
      lines,
      notes,
    },
  };
}

export interface InvoiceLineView {
  line: number;
  item: number | null;
  description: string;
  as_printed: string;
  ordered: number | null;
  billed: number;
  received: number | null;
  price: number | null;
  billed_amount: number | null;
  flags: string[];
}

export interface InvoiceView {
  invoice_id: string;
  invoice_nbr: string;
  store: number;
  vendor: { id: number | null; name: string | null };
  po_nbr: number | null;
  invoice_date: string | null;
  total: number | null;
  dept: string | null;
  recorded_by: string;
  recorded_when: string;
  lines: InvoiceLineView[];
  /** Ordered on the PO but not billed on this invoice. */
  ordered_not_billed: { item: number; description: string; ordered: number }[];
}

type Query = <R extends Row = Row>(text: string, params?: unknown[]) => Promise<R[]>;

/** A recorded invoice with each line set beside its PO line: ordered, billed, received, and what does not agree. */
export async function describeInvoice(q: Query, invoiceId: string, me: User): Promise<InvoiceView> {
  const [inv] = await q(
    `select i.id as invoice_id, i.invoice_nbr, i.str_nbr as inv_str, i.vnd_id, i.po_nbr, i.invoice_date::text as invoice_date, i.total_amt, i.created_at,
            u.id, u.name, u.role, u.dept_cd, u.str_nbr, u.rgn_cd, u.phone
     from invoices i join users u on u.id = i.submitted_by where i.id = $1`,
    [invoiceId],
  );
  const rows = await q("select * from invoice_lines where invoice_id = $1 order by ln_nbr", [invoiceId]);
  const items = rows.map((l) => num(l.itm_nbr)).filter((n): n is number => n != null);
  const [vendor] = inv!.vnd_id != null ? await legacy("select vnd_nm from legacy.vnd_mstr where vnd_id = $1", [inv!.vnd_id]) : [];
  const poLines = inv!.po_nbr != null ? await legacy("select d.itm_nbr, d.ord_qty, d.cs_cst_amt, i.itm_desc from legacy.po_dtl d join legacy.itm_mstr i using (itm_nbr) where d.po_nbr = $1 order by d.ln_nbr", [inv!.po_nbr]) : [];
  const onPo = new Map(poLines.map((p) => [Number(p.itm_nbr), p]));
  const names = new Map((await legacy("select itm_nbr, itm_desc from legacy.itm_mstr where itm_nbr = any($1::numeric[])", [items])).map((i) => [Number(i.itm_nbr), String(i.itm_desc).trim()]));

  const lines = rows.map((l): InvoiceLineView => {
    const item = num(l.itm_nbr);
    const billed = Number(l.billed_qty);
    const price = num(l.cs_cst_amt);
    const received = num(l.received_qty);
    const po = item != null ? onPo.get(item) : undefined;
    const flags: string[] = [];
    if (item == null) flags.push("item not matched to FreshyMart's item list");
    else if (poLines.length && !po) flags.push("item is not on the PO");
    if (po && Number(po.ord_qty) !== billed) flags.push(`billed ${billed}, ordered ${Number(po.ord_qty)}`);
    if (po && price != null && Math.abs(Number(po.cs_cst_amt) - price) > 0.005) flags.push(`price $${price.toFixed(2)} differs from the PO price $${Number(po.cs_cst_amt).toFixed(2)}`);
    if (received != null && received > billed) flags.push(`received ${received} is more than the ${billed} billed`);
    return {
      line: Number(l.ln_nbr),
      item,
      description: (item != null && names.get(item)) || l.raw_desc,
      as_printed: l.raw_desc,
      ordered: po ? Number(po.ord_qty) : null,
      billed,
      received,
      price,
      billed_amount: price != null ? money(billed * price) : null,
      flags,
    };
  });
  return {
    invoice_id: String(inv!.invoice_id),
    invoice_nbr: inv!.invoice_nbr,
    store: Number(inv!.inv_str),
    vendor: { id: num(inv!.vnd_id), name: vendor ? String(vendor.vnd_nm).trim() : null },
    po_nbr: num(inv!.po_nbr),
    invoice_date: inv!.invoice_date,
    total: num(inv!.total_amt),
    dept: await invoiceDept(items),
    recorded_by: sayWho(inv, me),
    recorded_when: sayWhen(inv!.created_at),
    lines,
    ordered_not_billed: poLines.filter((p) => !items.includes(Number(p.itm_nbr))).map((p) => ({ item: Number(p.itm_nbr), description: String(p.itm_desc).trim(), ordered: Number(p.ord_qty) })),
  };
}

/** Find one recorded invoice among the stores the person may act for. With no number given, their store's most recent one. */
export async function findInvoice(user: User, by: { invoice_nbr?: string; invoice_id?: string }): Promise<{ ok: true; id: string } | { ok: false; problem: string }> {
  const stores = await storesInScope(user);
  const nbr = by.invoice_nbr?.trim().replace(/^#/, "");
  const id = by.invoice_id && /^\d+$/.test(by.invoice_id.trim()) ? by.invoice_id.trim() : null;
  const rows = await leppy<{ id: string; str_nbr: number; vnd_id: number | null; invoice_nbr: string }>(
    `select id, str_nbr, vnd_id, invoice_nbr from invoices
     where org_id = $1 and str_nbr = any($2::int[])
       and ($3::bigint is null or id = $3) and ($4::text is null or invoice_nbr = $4)
     order by created_at desc limit 5`,
    [user.org_id, stores, id, id ? null : (nbr ?? null)],
  );
  if (!rows.length)
    return { ok: false, problem: nbr || id ? `No invoice ${nbr ?? id} has been recorded for ${stores.length > 1 ? "this person's stores" : `store ${stores[0]}`}. Ask for a photo of the invoice first and read it with read_invoice.` : "No invoice has been recorded for this store yet. Ask for a photo of the invoice first." };
  if ((nbr || id) && rows.length > 1)
    return { ok: false, problem: `More than one recorded invoice has the number ${nbr}: ${rows.map((r) => `store ${r.str_nbr}, vendor ${r.vnd_id} (invoice_id ${r.id})`).join("; ")}. Ask which one, then pass its invoice_id.` };
  return { ok: true, id: String(rows[0]!.id) };
}
