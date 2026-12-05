import pg from "pg";

// The evals read and write Leppy's own database directly, the way
// scripts/rehearse.ts does, to place test people and to check what a turn
// really changed. Deliberately not imported from agent/: the evals should keep
// working while the agent's files are moved around.

let pool: pg.Pool | undefined;

export async function sql<T extends Record<string, any> = Record<string, any>>(text: string, params: unknown[] = []): Promise<T[]> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set. Run the evals with `mise run eval`.");
  pool ??= new pg.Pool({ connectionString: url, max: 2, idleTimeoutMillis: 10_000 });
  return (await pool.query(text, params)).rows as T[];
}

export async function closePool(): Promise<void> {
  await pool?.end();
  pool = undefined;
}
