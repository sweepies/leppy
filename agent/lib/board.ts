// WHAT A PERSON'S BOARD SHOWS
//
// The board is the web page Leppy texts a link to (agent/tools/my_board.ts,
// agent/channels/board.ts). This file gathers one person's board as data.
//
// Nothing here works a figure out for itself. Every block is the output of
// the same library function, or the same tool, that Leppy calls when the
// person asks by text, run as that person, so a number on the board cannot
// disagree with a number in a text and nobody sees what a tool would refuse
// them. The only queries written here are the game master's activity feed and
// two lookups that label rows a tool already returned.
//
// Each block says where its figures come from (`source`), because that is the
// point of Leppy: it reads the systems a chain already has.
//
//   legacy     the chain's 1999 back-office database, read-only
//   par_sheet  numbers read from a photo of a par sheet
//   invoice    numbers read from a photo of an invoice
//   leppy      Leppy's own records (claims, requests, instructions, pars set by text)
//
// A block that cannot be read comes back as { problem } and the rest of the
// board is still drawn.

import { allStores, claimView, loadClaims, personLabel, regionNames, span, type Store } from "./claims";
import { TURN_CAP, OVER_CAP, jobOf, type Job } from "./caller";
import { legacy, leppy, storyToday, type Row } from "./db";
import { directiveStatus, myDirectives } from "./directives";
import { describeRole, NotAllowed, type User } from "./identity";
import { describeInvoice, findInvoice } from "./invoices";
import { checkSelect, currentPars, deliDays, prettyItem, resolveParams, runScoped, savedQuery, scopeOf, storyDay } from "./legacy-data";
import { openItemsFor } from "./open-items";
import { parRequests, parReview } from "./pars";
import { pendingPolicyCheck, policyStatus } from "./policies";
import { listPriceReports } from "./price-scout";
import { listReminders } from "./reminders";
import { sampleFiles } from "./sample-files";
import { regionStock } from "./stock";
import { coverWords, myTransfers, positions, resolveItem } from "./transfers";
import { wasteAudit } from "./waste-audit";

import claim_patterns from "../tools/claim_patterns";
import claims_waiting from "../tools/claims_waiting";
import get_briefing from "../tools/get_briefing";
import gm_command from "../tools/gm_command";
import par_advice from "../tools/par_advice";

export type Source = "legacy" | "par_sheet" | "invoice" | "leppy";

/** A block that could not be read. */
export interface Unread { problem: string }

// get_briefing and par_advice are asked for their figures as text: by default they answer a text
// with a stack of cards. Tools differ in their input and output types; this file only calls them.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyTool = any;

/** Run a tool as the person, the way scripts/try-tool.ts does: its own checks decide what they may see. */
function asPerson(tool: AnyTool, input: unknown, user: User): Promise<Row> {
  const ctx = { session: { auth: { current: { principalId: user.phone, attributes: {} } } } };
  return tool.execute(tool.inputSchema.parse(input), ctx);
}

/** One block of the board. A refusal or a failure becomes a sentence instead of taking the board down. */
async function block<T>(what: string, read: () => Promise<T>): Promise<T | Unread> {
  try {
    const out = await read();
    if (out && typeof out === "object" && (out as Row).ok === false) return { problem: String((out as Row).problem ?? `${what} could not be read just now.`) };
    return out;
  } catch (e) {
    if (e instanceof NotAllowed) return { problem: e.message };
    console.error(`board: ${what} could not be read:`, e);
    return { problem: `${what} could not be read just now.` };
  }
}

const unread = (b: unknown): b is Unread => !!b && typeof b === "object" && typeof (b as Row).problem === "string" && (b as Row).ok === undefined;
const rows = (b: unknown, key: string): Row[] => (!unread(b) && b && Array.isArray((b as Row)[key]) ? ((b as Row)[key] as Row[]) : []);
const DEPT: Record<string, string> = { PRD: "produce", DLI: "deli" };
const short = (name: unknown) => String(name ?? "").replace(/^FRESHYMART\s+/i, "").toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());

// ---------------------------------------------------------------------------
// Needs you
// ---------------------------------------------------------------------------

/** A button on the board. `act` names one entry of CALLS in agent/channels/board.ts; the page never names a tool. */
export interface Action {
  act: string;
  label: string;
  id?: number;
  /** The decision the regional manager, or the store, has to read a reason for. */
  note?: "required";
  note_prompt?: string;
  primary?: boolean;
}

export interface Need {
  kind: string;
  ref: string;
  says: string;
  actions: Action[];
  /** What "Ask Leppy about this" sends with the turn. */
  focus: Row;
}

const NEED_ACTIONS: Record<string, (id: number, replyWith: string) => Action[]> = {
  claim: (id) => [
    { act: "approve_claim", label: "Approve", id, primary: true },
    { act: "deny_claim", label: "Deny", id, note: "required", note_prompt: "Why? The store reads this." },
  ],
  price_report: (id) => [
    { act: "match_price", label: "Match", id, primary: true },
    { act: "hold_price", label: "Hold", id },
  ],
  par_request: (id) => [
    { act: "par_request_yes", label: "Change the par", id, primary: true },
    { act: "par_request_no", label: "Keep it", id, note: "required", note_prompt: "Why not? Your regional manager reads this." },
  ],
  transfer: (id) => [
    { act: "transfer_yes", label: "Yes, we can spare it", id, primary: true },
    { act: "transfer_no", label: "No", id },
  ],
  dept_request: (id) => [
    { act: "dept_request_yes", label: "Yes, set it aside", id, primary: true },
    { act: "dept_request_no", label: "No", id },
  ],
  instruction: (id, replyWith) => (replyWith === "done" ? [{ act: "instruction_done", label: "Done", id, primary: true }] : [{ act: "instruction_seen", label: "Got it", id, primary: true }]),
};

async function needs(user: User): Promise<Need[]> {
  const out: Need[] = (await openItemsFor(user)).map((o) => {
    const id = Number(o.ref.split(":")[1]);
    return { kind: o.kind, ref: o.ref, says: o.says, actions: NEED_ACTIONS[o.kind]?.(id, o.reply_with) ?? [], focus: { kind: o.kind, id } };
  });
  if (user.role !== "regional_manager") {
    // Policy changes wait for a "got it", then one check question that is answered in words.
    const mine = await block("policy changes", () => policyStatus(user, {}));
    for (const c of rows(mine, "policy_changes").filter((c) => !c.acknowledged)) {
      out.push({ kind: "policy_change", ref: `policy_change:${c.about}`, says: `Policy change, ${c.about}, announced ${c.announced}: "${c.change}"`, actions: [{ act: "policy_ack", label: "Got it", primary: true }], focus: { kind: "policy_change", about: c.about } });
    }
    const check = await pendingPolicyCheck(user.id).catch(() => null);
    if (check) out.push({ kind: "policy_check", ref: `policy_check:${check.about}`, says: `Quick check on the ${check.about} change: ${check.question}`, actions: [], focus: { kind: "policy_check", about: check.about, question: check.question } });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Blocks shared by several jobs
// ---------------------------------------------------------------------------

/** The person's claims as claims_waiting returns them, each labelled with its department and, once approved, its filled form. */
async function claimsBlock(user: User): Promise<Row | Unread> {
  return block("The claims", async () => {
    const out = await asPerson(claims_waiting, { status: "all" }, user);
    if (out.ok === false) return out;
    const ids = (out.claims as Row[]).map((c) => c.claim_id);
    const depts = new Map((ids.length ? await leppy("select id, dept_cd, str_nbr from claims where id = any($1::bigint[])", [ids]) : []).map((r) => [Number(r.id), r]));
    const claims: Row[] = (out.claims as Row[]).map((c) => {
      const approved = /approved|credited/.test(String(c.status));
      return { ...c, department: DEPT[depts.get(c.claim_id)?.dept_cd] ?? null, str_nbr: Number(depts.get(c.claim_id)?.str_nbr), state: c.waiting ? "waiting" : approved ? "approved" : "denied", form: approved ? `/ap/claims/${c.claim_id}.xlsx` : undefined };
    });
    const total = (state: string) => Math.round(claims.filter((c) => c.state === state).reduce((t, c) => t + Number(c.total_dollars), 0) * 100) / 100;
    return {
      source: "leppy" satisfies Source,
      scope: out.scope,
      summary: out.summary,
      claims,
      by_state: ["waiting", "approved", "denied"].map((state) => ({ state, count: claims.filter((c) => c.state === state).length, dollars: total(state) })),
    };
  });
}

/** Thrown-out dollars for each of the last seven days at the given stores, from the same days par_advice reads. */
async function wasteByDay(user: User, stores: number[]): Promise<Row | Unread> {
  return block("The thrown-out figures", async () => {
    const { days } = await deliDays(user.org_id, stores, storyDay(-7), storyDay(-1));
    const byDate = new Map<string, number>();
    for (let i = -7; i <= -1; i++) byDate.set(storyDay(i).date, 0);
    for (const d of days) byDate.set(d.date, (byDate.get(d.date) ?? 0) + d.thrown_amt);
    const series = [...byDate.entries()].map(([date, dollars]) => ({ date, dollars: Math.round(dollars) }));
    return { source: "legacy" satisfies Source, days: series, total: series.reduce((t, d) => t + d.dollars, 0), has_sheets: days.length > 0 };
  });
}

/** A saved query run for the person exactly as run_saved_query runs it, without counting as one of its runs. */
async function saved(user: User, name: string, params: Record<string, string | number | null>): Promise<Row> {
  const scope = await scopeOf(user);
  const q = await savedQuery(user.org_id, name);
  if (!q) return { ok: false, problem: `There is no saved query called ${name}.` };
  const resolved = resolveParams(scope, q.params, params);
  if (!resolved.ok) return resolved;
  const checked = checkSelect(q.sql, true);
  if (!checked.ok) return checked;
  const result = await runScoped(scope, checked.sql, resolved.values, { plan: false });
  if (!result.ok) return result;
  return { ok: true, name: q.name, answers: q.description, records: result.rows.map((r) => Object.fromEntries(result.columns.map((c, i) => [c, r[i]]))) };
}

// ---------------------------------------------------------------------------
// One board per job
// ---------------------------------------------------------------------------

async function produceManager(user: User): Promise<Row> {
  const store = Number(user.str_nbr);
  const [briefing, claims, reminders, prices, invoice] = await Promise.all([
    block("The briefing", () => asPerson(get_briefing, { format: "text" }, user)),
    claimsBlock(user),
    block("The reminders", async () => ({ source: "leppy" satisfies Source, ...(await listReminders(user)) })),
    block("The competitor prices", async () => ({ source: "leppy" satisfies Source, ...(await listPriceReports(user)) })),
    // The latest invoice read from a photo at this store, with what was counted off the truck.
    block("The invoice", async () => {
      const found = await findInvoice(user, {});
      if (!found.ok) return null;
      const view = await describeInvoice(leppy, found.id, user);
      return { source: "invoice" satisfies Source, invoice_nbr: view.invoice_nbr, vendor: view.vendor.name, po_nbr: view.po_nbr, recorded: view.recorded_when, lines: view.lines.map((l) => ({ item: prettyItem(l.description), billed: l.billed, received: l.received, flags: l.flags })) };
    }),
  ]);
  // The items that matter today are the biggest lines on the trucks due today and tomorrow.
  const due = [...rows(briefing, "deliveries_today")].flatMap((o) => (o.biggest_lines as Row[]) ?? []);
  const names = [...new Set(due.map((l) => String(l.item)))].slice(0, 5);
  const stock = await block("The stock on hand", async () => {
    const found = await Promise.all(
      names.map(async (name) => {
        const item = await resolveItem(name);
        if (!item.ok) return null;
        const p = (await positions(user.org_id, item.item, [store])).get(store);
        if (!p) return null;
        return { itm_nbr: item.item.itm_nbr, item: item.item.name, cases_on_hand: p.on_hand, cases_sold_per_day: Math.round(p.daily * 10) / 10, days_of_cover: p.cover === null ? null : Math.round(p.cover * 10) / 10, lasts: coverWords(p.cover), low: p.cover !== null && p.cover < 2 };
      }),
    );
    return { source: "legacy" satisfies Source, items: found.filter((x) => x !== null) };
  });
  return { briefing: unread(briefing) ? briefing : { source: "legacy" satisfies Source, ...briefing }, invoice, claims, stock, reminders, prices };
}

async function deliBlocks(user: User, store: number): Promise<Row> {
  const [advice, inForce, waste, audit, requests] = await Promise.all([
    block("The par table", () => asPerson(par_advice, { format: "text" }, user)),
    currentPars(user.org_id, [store]).catch(() => new Map()),
    wasteByDay(user, [store]),
    block("The unaccounted waste", async () => ({ source: "par_sheet" satisfies Source, ...(await wasteAudit(user)) })),
    block("The par requests", async () => ({ source: "leppy" satisfies Source, ...(await parRequests(user)) })),
  ]);
  const pars = unread(advice)
    ? advice
    : {
        source: "par_sheet" satisfies Source,
        days: advice.days,
        rule: advice.rule,
        total_thrown_out_dollars_per_month: advice.total_thrown_out_dollars_per_month,
        total_saved_per_month_by_lowering_pars: advice.total_saved_per_month_by_lowering_pars,
        // A par the store set by text is Leppy's own record; until then it is the one printed on the sheet.
        items: (advice.items as Row[]).map((l) => ({ ...l, par_source: (inForce.has(`${store}:${l.itm_nbr}`) ? "leppy" : "par_sheet") satisfies Source })),
        can_set: true,
      };
  return { pars, waste, audit, par_requests: requests, par_sheet: `/par-sheet/${store}` };
}

async function deliManager(user: User): Promise<Row> {
  const store = Number(user.str_nbr);
  const [briefing, deli, claims, reminders] = await Promise.all([
    block("The briefing", () => asPerson(get_briefing, { format: "text" }, user)),
    deliBlocks(user, store),
    claimsBlock(user),
    block("The reminders", async () => ({ source: "leppy" satisfies Source, ...(await listReminders(user)) })),
  ]);
  return { briefing: unread(briefing) ? briefing : { source: "legacy" satisfies Source, ...briefing }, ...deli, claims, reminders };
}

async function storeManager(user: User): Promise<Row> {
  const store = Number(user.str_nbr);
  const [briefing, deli, claims, policy, transfers, instructions] = await Promise.all([
    block("The briefing", () => asPerson(get_briefing, { format: "text" }, user)),
    deliBlocks(user, store),
    claimsBlock(user),
    block("The policy changes", async () => ({ source: "leppy" satisfies Source, ...(await policyStatus(user, {})) })),
    block("The transfers", async () => ({ source: "leppy" satisfies Source, ...(await myTransfers(user, {})) })),
    block("The instructions", async () => ({ source: "leppy" satisfies Source, ...(await myDirectives(user)) })),
  ]);
  return { briefing: unread(briefing) ? briefing : { source: "legacy" satisfies Source, ...briefing }, ...deli, claims, policy, transfers, instructions };
}

/** Pending claims grouped where two or more stores claimed the same item, biggest first; the rest stand alone. */
function groupClaims(waiting: Row[], patterns: Row[]): { groups: Row[]; singles: Row[] } {
  const byItem = new Map<number, Row[]>();
  for (const c of waiting) for (const n of new Set((c.lines as Row[]).map((l) => Number(l.itm_nbr)))) byItem.set(n, [...(byItem.get(n) ?? []), c]);
  const taken = new Set<number>();
  const groups: Row[] = [];
  for (const [itm, claims] of [...byItem.entries()].sort((a, b) => b[1].length - a[1].length)) {
    const free = claims.filter((c) => !taken.has(c.claim_id));
    const stores = [...new Set(free.map((c) => String(c.store)))];
    if (stores.length < 2) continue;
    for (const c of free) taken.add(c.claim_id);
    const lines = free.flatMap((c) => (c.lines as Row[]).filter((l) => Number(l.itm_nbr) === itm));
    const item = String(lines[0]!.item);
    groups.push({
      itm_nbr: itm,
      item,
      stores,
      reasons: [...new Set(lines.map((l) => String(l.reason)))],
      dollars: Math.round(free.reduce((t, c) => t + Number(c.total_dollars), 0) * 100) / 100,
      claims: free,
      // What claim_patterns says about this item across the region, with the spoilage trend from the legacy system.
      pattern: patterns.find((p) => p.item === item)?.in_words,
    });
  }
  return { groups, singles: waiting.filter((c) => !taken.has(c.claim_id)) };
}

async function regionalManager(user: User): Promise<Row> {
  const deli = user.dept_cd === "DLI";
  const [briefing, claims, patterns, prices, instruction, questions, change, transfers] = await Promise.all([
    block("The briefing", () => asPerson(get_briefing, { format: "text" }, user)),
    claimsBlock(user),
    block("The claim patterns", () => asPerson(claim_patterns, { days: 7 }, user)),
    block("The competitor prices", async () => ({ source: "leppy" satisfies Source, ...(await listPriceReports(user)) })),
    block("The instruction roll-up", async () => ({ source: "leppy" satisfies Source, ...(await directiveStatus(user, { latest: true })) })),
    block("The handbook questions", async () => ({ source: "leppy" satisfies Source, ...(await policyStatus(user, {})) })),
    block("The policy change", async () => ({ source: "leppy" satisfies Source, ...(await policyStatus(user, { change: "latest" })) })),
    block("The transfers", async () => ({ source: "leppy" satisfies Source, ...(await myTransfers(user, {})) })),
  ]);
  const [advice, review, requests, audit, spoilage] = await Promise.all([
    deli ? block("The par figures", () => asPerson(par_advice, { format: "text" }, user)) : null,
    deli ? block("The par review", async () => ({ source: "par_sheet" satisfies Source, ...(await parReview(user)) })) : null,
    deli ? block("The par requests", async () => ({ source: "leppy" satisfies Source, ...(await parRequests(user)) })) : null,
    deli ? block("The unaccounted waste", async () => ({ source: "par_sheet" satisfies Source, ...(await wasteAudit(user)) })) : null,
    // Produce has no production sheets: its waste figure is spoilage of the item the region's stores are claiming most, or romaine.
    deli
      ? null
      : block("The spoilage figures", async () => {
          const top = rows(patterns, "patterns")[0];
          const item = top ? await resolveItem(String(top.item)) : null;
          return saved(user, "item_spoilage_by_store", { itm_nbr: item?.ok ? item.item.itm_nbr : null });
        }),
  ]);

  const waiting = rows(claims, "claims").filter((c) => c.state === "waiting");
  const grouped = groupClaims(waiting, rows(patterns, "patterns"));

  // The store grid: one row per store, each cell from the block that owns it. A cell is marked only when something is off.
  const grid = unread(briefing)
    ? briefing
    : (() => {
        const wasteItem = !deli && rows(spoilage, "records")[0] ? prettyItem(String(rows(spoilage, "records")[0]!.itm_desc)) : null;
        const deliWaste = rows(advice, "stores");
        const typical = (() => {
          const all = deliWaste.map((s) => Number(s.thrown_out_dollars_per_month)).sort((a, b) => a - b);
          return all.length ? all[Math.floor((all.length - 1) / 2)]! : 0;
        })();
        const stores = (briefing.stores as Row[]).map((s) => {
          const name = short(s.name);
          const open = waiting.filter((c) => c.store === name);
          const sp = rows(spoilage, "records").find((r) => Number(r.str_nbr) === Number(s.store));
          const dw = deliWaste.find((r) => Number(r.store) === Number(s.store));
          const gaps = rows(review, "pars_worth_changing").filter((r) => Number(r.str_nbr) === Number(s.store));
          const waste = deli
            ? dw
              ? { dollars: Number(dw.thrown_out_dollars_per_month), per: "month", off: typical > 0 && Number(dw.thrown_out_dollars_per_month) >= typical * 1.25 && Number(dw.thrown_out_dollars_per_month) >= 100 ? "well above the region's other stores" : null }
              : null
            : sp
              ? { dollars: Number(sp.spoiled_dollars_last_7d), per: "week", normal: Number(sp.spoiled_dollars_normal_week), off: Number(sp.times_normal) >= 2 ? `${sp.times_normal} times a normal week` : null }
              : null;
          return {
            store: Number(s.store),
            name,
            sales: { dollars: s.sales ?? null, last_year: s.last_year ?? null, vs_last_year_pct: s.vs_last_year_pct ?? null, off: s.vs_last_year_pct != null && Number(s.vs_last_year_pct) < 0 ? "below last year" : null },
            waste,
            claims: { count: open.length, dollars: Math.round(open.reduce((t, c) => t + Number(c.total_dollars), 0) * 100) / 100, off: open.length ? "waiting for you" : null },
            par_gap: deli ? (gaps[0] ? { item: gaps[0].item, par: gaps[0].par_now, suggested: gaps[0].suggested_par, dollars_per_month: gaps[0].dollars_per_month, more: gaps.length - 1, off: gaps[0].problem } : { off: null }) : undefined,
          };
        });
        return {
          department: briefing.department,
          sales_are_for: briefing.sales_are_for,
          region_total: briefing.region_total,
          missing: briefing.missing,
          waste_is: deli ? "thrown out, dollars a month" : wasteItem ? `${wasteItem} spoiled, last 7 days` : null,
          sources: { sales: "legacy" satisfies Source, waste: "legacy" satisfies Source, claims: "leppy" satisfies Source, par_gap: "par_sheet" satisfies Source },
          stores,
        };
      })();

  // Stock across the region for the item most asked about: the one stores are asking each other for, else the one being claimed.
  const asked = [...rows(transfers, "open"), ...rows(transfers, "recent")][0]?.item ?? rows(patterns, "patterns")[0]?.item ?? (deli ? null : "romaine hearts");
  const stock = asked ? await block("The stock across the region", async () => ({ source: "legacy" satisfies Source, ...(await regionStock(user, { item: String(asked) })) })) : { problem: "No on-hand count is kept for what the deli makes in store, so there is no stock to compare across stores." };

  return {
    claims: unread(claims) ? claims : { ...claims, ...grouped, decided: rows(claims, "claims").filter((c) => c.state !== "waiting").slice(0, 8) },
    prices,
    grid,
    instruction,
    policy: { questions, change },
    stock,
    ...(deli ? { par_review: review, par_requests: requests, audit } : {}),
  };
}

// ---------------------------------------------------------------------------
// The game master
// ---------------------------------------------------------------------------

/** The twenty most recent things that happened anywhere in the chain, from Leppy's own tables. */
async function activity(user: User, stores: Map<number, Store>): Promise<Row[]> {
  const who = (p: Row | null) => personLabel(p, stores).replace(/^the /, "The ").replace(/^someone$/, "Someone");
  const person = (a: string) => `json_build_object('name', ${a}.name, 'role', ${a}.role, 'dept_cd', ${a}.dept_cd, 'str_nbr', ${a}.str_nbr, 'rgn_cd', ${a}.rgn_cd)`;
  const age = (col: string) => `extract(epoch from now() - ${col})::int as age_s`;
  const [claims, acks, reads, pars, prices, joined] = await Promise.all([
    loadClaims("c.org_id = $1", [user.org_id], "order by greatest(c.submitted_at, coalesce(c.decided_at, c.submitted_at)) desc limit 20"),
    leppy(`select ${age("a.updated_at")}, a.status, d.kind, left(d.body, 70) as body, ${person("u")} as person from directive_acks a join directives d on d.id = a.directive_id join users u on u.id = a.user_id where d.org_id = $1 order by a.updated_at desc limit 20`, [user.org_id]),
    leppy(`select ${age("r.created_at")}, r.kind, r.saved_at is not null as saved, ${person("u")} as person from paperwork_reads r join users u on u.id = r.read_by where r.org_id = $1 order by r.created_at desc limit 20`, [user.org_id]),
    leppy(`select ${age("p.set_at")}, p.str_nbr, p.itm_nbr, p.par_qty, p.was_qty, p.set_as from store_pars p where p.org_id = $1 order by p.set_at desc limit 20`, [user.org_id]),
    leppy(`select ${age("r.decided_at")}, r.status, r.itm_desc, r.competitor, r.str_nbr from price_reports r where r.org_id = $1 and r.decided_at is not null order by r.decided_at desc limit 20`, [user.org_id]),
    leppy(`select ${age("u.joined_at")}, ${person("u")} as person from users u where u.org_id = $1 and not u.is_bot order by u.joined_at desc limit 20`, [user.org_id]),
  ]);
  const itemNames = new Map((pars.length ? await legacy("select itm_nbr, itm_desc from legacy.itm_mstr where itm_nbr = any($1::numeric[])", [pars.map((p) => p.itm_nbr)]) : []).map((r) => [Number(r.itm_nbr), prettyItem(String(r.itm_desc))]));
  const at = (n: number) => stores.get(Number(n))?.name ?? `store ${n}`;
  const events: { age_s: number; kind: string; says: string }[] = [];
  for (const c of claims) {
    events.push({ age_s: c.waited_s, kind: "claim_filed", says: `${who(c.submitter)} filed claim ${c.id}, $${c.total}.` });
    if (c.decided_s !== null && c.status !== "pending_rm") events.push({ age_s: c.decided_s, kind: "claim_decided", says: `Claim ${c.id} from ${at(c.str_nbr)} was ${c.status === "denied" ? "denied" : "approved and sent to Accounts Payable"}.` });
  }
  for (const a of acks) events.push({ age_s: Number(a.age_s), kind: "instruction", says: `${who(a.person)} ${a.status === "done" ? "finished" : "read"} "${String(a.body).trim()}${String(a.body).length >= 70 ? "…" : ""}"` });
  for (const r of reads) events.push({ age_s: Number(r.age_s), kind: "photo", says: `${who(r.person)} sent a photo of ${r.kind === "invoice" ? "an invoice" : "a par sheet"}; Leppy read it${r.saved ? " and saved the numbers" : ""}.` });
  for (const p of pars) events.push({ age_s: Number(p.age_s), kind: "par", says: `${at(p.str_nbr)} changed its ${itemNames.get(Number(p.itm_nbr)) ?? "item"} par${p.was_qty == null ? "" : ` from ${p.was_qty}`} to ${p.par_qty}.` });
  for (const r of prices) events.push({ age_s: Number(r.age_s), kind: "price", says: `${r.status === "matched" ? "Matching" : "Holding against"} ${r.competitor} on ${prettyItem(String(r.itm_desc))}, reported by ${at(r.str_nbr)}.` });
  for (const j of joined) events.push({ age_s: Number(j.age_s), kind: "joined", says: `${who(j.person)} joined.` });
  return events.sort((a, b) => a.age_s - b.age_s).slice(0, 20).map((e) => ({ kind: e.kind, says: e.says, ago: `${span(e.age_s)} ago` }));
}

async function gameMaster(user: User, stores: Map<number, Store>): Promise<Row> {
  const [stats, feed] = await Promise.all([
    block("The head count", async () => ({ source: "leppy" satisfies Source, ...(await asPerson(gm_command, { command: "stats" }, user)) })),
    block("The activity feed", async () => ({ source: "leppy" satisfies Source, events: await activity(user, stores) })),
  ]);
  return { stats, feed, texts_paused: !unread(stats) && String((stats as Row).proactive_texts).startsWith("paused") };
}

// ---------------------------------------------------------------------------
// The whole board
// ---------------------------------------------------------------------------

const CHIPS: Record<Job, string[]> = {
  produce_manager: ["What's on the truck today?", "Who can spare romaine?", "Remind me before the truck gets here"],
  deli_manager: ["What should my pars be?", "Is anything going missing?", "Tell me if italian subs sell out 3 days in a row"],
  store_manager: ["How did yesterday go?", "What is waiting on my store?", "What is the rule on vendor credit claims?"],
  produce_regional_manager: ["Why is romaine being claimed?", "Who can spare romaine?", "Who has done the recall?"],
  deli_regional_manager: ["Which pars are costing the most?", "Why is waste high at my worst store?", "What are people asking the handbook?"],
};

/** "Saturday morning, 9:45": the demo's story is always a delivery morning. */
function storyTime(): string {
  const day = new Date(`${storyToday().date}T12:00:00Z`).toLocaleDateString("en-CA", { weekday: "long", timeZone: "UTC" });
  return `${day} morning, 9:45`;
}

/** The key the page keeps its conversation under: a job swap by text starts a fresh one. */
export const jobKey = (u: User) => `${u.role}:${u.str_nbr ?? u.rgn_cd}:${u.dept_cd ?? "-"}`;

/** One person's whole board, read as that person. */
export async function boardFor(user: User & { turns?: number }): Promise<Row> {
  const [stores, regions] = await Promise.all([allStores(), regionNames()]);
  const job = jobOf(user);
  const store = user.str_nbr == null ? null : { number: Number(user.str_nbr), name: stores.get(Number(user.str_nbr))?.name ?? `Store ${user.str_nbr}` };
  const region = { code: user.rgn_cd, name: regions.get(user.rgn_cd) ?? user.rgn_cd };
  const words = describeRole(user);
  // Watches are left to the texts: listing them marks a tripped one as already told, which the board must not do.
  const [needsYou, view, gm] = await Promise.all([
    block("What needs you", () => needs(user)),
    job === "produce_manager" ? produceManager(user) : job === "deli_manager" ? deliManager(user) : job === "store_manager" ? storeManager(user) : job ? regionalManager(user) : Promise.resolve({}),
    user.is_gm ? gameMaster(user, stores) : null,
  ]);
  return {
    ok: true,
    me: {
      name: user.name,
      job,
      // describeRole's words, with the store and region by name instead of by number.
      role: words.split(/ at | for /)[0],
      describes_as: words,
      place: store ? store.name : `${region.name} region`,
      department: DEPT[user.dept_cd ?? ""] ?? null,
      store,
      region,
      is_gm: user.is_gm,
      key: jobKey(user),
    },
    story: { date: storyToday().date, says: storyTime() },
    ask: { chips: job ? CHIPS[job] : [], over_cap: !user.is_gm && (user.turns ?? 0) >= TURN_CAP, over_cap_says: OVER_CAP },
    needs: needsYou,
    view,
    // The sample paperwork the /samples page offers, to text to Leppy: the same files, served from the same routes.
    samples: Object.values(sampleFiles).map((f) => ({ slug: f.slug, title: f.title, blurb: f.blurb, type: f.type, size: f.size, url: `/samples/${f.slug}` })),
    gm,
  };
}
