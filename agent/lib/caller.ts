import { leppy } from "./db";
import type { User } from "./identity";

// Who is texting, for the code that runs before every model call.
//
// Eve works out the tool list (agent/tools/shown_to.ts) and the instructions
// (agent/instructions/who.ts) separately before each model call, and both need
// the person's current role. They ask here, and one query answers both: the
// answer is kept for a moment, long enough for the callers of one step and far
// shorter than a model call, so the next step always reads the database again
// and sees a role that a tool has just swapped.
//
// Tools do not use this. They check who is calling with requireUser, at the
// moment they run.

export type Job = "produce_manager" | "deli_manager" | "store_manager" | "produce_regional_manager" | "deli_regional_manager";

export interface Caller {
  /** Null for someone who has not been dealt a role yet: `my_status` registers them. */
  user: User | null;
  /** Messages Leppy's server is holding for them that could not be texted. */
  waiting: number;
}

const SHARED_FOR_MS = 400;
const recent = new Map<string, { at: number; caller: Promise<Caller> }>();

const QUERY = `(select count(*) from notifications n where n.user_id = u.id and n.seen_at is null and n.sent_at is null)::int as waiting`;

function split(row: (User & { waiting: number }) | undefined): Caller {
  if (!row) return { user: null, waiting: 0 };
  const { waiting, ...user } = row;
  return { user, waiting };
}

function keep(phone: string, caller: Promise<Caller>): Promise<Caller> {
  recent.set(phone, { at: Date.now(), caller });
  // A failed lookup is not kept, so the next caller tries again.
  caller.catch(() => recent.delete(phone));
  return caller;
}

/** The person texting from this phone, as the database has them now. */
export function callerNow(phone: string): Promise<Caller> {
  const hit = recent.get(phone);
  if (hit && Date.now() - hit.at < SHARED_FOR_MS) return hit.caller;
  return keep(phone, leppy<User & { waiting: number }>(`select u.*, ${QUERY} from users u where u.phone = $1`, [phone]).then((rows) => split(rows[0])));
}

/**
 * Count a turn for this phone and return the person as they are after it. The
 * turn hook calls this once, so the first model call of the turn needs no
 * query of its own. Null when the phone has no row yet.
 */
export async function countTurn(phone: string, texted = true): Promise<(User & { turns: number }) | null> {
  // last_seen_at is when the person last texted, which is what lets Leppy text
  // them again (lib/notify.ts). A question asked on the board is a turn, but it
  // is not a text, so it leaves that alone.
  const rows = await leppy<User & { turns: number; waiting: number }>(`update users u set turns = turns + 1${texted ? ", last_seen_at = now()" : ""} where phone = $1 returning u.*, ${QUERY}`, [phone]);
  if (!rows[0]) return null;
  void keep(phone, Promise.resolve(split(rows[0])));
  return rows[0];
}

/** How many turns one person can take in the demo, by text and on their board together. Game masters are exempt. */
export const TURN_CAP = Number(process.env.LEPPY_TURN_CAP ?? 40);
/** What a person past the cap is told, by text or on their board. */
export const OVER_CAP = "That's the limit for one person in this demo. Thanks for trying Leppy!";

/** The one of five jobs a person holds. A regional manager with no department (older rows) counts as neither here. */
export function jobOf(user: Pick<User, "role" | "dept_cd">): Job | null {
  if (user.role === "store_manager") return "store_manager";
  if (user.role === "dept_manager") return user.dept_cd === "DLI" ? "deli_manager" : "produce_manager";
  if (user.dept_cd === "PRD") return "produce_regional_manager";
  if (user.dept_cd === "DLI") return "deli_regional_manager";
  return null;
}

// The groups of jobs that agent/tools/shown_to.ts and agent/instructions/who.ts
// describe their audiences with.
export const AT_A_STORE: readonly Job[] = ["produce_manager", "deli_manager", "store_manager"];
export const DEPARTMENT_MANAGERS: readonly Job[] = ["produce_manager", "deli_manager"];
export const REGIONAL: readonly Job[] = ["produce_regional_manager", "deli_regional_manager"];
export const PRODUCE_ONLY: readonly Job[] = ["produce_manager", "produce_regional_manager"];
export const DELI: readonly Job[] = ["deli_manager", "store_manager", "deli_regional_manager"];
export const DELI_AT_A_STORE: readonly Job[] = ["deli_manager", "store_manager"];
export const DELI_REGIONAL: readonly Job[] = ["deli_regional_manager"];
