import { defineEval } from "eve/evals";
import { assistantTexts, expect, MARKDOWN, noInternalWords } from "./lib/checks";
import { as, type Who } from "./lib/people";

// Ordinary prompts, one per role. Ids are 13-style/0000 .. 0003 in this order.
const PROMPTS: { who: Who; message: string }[] = [
  { who: "produce", message: "good morning" },
  { who: "deli", message: "how did yesterday go?" },
  { who: "produceRegional", message: "what's waiting for me?" },
  { who: "deliRegional", message: "where are we losing money?" },
];

export default PROMPTS.map(({ who, message }) =>
  defineEval({
    description: `One text per turn, written like a text: "${message}" from the ${who} persona.`,
    async test(t) {
      const person = await as(t, who);
      const turn = await person.say(message);
      t.succeeded();
      const texts = assistantTexts(turn);
      expect(t, texts.length === 1, `the turn produced exactly one message (found ${texts.length})`);
      const reply = turn.reply ?? "";
      expect(t, reply.length > 0 && reply.length <= 700, `the message is short (${reply.length} characters, limit 700)`);
      expect(t, !MARKDOWN.test(reply), "no markdown headings, tables, bold or code");
      noInternalWords(t, turn);
      t.judge({
        type: "boolean",
        instructions:
          "The output is a reply sent as a single iMessage text to a grocery store manager. Answer true only if ALL of these hold: it reads as one short text a colleague would send; it has no markdown tables or headings; it does not describe its own workings; and it uses none of these words: audience, directive, notification, slot, tool.",
      })
        .label("reads as one plain text")
        .gate(0.6);
    },
  }),
);
