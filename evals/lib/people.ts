import type { EveEvalContext, EveEvalTurn } from "eve/evals";
import { sql } from "./db";

// Who the evals text as.
//
// Leppy knows a person by `ctx.session.auth.current.principalId`, which on
// iMessage is their phone number. Every eval person is a made-up phone in
// +19998880001..+19998880099, placed by SQL in region W03 before the turn and
// removed, with everything they created, when the run ends.
//
// Evals reach the agent through the Eve channel (agent/channels/eve.ts), and
// that channel decides the principal, not the eval. LEPPY_EVAL_IDENTITY says
// how the target lets an eval be a chosen person:
//
//   header            The channel has an authenticator that, for a verified
//                     eval runner, takes the principal from the request header
//                     `x-leppy-eval-phone` (only phones in the range above).
//                     Each persona keeps its own phone. This is the intended mode.
//   principal:<id>    The channel has no such authenticator, so every request
//                     arrives as one fixed principal: `local-dev` on a local
//                     `eve eval` server, the Vercel OIDC subject on a
//                     deployment. The evals then re-place that ONE row as each
//                     persona in turn. The row's "phone" is <id>, which is
//                     outside the test range; it is removed at the end too.
//   (unset)           Every eval skips. Sending without one of the two would
//                     register the eval runner as a new real player in the
//                     live demo and deal it a job.

export const EVAL_PHONE_HEADER = "x-leppy-eval-phone";
export const REGION = "W03";
/** Every FreshyMart store by name, to check an answer stays inside the asker's own store. */
export const ALL_STORES = ["Kitsilano", "Point Grey", "Kerrisdale", "Mount Pleasant", "Marpole", "Commercial", "Hastings", "Fraserview", "Lonsdale", "Ambleside", "Metrotown", "Brentwood"];
// The produce manager runs Metrotown (46), which is short of romaine while
// Ambleside has cases to spare. The deli manager runs Ambleside (43), where
// the turkey club is made well over what sells.
export const PRODUCE_STORE = { number: 46, name: "Metrotown" };
export const DELI_STORE = { number: 43, name: "Ambleside" };
/** Today's Earthy Boys invoice for the produce manager's store: 884 followed by the store number. */
export const INVOICE = `884${PRODUCE_STORE.number}`;

export interface Persona {
  phone: string;
  name: string;
  role: "dept_manager" | "store_manager" | "regional_manager";
  str_nbr: number | null;
  dept_cd: "PRD" | "DLI" | null;
}

export const PEOPLE = {
  produce: { phone: "+19998880001", name: "Pat", role: "dept_manager", str_nbr: PRODUCE_STORE.number, dept_cd: "PRD" },
  deli: { phone: "+19998880002", name: "Dee", role: "dept_manager", str_nbr: DELI_STORE.number, dept_cd: "DLI" },
  deliRegional: { phone: "+19998880003", name: "Robin", role: "regional_manager", str_nbr: null, dept_cd: "DLI" },
  produceRegional: { phone: "+19998880004", name: "Morgan", role: "regional_manager", str_nbr: null, dept_cd: "PRD" },
} as const satisfies Record<string, Persona>;
export type Who = keyof typeof PEOPLE;

type Identity = { kind: "header" } | { kind: "principal"; id: string } | null;

function identity(): Identity {
  const v = process.env.LEPPY_EVAL_IDENTITY?.trim();
  if (v === "header") return { kind: "header" };
  if (v?.startsWith("principal:") && v.length > "principal:".length) return { kind: "principal", id: v.slice("principal:".length) };
  return null;
}

/** The `users.phone` values the evals may create: the personas, and the fixed principal if that mode is on. */
function ownedPhones(): string[] {
  const id = identity();
  return [...Object.values(PEOPLE).map((p) => p.phone), ...(id?.kind === "principal" ? [id.id] : [])];
}

/** Put the persona's row in place (create or reset it) and return its user id. */
async function place(p: Persona, phone: string): Promise<string> {
  const [row] = await sql<{ id: string }>(
    `insert into users (org_id, phone, name, role, rgn_cd, str_nbr, dept_cd, last_seen_at, turns)
     values ((select id from orgs where name = 'FreshyMart'), $1, $2, $3, $4, $5, $6, now(), 0)
     on conflict (phone) do update set name = excluded.name, role = excluded.role, rgn_cd = excluded.rgn_cd,
       str_nbr = excluded.str_nbr, dept_cd = excluded.dept_cd, slot_id = null, is_gm = false, turns = 0, last_seen_at = now()
     returning id`,
    [phone, p.name, p.role, REGION, p.str_nbr, p.dept_cd],
  );
  return row!.id;
}

export interface Speaker {
  /** The persona's `users.id`, for checking what the turn wrote. */
  userId: string;
  /** Start a new conversation as this person. */
  say(message: string): Promise<EveEvalTurn>;
  /** Carry on a conversation this person started. */
  followUp(turn: EveEvalTurn, message: string): Promise<EveEvalTurn>;
}

/**
 * Become one of the test people for the turns that follow. Skips the eval when
 * the target gives no way to be a chosen person (see the top of this file).
 */
export async function as(t: EveEvalContext<any>, who: Who): Promise<Speaker> {
  const id = identity();
  if (!id) t.skip("LEPPY_EVAL_IDENTITY is not set: this target cannot be texted as a test person. See evals/lib/people.ts.");
  const p: Persona = PEOPLE[who];
  const phone = id.kind === "header" ? p.phone : id.id;
  const options = id.kind === "header" ? { headers: { [EVAL_PHONE_HEADER]: p.phone } } : undefined;
  const userId = await place(p, phone);
  return {
    userId,
    say: (message) => t.send(message, options),
    async followUp(turn, message) {
      // In principal mode another persona may have taken the row since.
      if (id.kind === "principal") await place(p, phone);
      return turn.session.send(message, options);
    },
  };
}

/**
 * Remove every test person and everything they created. Safe to run when
 * there is nothing to remove. Messages Leppy queued for OTHER people about a
 * test person's record (a claim to approve, a par request) go too.
 */
export async function removeTestPeople(): Promise<number> {
  const mine = "(select id from users where phone = any($1))";
  const refs: [prefix: string, table: string, owner: string][] = [
    ["claim", "claims", "submitted_by"],
    ["directive", "directives", "created_by"],
    ["par_request", "par_requests", "asked_by"],
    ["price", "price_reports", "reported_by"],
    ["transfer", "transfers", "asked_by"],
    ["dept_request", "dept_requests", "asked_by"],
    ["policy_change", "policy_changes", "created_by"],
    ["reminder", "reminders", "user_id"],
    ["watch", "watches", "owner_id"],
    ["par", "store_pars", "set_by"],
  ];
  const phones = [ownedPhones()];
  for (const [prefix, table, owner] of refs) {
    await sql(`delete from notifications where ref in (select '${prefix}:' || id from ${table} where ${owner} in ${mine})`, phones);
  }
  for (const q of [
    `delete from notifications where user_id in ${mine}`,
    `delete from directive_acks where user_id in ${mine} or directive_id in (select id from directives where created_by in ${mine})`,
    `delete from directives where created_by in ${mine}`,
    `delete from claims where submitted_by in ${mine}`,
    `delete from store_pars where set_by in ${mine}`,
    `delete from store_notes where added_by in ${mine}`,
    `delete from saved_queries where created_by in ${mine}`,
    `delete from reminders where user_id in ${mine}`,
    `delete from policy_changes where created_by in ${mine}`,
    `delete from production_logs where submitted_by in ${mine}`,
    `delete from par_sheets where submitted_by in ${mine}`,
    `delete from invoices where submitted_by in ${mine}`,
  ]) await sql(q, phones);
  // Watches, transfers, par requests, price reports and department requests go with their owner.
  const gone = await sql("delete from users where phone = any($1) returning id", phones);
  return gone.length;
}
