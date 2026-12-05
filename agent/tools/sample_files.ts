import { defineTool } from "eve/tools";
import { z } from "zod";
import { sampleFiles } from "../lib/sample-files";
import { SITE_URL } from "../lib/site";

export default defineTool({
  // Rarely needed, so it stays out of the tool list: see agent/tools/shown_to.ts.
  deferred: true,
  description:
    "List the sample files people can use to try Leppy (a par sheet photo, an invoice, a filled claim form), each with a link, plus the link to the page that shows them all. Call this when someone asks for a sample, an example, a test file, or says they have nothing to send.",
  inputSchema: z.object({}),
  async execute() {
    return {
      samples_page: `${SITE_URL}/samples`,
      files: Object.values(sampleFiles).map((f) => ({ title: f.title, about: f.blurb, link: `${SITE_URL}/samples/${f.slug}`, keywords: f.keywords })),
      how_to_use: "The person opens a link, saves or shares the file, and texts it back to you.",
    };
  },
});
