// Plays the demo's whole story as four made-up people, straight through
// Leppy's tools against the real databases, and checks each step:
//
//   mise run rehearse
//
// It does not go through the model or iMessage. It uses store 41 (Lonsdale)
// and phones starting +1999444, and removes everything it created at the end.
// A real produce regional manager for region W03 would be texted the test
// claim, so run it before the room joins.
import { leppy, closePools } from "../agent/lib/db";

const PHONES = { produce: "+19994440001", deli: "+19994440002", regional: "+19994440003", deliRegional: "+19994440004" };
const STORE = 41, REGION = "W03", INVOICE = `884${STORE}`;
let failed = 0;

async function run(tool: string, input: unknown, phone: string): Promise<any> {
  const t = (await import(`../agent/tools/${tool}.ts`)).default;
  const ctx = { session: { auth: { current: { principalId: phone, attributes: {} } } } };
  try {
    return await t.execute(t.inputSchema.parse(input), ctx);
  } catch (e) {
    return { threw: e instanceof Error ? e.message : String(e) };
  }
}
function check(step: string, ok: unknown, detail?: unknown) {
  if (!ok) failed++;
  console.log(`${ok ? "pass" : "FAIL"}  ${step}${ok ? "" : `\n      ${JSON.stringify(detail)?.slice(0, 400)}`}`);
}
async function cleanup() {
  const t = "(select id from users where phone like '+1999444%')";
  for (const q of [
    `delete from notifications where user_id in ${t}`,
    `delete from directive_acks where user_id in ${t} or directive_id in (select id from directives where created_by in ${t})`,
    `delete from notifications where ref in (select 'directive:' || id from directives where created_by in ${t})`,
    `delete from directives where created_by in ${t}`,
    `delete from notifications where ref in (select 'claim:' || id from claims where submitted_by in ${t})`,
    `delete from claims where submitted_by in ${t}`,
    `delete from users where phone like '+1999444%'`,
  ]) await leppy(q);
}

await cleanup();
try {
  // Four people join, then are placed where the story needs them. A regional
  // manager has one department: the produce one takes the claim and sends the
  // instruction, the deli one asks about pars.
  for (const p of Object.values(PHONES)) await run("my_status", {}, p);
  await leppy("update users set role = 'dept_manager', rgn_cd = $2, str_nbr = $3, dept_cd = 'PRD', slot_id = null where phone = $1", [PHONES.produce, REGION, STORE]);
  await leppy("update users set role = 'dept_manager', rgn_cd = $2, str_nbr = $3, dept_cd = 'DLI', slot_id = null where phone = $1", [PHONES.deli, REGION, STORE]);
  await leppy("update users set role = 'regional_manager', rgn_cd = $2, str_nbr = null, dept_cd = 'PRD', slot_id = null where phone = $1", [PHONES.regional, REGION]);
  await leppy("update users set role = 'regional_manager', rgn_cd = $2, str_nbr = null, dept_cd = 'DLI', slot_id = null where phone = $1", [PHONES.deliRegional, REGION]);

  const me = await run("my_status", {}, PHONES.produce);
  check("a produce manager is recognised at their store", me.role === "dept_manager" && me.store?.number === STORE, me);

  const briefing = await run("get_briefing", {}, PHONES.produce);
  check("the briefing shows today's Earthy Boys delivery", JSON.stringify(briefing).includes(`9004${STORE}`), briefing);

  const lines = [
    { itm_nbr: 40001001, reason_cd: "SS", qty: 3, note: "only 12 of 15 came off the truck" },
    { itm_nbr: 40001001, reason_cd: "PQ", qty: 2, note: "slimy at the core" },
  ];
  const filed = await run("file_claim", { vnd_id: 400100, invoice_nbr: INVOICE, lines }, PHONES.produce);
  check("a short and bad delivery becomes a $140 claim", filed.result === "filed" && JSON.stringify(filed).includes("140"), filed);

  const again = await run("file_claim", { vnd_id: 400100, invoice_nbr: INVOICE, lines }, PHONES.produce);
  check("filing the same claim again changes nothing", again.result === "already_filed", again);

  const rm = await run("my_status", {}, PHONES.regional);
  const waiting = (rm.waiting_for_them ?? []).find((w: any) => w.about === "claim_pending");
  check("the produce regional manager is told, with 'Approve it?'", waiting?.message?.includes("Approve it?"), rm.waiting_for_them);
  const claimId = Number(String(waiting?.ref ?? "").split(":")[1]);

  const queue = await run("claims_waiting", {}, PHONES.regional);
  check("the claim is in the produce regional manager's queue", JSON.stringify(queue).includes(INVOICE), queue);

  const deliQueue = await run("claims_waiting", {}, PHONES.deliRegional);
  check("the deli regional manager does not see the produce claim", deliQueue.ok === true && !JSON.stringify(deliQueue).includes(INVOICE), deliQueue);

  const deliDecides = await run("decide_claim", { claim_id: claimId, decision: "approve" }, PHONES.deliRegional);
  const [untouched] = await leppy("select status from claims where id = $1", [claimId]);
  check("the deli regional manager cannot decide it", /produce claim/.test(deliDecides.threw ?? "") && untouched?.status === "pending_rm", { deliDecides, untouched });

  const approved = await run("decide_claim", { claim_id: claimId, decision: "approve" }, PHONES.regional);
  check("approving sends it to Accounts Payable", approved.decided_count === 1, approved);

  const approvedAgain = await run("decide_claim", { claim_id: claimId, decision: "approve" }, PHONES.regional);
  check("approving twice changes nothing", (approvedAgain.already_decided ?? []).length === 1 && !approvedAgain.decided_count, approvedAgain);

  const told = await run("my_status", {}, PHONES.produce);
  check("the store hears it was approved", (told.waiting_for_them ?? []).some((w: any) => w.about === "claim_decided"), told.waiting_for_them);

  const sent = await run("send_directive", { kind: "task", body: "Pull all Earthy Boys romaine from the shelf until further notice.", audience_department: "produce", urgent: true }, PHONES.regional);
  check("the produce regional manager's instruction goes out", sent.result === "sent", sent);

  const mine = await run("my_directives", {}, PHONES.produce);
  check("the produce manager sees the instruction", JSON.stringify(mine).includes("Pull all Earthy Boys romaine"), mine);

  // "Done" with no number works when one instruction is open. On a database
  // already in use (a head-office recall still open), the step names its own.
  const which = mine.open_count === 1 ? { the_only_open_one: true } : { directive_id: sent.directive_id };
  const done = await run("mark_directive", { ...which, status: "done" }, PHONES.produce);
  check("marking it done works", done.result === "marked_done", done);

  const doneAgain = await run("mark_directive", { directive_id: sent.directive_id, status: "done" }, PHONES.produce);
  check("marking it done twice changes nothing", doneAgain.result === "already_done", doneAgain);

  const rollup = await run("directive_status", { latest: true }, PHONES.regional);
  check("the roll-up shows it done", /1 of \d+ done/.test(rollup.summary ?? ""), rollup);

  const pars = await run("par_advice", {}, PHONES.deli);
  const turkey = (pars.items ?? []).find((i: any) => i.itm_nbr === 20001001);
  check("par advice finds the over-made turkey club", turkey?.thrown_out_dollars_per_month > 300 && turkey?.suggested_par < turkey?.par, turkey ?? pars);

  const regionPars = await run("par_advice", {}, PHONES.deliRegional);
  check("the deli regional manager gets pars for every store in the region", regionPars.region === REGION && (regionPars.stores ?? []).length === 4 && (regionPars.items ?? []).length > 0, regionPars);
} finally {
  await cleanup();
  await closePools();
}
console.log(failed ? `\n${failed} step(s) failed.` : "\nAll steps passed. Test people and records removed.");
process.exitCode = failed ? 1 : 0;
