import { defineEvalConfig } from "eve/evals";
import { closePool } from "./lib/db";
import { removeTestPeople } from "./lib/people";

// One eval at a time: they share Leppy's live database, and in
// `principal:` identity mode (lib/people.ts) they share one user row.
export default defineEvalConfig({
  maxConcurrency: 1,
  timeoutMs: 180_000,
  async setup() {
    // A run that was killed leaves its people behind; start clean.
    await removeTestPeople();
  },
  async teardown() {
    try {
      await removeTestPeople();
    } finally {
      await closePool();
    }
  },
});
