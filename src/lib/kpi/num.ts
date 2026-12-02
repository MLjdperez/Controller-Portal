// Decimal helpers for the KPI engine. Every figure is summed with decimal.js (CLAUDE.md: money is never a JS float).
// Ratios are Decimals too; only the charts convert to number, at the last step, to place a point on screen.
import { Decimal, ZERO, amount } from '../money';

export { Decimal, ZERO };
export type Num = Decimal | null;

/** A cell from a snapshot: decimal string, empty or null. Empty and null read as zero for sums. */
export const n = (v: string | null | undefined): Decimal => amount(v ?? null);
/** Like `n`, but keeps "no value" distinct from zero. */
export const nn = (v: string | null | undefined): Num => (v === null || v === undefined || v === '' ? null : amount(v));

export const div = (a: Num, b: Num): Num => (a === null || b === null || b.isZero() ? null : a.div(b));
export const add = (...xs: Num[]): Decimal => xs.reduce<Decimal>((s, x) => (x ? s.plus(x) : s), ZERO);

/**
 * Change between two values: percentage points for % KPIs (0.231 − 0.270 = −0.039), relative change otherwise.
 * Null when either side is missing or the base is zero.
 */
export function chg(v: Num, p: Num, unit: string): Num {
  if (v === null || p === null) return null;
  if (unit === 'pct') return v.minus(p);
  if (p.isZero()) return null;
  return v.minus(p).div(p.abs());
}

const pad = (n: number) => String(n).padStart(2, '0');
/** Month keys are 'YYYY-MM-01', the shape Snowflake returns. */
export function addMonths(m: string, k: number): string {
  const y = +m.slice(0, 4), mo = +m.slice(5, 7) - 1 + k;
  const d = new Date(Date.UTC(y, mo, 1));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-01`;
}
export const monthOf = (isoDate: string) => `${isoDate.slice(0, 7)}-01`;
export const daysIn = (m: string) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).getUTCDate();
export const currentMonth = (now = new Date()) => `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-01`;
