import ExcelJS from "exceljs";
import { claimFormTemplate } from "./claim-form-template";
import { allStores, allVendors, itemName, loadClaims, regionNames, titleCase, type Claim } from "./claims";
import { legacy } from "./db";

// Fills the company's own claim request form (sheet "Claim") for one claim.
// The cell positions are the form's; the template keeps its formulas, and each
// gets its computed value too so viewers that do not recalculate show the totals.

const FIRST_LINE_ROW = 11;
const LAST_LINE_ROW = 20;

/** A calendar date as the spreadsheet stores it: midnight UTC. */
function day(iso: string): Date {
  return new Date(`${iso}T00:00:00Z`);
}

/** The claim number as written on the form: store, month and day, then the claim's id. */
export function claimNumber(c: Pick<Claim, "id" | "str_nbr" | "claim_date">): string {
  return `${c.str_nbr}-${c.claim_date.slice(5, 7)}${c.claim_date.slice(8, 10)}-${String(c.id).padStart(2, "0")}`;
}

/** Who to write in a name box: the name when known, otherwise the job. */
function signature(p: { name?: string | null; role?: string | null; dept_cd?: string | null; str_nbr?: number | null; rgn_cd?: string | null } | null, fallback: string): string {
  if (!p?.role) return fallback;
  const job = p.role === "regional_manager" ? `${p.dept_cd === "PRD" ? "Produce " : p.dept_cd === "DLI" ? "Deli " : ""}Regional Manager, ${p.rgn_cd}` : p.role === "store_manager" ? `Store ${p.str_nbr} Manager` : `Store ${p.str_nbr} ${p.dept_cd === "PRD" ? "Produce" : "Deli"} Manager`;
  return p.name ? `${p.name} (${job})` : job;
}

/** The filled form for one claim, or null when there is no such claim. */
export async function claimForm(claimId: string): Promise<{ filename: string; bytes: Buffer; approved: boolean } | null> {
  const [c] = await loadClaims("c.id = $1", [claimId]);
  if (!c) return null;
  const [stores, vendors, regions] = await Promise.all([allStores(), allVendors(), regionNames()]);
  // The delivery date is the purchase order's, when the claim names one the system knows.
  const [po] = c.po_nbr ? await legacy<{ exp_dlvr_dt: string }>("select exp_dlvr_dt from legacy.po_hdr where po_nbr = $1", [c.po_nbr]) : [];

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(claimFormTemplate.base64, "base64") as any);
  const ws = wb.getWorksheet("Claim");
  if (!ws) throw new Error("The claim form template has no sheet named Claim.");

  ws.getCell("A5").value = claimNumber(c);
  ws.getCell("C5").value = `${c.str_nbr} ${stores.get(c.str_nbr)?.name ?? ""}`.trim();
  ws.getCell("D5").value = c.dept_cd === "PRD" ? "Produce" : c.dept_cd === "DLI" ? "Deli" : c.dept_cd;
  ws.getCell("F5").value = day(c.claim_date);
  ws.getCell("H5").value = signature(c.submitter, `Store ${c.str_nbr}`);
  ws.getCell("A8").value = `${vendors.get(c.vnd_id) ?? "Vendor"} (${c.vnd_id})`;
  ws.getCell("D8").value = c.invoice_nbr ?? "";
  if (c.po_nbr) ws.getCell("F8").value = c.po_nbr;
  if (po) {
    const d = String(po.exp_dlvr_dt);
    ws.getCell("H8").value = day(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`);
  }

  let total = 0;
  c.lines.slice(0, LAST_LINE_ROW - FIRST_LINE_ROW + 1).forEach((l, i) => {
    const row = FIRST_LINE_ROW + i;
    const amount = Math.round(l.qty * l.price * 100) / 100;
    total += amount;
    ws.getCell(`B${row}`).value = l.itm_nbr;
    ws.getCell(`C${row}`).value = titleCase(itemName(l.itm_desc));
    ws.getCell(`D${row}`).value = l.reason_cd;
    ws.getCell(`E${row}`).value = l.qty;
    ws.getCell(`F${row}`).value = l.price;
    const formula = (ws.getCell(`G${row}`).value as { formula?: string } | null)?.formula ?? `IF(E${row}="","",E${row}*F${row})`;
    ws.getCell(`G${row}`).value = { formula, result: amount };
    ws.getCell(`H${row}`).value = l.note ?? "";
  });
  const totalFormula = (ws.getCell("G21").value as { formula?: string } | null)?.formula ?? `SUM(G${FIRST_LINE_ROW}:G${LAST_LINE_ROW})`;
  ws.getCell("G21").value = { formula: totalFormula, result: Math.round(total * 100) / 100 };

  if (c.status === "sent" || c.status === "credited") {
    ws.getCell("A24").value = signature(c.decider, `Regional Manager, ${regions.get(c.rgn_cd) ?? c.rgn_cd}`);
    if (c.decided_date) ws.getCell("D24").value = day(c.decided_date);
  }

  const bytes = Buffer.from(await wb.xlsx.writeBuffer());
  return { filename: `claim-${claimNumber(c)}.xlsx`, bytes, approved: c.status === "sent" || c.status === "credited" };
}
