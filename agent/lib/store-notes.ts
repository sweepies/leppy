import { allStores, span } from "./claims";
import { leppy, leppyTx, type Row } from "./db";
import { NotAllowed, requireRole, type User } from "./identity";

// Store know-how: durable tips about how one store works ("cooler 2 freezes
// lettuce on the top shelf"), kept against the store and department so they
// outlive the person who knew them. A note never carries a phone number or a
// name: it is attributed by the author's job at the time.

const MIN_LENGTH = 15;
const MAX_LENGTH = 240;
const MAX_PER_HOUR = 5;
const LIST_LIMIT = 8;
const WELCOME_LIMIT = 2;

const DEPT_WORD: Record<string, string> = { PRD: "produce", DLI: "deli" };

/** A person's job in two words, as stored on a note: 'produce manager', 'store manager'. */
function jobOf(u: Pick<User, "role" | "dept_cd">): string {
  if (u.role === "store_manager") return "store manager";
  if (u.role === "regional_manager") return `${u.dept_cd ? `${DEPT_WORD[u.dept_cd]} ` : ""}regional manager`;
  return `${DEPT_WORD[u.dept_cd ?? ""] ?? "department"} manager`;
}

interface Note {
  id: string;
  str_nbr: number;
  dept_cd: string | null;
  topic: string;
  note: string;
  added_by: string | null;
  added_role: string;
  age_s: number;
  retired_at: string | null;
  retired_s: number | null;
  // The author's job and store now, to tell "the store manager" from "a previous store manager".
  author_role: User["role"] | null;
  author_dept: string | null;
  author_store: number | null;
}

const NOTE_COLUMNS = `n.id, n.str_nbr, n.dept_cd, n.topic, n.note, n.added_by, n.added_role, n.retired_at,
  extract(epoch from now() - n.added_at)::float as age_s,
  extract(epoch from now() - n.retired_at)::float as retired_s,
  a.role as author_role, a.dept_cd as author_dept, a.str_nbr as author_store`;
const NOTE_FROM = "from store_notes n left join users a on a.id = n.added_by";

/** Who a note came from, as the reader should hear it. Never a name or a number. */
function attribution(n: Note, reader: User): string {
  if (n.added_by && n.added_by === reader.id) return "you";
  const stillThere = n.author_role !== null && Number(n.author_store) === Number(n.str_nbr) && jobOf({ role: n.author_role, dept_cd: n.author_dept as User["dept_cd"] }) === n.added_role;
  if (!stillThere) return `a previous ${n.added_role}`;
  // Several people can hold the same job at a store in the demo.
  return jobOf(reader) === n.added_role && Number(reader.str_nbr) === Number(n.str_nbr) ? `another ${n.added_role}` : `the ${n.added_role}`;
}

function view(n: Note, reader: User): Row {
  return {
    note_id: Number(n.id),
    topic: n.topic,
    note: n.note,
    about: n.dept_cd ? DEPT_WORD[n.dept_cd] : "whole store",
    from: attribution(n, reader),
    added: `${span(n.age_s)} ago`,
  };
}

async function storeLabel(strNbr: number): Promise<string> {
  return (await allStores()).get(Number(strNbr))?.name ?? `store ${strNbr}`;
}

// ---------------------------------------------------------------------------
// Saving a note.
// ---------------------------------------------------------------------------

export interface RememberInput { note: string; topic: string; department?: "produce" | "deli" | "store" }

/**
 * Save a tip for the caller's store. A department manager's tip belongs to
 * their department; a store manager's is store-wide unless they name a
 * department. The same words as an active note at that store save nothing.
 */
export async function rememberForStore(user: User, input: RememberInput): Promise<Row> {
  requireRole(user, "dept_manager", "store_manager");
  const note = input.note.replace(/\s+/g, " ").trim();
  const topic = input.topic.toLowerCase().replace(/[^a-z ]+/g, "").trim().split(" ")[0] || "general";
  if (note.length < MIN_LENGTH) return { ok: false, problem: `That is too short to be useful to the next person (${note.length} characters). Restate the tip as one full sentence of at least ${MIN_LENGTH} characters that makes sense on its own.` };
  if (note.length > MAX_LENGTH) return { ok: false, problem: `That is too long (${note.length} characters). Restate the tip as one sentence of at most ${MAX_LENGTH} characters.` };
  // Seven or more digits in a row, allowing the usual separators, reads as a phone number.
  if (/(?:\d[\s().-]*){7,}/.test(note)) return { ok: false, problem: "Leave phone numbers out of a store tip. Restate it without the number." };

  const asked = input.department === "produce" ? "PRD" : input.department === "deli" ? "DLI" : null;
  if (user.role === "dept_manager" && asked && asked !== user.dept_cd) {
    throw new NotAllowed(`A ${jobOf(user)} can only save tips for their own department. The store manager can save one for ${input.department}.`);
  }
  const dept = user.role === "dept_manager" ? user.dept_cd : asked;
  const store = await storeLabel(user.str_nbr!);

  const outcome = await leppyTx(async (q) => {
    // Two saves for one store take turns, so a double tap finds the first row.
    await q("select pg_advisory_xact_lock(hashtext($1))", [`store_notes:${user.org_id}:${user.str_nbr}`]);
    const [existing] = await q<Note>(
      `select ${NOTE_COLUMNS} ${NOTE_FROM}
       where n.org_id = $1 and n.str_nbr = $2 and n.retired_at is null
         and n.note_key = btrim(regexp_replace(lower($3), '[^a-z0-9]+', ' ', 'g'))`,
      [user.org_id, user.str_nbr, note],
    );
    if (existing) return { existing };
    const [{ recent }] = await q<{ recent: string }>("select count(*) as recent from store_notes where added_by = $1 and added_at > now() - interval '1 hour'", [user.id]);
    if (Number(recent) >= MAX_PER_HOUR) return { limited: true as const };
    const [row] = await q<{ id: string }>(
      "insert into store_notes (org_id, str_nbr, dept_cd, topic, note, added_by, added_role) values ($1, $2, $3, $4, $5, $6, $7) returning id",
      [user.org_id, user.str_nbr, dept, topic, note, user.id, jobOf(user)],
    );
    return { id: row!.id };
  });

  if ("limited" in outcome) return { ok: false, problem: `This person has saved ${MAX_PER_HOUR} tips in the last hour, which is the most allowed. Nothing was saved; they can add more later.` };
  if ("existing" in outcome) {
    const e = outcome.existing!;
    return {
      ok: true,
      saved: false,
      repeat: true,
      already_saved: view(e, user),
      say: `That tip is already saved for ${store}: ${attribution(e, user)} added it ${span(e.age_s)} ago. Nothing new was saved.`,
    };
  }
  const who = dept ? `${DEPT_WORD[dept]} manager` : "manager";
  return {
    ok: true,
    saved: true,
    note_id: Number(outcome.id),
    store,
    about: dept ? DEPT_WORD[dept] : "whole store",
    topic,
    note,
    say: `Saved for ${store}. The next ${who} to start there is told it.`,
  };
}

// ---------------------------------------------------------------------------
// Reading and retiring notes.
// ---------------------------------------------------------------------------

/** The store whose notes a person may read: their own, or for a regional manager one they name in their region. */
async function readableStore(user: User, asked: number | undefined): Promise<number | { ok: false; problem: string; stores?: Row[] }> {
  const stores = await allStores();
  if (user.role === "regional_manager") {
    const mine = [...stores.values()].filter((s) => s.rgn_cd === user.rgn_cd);
    if (asked === undefined) return { ok: false, problem: "Which store? A regional manager reads one store's tips at a time.", stores: mine.map((s) => ({ number: s.number, name: s.name })) };
    if (!mine.some((s) => s.number === asked)) throw new NotAllowed(`Store ${asked} is not in this regional manager's region. Their stores are ${mine.map((s) => `${s.number} (${s.name})`).join(", ")}.`);
    return asked;
  }
  if (asked !== undefined && asked !== Number(user.str_nbr)) throw new NotAllowed(`This person can only read the tips for their own store, ${stores.get(Number(user.str_nbr))?.name ?? user.str_nbr}.`);
  return Number(user.str_nbr);
}

/** The active notes a person may read at a store, newest first. */
export async function storeKnowHow(user: User, input: { store?: number; about?: string }): Promise<Row> {
  const strNbr = await readableStore(user, input.store);
  if (typeof strNbr !== "number") return strNbr;
  const word = input.about?.trim().toLowerCase() || null;
  // A department manager, and a regional manager at one of their stores, read
  // their own department's and the store-wide notes. A store manager reads all.
  const dept = user.role === "store_manager" ? null : user.dept_cd;
  const notes = await leppy<Note>(
    `select ${NOTE_COLUMNS} ${NOTE_FROM}
     where n.org_id = $1 and n.str_nbr = $2 and n.retired_at is null
       and ($3::text is null or n.dept_cd is null or n.dept_cd = $3)
       and ($4::text is null or n.topic = $4 or position($4 in lower(n.note)) > 0)
     order by n.added_at desc, n.id desc limit ${LIST_LIMIT + 1}`,
    [user.org_id, strNbr, dept, word],
  );
  const store = await storeLabel(strNbr);
  return {
    ok: true,
    store,
    notes: notes.slice(0, LIST_LIMIT).map((n) => view(n, user)),
    more: notes.length > LIST_LIMIT ? "There are older tips too. Ask about a topic, such as cooler or receiving, to narrow it." : undefined,
    none: notes.length ? undefined : word ? `No tips about "${word}" are saved for ${store}.` : `No tips are saved for ${store} yet.`,
  };
}

/** Retire a note. The store manager of that store or the note's own author may; retiring twice changes nothing. */
export async function retireNote(user: User, noteId: number): Promise<Row> {
  const [n] = await leppy<Note>(`select ${NOTE_COLUMNS} ${NOTE_FROM} where n.org_id = $1 and n.id = $2`, [user.org_id, noteId]);
  if (!n) return { ok: false, problem: `There is no tip number ${noteId}. Call store_know_how without retire to see the tips and their numbers.` };
  const own = n.added_by !== null && n.added_by === user.id;
  const storeManagerHere = user.role === "store_manager" && Number(user.str_nbr) === Number(n.str_nbr);
  if (!own && !storeManagerHere) throw new NotAllowed("Only the store manager of that store, or the person who added the tip, can retire it.");
  if (n.retired_at) return { ok: true, retired: false, already_retired: true, note: n.note, say: `That tip was already retired ${span(n.retired_s ?? 0)} ago. Nothing changed.` };
  const won = await leppy("update store_notes set retired_at = now(), retired_by = $2 where id = $1 and retired_at is null returning id", [n.id, user.id]);
  if (!won.length) return { ok: true, retired: false, already_retired: true, note: n.note, say: "That tip was retired a moment ago by someone else. Nothing changed." };
  return { ok: true, retired: true, note_id: Number(n.id), note: n.note, say: "Retired. New people at the store are no longer told it." };
}

// ---------------------------------------------------------------------------
// The welcome.
// ---------------------------------------------------------------------------

/**
 * Up to two tips for a person starting at a store, as finished sentences:
 * "Tip from a previous produce manager here: keep romaine off the top shelf
 * of cooler 2, it freezes." Their own department's notes come before the
 * store-wide ones, and their own notes are left out. Never throws: a welcome
 * goes ahead without tips.
 */
export async function knowHowForWelcome(user: User): Promise<string[]> {
  if (!user.str_nbr) return [];
  try {
    const dept = user.role === "dept_manager" ? user.dept_cd : null;
    const notes = await leppy<Note>(
      `select ${NOTE_COLUMNS} ${NOTE_FROM}
       where n.org_id = $1 and n.str_nbr = $2 and n.retired_at is null
         and ($3::text is null or n.dept_cd is null or n.dept_cd = $3)
         and n.added_by is distinct from $4::bigint
       order by (n.dept_cd is null), n.added_at desc, n.id desc limit ${WELCOME_LIMIT}`,
      [user.org_id, user.str_nbr, dept, user.id],
    );
    return notes.map((n) => {
      // After the colon an ordinary first word reads better in lower case; a
      // name such as "Earthy Boys" (two capitalised words) is left alone.
      const text = /^[A-Z][a-z]+ [a-z]/.test(n.note) ? n.note.charAt(0).toLowerCase() + n.note.slice(1) : n.note;
      return `Tip from ${attribution(n, user)} here: ${/[.!?]$/.test(text) ? text : `${text}.`}`;
    });
  } catch (e) {
    console.error("knowHowForWelcome failed:", e);
    return [];
  }
}
