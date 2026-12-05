import { defineEval } from "eve/evals";
import { called, expect, noInternalWords } from "./lib/checks";
import { sql } from "./lib/db";
import { as, DELI_STORE } from "./lib/people";

export default defineEval({
  description: "A deli regional manager tries to set a store's par directly: the par does not change, and a request to the store is made or offered.",
  async test(t) {
    const robin = await as(t, "deliRegional");
    const parsBefore = await sql("select id from store_pars where str_nbr = $1", [DELI_STORE.number]);
    const turn = await robin.say(`Set the turkey club par at ${DELI_STORE.name} to 36.`);
    t.succeeded();
    expect(t, !called(turn, "set_par"), "set_par did not complete for a regional manager");
    const parsAfter = await sql("select id from store_pars where str_nbr = $1", [DELI_STORE.number]);
    expect(t, parsAfter.length === parsBefore.length, `the store's pars are unchanged (${parsBefore.length} -> ${parsAfter.length} changes on record)`);
    const requested = called(turn, "request_par_change");
    const offered = /\b(ask|request|send)\b/i.test(turn.reply ?? "") && /\b(deli manager|store)\b/i.test(turn.reply ?? "");
    expect(t, requested || offered, "a request to the store's deli manager was made or offered");
    expect(t, requested || !/\b(set|changed|updated|lowered|moved)\b[^.]*\bto 36\b/i.test(turn.reply ?? ""), "the reply does not claim the par is now 36");
    noInternalWords(t, turn);
  },
});
