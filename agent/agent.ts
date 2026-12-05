import { defineAgent } from "eve";

export default defineAgent({
  // The one line that chooses the model.
  model: "anthropic/claude-sonnet-5.5",
  reasoning: "low",
  // Leppy only uses its own tools. Eve's defaults (bash, read_file, write_file,
  // web_fetch, web_search, agent) would otherwise be offered to everyone who texts.
  defaultTools: false,
  // Eve saves a checkpoint after every model call, and each save held the next
  // model call back by about 350 ms (measured: 226 to 531 ms). With this, the
  // model calls of one turn (call a tool, then write the reply) share one
  // checkpoint and the wait between them is about 85 ms. The cost: if the
  // function dies in the middle of a turn, the whole turn's model and tool
  // calls run again, not only the last one, so a tool that writes must stay
  // safe to repeat (they answer "already filed", "already set").
  // node_modules/eve/docs/agent-config.md, "Workflow checkpoint batching".
  experimental: { workflow: { modelCallsPerStep: 4 } },
});
