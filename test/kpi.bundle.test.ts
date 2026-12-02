import { describe, expect, it } from 'vitest';
import { parseBundle } from '@/lib/kpi/bundle';

const NOW = new Date(Date.UTC(2026, 11, 2, 18));
const file = (datasets: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ format: 'mlf-kpi-bundle', version: 1, exportedAt: '2026-12-02T17:00:00.000Z', datasets, ...extra });

describe('dashboard data file', () => {
  it('turns each known dataset into rows of text cells', () => {
    const r = parseBundle(file({
      gl_pl: { columns: ['MONTH', 'region', 'amount'], rowCount: 2, rows: [['2026-11-01', 'Houston', '100.50'], ['2026-11-01', 'Dallas', 7]] },
      something_else: { columns: [], rows: [] },
    }), NOW);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.bundle.datasets[0]!.rows[1]).toEqual({ month: '2026-11-01', region: 'Dallas', amount: '7' });
    expect(r.bundle.ignored).toEqual(['something_else']);
    expect(r.bundle.exportedAt.toISOString()).toBe('2026-12-02T17:00:00.000Z');
  });

  it('rejects other files, future dates and damaged datasets', () => {
    expect(parseBundle('not json', NOW)).toMatchObject({ ok: false, error: 'NOT_JSON' });
    expect(parseBundle('{"format":"x"}', NOW)).toMatchObject({ ok: false, error: 'WRONG_FORMAT' });
    expect(parseBundle(file({}, { exportedAt: '2027-06-01T00:00:00Z' }), NOW)).toMatchObject({ ok: false, error: 'BAD_DATE' });
    expect(parseBundle(file({}), NOW)).toMatchObject({ ok: false, error: 'NO_DATASETS' });
    expect(parseBundle(file({ gl_pl: { columns: ['region'], rows: [] } }), NOW)).toMatchObject({ ok: false, error: 'BAD_DATASET' });
    expect(parseBundle(file({ gl_pl: { columns: ['month'], rowCount: 3, rows: [['2026-11-01']] } }), NOW)).toMatchObject({ ok: false, error: 'BAD_DATASET' });
    expect(parseBundle(file({ gl_pl: { columns: ['month', 'a'], rows: [['2026-11-01']] } }), NOW)).toMatchObject({ ok: false, error: 'BAD_DATASET' });
  });
});
