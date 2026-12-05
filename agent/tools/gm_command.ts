import { defineTool } from "eve/tools";
import { z } from "zod";
import { allStores, allVendors, claimPatterns, itemWord, regionNames, span } from "../lib/claims";
import { leppy, legacy, storyToday, type Row } from "../lib/db";
import { IN_AUDIENCE, recall } from "../lib/directives";
import { NotAllowed, requireUser, type User } from "../lib/identity";
import { notifyUser } from "../lib/notify";

// The game master runs the demo from their own phone: a recall, the truck
// arriving, a look at the numbers, and a switch that stops proactive texts.

const PAUSE_KEY = "texts_paused";

/** The item a recall is about: named by the game master, or the strongest claim pattern. */
async function recallSubject(user: User, item?: string, vendor?: string): Promise<{ vendor: string; word: string } | { problem: string; choices?: Row[] }> {
  const vendors = await allVendors();
  if (!item?.trim()) {
    if (vendor?.trim()) return { problem: "Say which item to pull, not only the vendor." };
    const [top] = await claimPatterns(user.org_id, null, 7);
    if (!top) return { problem: "No item was named and no item has been claimed by two stores this week. Say which item to pull." };
    return { vendor: top.vendor, word: itemWord(top.itm_desc) };
  }
  const found = await legacy<{ itm_nbr: string; itm_desc: string; vnd_id: string }>(
    `select i.itm_nbr, i.itm_desc, i.vnd_id from legacy.itm_mstr i join legacy.vnd_mstr v using (vnd_id)
     where (i.itm_desc ilike '%' || $1 || '%' or i.itm_nbr::text = $1) and ($2::text is null or v.vnd_nm ilike '%' || $2 || '%')
     order by i.itm_nbr limit 10`,
    [item.trim(), vendor?.trim() || null],
  );
  const choices = found.map((f) => ({ item: f.itm_desc.toLowerCase(), vendor: vendors.get(Number(f.vnd_id)) }));
  if (!found.length) return { problem: `No item matches "${item}"${vendor ? ` from "${vendor}"` : ""}. Nothing was sent.` };
  // Several pack sizes of one thing from one vendor are one recall; anything wider needs a choice.
  if (new Set(found.map((f) => `${f.vnd_id}:${itemWord(f.itm_desc)}`)).size > 1) return { problem: `"${item}" matches more than one item. Ask which one. Nothing was sent.`, choices };
  return { vendor: vendors.get(Number(found[0]!.vnd_id)) ?? "the vendor", word: itemWord(found[0]!.itm_desc) };
}

async function trucksArrived(user: User): Promise<Row> {
  // Produce managers whose store has no produce claim today. The notification
  // key holds the date, so each person gets this nudge once a day at most.
  const people = await leppy<{ id: string }>(
    `select u.id from users u
     where u.org_id = $1 and u.role = 'dept_manager' and u.dept_cd = 'PRD' and not u.is_bot
       and not exists (
         select 1 from claims c
         where c.org_id = u.org_id and c.str_nbr = u.str_nbr and c.dept_cd = 'PRD'
           and (c.submitted_at at time zone 'America/Vancouver')::date = $2::date)
     order by u.id`,
    [user.org_id, storyToday().date],
  );
  const body = "The Earthy Boys truck is at your dock. Check what came off it against the invoice and tell me anything short, damaged or in poor shape.";
  let nudged = 0;
  let texted = 0;
  let before = 0;
  for (let i = 0; i < people.length; i += 6) {
    const results = await Promise.all(people.slice(i, i + 6).map((p) => notifyUser(p.id, { kind: "trucks_arrived", ref: `trucks:${storyToday().date}`, body }).catch(() => ({ recorded: false, texted: false, reason: "failed" }))));
    for (const r of results) {
      if (r.recorded) nudged++;
      else if (r.reason === "already notified") before++;
      if (r.texted) texted++;
    }
  }
  return {
    ok: true,
    result: nudged ? "nudged" : "nobody_new",
    nudged_now: nudged,
    texted_now: texted,
    already_nudged_today: before,
    what_happened: nudged ? `${nudged} produce ${nudged === 1 ? "manager was" : "managers were"} nudged.${before ? ` ${before} had already been nudged today and were left alone.` : ""}` : before ? `All ${before} produce managers without a claim were already nudged today. Nobody was texted again.` : "Every produce manager has filed today, or nobody holds that role yet. Nobody was texted.",
  };
}

async function stats(user: User): Promise<Row> {
  const [regions, stores] = await Promise.all([regionNames(), allStores()]);
  const heads = await leppy<{ rgn_cd: string; role: string; dept_cd: string | null; n: number }>(
    "select rgn_cd, role, dept_cd, count(*)::int as n from users where org_id = $1 and not is_bot group by rgn_cd, role, dept_cd order by rgn_cd",
    [user.org_id],
  );
  const job = (h: { role: string; dept_cd: string | null }) => (h.role === "regional_manager" ? (h.dept_cd === "DLI" ? "deli_regional_managers" : "produce_regional_managers") : h.role === "store_manager" ? "store_managers" : h.dept_cd === "PRD" ? "produce_managers" : "deli_managers");
  const byRegion: Record<string, Record<string, number>> = {};
  const byRole: Record<string, number> = {};
  for (const h of heads) {
    const r = `${h.rgn_cd} ${regions.get(h.rgn_cd) ?? ""}`.trim();
    const row = (byRegion[r] ??= {});
    row[job(h)] = (row[job(h)] ?? 0) + h.n;
    byRole[job(h)] = (byRole[job(h)] ?? 0) + h.n;
  }
  const claims = await leppy<{ status: string; n: number; dollars: string }>(
    `select c.status, count(distinct c.id)::int as n, coalesce(sum(l.qty * l.price), 0) as dollars
     from claims c left join claim_lines l on l.claim_id = c.id where c.org_id = $1 group by c.status`,
    [user.org_id],
  );
  const words: Record<string, string> = { pending_rm: "waiting_for_regional_manager", sent: "approved_and_sent_to_ap", denied: "denied", credited: "credited" };
  // Completion of the ten most recent directives, against whoever is in each audience now.
  const directives = await leppy<Row>(
    `select d.id, d.kind, d.urgent, d.body, d.created_by is null as head_office, extract(epoch from now() - d.created_at)::int as age_s,
            count(u.id)::int as audience,
            count(a.user_id) filter (where a.status = 'done')::int as done,
            count(a.user_id) filter (where a.status = 'seen')::int as seen
     from directives d
     left join users u on ${IN_AUDIENCE}
     left join directive_acks a on a.directive_id = d.id and a.user_id = u.id
     where d.org_id = $1 and d.cancelled_at is null
     group by d.id order by d.created_at desc limit 10`,
    [user.org_id],
  );
  const [paused] = await leppy<Row>("select value, extract(epoch from now() - updated_at)::int as age_s from settings where org_id = $1 and key = $2", [user.org_id, PAUSE_KEY]);
  return {
    ok: true,
    people: heads.reduce((t, h) => t + h.n, 0),
    people_by_role: byRole,
    people_by_region: byRegion,
    stores: stores.size,
    claims: Object.fromEntries(claims.map((c) => [words[c.status] ?? c.status, { count: c.n, dollars: Math.round(Number(c.dollars) * 100) / 100 }])),
    directives: directives.map((d) => ({ directive_id: Number(d.id), kind: d.kind, urgent: d.urgent || undefined, from: d.head_office ? "head office" : "a regional manager", says: d.body.length > 90 ? `${d.body.slice(0, 87)}...` : d.body, sent: `${span(d.age_s)} ago`, people_it_is_for: d.audience, done: d.done, seen_not_done: d.seen, no_response: d.audience - d.done - d.seen })),
    proactive_texts: paused?.value === true ? `paused ${span(paused.age_s)} ago` : "on",
  };
}

async function setPaused(user: User, pause: boolean): Promise<Row> {
  // The update only happens when the switch actually moves, so a repeat reports the earlier one.
  const moved = await leppy(
    `insert into settings as s (org_id, key, value, updated_by) values ($1, $2, to_jsonb($3::boolean), $4)
     on conflict (org_id, key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now()
       where s.value is distinct from excluded.value
     returning 1`,
    [user.org_id, PAUSE_KEY, pause, user.id],
  );
  const [now] = await leppy<Row>("select value, extract(epoch from now() - updated_at)::int as age_s from settings where org_id = $1 and key = $2", [user.org_id, PAUSE_KEY]);
  if (!moved.length) return { ok: true, result: pause ? "already_paused" : "already_running", what_happened: `Proactive texts were already ${pause ? "paused" : "on"}, since ${span(now?.age_s ?? 0)} ago. Nothing was changed.` };
  return {
    ok: true,
    result: pause ? "paused" : "resumed",
    what_happened: pause ? "Proactive texts are paused. Notices are still recorded and each person hears theirs the next time they text Leppy." : "Proactive texts are back on. Notices held during the pause are read out when each person next texts Leppy.",
  };
}

export default defineTool({
  description:
    "Run a game-master command. Only for a game master; anyone else is refused. Call it every time a game master says 'stats', 'recall ...', 'the trucks are here', 'pause' or 'resume', never answer from an earlier result. Commands: 'recall' sends one urgent head-office task to every produce manager and store manager in all regions to pull an item from the shelf (give item and optionally vendor; with neither it uses the item most stores have claimed this week); 'trucks_arrived' nudges produce managers who have not filed a claim today, once each; 'stats' returns head count by role and region, claims by status with dollars, and how far each instruction has got; 'pause' stops Leppy's unprompted texts and 'resume' turns them back on. Every command is safe to repeat: a second identical recall within ten minutes returns the first, and nobody is nudged twice.",
  inputSchema: z.object({
    command: z.enum(["recall", "trucks_arrived", "stats", "pause", "resume"]),
    item: z.string().max(40).optional().describe("For recall: the item to pull, as a word ('romaine') or an item number."),
    vendor: z.string().max(40).optional().describe("For recall: the vendor's name or part of it ('Earthy Boys'), if given."),
  }),
  async execute({ command, item, vendor }, ctx) {
    const { user } = await requireUser(ctx);
    if (!user.is_gm) throw new NotAllowed("That is a game-master command and this person is not a game master.");
    try {
      if (command === "stats") return await stats(user);
      if (command === "pause" || command === "resume") return await setPaused(user, command === "pause");
      if (command === "trucks_arrived") return await trucksArrived(user);
      const subject = await recallSubject(user, item, vendor);
      if ("problem" in subject) return { ok: false, ...subject };
      return await recall(user.org_id, `Pull ${subject.vendor.replace(/ Produce$/, "")} ${subject.word} from the shelf until further notice. Reply done when it's pulled.`);
    } catch {
      return { ok: false, problem: "That command could not be completed just now. Run stats to see what state things are in before trying again." };
    }
  },
});
