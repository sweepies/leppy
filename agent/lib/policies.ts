import { leppy, leppyTx, type Row } from "./db";
import { NotAllowed, describeRole, type User } from "./identity";
import { notifyUser } from "./notify";
import { allStores, deptName, list, span, type Store } from "./claims";
import { policyDocs, type PolicyDoc, type PolicySection } from "./policy-docs";

// The handbook and what happens around it: looking a rule up, announcing a
// change, hearing that it was read, and asking one question a few minutes
// later to learn whether it was understood. Every lookup is kept, without
// saying who asked, because what people ask is how head office learns where
// the handbook is silent or unclear.

const REPEAT_WINDOW_MINUTES = 10;
const CHECK_DELAY_MINUTES = 2;

const problem = (text: string, extra: Row = {}) => ({ ok: false as const, problem: text, ...extra });

// ---------------------------------------------------------------------------
// Words: turning a question and a section into comparable terms.
// ---------------------------------------------------------------------------

const STOP = new Set(
  "a an the and or but if of to in on at by for from with without about into over under is are was were be been am do does did can could may might should would will shall must have has had i me my we our us you your it its this that these those they them their there here what whats which who whom when where why how long much many any some all no not so than then too very just also get gets got need needs want wants allowed allow policy policies rule rules handbook freshymart store please tell say says there's another other one thing things".split(" "),
);

// Floor words and the handbook's words for the same thing.
const SYNONYMS: Record<string, string[]> = {
  temp: ["temperature"],
  temps: ["temperature"],
  fridge: ["cooler"],
  refrigerator: ["cooler"],
  warm: ["temperature"],
  reduce: ["markdown"],
  reduced: ["markdown"],
  sticker: ["markdown"],
  deadline: ["limit", "hour"],
  late: ["limit", "hour"],
  picture: ["photo"],
  pictures: ["photo"],
  rotten: ["mouldy", "slimy", "quality"],
  spoiled: ["mouldy", "slimy", "quality"],
  credit: ["claim"],
  broken: ["damage", "fail"],
  broke: ["fail"],
  stopped: ["fail"],
  failed: ["fail"],
  crushed: ["damage"],
  missing: ["short"],
  competitor: ["match"],
  borrow: ["transfer"],
  platter: ["catering"],
  platters: ["catering"],
  withdrawal: ["recall"],
  organics: ["organic"],
  cancel: ["cancellation"],
  refund: ["refund", "credit"],
};

function stem(word: string): string {
  let w = word;
  if (w.length > 4 && w.endsWith("ies")) w = `${w.slice(0, -3)}y`;
  else if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) w = w.slice(0, -1);
  const before = w;
  if (w.length > 5 && w.endsWith("ing")) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith("ed")) w = w.slice(0, -2);
  // 'shipped' and 'ship' meet at 'ship'.
  if (w !== before && /([b-df-hjkmnp-rtv-z])\1$/.test(w)) w = w.slice(0, -1);
  if (w.length > 4 && w.endsWith("e")) w = w.slice(0, -1);
  return w;
}

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/mark(?:ed|s|ing)?[\s-]+downs?/g, "markdown")
    .replace(/price[\s-]+match(?:ing|ed|es)?/g, "price match")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w && !STOP.has(w));
}

/** The terms a text is searched by. */
function terms(text: string): string[] {
  return words(text).map(stem);
}

/** A question's key words: each is a group of terms that mean the same thing. */
function queryGroups(text: string): string[][] {
  const seen = new Set<string>();
  const groups: string[][] = [];
  for (const w of words(text)) {
    const s = stem(w);
    if (seen.has(s)) continue;
    seen.add(s);
    groups.push([s, ...(SYNONYMS[w] ?? []).map(stem)]);
  }
  return groups;
}

interface Indexed {
  doc: PolicyDoc;
  section: PolicySection;
  heading: Set<string>;
  title: Set<string>;
  text: Map<string, number>;
}

const INDEX: Indexed[] = policyDocs.flatMap((doc) =>
  doc.sections.map((section) => {
    const text = new Map<string, number>();
    for (const t of terms(section.text)) text.set(t, (text.get(t) ?? 0) + 1);
    return { doc, section, heading: new Set(terms(section.heading)), title: new Set(terms(`${doc.title} ${doc.cite}`)), text };
  }),
);

// Rare terms count for more than ones every section uses.
const WEIGHT = new Map<string, number>();
for (const e of INDEX) for (const t of new Set([...e.heading, ...e.text.keys()])) WEIGHT.set(t, (WEIGHT.get(t) ?? 0) + 1);
for (const [t, n] of WEIGHT) WEIGHT.set(t, Math.log(1 + INDEX.length / n));

/** "Receiving 3.2" */
export function cite(doc: PolicyDoc, section?: string | null): string {
  return section ? `${doc.cite} ${section}` : doc.cite;
}

/** The policy a person named: by its short name, title, file name or number. */
export function findPolicy(name: string | undefined | null): PolicyDoc | null {
  if (!name) return null;
  const n = name.trim().toLowerCase();
  const byNumber = n.match(/^(\d+)(?:\.\d+)?$/);
  if (byNumber) return policyDocs.find((d) => d.number === Number(byNumber[1])) ?? null;
  const exact = policyDocs.find((d) => d.slug === n || d.cite.toLowerCase() === n || d.title.toLowerCase() === n);
  if (exact) return exact;
  const asked = new Set(terms(n));
  let best: PolicyDoc | null = null;
  let bestHits = 0;
  for (const d of policyDocs) {
    const own = new Set(terms(`${d.title} ${d.cite} ${d.slug}`));
    const hits = [...asked].filter((t) => own.has(t)).length;
    if (hits > bestHits) [best, bestHits] = [d, hits];
  }
  return best;
}

function appliesTo(doc: PolicyDoc, user: Pick<User, "role" | "dept_cd">): boolean {
  return doc.roles.includes(user.role) && (user.dept_cd === null || doc.departments.includes(user.dept_cd));
}

interface Hit {
  doc: PolicyDoc;
  section: PolicySection;
  score: number;
}

/** The sections that best match a question, best first. Empty when the handbook does not cover it. */
function search(question: string, user: Pick<User, "role" | "dept_cd">, within: PolicyDoc | null): Hit[] {
  const groups = queryGroups(question);
  if (!groups.length) return [];
  // The rarest word in a question is what it is about ('organic' in 'organic first markdown'),
  // so a section that has it outranks one that only shares the common words.
  const known = groups.flat().filter((t) => WEIGHT.has(t));
  const rarest = known.length ? known.reduce((x, y) => (WEIGHT.get(y)! > WEIGHT.get(x)! ? y : x)) : null;
  const hits: Hit[] = [];
  for (const e of INDEX) {
    let sum = 0;
    let matched = 0;
    for (const group of groups) {
      let best = 0;
      let inSection = false;
      for (const t of group) {
        const w = WEIGHT.get(t) ?? 1;
        if (e.heading.has(t)) {
          best = Math.max(best, 3 * w);
          inSection = true;
        }
        const n = e.text.get(t);
        if (n) {
          best = Math.max(best, (1 + Math.min(n - 1, 2) * 0.25) * w);
          inSection = true;
        }
        // The policy's own name counts as speaking to the word, weakly.
        if (e.title.has(t)) {
          best = Math.max(best, 1.5);
          inSection = true;
        }
      }
      sum += best;
      if (inSection) matched += 1;
    }
    const coverage = matched / groups.length;
    // A section answers a question only when it speaks to at least half of what was asked.
    if (matched === 0 || coverage < 0.5) continue;
    const score = sum * (0.5 + 0.5 * coverage) * (appliesTo(e.doc, user) ? 1.25 : 1) * (within && e.doc.slug === within.slug ? 2 : 1) * (rarest && (e.heading.has(rarest) || e.text.has(rarest)) ? 1.5 : 1);
    hits.push({ doc: e.doc, section: e.section, score });
  }
  hits.sort((a, b) => b.score - a.score);
  if (!hits.length) return [];
  return hits.filter((h) => h.score >= hits[0]!.score * 0.55).slice(0, 3);
}

// ---------------------------------------------------------------------------
// Looking a rule up.
// ---------------------------------------------------------------------------

export interface LookupInput {
  key_words: string;
  policy?: string;
  not_answered?: boolean;
}

const HANDBOOK = () => policyDocs.map((d) => d.cite);

/** The seat a question came from. Two people sharing a seat count as one. */
function seat(user: User): [string, string | null, number | null, string] {
  return [user.role, user.dept_cd, user.str_nbr, user.rgn_cd];
}

/**
 * Answer a policy question from the handbook and keep a record of the
 * question. The same seat asking the same words again within ten minutes is
 * the same question, so a retry does not count twice.
 */
export async function lookupPolicy(user: User, input: LookupInput): Promise<Row> {
  const keyWords = input.key_words.trim().replace(/\s+/g, " ").slice(0, 200);
  if (!queryGroups(keyWords).length) return problem("Give the question's key words, for example 'organic markdown' or 'claim photo'.");
  const within = findPolicy(input.policy);
  const hits = search(keyWords, user, within);
  const top = hits[0] ?? null;
  const covered = top !== null && input.not_answered !== true;

  let noted = true;
  try {
    const [role, dept, str, rgn] = seat(user);
    const [same] = await leppy<{ id: string }>(
      `select id from policy_questions
       where org_id = $1 and role = $2 and dept_cd is not distinct from $3 and str_nbr is not distinct from $4 and rgn_cd = $5
         and lower(keywords) = lower($6) and asked_at > now() - make_interval(mins => $7)
       order by asked_at desc limit 1`,
      [user.org_id, role, dept, str, rgn, keyWords, REPEAT_WINDOW_MINUTES],
    );
    if (same) {
      // Hearing afterwards that the section did not answer it changes the record; it never turns back.
      if (!covered) await leppy("update policy_questions set covered = false where id = $1", [same.id]);
    } else {
      await leppy(
        "insert into policy_questions (org_id, role, dept_cd, str_nbr, rgn_cd, keywords, policy_slug, section, covered) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
        [user.org_id, role, dept, str, rgn, keyWords, top?.doc.slug ?? null, top?.section.number ?? null, covered],
      );
    }
  } catch {
    noted = false;
  }

  const forHeadOffice = noted ? "The question has been noted for head office, without saying who asked." : "The question could not be noted for head office just now.";
  if (input.not_answered) {
    return {
      ok: true,
      result: "noted_as_not_answered",
      say: `The handbook does not say. ${forHeadOffice} Suggest they ask their ${user.role === "regional_manager" ? "head office contact" : user.role === "store_manager" ? "regional manager" : "store manager or regional manager"} in the meantime.`,
    };
  }
  if (!top) {
    return {
      ok: true,
      result: "not_in_handbook",
      say: `The handbook does not cover that. ${forHeadOffice}`,
      the_handbook_covers: HANDBOOK(),
    };
  }
  return {
    ok: true,
    result: "found",
    sections: hits.map((h) => ({
      cite: cite(h.doc, h.section.number),
      policy: h.doc.title,
      heading: h.section.heading,
      text: h.section.text,
      effective: h.doc.effective,
      ...(appliesTo(h.doc, user) ? {} : { note: `This policy is written for ${list(h.doc.departments.map(deptName))}, not for this person's own department.` }),
    })),
    how_to_answer: "Answer in a sentence from these words only and cite the section, e.g. (Receiving 3.3). If they do not actually answer what was asked, call policy_lookup again with the same key_words and not_answered true, and say the handbook does not say.",
  };
}

// ---------------------------------------------------------------------------
// Announcing a change.
// ---------------------------------------------------------------------------

export interface Change {
  id: string;
  org_id: string;
  created_by: string | null;
  from_head_office: boolean;
  rgn_cd: string | null;
  dept_cds: string[];
  policy_slug: string;
  section: string | null;
  body: string;
  check_question: string | null;
  check_answer: string | null;
  age_s: number;
}

const CHANGE_COLUMNS = `c.id, c.org_id, c.created_by, c.from_head_office, c.rgn_cd, c.dept_cds, c.policy_slug, c.section, c.body,
  c.check_question, c.check_answer, extract(epoch from now() - c.created_at)::int as age_s`;

/**
 * The condition that makes user `u` someone change `c` applies to right now:
 * the managers of its departments, and the store managers, in its region (or
 * every region when head office sent it). Never a bot, a regional manager or
 * the sender.
 */
const APPLIES_TO = `
  u.org_id = c.org_id and not u.is_bot and u.role <> 'regional_manager'
  and u.id is distinct from c.created_by
  and (c.rgn_cd is null or u.rgn_cd = c.rgn_cd)
  and (u.role = 'store_manager' or u.dept_cd = any(c.dept_cds))`;

const docOf = (c: Pick<Change, "policy_slug">): PolicyDoc => policyDocs.find((d) => d.slug === c.policy_slug) ?? policyDocs[0]!;
const citeOf = (c: Pick<Change, "policy_slug" | "section">): string => cite(docOf(c), c.section);

/** Who a change applies to, in words: 'produce managers and store managers in region W01'. */
function appliesToWords(c: Pick<Change, "dept_cds" | "rgn_cd">): string {
  const depts = c.dept_cds.length > 1 ? "produce and deli managers" : `${deptName(c.dept_cds[0])} managers`;
  return `${depts} and store managers ${c.rgn_cd ? `in region ${c.rgn_cd}` : "in every region"}`;
}

const sentence = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);

async function inBatches<T, R>(items: T[], size: number, job: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(job))));
  return out;
}

/** Tell everyone the change applies to right now. A person is told once per change. */
async function tellPeople(c: Change, sender: User): Promise<{ people: number; texted: number; held: number }> {
  const people = await leppy<{ id: string; role: string }>(`select u.id, u.role from users u join policy_changes c on c.id = $1 where ${APPLIES_TO} order by u.id`, [c.id]);
  const dept = deptName(sender.dept_cd);
  const named = sender.name ? `${sender.name}, ` : "";
  const results = await inBatches(people, 6, (p) => {
    // A store manager has two regional managers, so theirs is named by department.
    const from = c.from_head_office ? "head office" : p.role === "store_manager" ? `${named}${named ? "your" : "the"} ${dept} regional manager` : `${named}your regional manager`;
    const body = `Policy change from ${from}, ${citeOf(c)}: ${sentence(c.body)} Reply got it once you've read it.`;
    return notifyUser(p.id, { kind: "policy_change", ref: `policy_change:${c.id}`, body }).catch(() => ({ recorded: false, texted: false, reason: "failed" }));
  });
  return {
    people: people.length,
    texted: results.filter((r) => r.texted).length,
    held: results.filter((r) => !r.texted && r.recorded).length,
  };
}

export interface AnnounceInput {
  policy: string;
  section?: string;
  change: string;
  check_question?: string;
  check_answer?: string;
  all_regions?: boolean;
  department?: "produce" | "deli";
}

/**
 * Announce a policy change: a regional manager to their own department's
 * stores in their region, or a game master to every region as head office.
 * The same words from the same sender within ten minutes return the change
 * already announced and tell nobody again.
 */
export async function announcePolicy(user: User, input: AnnounceInput): Promise<Row> {
  const regional = user.role === "regional_manager";
  if (!regional && !user.is_gm) throw new NotAllowed(`Only a regional manager can announce a policy change. This person is the ${describeRole(user)}.`);
  if (input.all_regions && !user.is_gm) throw new NotAllowed(`A regional manager announces changes to their own region, ${user.rgn_cd}, only.`);
  const headOffice = !regional || (user.is_gm && input.all_regions === true);

  // A section number alone names its policy: '2.5' is in policy 2.
  const sectionAsked = input.section?.trim().match(/\d+\.\d+/)?.[0] ?? null;
  const doc = findPolicy(input.policy) ?? findPolicy(sectionAsked);
  if (!doc) return problem(`There is no policy called "${input.policy}" in the handbook.`, { the_handbook_has: HANDBOOK() });
  if (sectionAsked && !doc.sections.some((s) => s.number === sectionAsked)) {
    return problem(`${doc.cite} has no section ${sectionAsked}.`, { sections: doc.sections.map((s) => `${s.number} ${s.heading}`) });
  }

  const asked = input.department === "produce" ? "PRD" : input.department === "deli" ? "DLI" : null;
  let depts: string[];
  if (headOffice) {
    depts = asked ? [asked] : doc.departments;
  } else {
    const own = user.dept_cd!;
    if (asked && asked !== own) throw new NotAllowed(`This person is the ${describeRole(user)}, so they announce changes to ${deptName(own)} managers only. The ${deptName(asked)} regional manager announces changes for ${deptName(asked)}.`);
    if (!doc.departments.includes(own as "PRD" | "DLI")) {
      const theirs = deptName(doc.departments[0]);
      throw new NotAllowed(`${doc.title} is a ${theirs} policy. This person is the ${describeRole(user)}; the ${theirs} regional manager announces changes to it.`);
    }
    depts = [own];
  }

  const body = input.change.trim().replace(/\s+/g, " ");
  if (body.length < 12) return problem("That is too short to announce. Restate the change in one or two sentences, addressed to the people it applies to.");
  const question = input.check_question?.trim().replace(/\s+/g, " ") || null;
  const answer = input.check_answer?.trim().replace(/\s+/g, " ") || null;
  if ((question === null) !== (answer === null)) return problem("A check question needs its correct answer, and an answer needs its question. Give both or neither. Nothing was announced.");

  type Outcome = { repeat: Change } | { created: Change };
  let outcome: Outcome;
  try {
    outcome = await leppyTx<Outcome>(async (q) => {
      // One sender's announcements take turns, so a double tap cannot slip past the repeat check.
      await q("select pg_advisory_xact_lock(hashtext($1))", [`leppy.policy_change:${user.id}`]);
      const [same] = await q<Change>(
        `select ${CHANGE_COLUMNS} from policy_changes c
         where c.created_by = $1 and lower(c.body) = lower($2) and c.created_at > now() - make_interval(mins => $3)
         order by c.created_at desc limit 1`,
        [user.id, body, REPEAT_WINDOW_MINUTES],
      );
      if (same) return { repeat: same };
      const [c] = await q<Change>(
        `insert into policy_changes as c (org_id, created_by, from_head_office, rgn_cd, dept_cds, policy_slug, section, body, check_question, check_answer)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning ${CHANGE_COLUMNS}`,
        [user.org_id, user.id, headOffice, headOffice ? null : user.rgn_cd, depts, doc.slug, sectionAsked, body, question, answer],
      );
      return { created: c! };
    });
  } catch {
    return problem("The change could not be saved just now. Nothing was announced; try once more.");
  }

  if ("repeat" in outcome) {
    const c = outcome.repeat;
    const roll = await rollUp(c, null);
    return {
      ok: true,
      result: "repeat",
      what_happened: `The same change was already announced ${span(c.age_s)} ago. Nobody was told again.`,
      about: citeOf(c),
      announced_to: appliesToWords(c),
      acknowledged: roll.acknowledged,
      not_yet: roll.not_yet,
    };
  }

  const c = outcome.created;
  const reach = await tellPeople(c, user);
  return {
    ok: true,
    result: "announced",
    about: citeOf(c),
    announced_to: appliesToWords(c),
    people_it_applies_to: reach.people,
    texted_now: reach.texted,
    will_see_it_when_they_next_text: reach.people - reach.texted,
    check_question: c.check_question ?? "none was given; mention they can add one next time to find out whether the change was understood",
    ...(reach.people === 0 ? { note: "Nobody it applies to is on Leppy right now, so nobody was told." } : {}),
  };
}

// ---------------------------------------------------------------------------
// Acknowledging, and the check question.
// ---------------------------------------------------------------------------

export interface AnswerInput {
  acknowledge?: boolean;
  answer?: string;
  matches?: boolean;
  change_id?: number;
}

/** Record "got it" for every policy change this person has been told about and not yet acknowledged. */
async function acknowledge(user: User): Promise<Row> {
  const open = await leppy<Change>(
    `select ${CHANGE_COLUMNS} from policy_changes c
     where c.org_id = $1
       and exists (select 1 from notifications n where n.user_id = $2 and n.kind = 'policy_change' and n.ref = 'policy_change:' || c.id)
       and not exists (select 1 from policy_acks a where a.change_id = c.id and a.user_id = $2)
     order by c.created_at`,
    [user.org_id, user.id],
  );
  if (!open.length) {
    const [last] = await leppy<Change & { acked_s: number }>(
      `select ${CHANGE_COLUMNS}, extract(epoch from now() - a.acked_at)::int as acked_s
       from policy_acks a join policy_changes c on c.id = a.change_id where a.user_id = $1 order by a.acked_at desc limit 1`,
      [user.id],
    );
    if (last) return { ok: true, result: "already_acknowledged", say: `They already acknowledged the ${citeOf(last)} change ${span(last.acked_s)} ago. Nothing changed.` };
    return { ok: true, result: "nothing_waiting", say: "No policy change is waiting for this person to acknowledge. If they were answering an instruction from their regional manager or head office, use mark_directive." };
  }
  const recorded: Change[] = [];
  for (const c of open) {
    const rows = await leppy("insert into policy_acks (change_id, user_id) values ($1, $2) on conflict do nothing returning change_id", [c.id, user.id]);
    if (rows.length) recorded.push(c);
  }
  return {
    ok: true,
    result: "acknowledged",
    changes: (recorded.length ? recorded : open).map((c) => ({ about: citeOf(c), change: c.body })),
    say: `Recorded that they have read the ${list((recorded.length ? recorded : open).map(citeOf))} change. Whoever announced it can see that.`,
  };
}

interface Check extends Change {
  check_asked_at: string | null;
  check_shown_at: string | null;
  check_reply: string | null;
  check_matches: boolean | null;
  check_answered_at: string | null;
  answered_s: number | null;
}

/**
 * Record a person's answer to the check question on a change. The first call
 * hands the model the correct answer to compare against; the call that
 * carries the judgement stores it beside the person's own words. One answer
 * per person per change: a second one changes nothing.
 */
async function answerCheck(user: User, input: AnswerInput): Promise<Row> {
  const reply = input.answer?.trim().replace(/\s+/g, " ").slice(0, 300) ?? "";
  if (!reply) return problem("Give the person's answer in their own words.");
  const checks = await leppy<Check>(
    `select ${CHANGE_COLUMNS}, a.check_asked_at, a.check_shown_at, a.check_reply, a.check_matches, a.check_answered_at,
            extract(epoch from now() - a.check_answered_at)::int as answered_s
     from policy_acks a join policy_changes c on c.id = a.change_id
     where a.user_id = $1 and a.check_asked_at is not null and ($2::bigint is null or c.id = $2)
     order by a.check_asked_at`,
    [user.id, input.change_id ?? null],
  );
  const waiting = checks.find((k) => k.check_answered_at === null);
  if (!waiting) {
    const done = checks.at(-1);
    if (done) {
      return {
        ok: true,
        result: "already_answered",
        say: `They already answered the check on the ${citeOf(done)} change ${span(done.answered_s ?? 0)} ago ("${done.check_reply}", ${done.check_matches ? "which was right" : `the right answer is: ${done.check_answer}`}). Nothing changed.`,
      };
    }
    return { ok: true, result: "nothing_waiting", say: "No check question is waiting for this person, so this message is not an answer to one. Handle it as an ordinary message." };
  }

  const compare = {
    change_id: Number(waiting.id),
    about: citeOf(waiting),
    question: waiting.check_question,
    correct_answer: waiting.check_answer,
    their_answer: reply,
  };
  // The judgement only counts once the correct answer has been handed over to compare against.
  if (input.matches === undefined || waiting.check_shown_at === null) {
    await leppy("update policy_acks set check_shown_at = coalesce(check_shown_at, now()) where change_id = $1 and user_id = $2", [waiting.id, user.id]);
    return {
      ok: true,
      result: "compare",
      ...compare,
      next: "Nothing is recorded yet. Decide whether their answer means the same as the correct answer (same fact, any wording), then call answer_policy_check again with the same answer, this change_id and matches true or false. Do not reply to the person before that.",
    };
  }

  const saved = await leppy(
    `update policy_acks set check_reply = $3, check_matches = $4, check_answered_at = now()
     where change_id = $1 and user_id = $2 and check_answered_at is null returning change_id`,
    [waiting.id, user.id, reply, input.matches],
  );
  if (!saved.length) return { ok: true, result: "already_answered", say: `They already answered the check on the ${citeOf(waiting)} change. Nothing changed.` };
  if (input.matches) return { ok: true, result: "right", about: citeOf(waiting), say: `Right. Tell them so in a few words: ${waiting.check_answer}.` };
  return {
    ok: true,
    result: "not_quite",
    about: citeOf(waiting),
    correct_answer: waiting.check_answer,
    read: citeOf(waiting),
    say: `Tell them kindly it is not quite that: the answer is ${waiting.check_answer}. The change: ${sentence(waiting.body)} It is in ${citeOf(waiting)} if they want to read it.`,
  };
}

export async function answerPolicyCheck(user: User, input: AnswerInput): Promise<Row> {
  if (input.acknowledge) return acknowledge(user);
  return answerCheck(user, input);
}

/** The check question waiting for this person's answer, if any. For the system prompt. */
export async function pendingPolicyCheck(userId: string): Promise<{ about: string; question: string } | null> {
  const [k] = await leppy<Change>(
    `select ${CHANGE_COLUMNS} from policy_acks a join policy_changes c on c.id = a.change_id
     where a.user_id = $1 and a.check_asked_at is not null and a.check_answered_at is null order by a.check_asked_at limit 1`,
    [userId],
  );
  return k ? { about: citeOf(k), question: k.check_question! } : null;
}

/**
 * One pass of the clock: everyone who acknowledged a change at least two
 * minutes ago, and has not been asked its check question, is asked it now.
 * Each person is asked once per change. Never throws.
 */
export async function tickPolicyChecks(): Promise<{ asked: number }> {
  let asked = 0;
  try {
    // Marking the row first is what makes two passes at once ask only once.
    const due = await leppy<{ change_id: string; user_id: string; policy_slug: string; section: string | null; check_question: string }>(
      `update policy_acks a set check_asked_at = now()
       from policy_changes c, users u
       where c.id = a.change_id and u.id = a.user_id and not u.is_bot
         and c.check_question is not null and a.check_asked_at is null
         and a.acked_at <= now() - make_interval(mins => $1)
       returning a.change_id, a.user_id, c.policy_slug, c.section, c.check_question`,
      [CHECK_DELAY_MINUTES],
    );
    for (const d of due.slice(0, 60)) {
      try {
        const q = d.check_question.replace(/[.?!\s]+$/, "");
        await notifyUser(d.user_id, {
          kind: "policy_check",
          ref: `policy_check:${d.change_id}`,
          body: `Quick check on the ${docOf(d).cite.toLowerCase()} change: ${q.charAt(0).toLowerCase()}${q.slice(1)}?`,
        });
        asked += 1;
      } catch (e) {
        // Left unasked, so the next pass tries again; a person is never told twice for one change.
        await leppy("update policy_acks set check_asked_at = null where change_id = $1 and user_id = $2 and check_answered_at is null", [d.change_id, d.user_id]).catch(() => {});
        console.error("policy check not sent:", e);
      }
    }
    // Anything beyond one pass's worth waits for the next.
    for (const d of due.slice(60)) await leppy("update policy_acks set check_asked_at = null where change_id = $1 and user_id = $2", [d.change_id, d.user_id]).catch(() => {});
  } catch (e) {
    console.error("tickPolicyChecks failed:", e);
  }
  return { asked };
}

// ---------------------------------------------------------------------------
// The roll-up of one change.
// ---------------------------------------------------------------------------

interface Person {
  id: string;
  name: string | null;
  role: User["role"];
  dept_cd: string | null;
  str_nbr: number | null;
  told: boolean;
  acked_at: string | null;
  check_asked_at: string | null;
  check_reply: string | null;
  check_matches: boolean | null;
  check_answered_at: string | null;
}

function jobAt(p: Person): string {
  const job = p.role === "store_manager" ? "store manager" : `${deptName(p.dept_cd)} manager`;
  return p.name ? `${p.name} (${job})` : `the ${job}`;
}

/** Where a change stands. `rgn` limits it to one region's people, for a regional manager reading a head-office change. */
async function rollUp(c: Change, rgn: string | null, stores?: Map<number, Store>): Promise<Row> {
  const people = await leppy<Person>(
    `select u.id, u.name, u.role, u.dept_cd, u.str_nbr,
            exists (select 1 from notifications n where n.user_id = u.id and n.kind = 'policy_change' and n.ref = 'policy_change:' || c.id) as told,
            a.acked_at, a.check_asked_at, a.check_reply, a.check_matches, a.check_answered_at
     from policy_changes c
     join users u on u.org_id = c.org_id
     left join policy_acks a on a.change_id = c.id and a.user_id = u.id
     where c.id = $1 and ($2::text is null or u.rgn_cd = $2) and not u.is_bot
       and (a.user_id is not null or (${APPLIES_TO}))
     order by u.str_nbr, u.role, u.dept_cd, u.id`,
    [c.id, rgn],
  );
  // Someone who joined after the announcement was never told, so they are not counted as waiting.
  const counted = people.filter((p) => p.told || p.acked_at);
  const acked = counted.filter((p) => p.acked_at);
  const waiting = counted.filter((p) => !p.acked_at);
  const answered = acked.filter((p) => p.check_answered_at);
  const wrong = answered.filter((p) => p.check_matches === false);
  const wrongSaid = new Map<string, number>();
  for (const p of wrong) wrongSaid.set(p.check_reply ?? "", (wrongSaid.get(p.check_reply ?? "") ?? 0) + 1);

  const byStore = new Map<number, { acknowledged: string[]; not_yet: string[] }>();
  for (const p of counted) {
    const s = byStore.get(p.str_nbr ?? 0) ?? { acknowledged: [], not_yet: [] };
    (p.acked_at ? s.acknowledged : s.not_yet).push(jobAt(p));
    byStore.set(p.str_nbr ?? 0, s);
  }
  const names = stores ?? new Map<number, Store>();
  const out: Row = {
    about: citeOf(c),
    change: c.body,
    announced: `${span(c.age_s)} ago`,
    announced_to: appliesToWords(c),
    told: counted.length,
    acknowledged: acked.length,
    not_yet: waiting.length,
    joined_since_and_not_told: people.length - counted.length,
    by_store: [...byStore.entries()].slice(0, 30).map(([n, s]) => ({ store: names.get(n)?.name ?? `store ${n}`, ...s })),
  };
  if (c.check_question) {
    out.check = {
      question: c.check_question,
      correct_answer: c.check_answer,
      asked: acked.filter((p) => p.check_asked_at).length,
      answered: answered.length,
      got_it_right: answered.length - wrong.length,
      got_it_wrong: wrong.length,
      wrong_answers_given: [...wrongSaid.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([said, times]) => ({ said, times })),
    };
  }
  const check = out.check
    ? answered.length
      ? ` On the check question, ${answered.length} answered and ${answered.length - wrong.length} got it right.${wrong.length * 2 >= answered.length && wrong.length > 0 ? " That many wrong answers suggests the wording is unclear." : ""}`
      : " Nobody has answered the check question yet."
    : "";
  out.summary = counted.length
    ? `${acked.length} of ${counted.length} have acknowledged the ${citeOf(c)} change.${check}`
    : `Nobody the ${citeOf(c)} change applies to has been told yet.`;
  return out;
}

// ---------------------------------------------------------------------------
// What people have been asking.
// ---------------------------------------------------------------------------

interface Question {
  role: User["role"];
  dept_cd: string | null;
  str_nbr: number | null;
  rgn_cd: string;
  keywords: string;
  policy_slug: string | null;
  section: string | null;
  covered: boolean;
}

const seatKey = (q: Question) => `${q.role}|${q.dept_cd}|${q.str_nbr}|${q.rgn_cd}`;

/** '5 produce managers and 1 store manager', counting each seat once. */
function whoAsked(qs: Question[]): string {
  const kinds = new Map<string, Set<string>>();
  for (const q of qs) {
    const kind = q.role === "regional_manager" ? `${deptName(q.dept_cd)} regional manager` : q.role === "store_manager" ? "store manager" : `${deptName(q.dept_cd)} manager`;
    kinds.set(kind, (kinds.get(kind) ?? new Set()).add(seatKey(q)));
  }
  return list([...kinds.entries()].sort((a, b) => b[1].size - a[1].size).map(([kind, seats]) => `${seats.size} ${kind}${seats.size === 1 ? "" : "s"}`));
}

const distinct = (qs: Question[]) => new Set(qs.map(seatKey)).size;
const phrasings = (qs: Question[]) => [...new Set(qs.map((q) => q.keywords.toLowerCase()))].slice(0, 4);

/**
 * What people asked the handbook in the last day, as counts and themes: the
 * most-asked sections, how many different people asked, and what the handbook
 * could not answer. Never who asked.
 */
async function questionsAsked(user: User): Promise<Row> {
  const all = user.is_gm && user.role !== "regional_manager";
  const rows = await leppy<Question>(
    `select role, dept_cd, str_nbr, rgn_cd, keywords, policy_slug, section, covered from policy_questions
     where org_id = $1 and asked_at > now() - interval '1 day'
       and ($2::boolean or (rgn_cd = $3 and role <> 'regional_manager' and (dept_cd = $4 or dept_cd is null)))
     order by asked_at desc limit 2000`,
    [user.org_id, all, user.rgn_cd, user.dept_cd],
  );
  const scope = all ? "every store" : `${deptName(user.dept_cd)} in region ${user.rgn_cd} (and its store managers)`;
  if (!rows.length) return { ok: true, view: "questions", period: "the last day", scope, summary: "Nobody has asked the handbook anything in the last day." };

  // Questions that found a section gather under it; the rest gather under their own words.
  const bySection = new Map<string, Question[]>();
  const unmatched = new Map<string, Question[]>();
  for (const q of rows) {
    if (q.policy_slug && q.section) {
      const key = `${q.policy_slug}|${q.section}`;
      bySection.set(key, [...(bySection.get(key) ?? []), q]);
    } else {
      const key = [...new Set(terms(q.keywords))].sort().join(" ");
      unmatched.set(key, [...(unmatched.get(key) ?? []), q]);
    }
  }
  const rank = (a: Question[], b: Question[]) => distinct(b) - distinct(a) || b.length - a.length;

  const topics = [...bySection.entries()].sort((a, b) => rank(a[1], b[1])).slice(0, 6).map(([key, qs]) => {
    const [slug, number] = key.split("|");
    const doc = policyDocs.find((d) => d.slug === slug);
    const heading = doc?.sections.find((s) => s.number === number)?.heading ?? "";
    const topic = doc ? `${cite(doc, number)} (${heading})` : key;
    const unsettled = qs.filter((q) => !q.covered);
    const people = distinct(qs);
    const stuck = distinct(unsettled);
    return {
      topic,
      times_asked: qs.length,
      different_people: people,
      who: whoAsked(qs),
      handbook_did_not_say_for: stuck,
      ...(unsettled.length ? { asked_as: phrasings(unsettled) } : {}),
      say: `${whoAsked(qs)} asked about ${topic}${stuck === 0 ? "" : stuck === people ? "; the handbook does not say" : `; for ${stuck} of them the handbook did not say`}.`,
    };
  });
  const gaps = [...unmatched.values()].sort(rank).slice(0, 6).map((qs) => ({
    asked_as: phrasings(qs),
    times_asked: qs.length,
    different_people: distinct(qs),
    who: whoAsked(qs),
  }));
  const unclear = topics.filter((t) => t.handbook_did_not_say_for > 0);
  return {
    ok: true,
    view: "questions",
    period: "the last day",
    scope,
    questions_asked: rows.length,
    different_people: distinct(rows),
    most_asked: topics.map(({ say: _say, ...t }) => t),
    where_the_handbook_is_unclear: unclear.map((t) => t.say),
    not_in_the_handbook: gaps,
    summary: `${rows.length} question${rows.length === 1 ? "" : "s"} from ${distinct(rows) === 1 ? "1 person" : `${distinct(rows)} different people`} in the last day.${unclear[0] ? ` ${unclear[0].say}` : topics[0] ? ` Most asked: ${topics[0].topic}.` : ""}${gaps.length ? ` ${gaps.length} topic${gaps.length === 1 ? " is" : "s are"} not in the handbook at all.` : ""}`,
    never_say: "Who asked. These are counts by job only.",
  };
}

// ---------------------------------------------------------------------------
// policy_status.
// ---------------------------------------------------------------------------

export interface StatusInput {
  change?: string;
}

/** The changes this person may see the roll-up for, newest first. */
async function visibleChanges(user: User): Promise<Change[]> {
  const everything = user.is_gm;
  return leppy<Change>(
    `select ${CHANGE_COLUMNS} from policy_changes c
     where c.org_id = $1 and c.created_at > now() - interval '7 days'
       and ($2::boolean or c.created_by = $3
            or ($4::boolean and $5 = any(c.dept_cds) and (c.rgn_cd is null or c.rgn_cd = $6)))
     order by c.created_at desc limit 20`,
    [user.org_id, everything, user.id, user.role === "regional_manager", user.dept_cd, user.rgn_cd],
  );
}

/** What a department or store manager sees: the changes they were told about and whether they have acknowledged each. */
async function myChanges(user: User): Promise<Row> {
  const rows = await leppy<Change & { acked: boolean }>(
    `select ${CHANGE_COLUMNS}, exists (select 1 from policy_acks a where a.change_id = c.id and a.user_id = $2) as acked
     from policy_changes c
     where c.org_id = $1 and c.created_at > now() - interval '7 days'
       and exists (select 1 from notifications n where n.user_id = $2 and n.kind = 'policy_change' and n.ref = 'policy_change:' || c.id)
     order by c.created_at desc limit 10`,
    [user.org_id, user.id],
  );
  const waiting = rows.filter((r) => !r.acked);
  return {
    ok: true,
    view: "mine",
    policy_changes: rows.map((r) => ({ about: citeOf(r), change: r.body, announced: `${span(r.age_s)} ago`, acknowledged: r.acked })),
    summary: !rows.length
      ? "No policy changes have been sent to this person this week."
      : waiting.length
        ? `${waiting.length} policy change${waiting.length === 1 ? " is" : "s are"} waiting for their "got it": ${list(waiting.map(citeOf))}.`
        : "They have acknowledged every policy change sent to them.",
  };
}

/**
 * With a change named: who has acknowledged it and how the check question
 * went. With none: what people have been asking the handbook. Department and
 * store managers get their own changes instead.
 */
export async function policyStatus(user: User, input: StatusInput): Promise<Row> {
  const regional = user.role === "regional_manager";
  if (!regional && !user.is_gm) return myChanges(user);
  const stores = await allStores();
  const changes = await visibleChanges(user);
  const recent = changes.slice(0, 5).map((c) => ({ about: citeOf(c), change: c.body, announced: `${span(c.age_s)} ago` }));

  const named = input.change?.trim();
  if (!named) return { ...(await questionsAsked(user)), ...(recent.length ? { policy_changes_this_week: recent } : {}) };

  if (!changes.length) return problem("No policy change has been announced this week that this person can see.");
  let chosen = changes[0]!;
  if (!/^(latest|last|the last one|the latest)$/i.test(named)) {
    const asked = new Set(terms(named));
    const number = named.match(/\d+\.\d+/)?.[0];
    let best = 0;
    for (const c of changes) {
      const doc = docOf(c);
      const own = new Set(terms(`${doc.title} ${doc.cite} ${c.body}`));
      const hits = [...asked].filter((t) => own.has(t)).length + (number && c.section === number ? 3 : 0);
      // Newest first, so on a tie the more recent change wins.
      if (hits > best) [chosen, best] = [c, hits];
    }
    if (best === 0) return problem(`No policy change this week matches "${named}".`, { policy_changes_this_week: recent });
  }
  // A regional manager reading head office's change sees their own region's people only.
  const ownRegionOnly = !user.is_gm && chosen.created_by !== user.id;
  return { ok: true, view: "change", ...(await rollUp(chosen, ownRegionOnly ? user.rgn_cd : null, stores)) };
}
