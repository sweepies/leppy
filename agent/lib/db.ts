import pg from "pg";

// Two databases, deliberately separate:
//   leppy   Leppy's own state (read and write)
//   legacy  the customer's system, reached through a read-only role
const pools: Record<string, pg.Pool> = {};

// Both URLs go through Neon's pooler, so a connection here is cheap for the
// database. One Vercel instance serves many people's turns at once, and a turn
// runs several queries together (a briefing, a welcome), so the pool must be
// wide enough that they do not queue behind each other: 3 was the queue.
function openPool(name: string, url: string): pg.Pool {
  const p = new pg.Pool({ connectionString: url, max: 10, idleTimeoutMillis: 10_000 });
  // An idle connection the server closed is reported here. Without a listener
  // node treats it as an unhandled error and the instance dies mid-turn.
  p.on("error", (e) => console.error(`${name} database pool: idle connection lost:`, e.message));
  return p;
}

function pool(name: "leppy" | "legacy"): pg.Pool {
  const url = name === "leppy" ? process.env.DATABASE_URL : process.env.LEGACY_DATABASE_URL;
  if (!url) throw new Error(`${name === "leppy" ? "DATABASE_URL" : "LEGACY_DATABASE_URL"} is not set`);
  return (pools[name] ??= openPool(name, url));
}

export type Row = Record<string, any>;

/** Run a query against Leppy's own database. */
export async function leppy<T extends Row = Row>(text: string, params: unknown[] = []): Promise<T[]> {
  return (await pool("leppy").query(text, params)).rows as T[];
}

/** Run a query against the customer's legacy database. The role can only read. */
export async function legacy<T extends Row = Row>(text: string, params: unknown[] = []): Promise<T[]> {
  return (await pool("legacy").query(text, params)).rows as T[];
}

/** Run several statements on Leppy's database in one transaction. */
export async function leppyTx<T>(fn: (q: <R extends Row = Row>(text: string, params?: unknown[]) => Promise<R[]>) => Promise<T>): Promise<T> {
  const client = await pool("leppy").connect();
  try {
    await client.query("begin");
    const out = await fn(async (text, params = []) => (await client.query(text, params)).rows as any);
    await client.query("commit");
    return out;
  } catch (e) {
    await client.query("rollback");
    throw e;
  } finally {
    client.release();
  }
}

/** "Today" for the demo: the Vancouver calendar date, whatever the server's clock zone. */
export function storyToday(): { date: string; yyyymmdd: number } {
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Vancouver" }).format(new Date());
  return { date, yyyymmdd: Number(date.replaceAll("-", "")) };
}

/** Close the pools. Only scripts need this; the deployed app keeps them open. */
export async function closePools(): Promise<void> {
  await Promise.all(Object.values(pools).map((p) => p.end()));
  for (const k of Object.keys(pools)) delete pools[k];
}
