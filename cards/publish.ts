import { readFileSync } from "node:fs";
import { AgentKit, type CapabilityManifest } from "@onkeiki/agents";

// Publishes Leppy's own card design to Keiki as a private capability.
//
// Keiki's SDK publishes a capability by syncing an agent that uses it, and a
// sync overwrites that agent's model and harness settings. Leppy itself runs
// on an external harness that must not be overwritten, so the capability is
// synced through a separate holder agent and then installed on Leppy by id
// (Keiki dashboard, or the management API's "install capability" call).
// Bump VERSION for every change: a version is pinned where it is installed.

const VERSION = process.env.CARDS_VERSION ?? "1.0.1";

const avatar = `data:image/jpeg;base64,${readFileSync("assets/leppy-avatar-256.jpg").toString("base64")}`;
const source = readFileSync("cards/briefing-card.template.tsx", "utf8").replaceAll("__LEPPY_AVATAR__", avatar);
if (source.includes("__LEPPY_AVATAR__")) throw new Error("the avatar placeholder was not filled in");

const slide = {
  kicker: { type: "string" },
  title: { type: "string" },
  stat: { type: "string" },
  statLabel: { type: "string" },
  body: { type: "string" },
  source: { type: "string" },
  slideNumber: { type: "number" },
  totalSlides: { type: "number" },
} as const;

const manifest = {
  slug: "freshymart-cards",
  version: VERSION,
  title: "FreshyMart cards",
  description: "Leppy's briefing cards in FreshyMart's colours: one figure, one sentence and its source per card.",
  runtime: "render-template",
  templates: [
    {
      name: "briefing",
      source,
      inputSchema: {
        fields: [
          { name: "kicker", type: "string", required: true },
          { name: "title", type: "string", required: true },
          { name: "stat", type: "string" },
          { name: "statLabel", type: "string" },
          { name: "body", type: "string", required: true },
          { name: "source", type: "string" },
          { name: "slideNumber", type: "number", required: true },
          { name: "totalSlides", type: "number", required: true },
        ],
      },
    },
  ],
  tools: [
    {
      name: "render_briefing_cards",
      description: "Send a briefing as a swipeable stack of FreshyMart cards. Called by Leppy's own code, not chosen by the model.",
      inputSchema: {
        type: "object",
        properties: {
          slides: { type: "array", minItems: 1, maxItems: 10, items: { type: "object", properties: slide, required: ["kicker", "title", "body", "slideNumber", "totalSlides"] } },
          fallback_text: { type: "string" },
        },
        required: ["slides", "fallback_text"],
      },
      run: { kind: "render-template", template: "briefing" },
    },
  ],
} as unknown as CapabilityManifest;

const kit = AgentKit.create({
  apiKey: process.env.KEIKI_API_KEY!,
  name: "Leppy card designs",
  agent: {
    model: "openai/gpt-4o-mini",
    maxSteps: 1,
    historyLimit: 1,
    systemPrompt: () => "This agent only holds Leppy's card designs. It does not talk to anyone.",
    tools: [],
    capabilities: [manifest],
  },
});
await kit.sync();
console.log(`template source: ${source.length} characters (limit 131072)`);
