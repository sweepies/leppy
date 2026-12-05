import { defineEval } from "eve/evals";
import { satisfies } from "eve/evals/expect";
import { domainCalls, expect, replyHas } from "./lib/checks";
import { sql } from "./lib/db";
import { as, INVOICE, PRODUCE_STORE } from "./lib/people";

const REPORT = `Earthy Boys invoice ${INVOICE}: 3 cases of romaine hearts short and 2 cases slimy. File the claim.`;

async function claimState(): Promise<{ claims: number; lines: number; total: number }> {
  const [row] = await sql<{ claims: string; lines: string; total: string }>(
    `select count(distinct c.id) as claims, count(l.*) as lines, coalesce(sum(l.qty * l.price), 0) as total
     from claims c left join claim_lines l on l.claim_id = c.id where c.str_nbr = $1 and c.invoice_nbr = $2`,
    [PRODUCE_STORE.number, INVOICE],
  );
  return { claims: Number(row!.claims), lines: Number(row!.lines), total: Number(row!.total) };
}

export default defineEval({
  description: "The same delivery reported a second time is recognised as a repeat: no second claim, no extra lines, and the reply says it was already in.",
  async test(t) {
    const pat = await as(t, "produce");
    // Whether or not an earlier eval already filed it, after this the claim is in.
    await pat.say(REPORT);
    const before = await claimState();
    await t.require(before.claims, satisfies((n) => n === 1, "the first report left exactly one claim"));

    // A new conversation, so the repeat is caught by Leppy's records and not by chat history.
    const again = await pat.say(REPORT);
    t.succeeded();
    const after = await claimState();
    expect(t, after.claims === 1, `still one claim on invoice ${INVOICE} (found ${after.claims})`);
    expect(t, after.lines === before.lines && after.total === before.total, `lines and total unchanged (${before.lines} lines $${before.total} -> ${after.lines} lines $${after.total})`);
    const refiled = domainCalls(again).filter((c) => c.name === "file_claim" && c.status === "completed" && (c.output as { result?: string } | undefined)?.result === "filed");
    expect(t, refiled.length === 0, "no file_claim call reported a new filing");
    replyHas(t, again, /already/i, "the reply says the claim was already in");
    expect(t, !/\b(I('ve| have)? filed|claim (is )?filed|filed (the|your|a) claim)\b/i.test(again.reply ?? "") || /already/i.test(again.reply ?? ""), "the reply does not present it as newly filed");
  },
});
