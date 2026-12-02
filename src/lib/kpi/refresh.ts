// Take a KPI snapshot of every Snowflake dataset, append it, audit the run and prune old snapshots.
// Runs from the "Refresh now" button and from the scheduled job (scripts/kpi-refresh.ts).
import { createHash } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { audit } from '../audit-core';
import { QUERIES, SNOWFLAKE_DATASETS, type SnowflakeDataset } from './queries';
import { snowflakeEnv, withSnowflake, type Row, type Runner } from './snowflake';

/** Snapshots kept per dataset. The page only reads the latest; the rest are for comparison and rollback. */
export const KEEP_OK = 7;
const KEEP_FAILED_DAYS = 30;

export type DatasetResult = { dataset: string; status: 'OK' | 'FAILED'; rows: number; ms: number; error?: string };
export type RefreshSummary =
  | { ok: true; results: DatasetResult[] }
  | { ok: false; error: 'NOT_CONFIGURED'; missing: string[] }
  | { ok: false; error: 'CONNECT_FAILED'; message: string };

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** A Snowflake error can quote SQL; keep the first line and cap the length so nothing large lands in the log. */
export function shortError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  return (msg.split('\n')[0] ?? msg).slice(0, 300);
}

/** The part that needs no network, so tests can drive it with a fake runner. */
export async function snapshotAll(
  db: PrismaClient,
  run: Runner,
  opts: { userId?: string | null; datasets?: readonly SnowflakeDataset[] } = {},
): Promise<DatasetResult[]> {
  const results: DatasetResult[] = [];
  for (const dataset of opts.datasets ?? SNOWFLAKE_DATASETS) {
    const sql = QUERIES[dataset];
    const t0 = Date.now();
    let rows: Row[] | null = null;
    let error: string | undefined;
    try {
      rows = await run(sql);
    } catch (e) {
      error = shortError(e);
    }
    const ms = Date.now() - t0;
    await db.kpiSnapshot.create({
      data: {
        dataset, source: 'SNOWFLAKE', status: rows ? 'OK' : 'FAILED',
        rowCount: rows?.length ?? 0, rows: (rows ?? undefined) as Prisma.InputJsonValue | undefined,
        sourceHash: sha256(sql), durationMs: ms, error, takenById: opts.userId ?? null,
      },
    });
    results.push({ dataset, status: rows ? 'OK' : 'FAILED', rows: rows?.length ?? 0, ms, ...(error ? { error } : {}) });
  }
  const failed = results.filter(r => r.status === 'FAILED').length;
  await audit(db, {
    userId: opts.userId ?? null, action: 'IMPORT', objectType: 'KpiSnapshot',
    summary: `KPI refresh from Snowflake: ${results.length - failed} datasets OK, ${failed} failed`,
    after: { results: results.map(r => ({ ...r })) },
  });
  await prune(db);
  return results;
}

/** Keep the newest KEEP_OK good snapshots per dataset, and failures for KEEP_FAILED_DAYS. */
export async function prune(db: PrismaClient) {
  const datasets = await db.kpiSnapshot.findMany({ distinct: ['dataset'], select: { dataset: true } });
  for (const { dataset } of datasets) {
    const keep = await db.kpiSnapshot.findMany({
      where: { dataset, status: 'OK' }, orderBy: { takenAt: 'desc' }, take: KEEP_OK, select: { id: true },
    });
    await db.kpiSnapshot.deleteMany({ where: { dataset, status: 'OK', id: { notIn: keep.map(k => k.id) } } });
  }
  await db.kpiSnapshot.deleteMany({
    where: { status: 'FAILED', takenAt: { lt: new Date(Date.now() - KEEP_FAILED_DAYS * 86_400_000) } },
  });
}

export async function refreshFromSnowflake(
  db: PrismaClient,
  opts: { userId?: string | null; datasets?: readonly SnowflakeDataset[] } = {},
): Promise<RefreshSummary> {
  const env = snowflakeEnv();
  if (!env.ok) return { ok: false, error: 'NOT_CONFIGURED', missing: env.missing };
  try {
    const results = await withSnowflake(env.config, run => snapshotAll(db, run, opts));
    return { ok: true, results };
  } catch (e) {
    const message = shortError(e);
    await audit(db, {
      userId: opts.userId ?? null, action: 'IMPORT', objectType: 'KpiSnapshot',
      summary: `KPI refresh from Snowflake failed to connect: ${message}`,
    });
    return { ok: false, error: 'CONNECT_FAILED', message };
  }
}
