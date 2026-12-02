import { describe, expect, it } from 'vitest';
import { KPI_BY_ID, KPIS, HEADLINE, AREAS, GROUPS } from '@/lib/kpi/defs';
import { computeAll, finCalc, peopleCalc, windowRange, type Data, type Params } from '@/lib/kpi/engine';
import { VIEWS, VIEW_BY_KEY, totals } from '@/lib/kpi/views';
import { watchList } from '@/lib/kpi/watch';
import type { Row } from '@/lib/kpi/snowflake';
import { Decimal } from '@/lib/kpi/num';

const NOW = new Date(Date.UTC(2026, 11, 2));
const P = (over: Partial<Params> = {}): Params => ({ month: '2026-11-01', region: 'All', segment: 'All', win: '3', ...over });

// GL convention: revenue credits are positive in the query output, costs negative (amount = credit − debit).
const pl = (month: string, region: string, l2: string, l3: string, amount: string, cost_pool = 'Other'): Row =>
  ({ month, region, l2, l3, amount, cost_pool });
function glMonth(month: string, scale = '1'): Row[] {
  const s = (v: number) => new Decimal(v).times(scale).toString();
  return [
    pl(month, 'Houston', 'Net revenue', 'Sales', s(600)),
    pl(month, 'Dallas', 'Net revenue', 'Sales', s(400)),
    pl(month, 'Houston', 'Cost of goods sold', 'Product cost', s(-450)),
    pl(month, 'Dallas', 'Cost of goods sold', 'Product cost', s(-300)),
    pl(month, 'Houston', 'Operating expenses', 'Salaries', s(-100), 'Warehouse labor'),
    pl(month, 'Corporate/Other', 'Operating expenses', 'Depreciation expense', s(-20)),
  ];
}

describe('finCalc', () => {
  const gl = [...glMonth('2025-11-01'), ...glMonth('2026-10-01'), ...glMonth('2026-11-01', '1.1')];
  const m = finCalc(gl, [], 'All');

  it('builds the P&L from signed GL amounts', () => {
    const r = m.rows.get('2026-11-01')!;
    expect(r.revenue!.toString()).toBe('1100');
    expect(r.cogs!.toString()).toBe('825');
    expect(r.gross_profit!.toString()).toBe('275');
    expect(r.gm_pct!.toString()).toBe('0.25');
    // EBITDA adds back depreciation: 275 − 132 + 22
    expect(r.ebitda!.toString()).toBe('165');
    expect(r.net_income!.toString()).toBe('143');
  });

  it('gives month-over-month and year-over-year change, in points for % KPIs', () => {
    const r = m.rows.get('2026-11-01')!;
    expect(r.revenue_mom!.toFixed(4)).toBe('0.1000');
    expect(r.revenue_yoy!.toFixed(4)).toBe('0.1000');
    expect(r.gm_pct_mom!.toString()).toBe('0');
  });

  it('filters the P&L to a GL region but keeps company revenue for working-capital days', () => {
    const r = finCalc(gl, [], 'Dallas').rows.get('2026-11-01')!;
    expect(r.revenue!.toString()).toBe('440');
    expect(r.company_revenue!.toString()).toBe('1100');
  });
});

describe('peopleCalc', () => {
  const adp = (month: string, headcount: number, terms: number, covered = true): Row => ({
    month, department: '200 Warehouse', location: 'Houston', headcount: String(headcount), hires: '1', terms: String(terms),
    hourly_employees: '10', regular_hours: '1600.00', overtime_hours: '400.00', pto_hours: '40.00', holiday_hours: '0', unpaid_hours: '0',
    leave_hours: '0', hours_covered: covered ? '1' : '0',
  });

  it('reads hours only in months the timecards cover', () => {
    const m = peopleCalc({ adp: [adp('2026-10-01', 20, 1, false), adp('2026-11-01', 20, 2)], gl_pl: [] }, 'All', NOW);
    expect(m.rows.get('2026-10-01')!.ot_hours).toBeNull();
    expect(m.rows.get('2026-11-01')!.ot_pct_hours!.toString()).toBe('0.2');
    expect(m.rows.get('2026-11-01')!.turnover_pct!.toString()).toBe('0.1');
  });

  it('needs twelve months for trailing turnover', () => {
    const rows = Array.from({ length: 12 }, (_, i) => adp(`2026-${String(i + 1).padStart(2, '0')}-01`, 20, 1));
    const m = peopleCalc({ adp: rows, gl_pl: [] }, 'All', NOW);
    expect(m.rows.get('2026-11-01')!.turnover_ttm).toBeNull();
    expect(m.rows.get('2026-12-01')!.turnover_ttm!.toString()).toBe('0.6');
  });

  it('has no headcount at all without ADP data (missing, not zero)', () => {
    const m = peopleCalc({ adp: undefined, gl_pl: glMonth('2026-11-01') }, 'All', NOW);
    expect(m.rows.get('2026-11-01')!.headcount).toBeNull();
  });
});

describe('computeAll', () => {
  const data: Data = { gl_pl: [...glMonth('2026-10-01'), ...glMonth('2026-11-01', '0.8')], gl_bs: [] };

  it('reports a KPI as missing when a dataset it needs is not loaded', () => {
    const c = computeAll(data, P(), NOW);
    expect(c.get(KPI_BY_ID.get('revenue')!).status).toBe('ok');
    expect(c.get(KPI_BY_ID.get('otif')!).status).toBe('missing');
    expect(c.get(KPI_BY_ID.get('otif')!).value).toBeNull();
  });

  it('returns a monthly series with last year alongside', () => {
    const s = computeAll(data, P(), NOW).series(KPI_BY_ID.get('revenue')!, 13);
    expect(s.map(x => x.month)).toEqual(['2026-10-01', '2026-11-01']);
    expect(s[1]!.py).toBeNull();
  });

  it('puts KPIs that moved against their good direction on the watch list', () => {
    const w = watchList(computeAll(data, P(), NOW));
    const ids = w.map(x => x.def.id);
    expect(ids).toContain('revenue'); // −20%
    expect(ids).not.toContain('gm_pct'); // unchanged
  });

  it('builds every breakdown without throwing, even with no data', () => {
    const empty = computeAll({}, P(), NOW);
    for (const v of VIEWS) expect(() => v.build({}, empty, P(), 'en')).not.toThrow();
  });

  it('totals money and counts but not ratios', () => {
    const c = computeAll(data, P(), NOW);
    const t = VIEW_BY_KEY.get('gl_region')!.build(data, c, P(), 'en');
    const sums = totals(t);
    expect(sums.rev!.toString()).toBe('800');
    expect(sums.gm).toBeNull();
  });
});

describe('windowRange', () => {
  it('covers the drill window ending at the selected month', () => {
    expect(windowRange('2026-11-01', '3')).toEqual({ start: '2026-09-01', end: '2026-11-01' });
    expect(windowRange('2026-11-01', 'ytd')).toEqual({ start: '2026-01-01', end: '2026-11-01' });
    expect(windowRange('2026-11-01', '12')).toEqual({ start: '2025-12-01', end: '2026-11-01' });
  });
});

describe('KPI catalog', () => {
  it('has unique ids, both languages, and breakdowns that exist', () => {
    expect(new Set(KPIS.map(d => d.id)).size).toBe(KPIS.length);
    for (const d of KPIS) {
      expect(d.en.label && d.en.def && d.es.label && d.es.def, d.id).toBeTruthy();
      for (const v of d.views) expect(VIEW_BY_KEY.has(v), `${d.id} → ${v}`).toBe(true);
      expect(GROUPS[d.area], d.id).toContain(d.group);
    }
    for (const id of HEADLINE) expect(KPI_BY_ID.has(id)).toBe(true);
    expect(AREAS.every(a => KPIS.some(d => d.area === a))).toBe(true);
  });
});
