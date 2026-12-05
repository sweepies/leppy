import { defineAgent } from "eve";

export default defineAgent({
  // The one line that chooses the model.
  model: "anthropic/claude-sonnet-5.5",
  reasoning: "low",
  // Leppy only uses its own tools. Eve's defaults (bash, read_file, write_file,
  // web_fetch, web_search, agent) would otherwise be offered to everyone who texts.
  defaultTools: false,
});
