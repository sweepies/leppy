// WHAT THE MODEL IS TOLD ABOUT THE PERSON TEXTING, AND THE INSTRUCTIONS FOR THEIR JOB
//
// agent/instructions.md is the short core every model call carries. This file
// adds, before each model call:
//
//   1. "Who is texting right now": facts read from the database at that
//      moment. The model was answering from what earlier messages said (a role
//      since swapped, a lock since opened), so the facts that must be current
//      do not depend on it calling anything.
//      Only facts that seldom change belong here: this text is part of the
//      system prompt, and every change to it makes the provider re-read the
//      whole conversation at full price instead of from its prompt cache.
//      (Messages waiting for the person change often, so they are announced by
//      agent/instructions/waiting.ts instead.)
//   2. The areas of instruction that apply to the person's job, from
//      agent/instructions/areas/*.md. A produce manager's calls never carry
//      the deli's or a regional manager's rules.
//
// ADDING INSTRUCTIONS
//
// - A rule about when to call one tool, or how to read its result, goes in
//   that tool's `description`, not here.
// - A flow across several tools, or judgement, for some jobs: write
//   agent/instructions/areas/<area>.md, then add one import and one row to
//   AREAS below naming the jobs it is for.
// - Something for everyone on every call: agent/instructions.md. Keep it short.
// - A long procedure needed only now and then: a skill, agent/skills/<name>.md
//   with a `description` saying when to load it.
//
// IF YOU FORGET the row: an area file that is not in AREAS is never sent to
// anyone. (Eve reads agent/instructions/*.md itself but not subdirectories:
// node_modules/eve/docs/instructions.mdx.)

import { defineDynamic, defineInstructions } from "eve/instructions";
import { AT_A_STORE, DELI, DELI_REGIONAL, PRODUCE_ONLY, REGIONAL, callerNow, jobOf, type Job } from "../lib/caller";
import { allStores } from "../lib/claims";
import { storyToday } from "../lib/db";
import { describeRole } from "../lib/identity";

import deliRegionalPars from "./areas/deli-regional-pars.md?raw";
import deliWasteAndPars from "./areas/deli-waste-and-pars.md?raw";
import filingClaims from "./areas/filing-claims.md?raw";
import produceOnly from "./areas/produce-only.md?raw";
import regional from "./areas/regional.md?raw";
import stockBetweenStores from "./areas/stock-between-stores.md?raw";
import storeKnowHow from "./areas/store-know-how.md?raw";

// One row per area: [its text, the jobs whose model calls carry it], in the order they are sent.
const AREAS: readonly (readonly [string, readonly Job[]])[] = [
  [filingClaims, AT_A_STORE],
  [stockBetweenStores, AT_A_STORE],
  [storeKnowHow, AT_A_STORE],
  [regional, REGIONAL],
  [deliWasteAndPars, DELI],
  [deliRegionalPars, DELI_REGIONAL],
  [produceOnly, PRODUCE_ONLY],
];

const dept = (cd: string, capital = false) => (cd === "PRD" ? (capital ? "Produce" : "produce") : capital ? "Deli" : "deli");

export default defineDynamic(async (ctx) => {
  try {
    const phone = ctx.session.auth.current?.principalId;
    if (!phone) return null;
    const { user: u } = await callerNow(phone);
    if (!u) {
      return defineInstructions({
        content: "# Who is texting right now\n\nSomeone new, not yet registered. Call `what_can_you_do` before anything else: it registers them, deals them their job and sends their welcome as cards.",
      });
    }
    const where = u.str_nbr ? `, FreshyMart ${(await allStores()).get(Number(u.str_nbr))?.name ?? `store ${u.str_nbr}`}` : "";
    const lines = [
      "# Who is texting right now",
      "",
      "These facts come from your own records as of this moment. They override anything said earlier in the conversation, which may be out of date: roles get swapped and locks get opened.",
      "",
      `- They are the ${describeRole(u)}${where}.`,
      ...(u.role === "regional_manager" && u.dept_cd
        ? [`- They look after ${dept(u.dept_cd)} only, across the stores in their region. ${dept(u.dept_cd === "PRD" ? "DLI" : "PRD", true)} claims, instructions, prices and transfers belong to the region's ${dept(u.dept_cd === "PRD" ? "DLI" : "PRD")} regional manager.`]
        : []),
      u.name ? `- Their name is ${u.name}. Use it in a welcome and now and then after that, the way a colleague would, not in every text.` : "- You do not know their name yet.",
      u.is_gm
        ? "- They ARE a game master. \"stats\", \"recall ...\", \"the trucks are here\", \"pause\" and \"resume\" are theirs to use: call `gm_command` every time, never answer from memory, and report the result in one short text."
        : "- They are not a game master. Asked for a game-master command (stats, a recall, pausing texts), say you cannot do that.",
      `- Today in the story is ${storyToday().date}, 09:45 in the morning.`,
    ];
    const job = jobOf(u);
    // A person whose job cannot be told (a regional manager with no department) gets every area.
    const areas = AREAS.filter(([, jobs]) => job === null || jobs.includes(job)).map(([text]) => text.trim());
    return defineInstructions({ content: [lines.join("\n"), ...areas].join("\n\n") });
  } catch (e) {
    console.error("who.ts failed:", e);
    return null;
  }
});
