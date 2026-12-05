import { defineDynamic, defineInstructions } from "eve/instructions";
import { BOARD_AUTHENTICATOR } from "../lib/board-auth";

// One addition for a question asked from the person's board (the web page in
// apps/web) instead of by text. Everything else in the instructions holds: the
// drawer on the board is as narrow as a text bubble.
//
// It is told apart by who authenticated the turn (agent/channels/eve.ts), not
// by the channel alone, so the evals, which also arrive on the Eve channel,
// are answered exactly as a text is.
const ON_THE_BOARD = `# This person is asking from their board

They are reading their board, a web page you texted them the link to, and typed this beside it. Your reply appears in a narrow panel next to it, so write it exactly as you would a text.

- What a tool returns is drawn for them as a table or a card right under your reply, so the rows are already in front of them. Reply with the bottom line only: one to three sentences, the one or two numbers that matter and what you would do about them. Never go through the items or the stores one by one, and never write a line that starts with a dash.
- A note in this turn that starts with \`{"on_their_board"\` names the record or the figure they had open when they asked. "This", "it" and "that one" mean that record: look it up with the tool for that kind of record before answering.
- They are already on their board, so do not send them a link to it.`;

export default defineDynamic((ctx) => {
  if (ctx.session.auth.current?.authenticator !== BOARD_AUTHENTICATOR) return null;
  return defineInstructions({ content: ON_THE_BOARD });
});
