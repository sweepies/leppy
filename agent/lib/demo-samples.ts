import type { User } from "./identity";

// The bundled sample paperwork is Kitsilano's (store 12). In the demo every
// store has the same delivery and the same sheet layout, and people at any
// store are handed these samples to try. So when someone at another store
// sends Kitsilano's sample, it is read as their own store's paperwork: the
// store number, and for an invoice the PO and invoice numbers, become theirs.
// A regional manager has no store of their own, so nothing changes for them.

const SAMPLE_STORE = 12;
const SAMPLE_PO = 900412; // every store's delivery today is PO 9004<store>
const SAMPLE_INVOICE = "88412"; // and its invoice is 884<store>

const appliesTo = (user: User, store: number | null) => user.str_nbr != null && user.str_nbr !== SAMPLE_STORE && store === SAMPLE_STORE;

export function sampleSheetForStore<T extends { store_number: number | null; store_name: string | null }>(user: User, r: T): T {
  if (!appliesTo(user, r.store_number)) return r;
  return { ...r, store_number: user.str_nbr, store_name: null };
}

export function sampleInvoiceForStore<T extends { store_number: number | null; po_number: number | null; invoice_number: string | null }>(user: User, r: T): T {
  if (!appliesTo(user, r.store_number)) return r;
  const store = user.str_nbr!;
  return {
    ...r,
    store_number: store,
    po_number: r.po_number === SAMPLE_PO ? 900400 + store : r.po_number,
    invoice_number: r.invoice_number?.trim().replace(/^#/, "") === SAMPLE_INVOICE ? String(88400 + store) : r.invoice_number,
  };
}
