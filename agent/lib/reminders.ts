import { legacy, leppy, leppyTx, type Row } from "./db";
import { storeName, titleCase } from "./claims";
import { NotAllowed, type User } from "./identity";
import { prettyItem, scopeOf, storeInScope, storyDay } from "./legacy-data";
import { notifyUser } from "./notify";

// Reminders: a text Leppy sends a person later because they asked for it.
//
// There are two kinds. A timer ("remind me in 10 to call the driver") is due
// after that many real minutes. An event reminder ("remind me before the
// truck") is tied to something on the store's schedule in the customer's
// data: a delivery or a catering pickup, at a time of day in the story.
//
// The clock (tickReminders, called about once a minute) sends whatever is
// due. No model is involved: the body stored on the row is the finished text.

// The story's clock always reads 09:45 when a person sets a reminder.
const STORY_NOW_MINUTES = 9 * 60 + 45;

// The demo lasts minutes, but its story is a whole delivery morning: the
// truck is due at 10:00 and the catering pickup at 11:30. So that a reminder
// for one of today's events can be seen arriving, story minutes pass this
// many times faster than real minutes: an event 75 story minutes away is due
// in 5 real minutes. Only today's events are compressed. A reminder for a
// later day waits the full real time, so it does not fire during a demo.
// Nothing a person reads mentions this: every text speaks in story time.
export const STORY_MINUTES_PER_REAL_MINUTE = 15;

// The most reminders one person can have waiting.
const MAX_PENDING = 5;

// The clock ticks about once a minute, so a reminder is sent on the tick
// nearest its moment: one due within this many seconds goes out now instead
// of up to a minute late.
const SEND_EARLY_SECONDS = 20;

// How far ahead a catering pickup can be and still be offered.
const PICKUP_DAYS_AHEAD = 7;

export const REMINDER_EVENTS = ["delivery_today", "delivery_tomorrow", "catering_pickup"] as const;
export type ReminderEvent = (typeof REMINDER_EVENTS)[number];

export interface RemindInput {
  what?: string;
  in_minutes?: number;
  event?: ReminderEvent;
  minutes_before?: number;
  which?: string;
  str_nbr?: number;
}

type Problem = { ok: false; problem: string; [extra: string]: unknown };

// ---------------------------------------------------------------------------
// Words.
// ---------------------------------------------------------------------------

/** 1000 becomes "10:00" and 800 becomes "8:00". */
function clock(tm: number): string {
  return `${Math.floor(tm / 100)}:${String(tm % 100).padStart(2, "0")}`;
}

/** 75 becomes "1 hour 15 minutes". */
function minutesInWords(n: number): string {
  const h = Math.floor(n / 60);
  const m = n % 60;
  const parts = [h ? `${h} hour${h === 1 ? "" : "s"}` : "", m || !h ? `${m} minute${m === 1 ? "" : "s"}` : ""];
  return parts.filter(Boolean).join(" ");
}

/** Lower case with punctuation removed, for comparing two phrases. */
function plainKey(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** The phrase as it is stored: one line, no "to" in front, no full stop at the end. */
function tidyPhrase(s: string | undefined): string {
  return (s ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(remind me\s+)?to\s+/i, "")
    .replace(/[.!\s]+$/, "")
    .slice(0, 140);
}

/** 'SNDWCH PLTR LG X3' reads as '3 large sandwich platters'. */
function prettyCatering(desc: string): string {
  const parts = [...desc.trim().matchAll(/(.+?)\s+X(\d+)(?:\s+|$)/g)];
  if (!parts.length) return prettyItem(desc);
  return parts
    .map(([, name, count]) => {
      const words = prettyItem(name!).split(" ");
      // Size words come first in speech: "platter large" is a "large platter".
      const sizes: string[] = words.filter((w) => w === "large" || w === "small");
      const rest = words.filter((w) => !sizes.includes(w));
      return `${count} ${[...sizes, ...rest].join(" ")}${Number(count) === 1 ? "" : "s"}`;
    })
    .join(", ");
}

/** "tomorrow morning" or "on Monday afternoon" for a moment on a later day, given as minutes into that day. */
function dayInWords(offset: number, minutes: number): string {
  const part = minutes < 12 * 60 ? "morning" : minutes < 17 * 60 ? "afternoon" : "evening";
  if (offset === 1) return `tomorrow ${part}`;
  const weekday = new Intl.DateTimeFormat("en-CA", { weekday: "long", timeZone: "UTC" }).format(new Date(`${storyDay(offset).date}T00:00:00Z`));
  return `on ${weekday} ${part}`;
}

// ---------------------------------------------------------------------------
// The store's schedule: deliveries and catering pickups still to come.
// ---------------------------------------------------------------------------

interface StoryEvent {
  kind: "delivery" | "pickup";
  /** What the reminder is about, as stored on the row: 'po:900412', 'catering:77012'. */
  source: string;
  /** Days after the story's today. */
  day: number;
  date: string;
  /** Time of day as the legacy data holds it: 1130. */
  tm: number;
  /** The vendor or the customer. */
  who: string;
  /** " at Kitsilano (store 12)" in a regional manager's texts, otherwise empty. */
  place: string;
  /** "the 10:00 Earthy Boys Produce delivery" */
  label: string;
  /** What is on the order, for the reminder's text. */
  detail: string;
  /** Lower-case words a person might pick this event by. */
  words: string;
}

const minutesOfDay = (tm: number) => Math.floor(tm / 100) * 60 + (tm % 100);

/** Whether an event is still ahead of the story's 09:45. */
const stillToCome = (e: { day: number; tm: number }) => e.day > 0 || minutesOfDay(e.tm) > STORY_NOW_MINUTES;

/** The departments whose schedule a person follows: their own, or both for a store manager. */
const departmentsOf = (user: User) => (user.dept_cd ? [user.dept_cd] : ["PRD", "DLI"]);

const departmentWord = (user: User) => (user.dept_cd === "PRD" ? "produce " : user.dept_cd === "DLI" ? "deli " : "");

/** Open purchase orders due at a store on one day, with the lines for the given departments. */
async function deliveriesDue(store: number, day: number, depts: string[], at: string): Promise<StoryEvent[]> {
  const d = storyDay(day);
  const rows = await legacy(
    `select h.po_nbr, h.exp_dlvr_tm, v.vnd_nm, i.itm_desc, d.ord_qty
     from legacy.po_hdr h
     join legacy.vnd_mstr v using (vnd_id)
     join legacy.po_dtl d using (po_nbr)
     join legacy.itm_mstr i using (itm_nbr)
     where h.str_nbr = $1 and h.exp_dlvr_dt = $2 and h.stat_cd = 'O' and h.exp_dlvr_tm is not null and i.dept_cd = any($3)
     order by h.exp_dlvr_tm, h.po_nbr, d.ln_nbr`,
    [store, d.yyyymmdd, depts],
  );
  const orders = new Map<string, { tm: number; who: string; cases: number; lines: string[] }>();
  for (const r of rows) {
    const po = String(r.po_nbr);
    if (!orders.has(po)) orders.set(po, { tm: Number(r.exp_dlvr_tm), who: titleCase(String(r.vnd_nm).trim()), cases: 0, lines: [] });
    const o = orders.get(po)!;
    o.cases += Number(r.ord_qty);
    // The pack size ("3ct", "1lb") is dropped: on the dock it is "15 romaine hearts".
    o.lines.push(`${Number(r.ord_qty)} ${prettyItem(String(r.itm_desc)).replace(/\s+\d+\s?(ct|lb|pc|oz|pk)$/, "")}`);
  }
  return [...orders.entries()].map(([po, o]) => {
    const shown = o.lines.slice(0, 6).join(", ") + (o.lines.length > 6 ? ` and ${o.lines.length - 6} more` : "");
    return {
      kind: "delivery" as const,
      source: `po:${po}`,
      day,
      date: d.date,
      tm: o.tm,
      who: o.who,
      place: at,
      label: `the ${clock(o.tm)} ${o.who} delivery${at}`,
      detail: `${shown} (${o.cases} case${o.cases === 1 ? "" : "s"})`,
      words: plainKey(`${o.who} ${clock(o.tm)} delivery truck order ${o.lines.join(" ")}`),
    };
  });
}

/** Catering orders still open at a store, from the story's today onwards, for the given departments. */
async function pickupsDue(store: number, depts: string[], at: string): Promise<StoryEvent[]> {
  const rows = await legacy(
    `select ord_nbr, cust_nm, pkup_dt, pkup_tm, ord_desc, ord_amt
     from legacy.ctrg_ord
     where str_nbr = $1 and pkup_dt between $2 and $3 and stat_cd = 'O' and dept_cd = any($4)
     order by pkup_dt, pkup_tm, ord_nbr`,
    [store, storyDay(0).yyyymmdd, storyDay(PICKUP_DAYS_AHEAD).yyyymmdd, depts],
  );
  const days = new Map(Array.from({ length: PICKUP_DAYS_AHEAD + 1 }, (_, i) => [storyDay(i).yyyymmdd, i]));
  return rows.map((r) => {
    const day = days.get(Number(r.pkup_dt)) ?? 0;
    const tm = Number(r.pkup_tm);
    const who = titleCase(String(r.cust_nm).trim());
    const order = prettyCatering(String(r.ord_desc));
    return {
      kind: "pickup" as const,
      source: `catering:${r.ord_nbr}`,
      day,
      date: storyDay(day).date,
      tm,
      who,
      place: at,
      label: `the ${clock(tm)} ${who} pickup${at}`,
      detail: `${order}, $${Number(r.ord_amt).toFixed(2)}`,
      words: plainKey(`${who} ${clock(tm)} catering pickup ${order}`),
    };
  });
}

/** An event as one phrase with its day: "the 8:00 Fraser Valley Growers delivery, tomorrow morning". */
const withDay = (e: StoryEvent) => (e.day === 0 ? `${e.label}, today` : `${e.label}, ${dayInWords(e.day, minutesOfDay(e.tm))}`);

/** Keep the events whose words contain every word the person used to pick one. */
function pick(events: StoryEvent[], which: string | undefined): StoryEvent[] {
  const tokens = plainKey(which ?? "")
    .split(" ")
    .filter((t) => t && !["the", "a", "one", "from", "for", "order", "delivery", "pickup", "truck"].includes(t));
  if (!tokens.length) return events;
  return events.filter((e) => tokens.every((t) => e.words.split(" ").some((w) => w === t || w.startsWith(t))));
}

/**
 * The one event a person means, or a plain refusal that lists what there is.
 * A regional manager has no store of their own, so they name one in their region.
 */
async function findEvent(user: User, input: RemindInput): Promise<StoryEvent | Problem> {
  const scope = await scopeOf(user);
  const store = storeInScope(scope, input.str_nbr);
  if (store === null) {
    return { ok: false, problem: `Which store? A regional manager has to name one of their own: ${scope.stores.map((s) => `${s.number} (${storeName(s.name)})`).join(", ")}.` };
  }
  // A regional manager's texts name the store. Everyone else has only one.
  const named = scope.stores.find((s) => s.number === store);
  const at = scope.level === "region" ? ` at ${storeName(named?.name ?? "")} (store ${store})` : "";
  const where = `store ${store}`;
  const depts = departmentsOf(user);
  const dept = departmentWord(user);

  const [today, tomorrow, pickups] = await Promise.all([deliveriesDue(store, 0, depts, at), deliveriesDue(store, 1, depts, at), pickupsDue(store, depts, at)]);
  const everything = [...today, ...tomorrow, ...pickups].filter(stillToCome);
  const whatThereIs = everything.length ? `What is coming up: ${everything.slice(0, 6).map(withDay).join("; ")}.` : `Nothing else is on the schedule for ${where} either.`;

  let candidates: StoryEvent[];
  let none: string;
  if (input.event === "delivery_today") {
    candidates = today.filter(stillToCome);
    none = `No ${dept}delivery is still due at ${where} today.`;
  } else if (input.event === "delivery_tomorrow") {
    candidates = tomorrow;
    none = `No ${dept}delivery is due at ${where} tomorrow.`;
  } else {
    const upcoming = pickups.filter(stillToCome);
    const todays = upcoming.filter((e) => e.day === 0);
    // With no words to pick by, "the catering pickup" means today's when there is one.
    candidates = input.which?.trim() || !todays.length ? upcoming : todays;
    none = `No ${dept}catering pickup is coming up at ${where}.`;
  }
  if (!candidates.length) return { ok: false, problem: `${none} ${whatThereIs}` };

  const matched = pick(candidates, input.which);
  if (!matched.length) return { ok: false, problem: `Nothing matches "${input.which}". There is: ${candidates.slice(0, 6).map(withDay).join("; ")}.` };
  if (matched.length > 1) return { ok: false, problem: `There are ${matched.length}. Ask which one they mean: ${matched.slice(0, 6).map(withDay).join("; ")}.` };
  return matched[0]!;
}

// ---------------------------------------------------------------------------
// Setting a reminder.
// ---------------------------------------------------------------------------

interface Planned {
  kind: "timer" | ReminderEvent;
  /** Real seconds from now until it is due. */
  seconds: number;
  /** The finished text the clock sends. */
  body: string;
  /** The finished sentence Leppy says now. */
  confirmation: string;
  what: string | null;
  source: string | null;
  minutesBefore: number | null;
  eventLabel: string | null;
  eventDate: string | null;
  firesAtOnce: boolean;
}

/** Work out when an event reminder is due in real time and what it will say, in story time. */
function planEvent(event: ReminderEvent, e: StoryEvent, askedBefore: number | undefined, what: string): Planned {
  // "Before the truck" with no number means a quarter of an hour; a pickup needs longer to get ready for.
  const before = askedBefore ?? (e.kind === "delivery" ? 15 : 30);
  const storyMinutesToEvent = e.day * 1440 + minutesOfDay(e.tm) - STORY_NOW_MINUTES;
  const storyMinutesToReminder = storyMinutesToEvent - before;
  // A moment that has already come is not refused: the reminder goes out on the next tick.
  const firesAtOnce = storyMinutesToReminder <= 0;
  const lead = firesAtOnce ? storyMinutesToEvent : before;
  const seconds = firesAtOnce ? 0 : e.day === 0 ? Math.round((storyMinutesToReminder * 60) / STORY_MINUTES_PER_REAL_MINUTE) : storyMinutesToReminder * 60;

  const time = clock(e.tm);
  const when = lead > 0 ? `at ${time}, in ${minutesInWords(lead)}` : `now, at ${time}`;
  const head = e.kind === "delivery" ? `${e.who} is due${e.place} ${when}` : `the ${e.who} pickup${e.place} is ${when}`;
  const body = `Reminder: ${head}: ${e.detail}.${what ? ` Your note: ${what}.` : ""}`;

  let confirmation: string;
  if (firesAtOnce) {
    const label = e.label.charAt(0).toUpperCase() + e.label.slice(1);
    confirmation = `${label} is only ${minutesInWords(storyMinutesToEvent)} away, so I'll text you the reminder right away.`;
  } else if (e.day > 0) {
    confirmation = `Done. I'll remind you ${dayInWords(e.day, minutesOfDay(e.tm) - before)}, ${before > 0 ? `${minutesInWords(before)} before ${e.label}` : `when ${e.label} is due`}.`;
  } else {
    confirmation = before > 0 ? `Done. I'll text you ${minutesInWords(before)} before ${e.label}.` : `Done. I'll text you when ${e.label} is due.`;
  }
  return { kind: event, seconds, body, confirmation, what: what || null, source: e.source, minutesBefore: before, eventLabel: e.label, eventDate: e.date, firesAtOnce };
}

interface PendingRow extends Row {
  id: string;
  kind: string;
  what: string | null;
  what_key: string | null;
  source: string | null;
  minutes_before: number | null;
  event_label: string | null;
  event_date: string | null;
  seconds_left: string;
}

const PENDING_COLUMNS = "id, kind, what, what_key, source, minutes_before, event_label, event_date::text as event_date, extract(epoch from (due_at - now())) as seconds_left";

/** When a waiting reminder will arrive, in words. */
function whenInWords(r: PendingRow): string {
  const left = Number(r.seconds_left);
  if (r.kind === "timer") {
    if (left < 45) return "any moment now";
    const minutes = Math.max(1, Math.round(left / 60));
    return minutes >= 90 ? `in about ${Math.round(minutes / 60)} hours` : `in about ${minutes} minute${minutes === 1 ? "" : "s"}`;
  }
  const before = Number(r.minutes_before ?? 0);
  const rel = before > 0 ? `${minutesInWords(before)} before ${r.event_label}` : `when ${r.event_label} is due`;
  if (left <= 0) return `any moment now, for ${r.event_label}`;
  const today = storyDay(0).date;
  if (r.event_date && r.event_date > today) return `${r.event_date === storyDay(1).date ? "tomorrow" : `on ${r.event_date}`}, ${rel}`;
  return rel;
}

/** A waiting reminder as the model sees it. The id is for passing back, never for showing. */
const shown = (r: PendingRow) => ({ id: Number(r.id), what: r.what ?? r.event_label, when: whenInWords(r) });

/** Run a piece of reminder work and turn anything unexpected into a plain sentence. */
export async function safely<T>(fn: () => Promise<T>): Promise<T | Problem> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof NotAllowed) throw e;
    console.error("reminders failed:", e);
    return { ok: false, problem: "Reminders could not be reached just now. Try once more; if it fails again, say the reminder was not set." };
  }
}

/**
 * Set a reminder for the person, or return the one they already have.
 * Safe to call again with the same input: a repeat creates nothing.
 */
export async function createReminder(user: User, input: RemindInput) {
  const what = tidyPhrase(input.what);
  const timed = input.in_minutes !== undefined && input.in_minutes !== null;
  if (timed === Boolean(input.event)) return { ok: false, problem: "Give either in_minutes or an event, not both and not neither. If the person did not say when, ask them." } satisfies Problem;

  let plan: Planned;
  if (timed) {
    if (!what) return { ok: false, problem: "Ask what they want to be reminded of." } satisfies Problem;
    const minutes = Math.round(input.in_minutes!);
    plan = {
      kind: "timer",
      seconds: minutes * 60,
      body: `Reminder: ${what}.`,
      confirmation: `Done. I'll text you in ${minutesInWords(minutes)}: ${what}.`,
      what,
      source: null,
      minutesBefore: null,
      eventLabel: null,
      eventDate: null,
      firesAtOnce: false,
    };
  } else {
    const found = await findEvent(user, input);
    if ("ok" in found) return found;
    plan = planEvent(input.event!, found, input.minutes_before, what);
  }

  return leppyTx(async (q) => {
    // One person's reminders are set one at a time, so a double tap cannot
    // slip two of the same past the checks below.
    await q("select pg_advisory_xact_lock(hashtext('reminders'), $1::int)", [Number(BigInt(user.id) % 2147483647n)]);
    const pending = await q<PendingRow>(`select ${PENDING_COLUMNS} from reminders where user_id = $1 and sent_at is null and cancelled_at is null order by due_at, id`, [user.id]);

    // The same reminder again: a timer with the same words due within two
    // minutes of this one, or the same event with the same lead time.
    const same = pending.find((r) =>
      plan.kind === "timer"
        ? r.kind === "timer" && r.what_key === plainKey(what) && Math.abs(Number(r.seconds_left) - plan.seconds) <= 120
        : r.source === plan.source && Number(r.minutes_before) === plan.minutesBefore,
    );
    if (same) {
      const when = whenInWords(same);
      return {
        ok: true,
        already_set: true,
        id: Number(same.id),
        confirmation: same.kind === "timer" ? `You already have that one waiting: I'll text you ${when}: ${same.what}.` : `You already have that one waiting: I'll text you ${when}.`,
      };
    }
    if (pending.length >= MAX_PENDING) {
      return { ok: false, problem: `They already have ${MAX_PENDING} reminders waiting, which is the most Leppy keeps for one person. Nothing was set. Offer to cancel one of these first.`, waiting: pending.map(shown) } satisfies Problem;
    }
    const [row] = await q<{ id: string }>(
      `insert into reminders (user_id, due_at, body, source, kind, what, what_key, minutes_before, event_label, event_date)
       values ($1, now() + $2 * interval '1 second', $3, $4, $5, $6, $7, $8, $9, $10)
       returning id`,
      [user.id, plan.seconds, plan.body, plan.source, plan.kind, plan.what, plan.what ? plainKey(plan.what) : null, plan.minutesBefore, plan.eventLabel, plan.eventDate],
    );
    return { ok: true, already_set: false, id: Number(row!.id), confirmation: plan.confirmation, waiting_now: pending.length + 1 };
  });
}

// ---------------------------------------------------------------------------
// Listing and cancelling.
// ---------------------------------------------------------------------------

export async function listReminders(user: User) {
  const pending = await leppy<PendingRow>(`select ${PENDING_COLUMNS} from reminders where user_id = $1 and sent_at is null and cancelled_at is null order by due_at, id`, [user.id]);
  return { ok: true, count: pending.length, waiting: pending.map(shown), say: pending.length ? undefined : "No reminders are waiting." };
}

const FILLER = ["the", "a", "my", "that", "this", "one", "reminder", "reminders", "about", "to", "for", "it", "please"];

/**
 * Cancel one waiting reminder, picked by its id or by words from it. Cancelling
 * one that is already cancelled, or that has already gone out, changes nothing
 * and says so. "all" cancels every waiting one.
 */
export async function cancelReminder(user: User, asked: string) {
  const words = asked.trim();
  type Any = PendingRow & { sent_at: Date | null; cancelled_at: Date | null };
  // Recent ones are read too, so a repeat of a cancel can be told what happened.
  const rows = await leppy<Any>(
    `select ${PENDING_COLUMNS}, sent_at, cancelled_at from reminders
     where user_id = $1 and (coalesce(sent_at, cancelled_at) is null or coalesce(sent_at, cancelled_at) > now() - interval '1 day')
     order by due_at, id`,
    [user.id],
  );
  const pending = rows.filter((r) => !r.sent_at && !r.cancelled_at);
  const name = (r: PendingRow) => r.what ?? r.event_label ?? "that reminder";

  const cancel = async (targets: Any[]) => {
    const done = await leppy<{ id: string }>("update reminders set cancelled_at = now() where id = any($1::bigint[]) and user_id = $2 and sent_at is null and cancelled_at is null returning id", [targets.map((t) => t.id), user.id]);
    const ids = new Set(done.map((d) => String(d.id)));
    const cancelled = targets.filter((t) => ids.has(String(t.id)));
    // One the clock sent in the same moment is not cancelled, and is reported as sent.
    const missed = targets.filter((t) => !ids.has(String(t.id)));
    return {
      ok: true,
      cancelled: cancelled.map(name),
      already_went_out: missed.length ? missed.map(name) : undefined,
      still_waiting: pending.filter((p) => !targets.includes(p)).map(shown),
    };
  };

  if (/^all$/i.test(words) || /^(all|every)\b/i.test(words)) {
    if (!pending.length) return { ok: true, cancelled: [], say: "No reminders were waiting, so nothing changed." };
    return cancel(pending);
  }

  const alreadyDone = (r: Any) => ({
    ok: true,
    cancelled: [],
    say: r.cancelled_at ? `"${name(r)}" was already cancelled. Nothing changed.` : `"${name(r)}" has already gone out, so there was nothing to cancel.`,
  });

  if (/^\d+$/.test(words)) {
    const byId = rows.find((r) => String(r.id) === words);
    if (byId) return byId.sent_at || byId.cancelled_at ? alreadyDone(byId) : cancel([byId]);
  }

  const tokens = plainKey(words)
    .split(" ")
    .filter((t) => t && !FILLER.includes(t));
  const haystack = (r: PendingRow) => plainKey(`${r.what ?? ""} ${r.event_label ?? ""} ${r.kind === "timer" ? "timer" : r.kind.startsWith("delivery") ? "truck order" : "catering"}`).split(" ");
  const matches = (r: PendingRow) => tokens.every((t) => haystack(r).some((w) => w === t || w.startsWith(t)));

  // "Cancel that" with nothing to pick by means the only one waiting, when there is only one.
  const hits = tokens.length ? pending.filter(matches) : pending;
  if (hits.length === 1) return cancel(hits);
  if (hits.length > 1) return { ok: false, problem: "More than one reminder fits. Ask which one they mean. Nothing was cancelled.", could_be: hits.map(shown) } satisfies Problem;

  const finished = tokens.length ? rows.filter((r) => (r.sent_at || r.cancelled_at) && matches(r)) : [];
  if (finished.length) return alreadyDone(finished[finished.length - 1]!);
  return { ok: false, problem: pending.length ? `No waiting reminder matches "${words}". Nothing was cancelled.` : "No reminders are waiting, so there is nothing to cancel.", waiting: pending.map(shown) } satisfies Problem;
}

// ---------------------------------------------------------------------------
// The clock, and what to offer a newcomer.
// ---------------------------------------------------------------------------

/**
 * One pass of the clock: send every reminder that is due. The update claims
 * each row before it is sent, so two ticks that overlap cannot both send one.
 * notifyUser holds a text the send cap refuses and it is read out on the
 * person's next turn, so a claimed reminder is never lost. Returns how many
 * were texted. Never throws.
 */
export async function tickReminders(): Promise<number> {
  try {
    const due = await leppy<{ id: string; user_id: string; body: string }>(
      `update reminders set sent_at = now()
       where sent_at is null and cancelled_at is null and due_at <= now() + $1 * interval '1 second'
       returning id, user_id, body`,
      [SEND_EARLY_SECONDS],
    );
    let texted = 0;
    for (const r of due.sort((a, b) => Number(a.id) - Number(b.id))) {
      try {
        const res = await notifyUser(r.user_id, { kind: "reminder", ref: `reminder:${r.id}`, body: r.body });
        if (res.texted) texted++;
      } catch (e) {
        console.error(`reminder ${r.id} could not be sent:`, e);
        // Give the row back so the next tick tries again. notifyUser refuses a
        // second record for the same reminder, so a retry cannot text twice.
        await leppy("update reminders set sent_at = null where id = $1", [r.id]).catch(() => {});
      }
    }
    return texted;
  } catch (e) {
    console.error("reminder clock failed:", e);
    return 0;
  }
}

export interface StandingReminder {
  /** The question to put to the person, word for word. */
  offer: string;
  /** What to pass to remind_me if they say yes. */
  event: ReminderEvent;
  which: string;
}

/**
 * What a person in this job at this store would want a nudge about today,
 * with nothing set up by them: today's delivery for produce and store
 * managers, today's catering pickup for deli and store managers. Each is a
 * question ready to ask. Nothing is created, and one they already have a
 * reminder for is left out. A regional manager has no store, so gets none.
 * Never throws.
 */
export async function standingRemindersFor(user: User): Promise<StandingReminder[]> {
  try {
    if (user.role === "regional_manager" || !user.str_nbr) return [];
    const store = Number(user.str_nbr);
    const depts = departmentsOf(user);
    const [deliveries, pickups, have] = await Promise.all([
      depts.includes("PRD") ? deliveriesDue(store, 0, ["PRD"], "") : [],
      depts.includes("DLI") ? pickupsDue(store, ["DLI"], "") : [],
      leppy<{ source: string }>("select source from reminders where user_id = $1 and sent_at is null and cancelled_at is null and source is not null", [user.id]),
    ]);
    const taken = new Set(have.map((h) => h.source));
    const out: StandingReminder[] = [];
    for (const [event, list] of [["delivery_today", deliveries], ["catering_pickup", pickups]] as const) {
      const next = list.find((e) => e.day === 0 && stillToCome(e) && !taken.has(e.source));
      if (next) out.push({ offer: `Want a reminder before ${next.label}?`, event, which: next.who });
    }
    return out;
  } catch (e) {
    console.error("standing reminders failed:", e);
    return [];
  }
}
