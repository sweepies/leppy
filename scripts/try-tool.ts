// Run one of Leppy's tools as a given person, against the real databases,
// without a phone or a deploy:
//
//   mise run tool -- my_status '{}' --as +19995550001
//   mise run tool -- swap_role '{"want":"deli_manager"}' --as +19995550001
//
// Use numbers starting +1999555 for tests; `mise run test:cleanup` removes them.
import { closePools } from "../agent/lib/db";

const args = process.argv.slice(2);
const asAt = args.indexOf("--as");
const phone = asAt >= 0 ? args[asAt + 1]! : "+19995550001";
const [name, json = "{}"] = args.filter((_, i) => asAt < 0 || (i !== asAt && i !== asAt + 1));
if (!name) throw new Error("usage: try-tool.ts <tool_name> '<json input>' [--as <phone>]");

const tool = (await import(`../agent/tools/${name}.ts`)).default;
const ctx = { session: { auth: { current: { principalId: phone, attributes: {} } } } };
try {
  const input = tool.inputSchema?.parse ? tool.inputSchema.parse(JSON.parse(json)) : JSON.parse(json);
  const out = await tool.execute(input, ctx);
  console.log(JSON.stringify(out, null, 2));
} catch (e) {
  console.log("TOOL ERROR:", e instanceof Error ? `${e.name}: ${e.message}` : e);
  process.exitCode = 1;
} finally {
  await closePools();
}
