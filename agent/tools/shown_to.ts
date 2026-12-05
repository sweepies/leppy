// WHICH TOOLS EACH PERSON'S MODEL CALL CARRIES
//
// Leppy has about fifty tools and most are meaningless to most people: a
// produce manager can never set a par, a regional manager can never file a
// claim. Sending all of them on every model call costs tokens and makes the
// model choose worse. This file decides, before each model call, which tools
// the person texting gets in their tool list.
//
// ADDING A TOOL
//
// 1. Write agent/tools/<name>.ts as usual (defineTool). It must still refuse
//    the wrong person itself: this file hides tools, it does not guard them.
// 2. If only some jobs can use it, add one import and one row to SHOWN_TO
//    below, naming who gets it. Everyone else has it deferred: out of their
//    tool list, still findable with eve__search and callable with eve__tool,
//    where the tool's own check refuses them.
// 3. If everyone can use it but it is rarely needed, put `deferred: true` in
//    the tool's own file instead, and name it wherever the model should learn
//    it exists (another tool's description, or a skill).
// 4. If everyone can use it and it is needed often, do nothing.
//
// IF YOU FORGET: a tool with no row here is in everyone's tool list on every
// call. It works; it only costs tokens. Nothing breaks.
//
// How it works (node_modules/eve/docs/guides/dynamic-capabilities.md, "Dynamic
// tools" and "Conflicts"): a dynamic tool overrides the static tool of the same
// name, so for each row the person is not in, this returns a copy of the tool
// with `deferred: true` (docs/tools/overview.mdx, "Keep a tool out of the tool
// list"). Rows the person is in are left alone.

import { defineDynamic, defineTool } from "eve/tools";
import { AT_A_STORE, DELI, DELI_AT_A_STORE, DELI_REGIONAL, DEPARTMENT_MANAGERS, REGIONAL, callerNow, jobOf, type Job } from "../lib/caller";
import type { User } from "../lib/identity";

import answer_department_request from "./answer_department_request";
import announce_policy from "./announce_policy";
import answer_par_request from "./answer_par_request";
import answer_policy_check from "./answer_policy_check";
import answer_transfer from "./answer_transfer";
import ask_for_transfer from "./ask_for_transfer";
import ask_other_department from "./ask_other_department";
import claim_patterns from "./claim_patterns";
import competitor_price from "./competitor_price";
import decide_claim from "./decide_claim";
import directive_status from "./directive_status";
import file_claim from "./file_claim";
import find_spare_stock from "./find_spare_stock";
import gm_command from "./gm_command";
import gm_unlock from "./gm_unlock";
import mark_directive from "./mark_directive";
import my_directives from "./my_directives";
import par_advice from "./par_advice";
import par_requests from "./par_requests";
import par_review from "./par_review";
import par_sheet from "./par_sheet";
import read_invoice from "./read_invoice";
import read_par_sheet from "./read_par_sheet";
import record_received from "./record_received";
import region_stock from "./region_stock";
import remember_for_store from "./remember_for_store";
import request_par_change from "./request_par_change";
import save_par_sheet from "./save_par_sheet";
import send_directive from "./send_directive";
import set_par from "./set_par";
import waste_audit from "./waste_audit";

// Tools differ in their input and output types; this file only copies them.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyTool = any;

/** Who a tool is shown to: a list of jobs, or a test on the person. */
type Audience = readonly Job[] | ((user: User) => boolean);

const gameMaster = (u: User) => u.is_gm;
const notGameMaster = (u: User) => !u.is_gm;
/** A game master can do a regional manager's cross-store things from any job. */
const regionalOrGameMaster = (u: User) => u.role === "regional_manager" || u.is_gm;

// One row per tool that is not for everyone: [the tool, who gets it in their tool list].
// Each tool's own permission check stays the source of truth for who may call it.
const SHOWN_TO = {
  // Vendor credit claims
  file_claim: [file_claim, AT_A_STORE],
  decide_claim: [decide_claim, REGIONAL],
  claim_patterns: [claim_patterns, regionalOrGameMaster],
  // Paperwork photos: anyone may send one for their own stores, but it is the stores that do.
  read_invoice: [read_invoice, AT_A_STORE],
  record_received: [record_received, AT_A_STORE],
  read_par_sheet: [read_par_sheet, DELI_AT_A_STORE],
  save_par_sheet: [save_par_sheet, DELI_AT_A_STORE],
  // Instructions down the chain
  send_directive: [send_directive, regionalOrGameMaster],
  directive_status: [directive_status, regionalOrGameMaster],
  my_directives: [my_directives, AT_A_STORE],
  mark_directive: [mark_directive, AT_A_STORE],
  // Stock
  find_spare_stock: [find_spare_stock, AT_A_STORE],
  ask_for_transfer: [ask_for_transfer, AT_A_STORE],
  answer_transfer: [answer_transfer, AT_A_STORE],
  ask_other_department: [ask_other_department, DEPARTMENT_MANAGERS],
  answer_department_request: [answer_department_request, AT_A_STORE],
  region_stock: [region_stock, regionalOrGameMaster],
  // Competitor prices and store know-how (reading both is for everyone)
  competitor_price: [competitor_price, AT_A_STORE],
  remember_for_store: [remember_for_store, AT_A_STORE],
  // Deli pars and waste
  par_advice: [par_advice, DELI],
  waste_audit: [waste_audit, DELI],
  par_review: [par_review, DELI],
  par_requests: [par_requests, DELI],
  par_sheet: [par_sheet, DELI],
  set_par: [set_par, DELI_AT_A_STORE],
  answer_par_request: [answer_par_request, DELI_AT_A_STORE],
  request_par_change: [request_par_change, DELI_REGIONAL],
  // Policy changes: regional managers announce, the stores acknowledge and answer the check
  announce_policy: [announce_policy, regionalOrGameMaster],
  answer_policy_check: [answer_policy_check, AT_A_STORE],
  // Game master
  gm_command: [gm_command, gameMaster],
  gm_unlock: [gm_unlock, notGameMaster],
} satisfies Record<string, readonly [AnyTool, Audience]>;

function shown(audience: Audience, user: User): boolean {
  if (typeof audience === "function") return audience(user);
  const job = jobOf(user);
  // A person whose job cannot be told (a regional manager with no department) is shown everything.
  return job === null || audience.includes(job);
}

export default defineDynamic(async (ctx) => {
  const phone = ctx.session.auth.current?.principalId;
  if (!phone) return null;
  let user: User | null;
  try {
    ({ user } = await callerNow(phone));
  } catch (e) {
    // Without knowing who is texting, nothing is hidden.
    console.error("shown_to.ts could not read who is texting:", e);
    return null;
  }
  const hidden: Record<string, AnyTool> = {};
  for (const [name, [tool, audience]] of Object.entries(SHOWN_TO) as [string, readonly [AnyTool, Audience]][]) {
    // Someone not yet registered is shown none of these: their first step is my_status.
    if (user && shown(audience, user)) continue;
    hidden[name] = defineTool({ ...tool, deferred: true });
  }
  return hidden;
});
