// The data file the Claude dashboard "Mama Lycha Controller KPIs" downloads with "Download data for portal":
// the same Snowflake datasets as queries.ts, read with the Controller's own Snowflake access in Claude, so the
// portal needs no Snowflake connection of its own. Each dataset in the file becomes one KPI snapshot.
import { createHash } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { audit } from '../audit-core';
import { SNOWFLAKE_DATASETS } from './queries';
import { prune } from './refresh';
import type { Row } from './snowflake';

export const BUNDLE_FORMAT = 'mlf-kpi-bundle';

/** The date column each month-grained dataset must have, so a file from another query is caught. */
const KEY_COLUMN: Record<string, string> = {
  gl_pl: 'month', gl_bs: 'month', fulfillment: 'month', ship_daily: 'day', inv_adjust: 'month', inv_health: 'month',
  deliveries: 'month', sales_monthly: 'month', sales_cat: 'month', sales_counts: 'month',
  accounts_monthly: 'month', items_monthly: 'month', fill_accounts_monthly: 'month',
  ar_aging: 'total', ap_aging: 'total', inv_items: 'item_code', price_sens: 'item_code',
};

export type BundleDataset = { dataset: string; rows: Row[] };
export type ParsedBundle = { exportedAt: Date; datasets: BundleDataset[]; ignored: string[] };
export type BundleError = 'NOT_JSON' | 'WRONG_FORMAT' | 'BAD_DATE' | 'NO_DATASETS' | 'BAD_DATASET';
export type BundleParse = { ok: true; bundle: ParsedBundle } | { ok: false; error: BundleError; detail?: string };

const cell = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return JSON.stringify(v);
};

export function parseBundle(text: string, now = new Date()): BundleParse {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return { ok: false, error: 'NOT_JSON' }; }
  const b = raw as { format?: unknown; version?: unknown; exportedAt?: unknown; datasets?: unknown };
  if (!b || typeof b !== 'object' || b.format !== BUNDLE_FORMAT || b.version !== 1 || !b.datasets || typeof b.datasets !== 'object')
    return { ok: false, error: 'WRONG_FORMAT' };
  const exportedAt = new Date(String(b.exportedAt));
  if (Number.isNaN(exportedAt.getTime()) || exportedAt.getTime() > now.getTime() + 86_400_000 || exportedAt.getUTCFullYear() < 2024)
    return { ok: false, error: 'BAD_DATE' };

  const known = new Set<string>(SNOWFLAKE_DATASETS);
  const datasets: BundleDataset[] = [];
  const ignored: string[] = [];
  for (const [name, value] of Object.entries(b.datasets as Record<string, unknown>)) {
    if (!known.has(name)) { ignored.push(name); continue; }
    const d = value as { columns?: unknown; rows?: unknown; rowCount?: unknown };
    const columns = Array.isArray(d?.columns) && d.columns.every(c => typeof c === 'string') ? (d.columns as string[]).map(c => c.toLowerCase()) : null;
    if (!columns || !Array.isArray(d.rows)) return { ok: false, error: 'BAD_DATASET', detail: name };
    const key = KEY_COLUMN[name];
    if (key && !columns.includes(key)) return { ok: false, error: 'BAD_DATASET', detail: `${name}: no ${key} column` };
    if (typeof d.rowCount === 'number' && d.rowCount !== d.rows.length) return { ok: false, error: 'BAD_DATASET', detail: `${name}: ${d.rows.length} of ${d.rowCount} rows` };
    const rows: Row[] = [];
    for (const r of d.rows as unknown[]) {
      if (!Array.isArray(r) || r.length !== columns.length) return { ok: false, error: 'BAD_DATASET', detail: `${name}: a row has the wrong number of cells` };
      const o: Row = {};
      columns.forEach((c, i) => { o[c] = cell(r[i]); });
      rows.push(o);
    }
    datasets.push({ dataset: name, rows });
  }
  if (!datasets.length) return { ok: false, error: 'NO_DATASETS' };
  return { ok: true, bundle: { exportedAt, datasets, ignored } };
}

export type BundleImport =
  | { ok: true; exportedAt: Date; loaded: { dataset: string; rows: number }[]; missing: string[]; ignored: string[] }
  | { ok: false; error: BundleError; detail?: string };

/** One OK snapshot per dataset in the file, dated when the file was exported, so an older file never replaces newer data. */
export async function importBundle(db: PrismaClient, file: { name: string; bytes: Uint8Array }, opts: { userId?: string | null } = {}): Promise<BundleImport> {
  const t0 = Date.now();
  const sha256 = createHash('sha256').update(file.bytes).digest('hex');
  const parsed = parseBundle(Buffer.from(file.bytes).toString('utf8'));
  if (!parsed.ok) {
    await audit(db, { userId: opts.userId ?? null, action: 'IMPORT', objectType: 'KpiSnapshot',
      summary: `Dashboard data file rejected: ${parsed.error}${parsed.detail ? ` (${parsed.detail})` : ''}`,
      after: { file: file.name, sha256, bytes: file.bytes.length } });
    return parsed;
  }
  const { exportedAt, datasets, ignored } = parsed.bundle;
  for (const d of datasets) {
    await db.kpiSnapshot.create({
      data: {
        dataset: d.dataset, source: 'ARTIFACT', status: 'OK', takenAt: exportedAt, rowCount: d.rows.length,
        rows: d.rows as unknown as Prisma.InputJsonValue, sourceHash: sha256, durationMs: Date.now() - t0, takenById: opts.userId ?? null,
      },
    });
  }
  const loaded = datasets.map(d => ({ dataset: d.dataset, rows: d.rows.length }));
  const missing = SNOWFLAKE_DATASETS.filter(n => !datasets.some(d => d.dataset === n));
  await audit(db, {
    userId: opts.userId ?? null, action: 'IMPORT', objectType: 'KpiSnapshot',
    summary: `Dashboard data file ${file.name} (exported ${exportedAt.toISOString()}): ${loaded.length} datasets` +
      (missing.length ? `, missing ${missing.join(', ')}` : ''),
    after: { file: file.name, sha256, bytes: file.bytes.length, exportedAt: exportedAt.toISOString(), loaded, missing, ignored },
  });
  await prune(db);
  return { ok: true, exportedAt, loaded, missing, ignored };
}
