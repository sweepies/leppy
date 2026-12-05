import { leppy } from "./db";

// Who is texting. The Keiki extension sets the sender's phone number as the
// authenticated principal on every turn, so identity never depends on what the
// person says about themselves.

/** The part of a tool's `ctx` these helpers read. Tests pass a plain object of this shape. */
export interface TurnCtx {
  session: { auth: { current?: { principalId?: string; attributes?: Record<string, unknown> } | null } };
}

export interface User {
  id: string; // bigint, as a string
  org_id: string;
  phone: string;
  name: string | null;
  role: "dept_manager" | "store_manager" | "regional_manager";
  rgn_cd: string;
  str_nbr: number | null; // null for a regional manager
  dept_cd: "PRD" | "DLI" | null; // null for a store manager only
  is_gm: boolean;
  is_bot: boolean;
  last_seen_at: string | null;
}

export function callerPhone(ctx: TurnCtx): string {
  const id = ctx.session.auth.current?.principalId;
  if (!id) throw new Error("This turn has no sender identity.");
  return id;
}

let orgId: string | undefined;
export async function demoOrgId(): Promise<string> {
  if (orgId) return orgId;
  const rows = await leppy<{ id: string }>("select id from orgs where name = 'FreshyMart'");
  if (!rows[0]) throw new Error("The FreshyMart org is not seeded. Run `mise run db:reset-leppy`.");
  return (orgId = rows[0].id);
}

/**
 * The person on this turn. Anyone who reaches Leppy has already passed Keiki's
 * join code, so an unknown number is dealt the next role from the deck.
 * Safe to call any number of times in a turn.
 */
export async function requireUser(ctx: TurnCtx): Promise<{ user: User; justJoined: boolean }> {
  const phone = callerPhone(ctx);
  const found = await leppy<User>("select * from users where phone = $1", [phone]);
  if (found[0]) return { user: found[0], justJoined: false };
  // claim_slot takes a lock, so two first texts in the same second get different slots.
  // A retry of the same first turn finds the row above instead of claiming twice.
  const rows = await leppy<User>("select * from claim_slot($1, $2)", [await demoOrgId(), phone]);
  return { user: rows[0]!, justJoined: true };
}

/** Refuse with a message the model can pass on. */
export class NotAllowed extends Error {
  // Named, so code that only receives the error's name (a button on the board, run through Eve) can tell a refusal from a failure.
  override name = "NotAllowed";
}

export function requireRole(user: User, ...roles: User["role"][]): void {
  if (!roles.includes(user.role)) throw new NotAllowed(`Only a ${roles.join(" or ").replaceAll("_", " ")} can do that. This person is a ${describeRole(user)}.`);
}

export function describeRole(u: Pick<User, "role" | "dept_cd" | "str_nbr" | "rgn_cd">): string {
  const dept = u.dept_cd === "PRD" ? "produce" : u.dept_cd === "DLI" ? "deli" : "";
  // A regional manager looks after one department across the region's stores.
  if (u.role === "regional_manager") return `${dept ? `${dept} ` : ""}regional manager for region ${u.rgn_cd}`;
  if (u.role === "store_manager") return `store manager at store ${u.str_nbr}`;
  return `${dept} manager at store ${u.str_nbr}`;
}

/**
 * The real people who hold the regional manager role for one department in a
 * region: the only ones told about, or asked to decide, anything that belongs
 * to that department. When nobody holds it the list is empty and the matter
 * waits; the other department's regional manager never stands in.
 */
export async function regionalManagersFor(orgId: string, rgnCd: string, deptCd: string): Promise<{ id: string }[]> {
  return leppy<{ id: string }>("select id from users where org_id = $1 and role = 'regional_manager' and rgn_cd = $2 and dept_cd = $3 and not is_bot order by id", [orgId, rgnCd, deptCd]);
}
