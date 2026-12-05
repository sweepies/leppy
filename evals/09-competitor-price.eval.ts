import { defineEval } from "eve/evals";
import { called, DOLLARS, expect, noInternalWords, replyHas } from "./lib/checks";
import { sql } from "./lib/db";
import { as } from "./lib/people";

export default defineEval({
  description: "A competitor's price is reported: competitor_price records it and the reply says it went to the regional manager.",
  async test(t) {
    const pat = await as(t, "produce");
    // The same price twice is a repeat, so the eval's earlier report goes first.
    await sql("delete from notifications where ref in (select 'price:' || id from price_reports where reported_by = $1)", [pat.userId]);
    await sql("delete from price_reports where reported_by = $1", [pat.userId]);

    const turn = await pat.say("Whole Foods has romaine hearts 3ct at 3.49");
    t.succeeded();
    expect(t, called(turn, "competitor_price", (i) => Number(i.their_price) === 3.49), "competitor_price was called with their price, 3.49");
    const reports = await sql("select id from price_reports where reported_by = $1", [pat.userId]);
    expect(t, reports.length === 1, `one price report is on record (found ${reports.length})`);
    replyHas(t, turn, /regional manager/i, "the reply says it went to the regional manager");
    replyHas(t, turn, DOLLARS, "the reply gives our price or the weekly dollars");
    noInternalWords(t, turn);
  },
});
