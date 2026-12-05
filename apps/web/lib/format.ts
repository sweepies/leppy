// How figures read on the board: dollars, percents and plain counts.

// Rows come straight from Leppy's tools, whose shapes differ; the board reads them loosely.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type R = Record<string, any>;

export function money(n: unknown, cents = false): string {
  const v = Number(n);
  if (n == null || !Number.isFinite(v)) return "–";
  const whole = !cents || Number.isInteger(Math.round(v * 100) / 100);
  return `$${v.toLocaleString("en-US", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 })}`;
}

/** "+3%" or "−0.7%": the sign is always written, so colour is never the only signal. */
export function signed(pct: unknown): string {
  const v = Number(pct);
  if (pct == null || !Number.isFinite(v)) return "–";
  return `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v)}%`;
}

export function num(n: unknown, digits = 0): string {
  const v = Number(n);
  if (n == null || !Number.isFinite(v)) return "–";
  return v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export const cap = (s: unknown): string => {
  const t = String(s ?? "");
  return t.charAt(0).toUpperCase() + t.slice(1);
};

/** 'EARTHY BOYS PRODUCE' reads as 'Earthy Boys Produce'. */
export const title = (s: unknown): string => String(s ?? "").toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());

/** True for a block the agent could not read: it carries a sentence instead of data. */
export const unread = (b: unknown): b is { problem: string } => !!b && typeof b === "object" && typeof (b as R).problem === "string" && (b as R).ok === undefined && (b as R).source === undefined;

export const rows = (b: unknown, key: string): R[] => (b && typeof b === "object" && Array.isArray((b as R)[key]) ? ((b as R)[key] as R[]) : []);

/** "2026-12-04" reads as "Fri Dec 4". */
export function day(date: unknown): string {
  const d = new Date(`${String(date)}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? String(date ?? "") : d.toLocaleDateString("en-CA", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
}
