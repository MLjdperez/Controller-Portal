// Read the latest good snapshot of each KPI dataset, and how fresh each one is.
// The page never queries Snowflake: it reads what the refresh job stored. A dataset with no good snapshot is
// left out of the data, so its KPIs read "missing", never 0.
import 'server-only';
import type { KpiSource } from '@prisma/client';
import { db } from '../db';
import type { Data } from './engine';
import type { Row } from './snowflake';

export type Freshness = {
  dataset: string;
  source: KpiSource | null;
  okAt: Date | null;
  rowCount: number | null;
  /** The most recent attempt failed after the good snapshot: the page is showing older data. */
  lastFailure: { at: Date; error: string | null } | null;
};

// Snapshots never change once written, so their rows can be kept in memory by id. Bounded so an old process
// doesn't hold every snapshot it ever served.
const cache = new Map<string, Row[]>();
const CACHE_MAX = 40;

export async function loadKpiData(datasets?: readonly string[]): Promise<{ data: Data; freshness: Freshness[] }> {
  const where = datasets ? { dataset: { in: [...datasets] } } : {};
  const [latestOk, latestAny] = await Promise.all([
    db.kpiSnapshot.findMany({
      where: { ...where, status: 'OK' }, distinct: ['dataset'], orderBy: [{ dataset: 'asc' }, { takenAt: 'desc' }],
      select: { id: true, dataset: true, source: true, takenAt: true, rowCount: true },
    }),
    db.kpiSnapshot.findMany({
      where, distinct: ['dataset'], orderBy: [{ dataset: 'asc' }, { takenAt: 'desc' }],
      select: { dataset: true, source: true, status: true, takenAt: true, error: true },
    }),
  ]);

  const need = latestOk.filter(s => !cache.has(s.id)).map(s => s.id);
  if (need.length) {
    const loaded = await db.kpiSnapshot.findMany({ where: { id: { in: need } }, select: { id: true, rows: true } });
    for (const s of loaded) {
      if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
      cache.set(s.id, Array.isArray(s.rows) ? (s.rows as unknown as Row[]) : []);
    }
  }

  const data: Data = {};
  for (const s of latestOk) { const rows = cache.get(s.id); if (rows) data[s.dataset] = rows; }

  const okBy = new Map(latestOk.map(s => [s.dataset, s]));
  const names = new Set([...(datasets ?? []), ...latestAny.map(s => s.dataset)]);
  const freshness: Freshness[] = [...names].sort().map(dataset => {
    const ok = okBy.get(dataset), any = latestAny.find(s => s.dataset === dataset);
    return {
      dataset, source: ok?.source ?? any?.source ?? null, okAt: ok?.takenAt ?? null, rowCount: ok?.rowCount ?? null,
      lastFailure: any && any.status === 'FAILED' && (!ok || any.takenAt > ok.takenAt) ? { at: any.takenAt, error: any.error } : null,
    };
  });
  return { data, freshness };
}

/** The latest month that has closed books: the month before the newest GL month with revenue, if that is the current month. */
export function defaultMonth(data: Data, now = new Date()): string | null {
  const months = new Set<string>();
  for (const r of data.gl_pl ?? []) if (r.month && r.l2 === 'Net revenue') months.add(r.month);
  const sorted = [...months].sort();
  const cur = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-01`;
  const last = sorted.at(-1);
  if (!last) return null;
  return last >= cur && sorted.length > 1 ? sorted.at(-2)! : last;
}

/** Months the GL has, newest first, for the month picker. */
export function glMonths(data: Data): string[] {
  const s = new Set<string>();
  for (const r of data.gl_pl ?? []) if (r.month) s.add(r.month);
  return [...s].sort().reverse();
}

export function segments(data: Data): string[] {
  const s = new Set<string>();
  for (const r of data.sales_monthly ?? []) if (r.segment) s.add(r.segment);
  return [...s].sort();
}
