import { sampleSheetForStore } from "./demo-samples";
import { z } from "zod";
import { legacy, storyToday, type Row } from "./db";
import { describeRole, type User } from "./identity";

// A deli par sheet is one store, one department, one week (Monday to Sunday).
// Each day has a printed PAR and a handwritten MADE. This file turns a reading
// of the photo into a comparison with what is already stored, and applies it.

export const DAYS = ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"] as const;
const cell = z.number().int().nullable();

/** What the vision model returns for a par sheet photo. */
export const sheetSchema = z.object({
  document: z.enum(["par_sheet", "invoice", "other"]).describe("What the photo shows."),
  store_number: z.number().int().nullable().describe("The store number in the Store field, e.g. 12 for '#12 Kitsilano'."),
  store_name: z.string().nullable(),
  department: z.string().nullable().describe("The Dept field as written, e.g. DELI."),
  week_of_as_written: z.string().nullable().describe("The 'Week of (Mon)' field exactly as written."),
  week_of: z.string().nullable().describe("That date as YYYY-MM-DD."),
  prepared_by: z.string().nullable(),
  items: z.array(
    z.object({
      item: z.number().int().nullable().describe("The item number in the first column."),
      product: z.string(),
      par: z.array(cell).describe("Printed PAR for MON..SUN: exactly 7 values, null for a blank cell."),
      made: z.array(cell).describe("Handwritten MADE for MON..SUN: exactly 7 values, null for a blank cell."),
    }),
  ),
  unsure: z
    .array(z.object({ item: z.number().int(), day: z.enum(DAYS), column: z.enum(["par", "made"]) }))
    .describe("Cells whose number you could not read with confidence. Empty when every number is clear."),
});
export type SheetReading = z.infer<typeof sheetSchema>;

export function sheetPrompt(): string {
  return `This is a phone photo of a FreshyMart deli production par sheet. It may be rotated or sideways.
The header has the fields Store, Dept, Week of (Mon) and Prepared by.
Rows are products, each with an item number. Columns are the days MON to SUN, each split into PAR (printed) and MADE (handwritten).
Return every product row that has an item number. "par" and "made" each hold exactly 7 values, MON to SUN.
Use null for a blank cell. Do not guess: a blank cell is null, never 0.
Give week_of as YYYY-MM-DD. Today is ${storyToday().date}; if no year is written, use the year that puts the date closest to today.
If the photo is not a par sheet, set document to "invoice" or "other" and return no items.`;
}

export const addDays = (iso: string, n: number): string => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const vancouverDate = (t: Date | string): string => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Vancouver" }).format(new Date(t));

/** A stored timestamp as the person would say it: today, yesterday, or the date. Never a time of day. */
export function sayWhen(t: Date | string): string {
  const d = vancouverDate(t);
  const today = storyToday().date;
  return d === today ? "today" : d === addDays(today, -1) ? "yesterday" : d;
}

/** Who a stored record came from, from the point of view of the person asking. */
export function sayWho(by: Row | null | undefined, me: User): string {
  if (!by?.id) return "FreshyMart's starting records (nobody sent a sheet)";
  if (String(by.id) === String(me.id)) return "you";
  const role = describeRole(by as User);
  const label = by.name ? `${by.name}, ${role}` : `${role === describeRole(me) ? "another" : "the"} ${role}`;
  // Nobody is shown any part of another person's phone number.
  return label;
}

/** The stores a person may act for. */
export async function storesInScope(user: User): Promise<number[]> {
  if (user.role !== "regional_manager") return user.str_nbr ? [Number(user.str_nbr)] : [];
  const rows = await legacy<{ str_nbr: string }>("select str_nbr from legacy.str_mstr where rgn_cd = $1", [user.rgn_cd]);
  return rows.map((r) => Number(r.str_nbr));
}

type Query = <R extends Row = Row>(text: string, params?: unknown[]) => Promise<R[]>;

export interface SheetCell {
  item: number;
  product: string;
  day: (typeof DAYS)[number];
  date: string;
  par: number | null;
  made: number;
  status: "new" | "same" | "different";
  /** Why this number is doubted. A doubted cell is saved only once the person confirms it. */
  flag?: string;
  /** A day that has not happened cannot be recorded at all. */
  future?: boolean;
  stored?: { par: number; made: number; by: string; when: string | null; from_sheet: boolean };
}

export interface SheetAssessment {
  header: { store: number | null; store_name: string | null; department: string | null; week_of: string | null; week_of_as_written: string | null; prepared_by: string | null };
  /** Reasons the sheet cannot be saved at all. */
  problems: string[];
  cells: SheetCell[];
  blank: number;
  rows: { item: number; product: string; par: (number | null)[]; made: (number | null)[] }[];
}

/**
 * Check a reading and compare it, cell by cell, with the production logs.
 * `q` runs on Leppy's database; a save passes its transaction so the
 * comparison and the write see the same rows.
 */
export async function assessSheet(q: Query, user: User, reading: SheetReading): Promise<SheetAssessment> {
  const r = sampleSheetForStore(user, reading);
  const out: SheetAssessment = {
    header: { store: r.store_number, store_name: r.store_name, department: r.department, week_of: r.week_of, week_of_as_written: r.week_of_as_written, prepared_by: r.prepared_by },
    problems: [],
    cells: [],
    blank: 0,
    rows: [],
  };
  const today = storyToday().date;

  // Store and department: the sheet must belong to the person sending it.
  const store = r.store_number;
  if (store == null) out.problems.push("The store number on the sheet could not be read.");
  else {
    const [known] = await legacy("select str_nm from legacy.str_mstr where str_nbr = $1", [store]);
    if (!known) out.problems.push(`The sheet says store ${store}, which is not a FreshyMart store.`);
    else if (!(await storesInScope(user)).includes(store))
      out.problems.push(`The sheet is for store ${store} (${String(known.str_nm).trim()}), but this person is a ${describeRole(user)}. They can only record sheets for their own store${user.role === "regional_manager" ? "s" : ""}.`);
  }
  const dept = /deli|dli/i.test(r.department ?? "") ? "DLI" : null;
  if (!dept) out.problems.push(`The sheet's department reads "${r.department ?? "blank"}". Only deli par sheets can be recorded.`);
  else if (user.role !== "store_manager" && user.dept_cd !== "DLI") out.problems.push(`This is a deli sheet, but this person is a ${describeRole(user)}. Only the deli manager or the store manager can record it.`);

  // Week: a real Monday, not in the future, not long past.
  const week = r.week_of && /^\d{4}-\d{2}-\d{2}$/.test(r.week_of) && !Number.isNaN(Date.parse(r.week_of)) ? r.week_of : null;
  if (!week) out.problems.push(`The "Week of" date${r.week_of_as_written ? ` ("${r.week_of_as_written}")` : ""} could not be read.`);
  else if (new Date(`${week}T00:00:00Z`).getUTCDay() !== 1) out.problems.push(`The sheet's week starts ${week}, which is not a Monday. The date may have been misread.`);
  else if (week > today) out.problems.push(`The sheet is for the week of ${week}, which has not started yet (today is ${today}).`);
  else if (week < addDays(today, -35)) out.problems.push(`The sheet is for the week of ${week}, more than 5 weeks ago. Sheets that old are not recorded.`);

  // Items: every row must be a deli item the chain knows.
  const rows = r.items.filter((it) => it.item != null || it.par.some((v) => v != null) || it.made.some((v) => v != null));
  const numbers = rows.map((it) => it.item).filter((n): n is number => n != null);
  const known = new Map(
    (await legacy<{ itm_nbr: string; dept_cd: string }>("select itm_nbr, dept_cd from legacy.itm_mstr where itm_nbr = any($1::numeric[])", [numbers])).map((i) => [Number(i.itm_nbr), i.dept_cd.trim()]),
  );
  const seen = new Set<number>();
  for (const it of rows) {
    if (it.item == null) out.problems.push(`The row "${it.product}" has numbers but no item number that could be read.`);
    else if (!known.has(it.item)) out.problems.push(`Item ${it.item} (${it.product}) is not in FreshyMart's item list. The item number may have been misread.`);
    else if (known.get(it.item) !== "DLI") out.problems.push(`Item ${it.item} (${it.product}) is not a deli item.`);
    else if (seen.has(it.item)) out.problems.push(`Item ${it.item} appears on the sheet twice.`);
    else if (it.par.length !== 7 || it.made.length !== 7) out.problems.push(`The row for item ${it.item} (${it.product}) did not read as 7 days. The photo may be cut off.`);
    if (it.item != null) seen.add(it.item);
  }
  if (rows.length === 0) out.problems.push("No product rows could be read from the photo.");
  if (out.problems.length || store == null || !week) return out;

  const stored = new Map(
    (
      await q(
        `select l.prod_date::text as d, l.itm_nbr, l.par_qty, l.made_qty, l.sheet_id, l.updated_at,
                u.id, u.name, u.role, u.dept_cd, u.str_nbr, u.rgn_cd, u.phone
         from production_logs l left join users u on u.id = l.submitted_by
         where l.org_id = $1 and l.str_nbr = $2 and l.prod_date between $3::date and $4::date`,
        [user.org_id, store, week, addDays(week, 6)],
      )
    ).map((s) => [`${s.d}:${s.itm_nbr}`, s]),
  );
  const unsure = new Set(r.unsure.filter((u) => u.column === "made").map((u) => `${u.item}:${u.day}`));

  for (const it of rows) {
    out.rows.push({ item: it.item!, product: it.product, par: it.par, made: it.made });
    for (let d = 0; d < 7; d++) {
      const made = it.made[d];
      const par = it.par[d] ?? null;
      // A blank MADE means not recorded yet, not zero.
      if (made == null) {
        out.blank++;
        continue;
      }
      const date = addDays(week, d);
      const c: SheetCell = { item: it.item!, product: it.product, day: DAYS[d]!, date, par, made, status: "new" };
      if (date > today) {
        c.future = true;
        c.flag = `${DAYS[d]} ${date} has not happened yet`;
      } else if (made < 0) c.flag = "a negative number";
      else if (par != null && par > 0 && made > 3 * par) c.flag = `made ${made} is more than 3 times the par of ${par}`;
      else if ((par == null || par === 0) && made > 60) c.flag = `made ${made} with no par is unusually large`;
      else if (unsure.has(`${it.item}:${DAYS[d]}`)) c.flag = "the handwriting was not clear";
      const s = stored.get(`${date}:${it.item}`);
      // A stored figure nobody sent (the starting records) is a placeholder: the
      // first real sheet replaces it without asking.
      if (s && (s.id != null || s.sheet_id != null)) {
        // An item with no printed par is stored with par 0.
        c.status = Number(s.made_qty) === made && Number(s.par_qty) === (par ?? 0) ? "same" : "different";
        c.stored = { par: Number(s.par_qty), made: Number(s.made_qty), by: sayWho(s, user), when: s.id ? sayWhen(s.updated_at) : null, from_sheet: s.sheet_id != null };
      }
      out.cells.push(c);
    }
  }
  return out;
}

const brief = (c: SheetCell) => ({ item: c.item, product: c.product, day: c.day, date: c.date, par: c.par, made: c.made });

/** The comparison in the compact shape the tools return. */
export function describeComparison(a: SheetAssessment) {
  const clean = a.cells.filter((c) => !c.flag || c.status === "same");
  const same = clean.filter((c) => c.status === "same");
  const different = clean.filter((c) => c.status === "different");
  const fresh = clean.filter((c) => c.status === "new");
  const sources = [...new Set(same.map((c) => `${c.stored!.by}${c.stored!.when ? `, ${c.stored!.when}` : ""}`))];
  return {
    new: fresh.slice(0, 40).map(brief),
    same: { count: same.length, stored_by: sources, days: DAYS.filter((d) => same.some((c) => c.day === d)).map((d) => `${d}: ${same.filter((c) => c.day === d).length} items`) },
    different: different.slice(0, 40).map((c) => ({
      ...brief(c),
      stored_made: c.stored!.made,
      stored_par: c.stored!.par === (c.par ?? 0) ? undefined : c.stored!.par,
      stored_by: c.stored!.by,
      stored_when: c.stored!.when ?? undefined,
    })),
    not_filled_in_yet: a.blank,
    flagged: a.cells.filter((c) => c.flag && c.status !== "same").map((c) => ({ ...brief(c), why: c.flag!, can_be_confirmed: !c.future })),
  };
}

export interface SaveResult {
  added: ReturnType<typeof brief>[];
  changed: (ReturnType<typeof brief> & { was_made: number; was_stored_by: string })[];
  left_alone: { same: number; different_not_overwritten: ReturnType<typeof describeComparison>["different"]; flagged_not_saved: ReturnType<typeof describeComparison>["flagged"] };
  sheet: { id: string; submissions: number } | null;
}

/**
 * Write a sheet's cells: new ones always, different ones only when asked,
 * doubted ones only when confirmed. Runs inside the caller's transaction,
 * which holds the sheet's lock, so two people saving the same sheet take turns.
 */
export async function applySheet(
  q: Query,
  user: User,
  a: SheetAssessment,
  opts: { overwriteDifferent: boolean; acceptFlagged: boolean; imageRef: string | null; firstSaveOfReading: boolean },
): Promise<SaveResult> {
  const cmp = describeComparison(a);
  const usable = a.cells.filter((c) => !c.future && (!c.flag || opts.acceptFlagged));
  const add = usable.filter((c) => c.status === "new");
  const change = opts.overwriteDifferent ? usable.filter((c) => c.status === "different") : [];
  const written = new Set([...add, ...change]);
  const result: SaveResult = {
    added: add.map(brief),
    changed: change.map((c) => ({ ...brief(c), was_made: c.stored!.made, was_stored_by: c.stored!.by })),
    left_alone: {
      same: cmp.same.count,
      different_not_overwritten: opts.overwriteDifferent ? [] : cmp.different,
      flagged_not_saved: a.cells.filter((c) => c.flag && c.status !== "same" && !written.has(c)).map((c) => ({ ...brief(c), why: c.flag!, can_be_confirmed: !c.future })),
    },
    sheet: null,
  };
  if (written.size === 0) return result;

  const store = a.header.store!;
  const week = a.header.week_of!;
  // One row per store, department and week. A photo counts once, however many times its reading is saved.
  const [sheet] = await q<{ id: string; submissions: number }>(
    `insert into par_sheets (org_id, str_nbr, dept_cd, week_of, last_image, submitted_by)
     values ($1, $2, 'DLI', $3, $4, $5)
     on conflict (org_id, str_nbr, dept_cd, week_of) do update
       set submissions = par_sheets.submissions + $6, last_image = excluded.last_image,
           submitted_by = excluded.submitted_by, updated_at = now()
     returning id, submissions`,
    [user.org_id, store, week, opts.imageRef, user.id, opts.firstSaveOfReading ? 1 : 0],
  );
  for (const c of written) {
    await q(
      `insert into production_logs (org_id, str_nbr, dept_cd, prod_date, itm_nbr, par_qty, made_qty, image_ref, sheet_id, submitted_by)
       values ($1, $2, 'DLI', $3, $4, $5, $6, $7, $8, $9)
       on conflict (org_id, str_nbr, prod_date, itm_nbr) do update
         set par_qty = excluded.par_qty, made_qty = excluded.made_qty, image_ref = excluded.image_ref,
             sheet_id = excluded.sheet_id, submitted_by = excluded.submitted_by, updated_at = now()`,
      [user.org_id, store, c.date, c.item, c.par ?? 0, c.made, opts.imageRef, sheet!.id, user.id],
    );
  }
  result.sheet = { id: String(sheet!.id), submissions: sheet!.submissions };
  return result;
}
