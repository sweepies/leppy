import { legacy, leppy, storyToday, type Row } from "./db";
import { NotAllowed, type User } from "./identity";

// Reading the customer's legacy database on a person's behalf: who may see
// which stores, the data dictionary the model writes SQL from, the guarded
// runner behind query_legacy and run_saved_query, and the deli figures that
// need Leppy's own production logs next to the legacy sales and shrink.

// ---------------------------------------------------------------------------
// Dates. Legacy dates are numeric YYYYMMDD and the demo's today is storyToday().
// ---------------------------------------------------------------------------

export interface StoryDay {
  date: string; // 2026-12-05
  yyyymmdd: number; // 20261205
}

/** The story's today moved by a number of days (negative for the past). */
export function storyDay(offset = 0): StoryDay {
  const d = new Date(`${storyToday().date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  const date = d.toISOString().slice(0, 10);
  return { date, yyyymmdd: Number(date.replaceAll("-", "")) };
}

/** 1130 becomes "11:30". */
export function hhmm(tm: unknown): string | null {
  if (tm === null || tm === undefined) return null;
  const s = String(Number(tm)).padStart(4, "0");
  return `${s.slice(0, 2)}:${s.slice(2)}`;
}

const round = (n: number, places = 0) => Math.round(n * 10 ** places) / 10 ** places;

/** Percent change of a against b, one decimal, or null when b is missing. */
export function pctVs(a: number, b: number | null): number | null {
  return b ? round((100 * (a - b)) / b, 1) : null;
}

// ---------------------------------------------------------------------------
// Scope: the stores a person may see.
// ---------------------------------------------------------------------------

export interface Scope {
  level: "store" | "region";
  rgn_cd: string;
  stores: { number: number; name: string }[];
  numbers: number[];
  /** A sentence the model can pass on. */
  sentence: string;
}

const CACHE_MS = 5 * 60_000;
let storeCache: { at: number; rows: { str_nbr: number; str_nm: string; rgn_cd: string }[] } | undefined;

async function allStores() {
  if (storeCache && Date.now() - storeCache.at < CACHE_MS) return storeCache.rows;
  const rows = await legacy("select str_nbr, str_nm, rgn_cd from legacy.str_mstr order by str_nbr");
  storeCache = { at: Date.now(), rows: rows.map((r) => ({ str_nbr: Number(r.str_nbr), str_nm: String(r.str_nm), rgn_cd: String(r.rgn_cd).trim() })) };
  return storeCache.rows;
}

/**
 * A department or store manager sees their own store. A regional manager sees
 * their region's stores. The scope is stores only: which department's figures
 * a person is given is decided by each purpose-built tool (the briefing, par
 * advice, the waste audit, watches), not by the SQL guard below.
 */
export async function scopeOf(user: User): Promise<Scope> {
  const all = await allStores();
  const regional = user.role === "regional_manager";
  const mine = all.filter((s) => (regional ? s.rgn_cd === user.rgn_cd : s.str_nbr === Number(user.str_nbr)));
  if (!mine.length) throw new NotAllowed("This person has no store in the FreshyMart data, so there is nothing they can be shown.");
  const stores = mine.map((s) => ({ number: s.str_nbr, name: s.str_nm }));
  const list = stores.map((s) => `${s.number} (${s.name})`).join(", ");
  return {
    level: regional ? "region" : "store",
    rgn_cd: user.rgn_cd,
    stores,
    numbers: stores.map((s) => s.number),
    sentence: regional ? `This person may only see the stores in region ${user.rgn_cd}: ${list}.` : `This person may only see their own store: ${list}.`,
  };
}

/** The store a tool acts on: the person's own, or for a regional manager one they name inside their region. */
export function storeInScope(scope: Scope, asked: number | undefined | null): number | null {
  if (asked === undefined || asked === null) return scope.level === "store" ? scope.numbers[0]! : null;
  if (!scope.numbers.includes(Number(asked))) throw new NotAllowed(`Store ${asked} is outside what this person can see. ${scope.sentence}`);
  return Number(asked);
}

/** Turn anything unexpected into a plain sentence, so a tool never throws a raw database error at the model. */
export async function plainProblems<T>(fn: () => Promise<T>): Promise<T | { ok: false; problem: string }> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof NotAllowed) throw e;
    console.error("legacy-data tool failed:", e);
    return { ok: false, problem: "The store data could not be read just now. Try once more; if it fails again, say the figures are unavailable." };
  }
}

// ---------------------------------------------------------------------------
// The data dictionary, built from the live catalog plus a short gloss.
// ---------------------------------------------------------------------------

const TABLE_GLOSS: Record<string, string> = {
  cd_lkup: "decodes every *_cd column: join on cd_typ and cd_val",
  str_mstr: "stores",
  dept_mstr: "departments (PRD produce, DLI deli)",
  vnd_mstr: "vendors (suppliers)",
  itm_mstr: "items sold, with case cost and retail price",
  sls_dly_hdr: "sales per store, day and department, with last year and budget",
  sls_dly_dtl: "units and dollars sold per store, day and item",
  shrk_dly: "shrink: product thrown out per store, day, item and reason",
  po_hdr: "purchase orders (deliveries): one row per order",
  po_dtl: "purchase order lines: items and cases ordered",
  ctrg_ord: "catering orders with pickup date and time",
};

// What each column means. A "table.column" entry wins over the plain column name.
const COLUMN_GLOSS: Record<string, string> = {
  cd_typ: "which code set, see codes",
  cd_val: "the code",
  cd_desc: "what the code means",
  str_nbr: "store number",
  str_nm: "store name",
  rgn_cd: "region code (cd_typ RGN)",
  city_nm: "city",
  st_cd: "province",
  opn_dt: "date the store opened",
  actv_flg: "Y if active",
  dept_cd: "department: PRD or DLI",
  dept_desc: "department name",
  vnd_id: "vendor id",
  vnd_nm: "vendor name",
  vnd_typ_cd: "vendor type (cd_typ VND_TYP)",
  pmt_terms_cd: "payment terms (cd_typ PMT_TERMS)",
  itm_nbr: "item number",
  itm_desc: "item description, abbreviated, upper case",
  uom_cd: "selling unit (cd_typ UOM)",
  cs_pk_qty: "selling units per case",
  cs_cst_amt: "cost per case in dollars; unit cost is cs_cst_amt / cs_pk_qty",
  rtl_prc_amt: "retail price per selling unit",
  "itm_mstr.stat_cd": "item status (cd_typ ITM_STAT)",
  "po_hdr.stat_cd": "order status (cd_typ PO_STAT)",
  "ctrg_ord.stat_cd": "order status (cd_typ CTRG_STAT)",
  bus_dt: "business date",
  sls_amt: "sales dollars",
  txn_cnt: "number of transactions",
  ly_sls_amt: "sales dollars the same day last year",
  bdgt_amt: "budgeted sales dollars for the day",
  unt_qty: "units sold",
  rsn_cd: "why it was thrown out (cd_typ RSN)",
  shrk_qty: "units thrown out",
  shrk_amt: "cost of what was thrown out, dollars",
  po_nbr: "purchase order number",
  ord_dt: "date ordered",
  exp_dlvr_dt: "date the delivery is due",
  exp_dlvr_tm: "time the delivery is due",
  ln_nbr: "line number",
  ord_qty: "cases ordered",
  "po_dtl.cs_cst_amt": "cost per case on this order; line cost is ord_qty * cs_cst_amt",
  ord_nbr: "catering order number",
  cust_nm: "customer name",
  pkup_dt: "pickup date",
  pkup_tm: "pickup time",
  ord_desc: "what was ordered",
  ord_amt: "order total in dollars",
};

const CONVENTIONS = [
  "*_dt is a number YYYYMMDD (20261205), never a date type: compare with numbers; for date maths use to_date(bus_dt::text,'YYYYMMDD')",
  "*_tm is a number HHMM (1130 is 11:30)",
  "*_flg is 'Y' or 'N'",
  "*_cd is a code: decode with join cd_lkup on cd_typ = '<type>' and cd_val = the code. stat_cd uses a different cd_typ per table",
  "*_amt is dollars, *_qty is units or cases, *_nbr and *_id are keys, *_nm and *_desc are text in upper case",
  "abbreviations: str store, itm item, vnd vendor, sls sales, dly daily, hdr header, dtl detail (lines), shrk shrink (thrown out), ctrg catering, cs case, cst cost, rtl retail, prc price, bdgt budget, ly last year, exp expected, dlvr delivery, pkup pickup, rsn reason, rgn region",
];

interface Catalog {
  at: number;
  tables: { name: string; columns: { name: string; type: string }[]; key: string[] }[];
  codes: Record<string, string>;
  decode: Record<string, Record<string, string>>;
}
let catalogCache: Catalog | undefined;

const IDENT = /^[a-z_][a-z0-9_]*$/;

/** Tables, columns, keys and code values of the legacy schema, read from the database itself. */
export async function legacyCatalog(): Promise<Catalog> {
  if (catalogCache && Date.now() - catalogCache.at < CACHE_MS) return catalogCache;
  const [cols, keys, codes] = await Promise.all([
    legacy(
      `select table_name, column_name, data_type, character_maximum_length as len, numeric_precision as p, numeric_scale as s
       from information_schema.columns where table_schema = 'legacy' order by table_name, ordinal_position`,
    ),
    legacy(
      `select t.relname as table_name, a.attname as column_name
       from pg_index i
       join pg_class t on t.oid = i.indrelid
       join pg_namespace n on n.oid = t.relnamespace
       join pg_attribute a on a.attrelid = t.oid and a.attnum = any(i.indkey)
       where n.nspname = 'legacy' and i.indisprimary
       order by t.relname, array_position(i.indkey::int2[], a.attnum)`,
    ),
    legacy("select cd_typ, cd_val, cd_desc from legacy.cd_lkup order by cd_typ, cd_val"),
  ]);
  const tables = new Map<string, Catalog["tables"][number]>();
  for (const c of cols) {
    if (!IDENT.test(c.table_name) || !IDENT.test(c.column_name)) continue;
    const type =
      c.data_type === "numeric" ? (Number(c.s) > 0 ? `num(${c.p},${c.s})` : `num(${c.p})`) : c.data_type === "character varying" ? `text(${c.len})` : c.data_type === "character" ? `char(${c.len})` : String(c.data_type);
    if (!tables.has(c.table_name)) tables.set(c.table_name, { name: c.table_name, columns: [], key: [] });
    tables.get(c.table_name)!.columns.push({ name: c.column_name, type });
  }
  for (const k of keys) tables.get(k.table_name)?.key.push(k.column_name);
  const decode: Catalog["decode"] = {};
  for (const c of codes) (decode[String(c.cd_typ).trim()] ??= {})[String(c.cd_val).trim()] = String(c.cd_desc);
  const codeLines: Record<string, string> = {};
  for (const [typ, vals] of Object.entries(decode)) codeLines[typ] = Object.entries(vals).map(([v, d]) => `${v}=${d}`).join(", ");
  return (catalogCache = { at: Date.now(), tables: [...tables.values()], codes: codeLines, decode });
}

/** The dictionary handed to the model: one line per table, each column with its type and meaning. */
export async function dataDictionary() {
  const cat = await legacyCatalog();
  const tables: Record<string, string> = {};
  for (const t of cat.tables) {
    const cols = t.columns.map((c) => {
      const gloss = COLUMN_GLOSS[`${t.name}.${c.name}`] ?? COLUMN_GLOSS[c.name];
      return `${c.name} ${c.type}${gloss ? ` ${gloss}` : ""}`;
    });
    tables[t.name] = `${TABLE_GLOSS[t.name] ?? "no description"}. Key: ${t.key.join(", ") || "none"}. Columns: ${cols.join("; ")}`;
  }
  return { conventions: CONVENTIONS, tables, codes: cat.codes };
}

// ---------------------------------------------------------------------------
// The guarded runner for SQL the model wrote.
// ---------------------------------------------------------------------------

export const MAX_ROWS = 200;
const TIMEOUT_MS = 5000;
// The planner's cost estimate above which a query is refused without running.
// The honest queries against a region's four stores cost a few hundred.
const MAX_PLAN_COST = 200_000;

const FORBIDDEN =
  /\b(insert|update|delete|merge|truncate|drop|alter|create|grant|revoke|copy|into|recursive|set_config|current_setting|information_schema|dblink|pg_[a-z0-9_]*|lo_[a-z0-9_]*|query_to_xml[a-z_]*|table_to_xml[a-z_]*|schema_to_xml[a-z_]*|database_to_xml[a-z_]*)\b/i;

export type Checked = { ok: true; sql: string; placeholders: number } | { ok: false; problem: string };

/**
 * Check that text is one read-only SELECT before it goes anywhere near the
 * database. Returns the text with the `legacy.` schema prefix removed, because
 * the runner supplies every table already limited to the person's stores.
 */
export function checkSelect(text: string, allowPlaceholders: boolean): Checked {
  let sql = text.trim().replace(/;\s*$/, "").trim();
  if (!sql) return { ok: false, problem: "The SQL is empty." };
  if (sql.length > 4000) return { ok: false, problem: "The SQL is too long. Keep it under 4000 characters." };
  if (sql.includes(";")) return { ok: false, problem: "Only one statement is allowed, with no semicolons." };
  if (sql.includes("--") || sql.includes("/*")) return { ok: false, problem: "SQL comments are not allowed. Remove them." };
  if (!/^(select|with)\b/i.test(sql)) return { ok: false, problem: "Only a SELECT (or WITH ... SELECT) is allowed." };
  if (/U&["']/i.test(sql)) return { ok: false, problem: "Unicode-escaped identifiers and strings are not allowed." };
  sql = sql.replace(/"?\blegacy\b"?\s*\.\s*/gi, "");
  const bad = FORBIDDEN.exec(sql);
  if (bad) return { ok: false, problem: `"${bad[0]}" is not allowed here. Only a plain read of the legacy tables is.` };
  if (/\b(public|legacy)\s*\./i.test(sql) || /"(public|legacy)"/i.test(sql)) return { ok: false, problem: "Use the legacy table names on their own, without a schema." };
  const used = new Set([...sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])));
  if (used.size && !allowPlaceholders) return { ok: false, problem: "Write the values into the SQL. $1-style parameters are only for saved queries." };
  const max = Math.max(0, ...used);
  for (let i = 1; i <= max; i++) if (!used.has(i)) return { ok: false, problem: `The SQL uses $${max} but never $${i}. Number the parameters $1, $2, ... with no gaps.` };
  return { ok: true, sql, placeholders: max };
}

/**
 * The WITH clause that stands in front of the model's SQL. Each legacy table is
 * redefined under its own name, limited to the stores in scope, so an
 * unqualified table name in the model's SQL can only ever reach those rows.
 */
async function scopedTables(scope: Scope): Promise<string> {
  const cat = await legacyCatalog();
  const stores = scope.numbers.map((n) => Math.trunc(n)).join(", ");
  const has = (t: Catalog["tables"][number], col: string) => t.columns.some((c) => c.name === col);
  const poHdr = cat.tables.some((t) => t.name === "po_hdr");
  return cat.tables
    .map((t) => {
      if (has(t, "str_nbr")) return `${t.name} as (select * from legacy.${t.name} where str_nbr in (${stores}))`;
      // Order lines carry no store number: they belong to the store on their order.
      if (has(t, "po_nbr") && poHdr) return `${t.name} as (select * from legacy.${t.name} where po_nbr in (select po_nbr from legacy.po_hdr where str_nbr in (${stores})))`;
      return `${t.name} as (select * from legacy.${t.name})`;
    })
    .join(",\n");
}

function wrap(prefix: string, sql: string): { text: string; offset: number } {
  const head = `with ${prefix}\nselect * from (\n`;
  return { text: `${head}${sql}\n) _q limit ${MAX_ROWS + 1}`, offset: head.length };
}

/** The Postgres message, with the part of the model's SQL it points at. */
function sqlProblem(e: any, sql: string, offset: number): string {
  if (e?.code === "57014") return "The query took longer than 5 seconds and was stopped. Narrow it: fewer days, one item, or add the join conditions.";
  let msg = String(e?.message ?? e);
  const pos = Number(e?.position) - offset;
  if (pos > 0 && pos <= sql.length) msg += ` (near: ${sql.slice(Math.max(0, pos - 1), pos + 40).replace(/\s+/g, " ")})`;
  if (e?.hint) msg += ` Hint: ${e.hint}`;
  return msg;
}

const EXPLAIN = "explain (format json) ";

const isPgError = (e: any) => typeof e?.code === "string" && /^[0-9A-Z]{5}$/.test(e.code);

/** Plan the SQL without running it. Catches SQL errors and queries too large to run. */
export async function planScoped(scope: Scope, sql: string, placeholders: number): Promise<{ ok: true } | { ok: false; problem: string; sql_error?: true }> {
  const { text, offset } = wrap(await scopedTables(scope), sql);
  try {
    const rows = await legacy(`${EXPLAIN}${text}`, Array(placeholders).fill(null));
    const plan = rows[0]?.["QUERY PLAN"];
    const cost = Number((Array.isArray(plan) ? plan[0] : plan)?.Plan?.["Total Cost"]);
    if (cost > MAX_PLAN_COST) return { ok: false, problem: "That query would read far too many row combinations (a join is probably missing its ON condition). Fix the joins or narrow the dates." };
    return { ok: true };
  } catch (e) {
    if (!isPgError(e)) throw e;
    return { ok: false, sql_error: true, problem: sqlProblem(e, sql, offset + EXPLAIN.length) };
  }
}

export type QueryResult =
  | { ok: true; columns: string[]; rows: unknown[][]; row_count: number; truncated: boolean }
  | { ok: false; problem: string; sql_error?: true };

function plainValue(v: unknown): unknown {
  // A date arrives as local midnight, so it is written out from its local parts.
  if (v instanceof Date) return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, "0")}-${String(v.getDate()).padStart(2, "0")}`;
  if (typeof v === "bigint") return Number(v);
  if (typeof v === "string") {
    // Postgres numerics arrive as text. Codes with leading zeros stay text.
    if (/^-?(0|[1-9]\d{0,14})(\.\d+)?$/.test(v)) return Number(v);
    return v.trimEnd();
  }
  return v;
}

/**
 * Run SQL that has passed checkSelect, on behalf of a person. Tables are
 * limited to their stores, at most MAX_ROWS rows come back, and a result that
 * still names a store or region outside their scope is refused.
 */
export async function runScoped(scope: Scope, sql: string, params: unknown[] = [], opts: { plan?: boolean } = {}): Promise<QueryResult> {
  if (opts.plan !== false) {
    const planned = await planScoped(scope, sql, params.length);
    if (!planned.ok) return planned;
  }
  const { text, offset } = wrap(await scopedTables(scope), sql);
  let rows: Row[];
  let timer: NodeJS.Timeout | undefined;
  try {
    // The read-only role carries a five-second statement timeout of its own
    // (set in scripts/db.mjs). The race below is a backstop.
    const running = legacy(text, params);
    running.catch(() => {});
    rows = await Promise.race([
      running,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error("timeout"), { code: "57014" })), TIMEOUT_MS + 1000);
      }),
    ]);
  } catch (e) {
    if (!isPgError(e)) throw e;
    return { ok: false, sql_error: true, problem: sqlProblem(e, sql, offset) };
  } finally {
    clearTimeout(timer);
  }

  const truncated = rows.length > MAX_ROWS;
  if (truncated) rows = rows.slice(0, MAX_ROWS);
  for (const r of rows) {
    const store = r.str_nbr;
    if (store !== undefined && store !== null && !scope.numbers.includes(Number(store))) return { ok: false, problem: `The result included store ${store}, which is outside what this person can see. ${scope.sentence}` };
    const region = r.rgn_cd;
    if (typeof region === "string" && region.trim() !== scope.rgn_cd) return { ok: false, problem: `The result included region ${region.trim()}, which is outside what this person can see. ${scope.sentence}` };
  }
  const columns = rows[0] ? Object.keys(rows[0]) : [];
  return { ok: true, columns, rows: rows.map((r) => columns.map((c) => plainValue(r[c]))), row_count: rows.length, truncated };
}

// ---------------------------------------------------------------------------
// Saved queries.
// ---------------------------------------------------------------------------

export interface SavedQuery {
  name: string;
  description: string;
  sql: string;
  params: string[];
  created_by: string | null;
  saved_by: string | null;
  created_at: string;
  run_count: number;
}

const SAVED_COLUMNS = `q.name, q.description, q.sql, q.params, q.created_by, q.created_at, q.run_count,
  case when u.id is null then 'Leppy''s starter set'
       else coalesce(u.name || ', ', '') || case u.role when 'regional_manager' then case u.dept_cd when 'PRD' then 'produce ' when 'DLI' then 'deli ' else '' end || 'regional manager ' || u.rgn_cd
            when 'store_manager' then 'store manager at store ' || u.str_nbr
            else case u.dept_cd when 'PRD' then 'produce' else 'deli' end || ' manager at store ' || u.str_nbr end
  end as saved_by`;

export async function savedQuery(orgId: string, name: string): Promise<SavedQuery | undefined> {
  const rows = await leppy<SavedQuery>(`select ${SAVED_COLUMNS} from saved_queries q left join users u on u.id = q.created_by where q.org_id = $1 and q.name = $2`, [orgId, name]);
  return rows[0];
}

export async function listSavedQueries(orgId: string): Promise<{ name: string; description: string; params: string[] }[]> {
  return leppy("select name, description, params from saved_queries where org_id = $1 order by run_count desc, name limit 40", [orgId]);
}

/**
 * Turn the values the model supplied into the ordered parameter list. Store
 * and region parameters never leave the person's scope, and `today` is the
 * story's date unless a date is given.
 */
export function resolveParams(scope: Scope, names: string[], given: Record<string, string | number | null>): { ok: true; values: unknown[]; used: Record<string, unknown> } | { ok: false; problem: string } {
  const unknown = Object.keys(given).filter((k) => !names.includes(k));
  if (unknown.length) return { ok: false, problem: `This query has no parameter called ${unknown.join(", ")}. Its parameters are: ${names.join(", ") || "none"}.` };
  const used: Record<string, unknown> = {};
  for (const name of names) {
    const v = given[name] ?? null;
    if (name === "str_nbr") {
      const store = storeInScope(scope, v === null ? null : Number(v));
      if (store === null) return { ok: false, problem: `Say which store. ${scope.sentence}` };
      used[name] = store;
    } else if (name === "rgn_cd") {
      if (v !== null && String(v).trim().toUpperCase() !== scope.rgn_cd) throw new NotAllowed(`Region ${v} is outside what this person can see. ${scope.sentence}`);
      used[name] = scope.rgn_cd;
    } else if (name === "today") {
      if (v !== null && !/^\d{8}$/.test(String(v))) return { ok: false, problem: "today must be a date as YYYYMMDD, for example 20261205, or left out." };
      used[name] = v === null ? storyToday().yyyymmdd : Number(v);
    } else {
      used[name] = v;
    }
  }
  return { ok: true, values: names.map((n) => used[n]), used };
}

// ---------------------------------------------------------------------------
// Deli production against sales and shrink. "Made" lives in Leppy's own
// production_logs; sold and thrown out live in the legacy tables.
// ---------------------------------------------------------------------------

export interface DeliDay {
  str_nbr: number;
  date: string;
  itm_nbr: number;
  par: number;
  made: number;
  sold: number;
  thrown: number;
  thrown_amt: number;
}

export interface DeliItem {
  itm_nbr: number;
  name: string;
  unit_cost: number;
  retail: number;
}

/** One record per store, day and item that has a production log in the window (both ends included). */
export async function deliDays(orgId: string, stores: number[], from: StoryDay, to: StoryDay, items?: number[]): Promise<{ days: DeliDay[]; items: Map<number, DeliItem> }> {
  const logs = await leppy(
    `select str_nbr, prod_date::text as date, itm_nbr, par_qty, made_qty from production_logs
     where org_id = $1 and dept_cd = 'DLI' and str_nbr = any($2::int[]) and prod_date between $3::date and $4::date
       and ($5::int[] is null or itm_nbr = any($5::int[]))
     order by prod_date`,
    [orgId, stores, from.date, to.date, items ?? null],
  );
  if (!logs.length) return { days: [], items: new Map() };
  const itemNumbers = [...new Set(logs.map((l) => Number(l.itm_nbr)))];
  const args = [stores, from.yyyymmdd, to.yyyymmdd, itemNumbers];
  const [sold, thrown, master] = await Promise.all([
    legacy("select str_nbr, bus_dt, itm_nbr, unt_qty from legacy.sls_dly_dtl where str_nbr = any($1::numeric[]) and bus_dt between $2 and $3 and itm_nbr = any($4::numeric[])", args),
    legacy(
      "select str_nbr, bus_dt, itm_nbr, sum(shrk_qty) as qty, sum(shrk_amt) as amt from legacy.shrk_dly where str_nbr = any($1::numeric[]) and bus_dt between $2 and $3 and itm_nbr = any($4::numeric[]) group by 1, 2, 3",
      args,
    ),
    legacy("select itm_nbr, itm_desc, cs_cst_amt / nullif(cs_pk_qty, 0) as unit_cost, rtl_prc_amt from legacy.itm_mstr where itm_nbr = any($1::numeric[])", [itemNumbers]),
  ]);
  const key = (s: unknown, d: unknown, i: unknown) => `${Number(s)}:${String(d).replaceAll("-", "")}:${Number(i)}`;
  const soldBy = new Map(sold.map((r) => [key(r.str_nbr, r.bus_dt, r.itm_nbr), Number(r.unt_qty)]));
  const thrownBy = new Map(thrown.map((r) => [key(r.str_nbr, r.bus_dt, r.itm_nbr), { qty: Number(r.qty), amt: Number(r.amt) }]));
  const days = logs.map((l) => {
    const k = key(l.str_nbr, l.date, l.itm_nbr);
    return { str_nbr: Number(l.str_nbr), date: String(l.date), itm_nbr: Number(l.itm_nbr), par: Number(l.par_qty), made: Number(l.made_qty), sold: soldBy.get(k) ?? 0, thrown: thrownBy.get(k)?.qty ?? 0, thrown_amt: thrownBy.get(k)?.amt ?? 0 };
  });
  const itemMap = new Map(master.map((m) => [Number(m.itm_nbr), { itm_nbr: Number(m.itm_nbr), name: prettyItem(String(m.itm_desc)), unit_cost: Number(m.unit_cost), retail: Number(m.rtl_prc_amt) }]));
  return { days, items: itemMap };
}

const ITEM_WORDS: Record<string, string> = { SNDWCH: "sandwich", HRTS: "hearts", CALIF: "california", SPCY: "spicy", PLTR: "platter", LG: "large", VEG: "veggie" };

/** 'TURKEY CLUB SNDWCH' reads as 'turkey club sandwich'. */
export function prettyItem(desc: string): string {
  return desc
    .trim()
    .split(/\s+/)
    .map((w) => ITEM_WORDS[w] ?? w.toLowerCase())
    .join(" ");
}

export const PAR_RULE =
  "Suggested par is the 80th percentile of daily demand over the window: enough for 4 days in 5. On a day the item sold out, demand was at least what was made, so if it sold out on more than 1 day in 5 the real demand cannot be seen; then the suggestion is what was made plus 15%, to be checked again after a week.";

// ---------------------------------------------------------------------------
// The par in force. A store's deli manager changes a par in Leppy
// (store_pars, latest row wins); until they do, the par is the one printed on
// the store's production sheets. Everything that states a par reads it here.
// ---------------------------------------------------------------------------

export interface ParInForce {
  par: number;
  set_by: string | null;
  /** The setter's job at the time, in words: "deli manager at store 14". */
  set_as: string;
  stepped_in: boolean;
  age_s: number;
  /** The Vancouver date of the change. A change takes effect the next morning. */
  set_on: string;
}

/** The latest par each store has set for each item, keyed "store:item". Items a store never changed have no entry. */
export async function currentPars(orgId: string, stores: number[]): Promise<Map<string, ParInForce>> {
  const rows = await leppy(
    `select distinct on (str_nbr, itm_nbr) str_nbr, itm_nbr, par_qty, set_by, set_as, stepped_in, extract(epoch from now() - set_at)::int as age_s,
            (set_at at time zone 'America/Vancouver')::date::text as set_on
     from store_pars where org_id = $1 and str_nbr = any($2::int[]) order by str_nbr, itm_nbr, set_at desc`,
    [orgId, stores],
  );
  return new Map(rows.map((r) => [`${r.str_nbr}:${r.itm_nbr}`, { par: Number(r.par_qty), set_by: r.set_by === null ? null : String(r.set_by), set_as: String(r.set_as), stepped_in: r.stepped_in, age_s: Number(r.age_s), set_on: String(r.set_on) }]));
}

/** "today", "yesterday" or "on Dec 3", against the story's today. */
function dayWords(date: string): string {
  if (date >= storyDay().date) return "today";
  if (date === storyDay(-1).date) return "yesterday";
  return `on ${new Date(`${date}T12:00:00Z`).toLocaleDateString("en-CA", { month: "short", day: "numeric", timeZone: "UTC" })}`;
}

export interface ParChange {
  from: number;
  to: number;
  /** One sentence for the reader: who changed it, when, and which of the figures it has reached yet. */
  sentence: string;
}

/**
 * A par the store changed away from the one its figures were made under.
 * `logged` is the par on the latest production sheet in `days`. Null when the
 * store never changed it, or the sheets already carry the new par.
 */
export function parChange(set: ParInForce | undefined, logged: number, days: DeliDay[], viewerId?: string): ParChange | null {
  if (!set || set.par === logged) return null;
  const who = viewerId && set.set_by === viewerId ? "You" : set.set_by === null ? "The store" : `The ${set.set_as.split(" at ")[0]}`;
  const since = new Set(days.filter((d) => d.date > set.set_on).map((d) => d.date)).size;
  const figures = since === 0 ? "the made, sold and thrown-out figures are all from before the change" : `only the last ${since} ${since === 1 ? "day" : "days"} of figures are since the change`;
  return { from: logged, to: set.par, sentence: `${who} changed this par from ${logged} to ${set.par} ${dayWords(set.set_on)}; ${figures}.` };
}

export interface ParLine {
  itm_nbr: number;
  item: string;
  /** The par in force: what the store has set, or the printed par when it has set none. */
  par: number;
  /** Present only when the store changed the par after the figures were made: say this before anything else about the item. */
  par_changed?: string;
  /** The par the figures were made under, when par_changed is present. */
  par_before_change?: number;
  days: number;
  avg_made: number;
  avg_sold: number;
  avg_thrown_out: number;
  days_sold_out: number;
  thrown_out_dollars_per_day: number;
  thrown_out_dollars_per_month: number;
  suggested_par: number;
  /** Suggested par minus the par in force. */
  change: number;
  saves_dollars_per_month: number | null;
  why: string;
}

/**
 * Par advice for one store's item from its days in the window. The history
 * is what happened under the par on the sheets; the suggestion is compared
 * with the par in force, so a change the store has just made is not suggested
 * to it again.
 */
export function parLine(item: DeliItem | undefined, days: DeliDay[], set?: ParInForce, viewerId?: string): ParLine {
  const n = days.length;
  const sum = (f: (d: DeliDay) => number) => days.reduce((a, d) => a + f(d), 0);
  const latest = days.reduce((a, d) => (d.date > a.date ? d : a));
  const changed = parChange(set, latest.par, days, viewerId);
  const par = set?.par ?? latest.par;
  const soldOut = days.filter((d) => d.thrown === 0 && d.sold >= d.made);
  // Demand seen each day. On a sold-out day it is a floor, not the real figure.
  const demand = days.map((d) => (d.thrown === 0 && d.sold >= d.made ? d.made : d.sold)).sort((a, b) => a - b);
  const p80 = demand[Math.max(0, Math.ceil(0.8 * n) - 1)]!;
  const hidden = soldOut.length / n > 0.2;
  const suggested = hidden ? Math.ceil(Math.max(p80, sum((d) => d.made) / n) * 1.15) : Math.round(p80);
  const perDay = sum((d) => d.thrown_amt) / n;
  const unitCost = item?.unit_cost ?? 0;
  // What would have been thrown out at a given par, on the days demand was visible.
  const thrownAt = (p: number) => sum((d) => Math.max(0, p - d.sold)) * unitCost;
  // Against what really was thrown out, or after a change against what the new par would have thrown out.
  const saves = !hidden && suggested < par ? round((((changed ? thrownAt(par) : sum((d) => d.thrown_amt)) - thrownAt(suggested)) / n) * 30) : null;
  const newPar = changed ? "the new par" : "a par";
  const why = hidden
    ? changed && par >= suggested
      ? `It sold out ${soldOut.length} of ${n} days under the old par of ${changed.from}; the new par of ${par} makes room for that. Check again in a week.`
      : `Sold out ${soldOut.length} of ${n} days, so customers wanted more than the ${round(sum((d) => d.made) / n)} made. Raise it and check again in a week.`
    : suggested < par
      ? `Demand reached ${suggested} or less on 4 days in 5, against ${newPar} of ${par}.`
      : suggested > par
        ? `Demand passed ${changed ? "the new" : "the"} par of ${par} on more than 1 day in 5.`
        : changed
          ? `The new par of ${par} matches demand. Nothing more to change.`
          : "Par matches demand.";
  return {
    itm_nbr: latest.itm_nbr,
    item: item?.name ?? String(latest.itm_nbr),
    par,
    par_changed: changed?.sentence,
    par_before_change: changed?.from,
    days: n,
    avg_made: round(sum((d) => d.made) / n, 1),
    avg_sold: round(sum((d) => d.sold) / n, 1),
    avg_thrown_out: round(sum((d) => d.thrown) / n, 1),
    days_sold_out: soldOut.length,
    thrown_out_dollars_per_day: round(perDay, 2),
    thrown_out_dollars_per_month: round(perDay * 30),
    suggested_par: suggested,
    change: suggested - par,
    saves_dollars_per_month: saves,
    why,
  };
}

/**
 * Par advice for every deli item at each of the given stores, over the 28
 * days ending yesterday, against the pars in force. `viewerId` is the person
 * reading it, so a change they made themselves reads as "You changed".
 */
export async function parReport(orgId: string, stores: number[], viewerId?: string): Promise<{ window: { from: string; to: string }; byStore: Map<number, ParLine[]>; set: Map<string, ParInForce> }> {
  const from = storyDay(-28);
  const to = storyDay(-1);
  const [{ days, items }, set] = await Promise.all([deliDays(orgId, stores, from, to), currentPars(orgId, stores)]);
  const groups = new Map<string, DeliDay[]>();
  for (const d of days) {
    const k = `${d.str_nbr}:${d.itm_nbr}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(d);
  }
  const byStore = new Map<number, ParLine[]>();
  for (const [k, g] of groups) {
    const store = g[0]!.str_nbr;
    if (!byStore.has(store)) byStore.set(store, []);
    byStore.get(store)!.push(parLine(items.get(g[0]!.itm_nbr), g, set.get(k), viewerId));
  }
  for (const lines of byStore.values()) lines.sort((a, b) => b.thrown_out_dollars_per_month - a.thrown_out_dollars_per_month);
  return { window: { from: from.date, to: to.date }, byStore, set };
}

export const SANDWICH_ITEMS = [20001001, 20001002, 20001003];

/** Sandwiches thrown out as a share of sandwiches made over the 7 days ending yesterday, and the item behind most of it. */
export async function sandwichWaste(orgId: string, stores: number[], viewerId?: string) {
  const [{ days, items }, set] = await Promise.all([deliDays(orgId, stores, storyDay(-7), storyDay(-1), SANDWICH_ITEMS), currentPars(orgId, stores)]);
  if (!days.length) return null;
  const made = days.reduce((a, d) => a + d.made, 0);
  const thrown = days.reduce((a, d) => a + d.thrown, 0);
  const dollars = days.reduce((a, d) => a + d.thrown_amt, 0);
  const perItem = new Map<number, { made: number; thrown: number; dollars: number }>();
  for (const d of days) {
    const p = perItem.get(d.itm_nbr) ?? { made: 0, thrown: 0, dollars: 0 };
    p.made += d.made;
    p.thrown += d.thrown;
    p.dollars += d.thrown_amt;
    perItem.set(d.itm_nbr, p);
  }
  const [worstItem, worst] = [...perItem.entries()].sort((a, b) => b[1].thrown - a[1].thrown)[0]!;
  // For one store, the par in force for that item and whether the store has changed it since these figures.
  const worstDays = stores.length === 1 ? days.filter((d) => d.itm_nbr === worstItem) : [];
  const logged = worstDays.length ? worstDays.reduce((a, d) => (d.date > a.date ? d : a)).par : null;
  const inForce = set.get(`${stores[0]}:${worstItem}`);
  const changed = logged === null ? null : parChange(inForce, logged, worstDays, viewerId);
  return {
    made,
    thrown_out: thrown,
    thrown_out_pct_of_made: made ? round((100 * thrown) / made, 1) : null,
    thrown_out_dollars: round(dollars),
    biggest_item:
      thrown > 0
        ? {
            item: items.get(worstItem)?.name ?? String(worstItem),
            itm_nbr: worstItem,
            made: worst.made,
            thrown_out: worst.thrown,
            thrown_out_pct_of_made: worst.made ? round((100 * worst.thrown) / worst.made, 1) : null,
            share_of_all_thrown_out_pct: round((100 * worst.thrown) / thrown),
            thrown_out_dollars: round(worst.dollars),
            par: logged === null ? undefined : (inForce?.par ?? logged),
            par_changed: changed?.sentence,
          }
        : null,
  };
}
