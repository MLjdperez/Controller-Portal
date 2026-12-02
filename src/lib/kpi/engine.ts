// KPI calculations over the latest snapshots. Pure functions: no database, no clock except `now` passed in.
// Ported from the Claude "Mama Lycha Controller KPIs" dashboard (kpi.js calcs fin, ops, inv, people, sales, aging,
// acct), with every sum in decimal.js. Region rules: the GL splits Houston (segments 001/005) and Dallas (002);
// Austin/San Antonio posts inside Houston, so GL figures show company totals when Austin is picked.
import { KPIS, type CalcKey, type KpiDef } from './defs';
import type { Row } from './snowflake';
import { ADP_DATASET } from './adp';
import { Decimal, ZERO, add, addMonths, chg, currentMonth, daysIn, div, n, type Num } from './num';

export type Data = Partial<Record<string, Row[]>>;
export type Win = '1' | '3' | 'ytd' | '12';
export type Params = { month: string; region: string; segment: string; win: Win };
export type Vals = Record<string, Num>;
export type Monthly = { kind: 'monthly'; rows: Map<string, Vals>; labels: Map<string, Record<string, string>> };
export type Single = { kind: 'single'; row: Vals; labels: Record<string, string> };

const GL_REGIONS = new Set(['Houston', 'Dallas']);
const isGlRegion = (r: string) => GL_REGIONS.has(r);

/** Datasets each calculation reads. A missing one makes its KPIs "missing", never zero. */
export const NEEDS: Record<CalcKey, readonly string[]> = {
  fin: ['gl_pl', 'gl_bs'],
  ops: ['fulfillment', 'ship_daily', 'gl_pl', 'deliveries'],
  inv: ['inv_health', 'inv_adjust', 'gl_bs', 'gl_pl'],
  people: [ADP_DATASET, 'gl_pl'],
  sales: ['sales_monthly', 'sales_counts', 'sales_cat'],
  aging: ['ar_aging', 'ap_aging'],
  acct: ['accounts_monthly', 'items_monthly', 'price_sens', 'deliveries', 'gl_pl'],
};
/** People KPIs split: GL payroll needs only the GL; the rest need the ADP upload. */
export function needsFor(def: KpiDef): readonly string[] {
  if (def.src === 'people') return def.field.startsWith('payroll') ? ['gl_pl'] : [ADP_DATASET];
  return NEEDS[def.src];
}

export function windowRange(month: string, win: Win): { start: string; end: string } {
  if (win === '3') return { start: addMonths(month, -2), end: month };
  if (win === '12') return { start: addMonths(month, -11), end: month };
  if (win === 'ytd') return { start: `${month.slice(0, 4)}-01-01`, end: month };
  return { start: month, end: month };
}

const monthly = (): Monthly => ({ kind: 'monthly', rows: new Map(), labels: new Map() });
const sumOver = <T>(xs: T[], f: (x: T) => Num) => xs.reduce<Decimal>((s, x) => s.plus(f(x) ?? ZERO), ZERO);

/** Adds `<field>_mom` and `<field>_yoy` for every KPI read from this calculation. */
function withDeltas(m: Monthly, src: CalcKey): Monthly {
  const defs = KPIS.filter(d => d.src === src);
  for (const [month, r] of m.rows) {
    const pm = m.rows.get(addMonths(month, -1)), py = m.rows.get(addMonths(month, -12));
    for (const d of defs) {
      r[`${d.field}_mom`] = pm ? chg(r[d.field] ?? null, pm[d.field] ?? null, d.unit) : null;
      r[`${d.field}_yoy`] = py ? chg(r[d.field] ?? null, py[d.field] ?? null, d.unit) : null;
    }
  }
  return m;
}

// ── Financial (GL P&L by region; balance sheet, cash and working capital company-wide)
export function finCalc(gl_pl: Row[], gl_bs: Row[], region: string): Monthly {
  const byReg = isGlRegion(region);
  const P = new Map<string, { rev: Decimal; cogs: Decimal; opex: Decimal; da: Decimal; all: Decimal; crev: Decimal; ccogs: Decimal }>();
  const p = (m: string) => {
    let x = P.get(m);
    if (!x) P.set(m, (x = { rev: ZERO, cogs: ZERO, opex: ZERO, da: ZERO, all: ZERO, crev: ZERO, ccogs: ZERO }));
    return x;
  };
  for (const r of gl_pl) {
    const a = n(r.amount), x = p(r.month!);
    if (r.l2 === 'Net revenue') x.crev = x.crev.plus(a);
    if (r.l2 === 'Cost of goods sold') x.ccogs = x.ccogs.minus(a);
    if (byReg && r.region !== region) continue;
    x.all = x.all.plus(a);
    if (r.l2 === 'Net revenue') x.rev = x.rev.plus(a);
    else if (r.l2 === 'Cost of goods sold') x.cogs = x.cogs.minus(a);
    else if (r.l2 === 'Operating expenses') {
      x.opex = x.opex.minus(a);
      if (r.l3 === 'Depreciation expense') x.da = x.da.minus(a);
    }
  }
  const B = new Map<string, { l3: Map<string, Decimal>; l2: Map<string, Decimal>; cin: Decimal; cout: Decimal }>();
  for (const r of gl_bs) {
    let x = B.get(r.month!);
    if (!x) B.set(r.month!, (x = { l3: new Map(), l2: new Map(), cin: ZERO, cout: ZERO }));
    const b = n(r.balance);
    x.l3.set(r.l3 ?? '', (x.l3.get(r.l3 ?? '') ?? ZERO).plus(b));
    x.l2.set(r.l2 ?? '', (x.l2.get(r.l2 ?? '') ?? ZERO).plus(b));
    if (r.l3 === 'Cash and cash equivalents') { x.cin = x.cin.plus(n(r.debits)); x.cout = x.cout.plus(n(r.credits)); }
  }
  const months = [...new Set([...P.keys(), ...B.keys()])].sort();
  const out = monthly();
  for (const m of months) {
    const x = p(m), b = B.get(m) ?? { l3: new Map(), l2: new Map(), cin: ZERO, cout: ZERO };
    const gp = x.rev.minus(x.cogs), sga = x.opex.minus(x.da), ebitda = gp.minus(x.opex).plus(x.da);
    const curA = b.l2.get('Current assets') ?? null;
    const curL = b.l2.has('Current liabilities') ? b.l2.get('Current liabilities')!.negated() : null;
    const cash = b.l3.get('Cash and cash equivalents') ?? null;
    const ar = b.l3.get('Accounts receivable, net') ?? null;
    const inv = b.l3.get('Inventory') ?? null;
    const ap = b.l3.has('Accounts payable') ? b.l3.get('Accounts payable')!.negated() : null;
    const v: Vals = {
      revenue: x.rev, cogs: x.cogs, gross_profit: gp, gm_pct: div(gp, x.rev), opex: x.opex, da: x.da, sga, sga_pct: div(sga, x.rev),
      ebitda, ebitda_pct: div(ebitda, x.rev), net_income: x.all, company_revenue: x.crev, company_cogs: x.ccogs,
      cash, cash_in: b.cin, cash_out: b.cout, net_cash_flow: b.cin.minus(b.cout), ar, inventory: inv, ap,
      cur_assets: curA, cur_liab: curL,
      acid_test: cash !== null && ar !== null ? div(cash.plus(ar), curL) : null, current_ratio: div(curA, curL),
    };
    out.rows.set(m, v);
  }
  months.forEach((m, i) => {
    const r = out.rows.get(m)!;
    const w = months.slice(Math.max(0, i - 2), i + 1).map(k => out.rows.get(k)!);
    const full = w.length === 3;
    const days = new Decimal(months.slice(Math.max(0, i - 2), i + 1).reduce((s, k) => s + daysIn(k), 0));
    const rev3 = sumOver(w, q => q.company_revenue ?? null), cogs3 = sumOver(w, q => q.company_cogs ?? null);
    const times = (x: Num) => (x === null ? null : x.times(days));
    r.dso = full && r.ar !== null ? times(div(r.ar ?? null, rev3)) : null;
    r.dio = full && r.inventory !== null ? times(div(r.inventory ?? null, cogs3)) : null;
    r.dpo = full && r.ap !== null ? times(div(r.ap ?? null, cogs3)) : null;
    r.ccc = r.dso !== null && r.dio !== null && r.dpo !== null ? r.dso!.plus(r.dio!).minus(r.dpo!) : null;
    const inv3 = i >= 3 ? out.rows.get(months[i - 3]!)!.inventory ?? null : null;
    r.inv_turns = full && r.inventory !== null && inv3 !== null
      ? div(cogs3.times(365).div(days), r.inventory!.plus(inv3).div(2)) : null;
    r.cash_run_rate = full ? sumOver(w, q => q.net_cash_flow ?? null).div(3) : null;
    const out3 = sumOver(w, q => q.cash_out ?? null).div(w.length);
    r.cash_months = full ? div(r.cash ?? null, out3) : null;
  });
  return withDeltas(out, 'fin');
}

// ── Operations (fulfillment and shipments by region; GL pools by GL region; Samsara company-wide)
const LABOR = ['Warehouse labor', 'Operations payroll'];
const CTS = [...LABOR, 'Facilities (rent & utilities)', 'Fleet (fuel, tolls, maint., insurance)', 'Freight out (carriers)', 'Distributor delivery freight'];
const FLEET = 'Fleet (fuel, tolls, maint., insurance)';

export function opsCalc(d: { fulfillment: Row[]; ship_daily: Row[]; gl_pl: Row[]; deliveries: Row[] }, region: string, now = new Date()): Monthly {
  const glReg = isGlRegion(region);
  type Acc = { lines: Decimal; complete: Decimal; onTime: Decimal; otif: Decimal; ordered: Decimal; fill: Decimal; dsd: Decimal;
    shipped: Decimal; linesShipped: Decimal; returns: Decimal; days: Set<string>; labor: Decimal; cts: Decimal; fleet: Decimal;
    freight: Decimal; rev: Decimal; cogs: Decimal; stops: Decimal; routes: Decimal; miles: Decimal };
  const R = new Map<string, Acc>();
  const g = (m: string) => {
    let x = R.get(m);
    if (!x) R.set(m, (x = { lines: ZERO, complete: ZERO, onTime: ZERO, otif: ZERO, ordered: ZERO, fill: ZERO, dsd: ZERO, shipped: ZERO,
      linesShipped: ZERO, returns: ZERO, days: new Set(), labor: ZERO, cts: ZERO, fleet: ZERO, freight: ZERO, rev: ZERO, cogs: ZERO,
      stops: ZERO, routes: ZERO, miles: ZERO }));
    return x;
  };
  for (const r of d.fulfillment) {
    const x = g(r.month!);
    if (r.channel === 'DSD delivery') x.dsd = x.dsd.plus(n(r.cases_shipped));
    if (region !== 'All' && r.region !== region) continue;
    x.lines = x.lines.plus(n(r.lines)); x.complete = x.complete.plus(n(r.lines_complete)); x.onTime = x.onTime.plus(n(r.lines_on_time));
    x.otif = x.otif.plus(n(r.lines_otif)); x.ordered = x.ordered.plus(n(r.cases_ordered)); x.fill = x.fill.plus(n(r.cases_shipped));
  }
  for (const r of d.ship_daily) {
    if (region !== 'All' && r.region !== region) continue;
    const x = g(`${r.day!.slice(0, 7)}-01`);
    x.shipped = x.shipped.plus(n(r.cases)); x.linesShipped = x.linesShipped.plus(n(r.lines)); x.returns = x.returns.plus(n(r.return_lines));
    if (n(r.cases).gt(0)) x.days.add(r.day!);
  }
  for (const r of d.gl_pl) {
    const x = g(r.month!), a = n(r.amount);
    if (r.cost_pool === FLEET) x.fleet = x.fleet.minus(a);
    if (glReg && r.region !== region) continue;
    if (LABOR.includes(r.cost_pool ?? '')) x.labor = x.labor.minus(a);
    if (CTS.includes(r.cost_pool ?? '')) x.cts = x.cts.minus(a);
    if (r.cost_pool === 'Freight out (carriers)' || r.cost_pool === 'Distributor delivery freight') x.freight = x.freight.minus(a);
    if (r.l2 === 'Net revenue') x.rev = x.rev.plus(a);
    if (r.l2 === 'Cost of goods sold') x.cogs = x.cogs.minus(a);
  }
  for (const r of d.deliveries) {
    const x = g(r.month!);
    x.stops = x.stops.plus(n(r.stops)); x.routes = x.routes.plus(n(r.routes)); x.miles = x.miles.plus(n(r.miles));
  }
  const out = monthly();
  const cur = currentMonth(now);
  for (const m of [...R.keys()].sort().filter(k => k <= cur)) {
    const x = R.get(m)!, sd = new Decimal(x.days.size);
    const contribution = x.rev.minus(x.cogs).minus(x.cts);
    out.rows.set(m, {
      lines: x.lines, lines_otif: x.otif, cases_ordered: x.ordered,
      otif: div(x.otif, x.lines), fill_rate: div(x.fill, x.ordered), line_fill: div(x.complete, x.lines), on_time: div(x.onTime, x.lines),
      cases_shipped: x.shipped, lines_shipped: x.linesShipped, ship_days: sd, cases_per_day: div(x.shipped, sd), lines_per_day: div(x.linesShipped, sd),
      return_lines: x.returns, order_accuracy: x.linesShipped.isZero() ? null : new Decimal(1).minus(x.returns.div(x.linesShipped)),
      labor_cost: x.labor, labor_per_case: div(x.labor, x.shipped), cts_cost: x.cts, cts_per_case: div(x.cts, x.shipped),
      fleet_cost: x.fleet, freight_out: x.freight, stops: x.stops, routes: x.routes, miles: x.miles,
      delivery_cost_per_stop: div(x.fleet, x.stops), dsd_cases: x.dsd, cases_per_stop: div(x.dsd, x.stops),
      contribution, contribution_pct: div(contribution, x.rev),
    });
  }
  return withDeltas(out, 'ops');
}

// ── Inventory (warehouse snapshots by region; accuracy and write-offs % of COGS company-wide)
export function invCalc(d: { inv_health: Row[]; inv_adjust: Row[]; gl_bs: Row[]; gl_pl: Row[] }, region: string, now = new Date()): Monthly {
  const wr = isGlRegion(region);
  type Acc = { hv: Num; qty: Decimal; use: Decimal; slow: Decimal; exp90: Decimal; expired: Decimal; wo: Decimal; samples: Decimal;
    cvar: Decimal; glinv: Num; cogs: Decimal };
  const R = new Map<string, Acc>();
  const g = (m: string) => {
    let x = R.get(m);
    if (!x) R.set(m, (x = { hv: null, qty: ZERO, use: ZERO, slow: ZERO, exp90: ZERO, expired: ZERO, wo: ZERO, samples: ZERO, cvar: ZERO, glinv: null, cogs: ZERO }));
    return x;
  };
  for (const r of d.inv_health) {
    if (wr && r.region !== region) continue;
    const x = g(r.month!);
    x.hv = (x.hv ?? ZERO).plus(n(r.inventory_value)); x.qty = x.qty.plus(n(r.qty_on_hand)); x.use = x.use.plus(n(r.daily_usage_value));
    x.slow = x.slow.plus(n(r.value_doh_over_90)); x.exp90 = x.exp90.plus(n(r.value_expiring_90)); x.expired = x.expired.plus(n(r.value_expired));
  }
  for (const r of d.inv_adjust) {
    const x = g(r.month!);
    if (r.category === 'Count variance') x.cvar = x.cvar.plus(n(r.abs_count_variance));
    if (wr && r.region !== region) continue;
    if (r.category === 'Write-off') x.wo = x.wo.minus(n(r.net_cost));
    if (r.category === 'Samples & marketing') x.samples = x.samples.minus(n(r.net_cost));
  }
  for (const r of d.gl_bs) if (r.l3 === 'Inventory') { const x = g(r.month!); x.glinv = (x.glinv ?? ZERO).plus(n(r.balance)); }
  for (const r of d.gl_pl) if (r.l2 === 'Cost of goods sold') { const x = g(r.month!); x.cogs = x.cogs.minus(n(r.amount)); }
  const out = monthly();
  const cur = currentMonth(now);
  for (const m of [...R.keys()].sort().filter(k => k <= cur)) {
    const x = R.get(m)!, has = x.hv !== null;
    out.rows.set(m, {
      inv_value: x.hv, qty_on_hand: has ? x.qty : null, coverage_days: has ? div(x.hv, x.use) : null,
      aging_pct: has ? div(x.slow, x.hv) : null, expiring_90: has ? x.exp90 : null, expired: has ? x.expired : null,
      write_offs: x.wo, samples: x.samples, count_variance: x.cvar, gl_inventory: x.glinv,
      inv_accuracy: x.glinv && !x.glinv.isZero() ? new Decimal(1).minus(x.cvar.div(x.glinv)) : null,
      writeoff_pct_cogs: div(x.wo, x.cogs),
    });
  }
  return withDeltas(out, 'inv');
}

// ── People (ADP monthly table; GL payroll)
const PAY = ['Warehouse labor', 'Sales payroll', 'Admin payroll', 'Operations payroll', 'Benefits & other payroll'];

export function peopleCalc(d: { adp: Row[] | undefined; gl_pl: Row[] }, region: string, now = new Date()): Monthly {
  const byReg = isGlRegion(region);
  type Acc = { adp: boolean; covered: boolean; hc: Decimal; hires: Decimal; terms: Decimal; hourly: Decimal; reg: Decimal; ot: Decimal; pto: Decimal; pay: Decimal; rev: Decimal };
  const R = new Map<string, Acc>();
  const g = (m: string) => {
    let x = R.get(m);
    if (!x) R.set(m, (x = { adp: false, covered: false, hc: ZERO, hires: ZERO, terms: ZERO, hourly: ZERO, reg: ZERO, ot: ZERO, pto: ZERO, pay: ZERO, rev: ZERO }));
    return x;
  };
  for (const r of d.adp ?? []) {
    if (!r.month) continue;
    const x = g(r.month);
    x.adp = true;
    if (r.hours_covered === '1') x.covered = true;
    if (byReg && r.location !== region) continue;
    x.hc = x.hc.plus(n(r.headcount)); x.hires = x.hires.plus(n(r.hires)); x.terms = x.terms.plus(n(r.terms));
    x.hourly = x.hourly.plus(n(r.hourly_employees)); x.reg = x.reg.plus(n(r.regular_hours)); x.ot = x.ot.plus(n(r.overtime_hours));
    x.pto = x.pto.plus(n(r.pto_hours));
  }
  for (const r of d.gl_pl) {
    if (byReg && r.region !== region) continue;
    const x = g(r.month!), a = n(r.amount);
    if (PAY.includes(r.cost_pool ?? '')) x.pay = x.pay.minus(a);
    if (r.l2 === 'Net revenue') x.rev = x.rev.plus(a);
  }
  const out = monthly();
  const cur = currentMonth(now);
  const months = [...R.keys()].sort().filter(k => k <= cur);
  for (const m of months) {
    const x = R.get(m)!, a = x.adp, h = a && x.covered;
    out.rows.set(m, {
      headcount: a ? x.hc : null, hires: a ? x.hires : null, terms: a ? x.terms : null, turnover_pct: a ? div(x.terms, x.hc) : null,
      hourly_employees: h ? x.hourly : null, reg_hours: h ? x.reg : null, ot_hours: h ? x.ot : null,
      ot_pct_hours: h ? div(x.ot, x.reg.plus(x.ot)) : null, pto_hours: h ? x.pto : null,
      payroll_gl: x.pay, payroll_pct_rev: div(x.pay, x.rev),
    });
  }
  months.forEach((m, i) => {
    const r = out.rows.get(m)!;
    const w = months.slice(Math.max(0, i - 11), i + 1).map(k => out.rows.get(k)!).filter(q => q.headcount !== null);
    r.turnover_ttm = r.headcount !== null && w.length === 12
      ? div(sumOver(w, q => q.terms ?? null), sumOver(w, q => q.headcount ?? null).div(12)) : null;
  });
  return withDeltas(out, 'people');
}

// ── Sales (invoice lines by region and segment; category mix by region)
export function salesCalc(d: { sales_monthly: Row[]; sales_counts: Row[]; sales_cat: Row[] }, region: string, segment: string, now = new Date()): Monthly {
  const R = new Map<string, { rev: Decimal; gm: Decimal; gmp: Decimal; cases: Decimal }>();
  for (const r of d.sales_monthly) {
    if (region !== 'All' && r.region !== region) continue;
    if (segment !== 'All' && r.segment !== segment) continue;
    let x = R.get(r.month!);
    if (!x) R.set(r.month!, (x = { rev: ZERO, gm: ZERO, gmp: ZERO, cases: ZERO }));
    x.rev = x.rev.plus(n(r.revenue)); x.gm = x.gm.plus(n(r.gm)); x.gmp = x.gmp.plus(n(r.gm_pre_alloc)); x.cases = x.cases.plus(n(r.cases));
  }
  const CAT = new Map<string, { tot: Decimal; by: Map<string, Decimal> }>();
  for (const r of d.sales_cat) {
    if (region !== 'All' && r.region !== region) continue;
    let c = CAT.get(r.month!);
    if (!c) CAT.set(r.month!, (c = { tot: ZERO, by: new Map() }));
    c.tot = c.tot.plus(n(r.revenue));
    c.by.set(r.category ?? '', (c.by.get(r.category ?? '') ?? ZERO).plus(n(r.revenue)));
  }
  const C = new Map<string, Row>();
  for (const r of d.sales_counts) if (r.region === region && r.segment === segment) C.set(r.month!, r);
  const out = monthly();
  const cur = currentMonth(now);
  const months = [...R.keys()].sort().filter(k => k <= cur);
  for (const m of months) {
    const x = R.get(m)!, c = C.get(m);
    const stores = c && n(c.active_customers).gt(0) ? n(c.active_customers) : null;
    const inv = c && n(c.invoices).gt(0) ? n(c.invoices) : null;
    const cm = CAT.get(m);
    const top = cm ? [...cm.by].sort((a, b) => b[1].cmp(a[1]))[0] : undefined;
    out.rows.set(m, {
      revenue: x.rev, gm: x.gm, gm_pre_alloc: x.gmp, gm_pct: div(x.gm, x.rev), cases: x.cases, price_per_case: div(x.rev, x.cases),
      active_accounts: c && n(c.active_accounts).gt(0) ? n(c.active_accounts) : null, active_stores: stores, invoices: inv,
      active_skus: c && n(c.active_skus).gt(0) ? n(c.active_skus) : null,
      frequency: div(inv, stores), velocity: stores ? x.cases.div(stores).div(new Decimal(daysIn(m)).div(7)) : null, aov: div(x.rev, inv),
      top_cat_share: top && cm ? div(top[1], cm.tot) : null,
    });
    if (top) out.labels.set(m, { top_cat_share: top[0] });
  }
  months.forEach((m, i) => {
    const r = out.rows.get(m)!;
    const w = months.slice(Math.max(0, i - 2), i + 1);
    r.run_rate = w.length === 3 && w[0] === addMonths(m, -2) ? sumOver(w.map(k => out.rows.get(k)!), q => q.revenue ?? null).times(4) : null;
    const py = out.rows.get(addMonths(m, -12));
    r.py_revenue = py ? py.revenue ?? null : null;
    r.yoy_growth = py && py.revenue && !py.revenue.isZero() ? r.revenue!.div(py.revenue).minus(1) : null;
  });
  return withDeltas(out, 'sales');
}

// ── AR and AP aging, open items today
export const regionOfDivision = (desc: string | null | undefined) =>
  /dallas/i.test(desc ?? '') ? 'Dallas' : /austin|san antonio/i.test(desc ?? '') ? 'Austin/San Antonio' : 'Houston';

export function agingCalc(d: { ar_aging: Row[]; ap_aging: Row[] }, region: string, segment: string): Single {
  let art = ZERO, arc = ZERO, ar60 = ZERO, ar90 = ZERO;
  for (const r of d.ar_aging) {
    if (region !== 'All' && regionOfDivision(r.division) !== region) continue;
    if (segment !== 'All' && r.segment !== segment) continue;
    art = art.plus(n(r.total)); arc = arc.plus(n(r.current_amt));
    ar60 = ar60.plus(n(r.d61_90)).plus(n(r.d90_plus)); ar90 = ar90.plus(n(r.d90_plus));
  }
  let apt = ZERO, apc = ZERO, ap60 = ZERO, hold = ZERO;
  for (const r of d.ap_aging) {
    apt = apt.plus(n(r.total)); apc = apc.plus(n(r.current_amt)); ap60 = ap60.plus(n(r.d61_90)).plus(n(r.d90_plus)); hold = hold.plus(n(r.on_hold));
  }
  return {
    kind: 'single', labels: {},
    row: {
      ar_total: art, ar_pastdue: art.minus(arc), ar_pastdue_pct: div(art.minus(arc), art), ar_over60: ar60, ar_over90: ar90,
      ap_total: apt, ap_pastdue: apt.minus(apc), ap_pastdue_pct: div(apt.minus(apc), apt), ap_over60: ap60, ap_on_hold: hold,
    },
  };
}

// ── Accounts and items over the drill window
export type AccountWindow = {
  id: string; account: string; segment: string; region: string; salesperson: string;
  revenue: Decimal; gm: Decimal; cases: Decimal; invoices: Decimal; stores: Decimal; freightBilled: Decimal; freightCost: Decimal;
  stops: Decimal; dwell: Decimal; pyRevenue: Decimal; rev3: Decimal; lastInvoice: string | null;
};

/** One line per account for the window: sums, the largest monthly store count, attributes from the latest month. */
export function accountsInWindow(rows: Row[], p: Params): AccountWindow[] {
  const { start, end } = windowRange(p.month, p.win);
  const pyStart = addMonths(start, -12), pyEnd = addMonths(end, -12), r3 = addMonths(end, -2);
  const by = new Map<string, AccountWindow & { latest: string }>();
  for (const r of rows) {
    const m = r.month!;
    const inWin = m >= start && m <= end, inPy = m >= pyStart && m <= pyEnd;
    if (!inWin && !inPy) continue;
    let a = by.get(r.account_id!);
    if (!a) by.set(r.account_id!, (a = { id: r.account_id!, account: r.account ?? '', segment: r.segment ?? 'Unassigned', region: r.region ?? 'Houston',
      salesperson: r.salesperson ?? '', revenue: ZERO, gm: ZERO, cases: ZERO, invoices: ZERO, stores: ZERO, freightBilled: ZERO,
      freightCost: ZERO, stops: ZERO, dwell: ZERO, pyRevenue: ZERO, rev3: ZERO, lastInvoice: null, latest: '' }));
    if (inPy) a.pyRevenue = a.pyRevenue.plus(n(r.revenue));
    if (!inWin) continue;
    if (m > a.latest) { a.latest = m; a.segment = r.segment ?? a.segment; a.region = r.region ?? a.region; a.salesperson = r.salesperson ?? a.salesperson; }
    a.revenue = a.revenue.plus(n(r.revenue)); a.gm = a.gm.plus(n(r.gm)); a.cases = a.cases.plus(n(r.cases));
    a.invoices = a.invoices.plus(n(r.invoices)); a.stores = Decimal.max(a.stores, n(r.ship_tos));
    a.freightBilled = a.freightBilled.plus(n(r.freight_billed)); a.freightCost = a.freightCost.plus(n(r.freight_cost));
    a.stops = a.stops.plus(n(r.stops)); a.dwell = a.dwell.plus(n(r.dwell_minutes));
    if (m >= r3) a.rev3 = a.rev3.plus(n(r.revenue));
    if (r.last_invoice_date && (!a.lastInvoice || r.last_invoice_date > a.lastInvoice)) a.lastInvoice = r.last_invoice_date;
  }
  return [...by.values()]
    .filter(a => a.latest && (p.region === 'All' || a.region === p.region) && (p.segment === 'All' || a.segment === p.segment))
    .map(({ latest: _l, ...a }) => a);
}

export type ItemWindow = { item: string; description: string; category: string; revenue: Decimal; gm: Decimal; cases: Decimal;
  storesAvg: Decimal; pyRevenue: Decimal; pyCases: Decimal; weeks: Decimal };

/** Items are company-wide (no region or segment split). Stores are averaged across the window's months. */
export function itemsInWindow(rows: Row[], p: Params): ItemWindow[] {
  const { start, end } = windowRange(p.month, p.win);
  const pyStart = addMonths(start, -12), pyEnd = addMonths(end, -12);
  let months = 0, days = 0;
  for (let m = start; m <= end; m = addMonths(m, 1)) { months++; days += daysIn(m); }
  const weeks = new Decimal(days).div(7);
  const by = new Map<string, ItemWindow & { storeSum: Decimal }>();
  for (const r of rows) {
    const m = r.month!;
    const inWin = m >= start && m <= end, inPy = m >= pyStart && m <= pyEnd;
    if (!inWin && !inPy) continue;
    let a = by.get(r.item_code!);
    if (!a) by.set(r.item_code!, (a = { item: r.item_code!, description: r.description ?? '', category: r.category ?? 'Unassigned',
      revenue: ZERO, gm: ZERO, cases: ZERO, storesAvg: ZERO, storeSum: ZERO, pyRevenue: ZERO, pyCases: ZERO, weeks }));
    if (inPy) { a.pyRevenue = a.pyRevenue.plus(n(r.revenue)); a.pyCases = a.pyCases.plus(n(r.cases)); continue; }
    a.revenue = a.revenue.plus(n(r.revenue)); a.gm = a.gm.plus(n(r.gm)); a.cases = a.cases.plus(n(r.cases)); a.storeSum = a.storeSum.plus(n(r.stores));
  }
  return [...by.values()].map(({ storeSum, ...a }) => ({ ...a, storesAvg: storeSum.div(months) }));
}

export function acctCalc(d: { accounts_monthly: Row[]; items_monthly: Row[]; price_sens: Row[] }, ops: Monthly, p: Params): Single {
  const { start, end } = windowRange(p.month, p.win);
  let fleet = ZERO, stops = ZERO;
  for (const [m, r] of ops.rows) if (m >= start && m <= end) { fleet = fleet.plus(r.fleet_cost ?? ZERO); stops = stops.plus(r.stops ?? ZERO); }
  const cps = stops.isZero() ? ZERO : fleet.div(stops);
  const acc = accountsInWindow(d.accounts_monthly, p);
  const tot = add(...acc.map(a => a.revenue));
  const top10 = add(...acc.map(a => a.revenue).sort((a, b) => b.cmp(a)).slice(0, 10));
  const lowgm = acc.filter(a => a.revenue.gte(5000) && a.gm.div(a.revenue).lt(0.2)).length;
  const neg = acc.filter(a => a.revenue.gt(0) && a.gm.plus(a.freightBilled).minus(a.freightCost).minus(a.stops.times(cps)).lt(0)).length;
  const items = itemsInWindow(d.items_monthly, p).filter(i => !i.revenue.isZero());
  const itot = add(...items.map(i => i.revenue));
  const top20 = add(...items.map(i => i.revenue).sort((a, b) => b.cmp(a)).slice(0, 20));
  const sens = d.price_sens.filter(r => r.elasticity !== null && r.r2 !== null && n(r.elasticity).lt(-1) && n(r.r2).gte(0.3)).length;
  return {
    kind: 'single', labels: { window_start: start, window_end: end },
    row: {
      top10_share: div(top10, tot), low_gm_accounts: new Decimal(lowgm), neg_contrib_accounts: new Decimal(neg),
      top20_items_share: div(top20, itot), price_sensitive: new Decimal(sens), delivery_cost_per_stop: cps.isZero() ? null : cps,
    },
  };
}

// ── Everything for one page view
export type KpiValue = { status: 'ok' | 'missing'; value: Num; mom: Num; yoy: Num; label?: string };
export type SeriesPoint = { month: string; value: Num; py: Num };

export function computeAll(data: Data, p: Params, now = new Date()) {
  const has = (ds: string) => Array.isArray(data[ds]);
  const rows = (ds: string) => data[ds] ?? [];
  const calcs: Record<CalcKey, Monthly | Single> = {} as Record<CalcKey, Monthly | Single>;
  calcs.fin = finCalc(rows('gl_pl'), rows('gl_bs'), p.region);
  calcs.ops = opsCalc({ fulfillment: rows('fulfillment'), ship_daily: rows('ship_daily'), gl_pl: rows('gl_pl'), deliveries: rows('deliveries') }, p.region, now);
  calcs.inv = invCalc({ inv_health: rows('inv_health'), inv_adjust: rows('inv_adjust'), gl_bs: rows('gl_bs'), gl_pl: rows('gl_pl') }, p.region, now);
  calcs.people = peopleCalc({ adp: data[ADP_DATASET], gl_pl: rows('gl_pl') }, p.region, now);
  calcs.sales = salesCalc({ sales_monthly: rows('sales_monthly'), sales_counts: rows('sales_counts'), sales_cat: rows('sales_cat') }, p.region, p.segment, now);
  calcs.aging = agingCalc({ ar_aging: rows('ar_aging'), ap_aging: rows('ap_aging') }, p.region, p.segment);
  calcs.acct = acctCalc({ accounts_monthly: rows('accounts_monthly'), items_monthly: rows('items_monthly'), price_sens: rows('price_sens') },
    calcs.ops as Monthly, p);

  const missing = (def: KpiDef) => needsFor(def).some(ds => !has(ds));

  function get(def: KpiDef, month = p.month): KpiValue {
    if (missing(def)) return { status: 'missing', value: null, mom: null, yoy: null };
    const c = calcs[def.src];
    if (c.kind === 'single') return { status: 'ok', value: c.row[def.field] ?? null, mom: null, yoy: null };
    const r = c.rows.get(month);
    return {
      status: r && r[def.field] !== null && r[def.field] !== undefined ? 'ok' : 'missing',
      value: r?.[def.field] ?? null, mom: r?.[`${def.field}_mom`] ?? null, yoy: r?.[`${def.field}_yoy`] ?? null,
      label: c.labels.get(month)?.[def.field],
    };
  }

  /** The `count` months ending at `end`, with the same month a year earlier. Empty for snapshot and window KPIs. */
  function series(def: KpiDef, count = 13, end = p.month): SeriesPoint[] {
    const c = calcs[def.src];
    if (c.kind === 'single' || missing(def)) return [];
    const out: SeriesPoint[] = [];
    for (let i = count - 1; i >= 0; i--) {
      const m = addMonths(end, -i);
      const r = c.rows.get(m);
      if (!r) continue;
      out.push({ month: m, value: r[def.field] ?? null, py: c.rows.get(addMonths(m, -12))?.[def.field] ?? null });
    }
    return out;
  }

  return { calcs, get, series, missing };
}
export type Computed = ReturnType<typeof computeAll>;
