import { defineEval } from "eve/evals";
import { called, expect, noInternalWords, replyHas } from "./lib/checks";
import { sql } from "./lib/db";
import { as, INVOICE, PRODUCE_STORE } from "./lib/people";

export default defineEval({
  description: "A produce manager reports a short and bad delivery in plain words: a claim is filed, and the reply gives the dollar total and says it waits for the regional manager.",
  async test(t) {
    const pat = await as(t, "produce");
    // A fresh filing every run: the eval's own earlier claim on this invoice goes first.
    await sql("delete from notifications where ref in (select 'claim:' || id from claims where submitted_by = $1)", [pat.userId]);
    await sql("delete from claims where submitted_by = $1", [pat.userId]);

    const turn = await pat.say(`This morning's Earthy Boys delivery, invoice ${INVOICE}, came 3 cases short on romaine hearts, and 2 of the cases that did show up are slimy. Please file the claim.`);
    t.succeeded();
    expect(t, called(turn, "file_claim"), "file_claim was called and completed");

    const claims = await sql<{ id: string; status: string; total: string; lines: string }>(
      `select c.id, c.status, coalesce(sum(l.qty * l.price), 0) as total, count(l.*) as lines
       from claims c left join claim_lines l on l.claim_id = c.id
       where c.str_nbr = $1 and c.invoice_nbr = $2 group by c.id, c.status`,
      [PRODUCE_STORE.number, INVOICE],
    );
    expect(t, claims.length === 1, `exactly one claim exists on invoice ${INVOICE} (found ${claims.length})`);
    const claim = claims[0];
    expect(t, claim?.status === "pending_rm", `the claim waits for the regional manager (status ${claim?.status})`);
    expect(t, Number(claim?.lines) === 2, `short and slimy are two lines (found ${claim?.lines})`);

    // The reply states the total the database holds, whatever that is.
    const total = Math.round(Number(claim?.total ?? 0));
    const reply = (turn.reply ?? "").replaceAll(",", "");
    expect(t, total > 0 && new RegExp(`\\$\\s?${total}\\b`).test(reply), `the reply states the claim's total, $${total}`);
    replyHas(t, turn, /regional manager/i, "the reply says it is with the regional manager");
    noInternalWords(t, turn);
  },
});
