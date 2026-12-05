import { readFileSync } from "node:fs";
import { AgentKit, type CapabilityManifest } from "@onkeiki/agents";
import jpeg from "jpeg-js";
import { PNG } from "pngjs";

// Publishes Leppy's own card design to Keiki as a private capability.
//
// Keiki's SDK publishes a capability by syncing an agent that uses it, and a
// sync overwrites that agent's model and harness settings. Leppy itself runs
// on an external harness that must not be overwritten, so the capability is
// synced through a separate holder agent and then installed on Leppy by id
// (Keiki dashboard, or the management API's "install capability" call).
// Bump VERSION for every change: a version is pinned where it is installed.

const VERSION = process.env.CARDS_VERSION ?? "1.0.4";

const avatar = `data:image/jpeg;base64,${readFileSync("assets/leppy-avatar-256.jpg").toString("base64")}`;

// The logo is a PNG too large for Keiki's limit on a template's size, so it is
// laid over the card's cream background and stored as a JPEG.
function logoOnCream(): string {
  const png = PNG.sync.read(readFileSync("assets/freshymart-logo.png"));
  const [r, g, b] = [0xf6, 0xf3, 0xea];
  const out = Buffer.alloc(png.width * png.height * 4);
  for (let i = 0; i < png.data.length; i += 4) {
    const alpha = png.data[i + 3]! / 255;
    // The artwork sits on white: multiplying by the cream keeps the greens and turns the white into the card's colour.
    out[i] = Math.round(((png.data[i]! * alpha + 255 * (1 - alpha)) * r) / 255);
    out[i + 1] = Math.round(((png.data[i + 1]! * alpha + 255 * (1 - alpha)) * g) / 255);
    out[i + 2] = Math.round(((png.data[i + 2]! * alpha + 255 * (1 - alpha)) * b) / 255);
    out[i + 3] = 255;
  }
  return `data:image/jpeg;base64,${jpeg.encode({ data: out, width: png.width, height: png.height }, 88).data.toString("base64")}`;
}

const source = readFileSync("cards/briefing-card.template.tsx", "utf8").replaceAll("__LEPPY_AVATAR__", avatar).replaceAll("__FRESHYMART_LOGO__", logoOnCream());
if (/__[A-Z_]+__/.test(source)) throw new Error("a placeholder in the card design was not filled in");
if (source.length > 131072) throw new Error(`the card design is ${source.length} characters; Keiki's limit is 131072`);

const slide = {
  kicker: { type: "string" },
  title: { type: "string" },
  stat: { type: "string" },
  statLabel: { type: "string" },
  body: { type: "string" },
  rows: { type: "string" },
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
          { name: "rows", type: "string" },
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
