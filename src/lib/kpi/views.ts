// Drill-down breakdowns behind each KPI ("Break down by"). Ported from the dashboard's views.js, sums in decimal.js.
import type { Locale } from '@prisma/client';
import type { Unit } from './defs';
import type { Computed, Data, Monthly, Params } from './engine';
import { accountsInWindow, itemsInWindow, regionOfDivision, windowRange } from './engine';
import type { Row } from './snowflake';
import { Decimal, ZERO, addMonths, div, n, nn, type Num } from './num';

type L = { en: string; es: string };
const L = (en: string, es: string): L => ({ en, es });
export type ColUnit = Unit | 'text' | 'int';
export type Col = { key: string; label: L | ((loc: Locale) => string); unit: ColUnit };
export type Cell = Num | string;
export type Table = { cols: Col[]; rows: Record<string, Cell>[]; total?: boolean; note?: L; datasets: string[] };
export type View = { key: string; label: L; datasets: string[]; window?: boolean; build: (d: Data, c: Computed, p: Params, loc: Locale) => Table };

const isGl = (r: string) => r === 'Houston' || r === 'Dallas';
const regOk = (row: Row, region: string) => region === 'All' || row.region === region;
const plus = (a: Num, b: Num): Decimal => (a ?? ZERO).plus(b ?? ZERO);

/** Current month, prior month and same month last year for one dimension of the GL P&L. */
function glView(key: string, label: L, keep: (r: Row) => boolean, dim: (r: Row) => string, sign: 1 | -1): View {
  return {
    key, label, datasets: ['gl_pl'],
    build: (d, _c, p, loc) => {
      const pm = addMonths(p.month, -1), py = addMonths(p.month, -12);
      const acc = new Map<string, { cur: Decimal; pm: Decimal; py: Decimal }>();
      for (const r of d.gl_pl ?? []) {
        if (isGl(p.region) && r.region !== p.region) continue;
        if (!keep(r) || (r.month !== p.month && r.month !== pm && r.month !== py)) continue;
        const k = dim(r), a = acc.get(k) ?? { cur: ZERO, pm: ZERO, py: ZERO }, v = n(r.amount).times(sign);
        if (r.month === p.month) a.cur = a.cur.plus(v); else if (r.month === pm) a.pm = a.pm.plus(v); else a.py = a.py.plus(v);
        acc.set(k, a);
      }
      const rows = [...acc].filter(([, a]) => !a.cur.isZero() || !a.pm.isZero() || !a.py.isZero())
        .sort(([, a], [, b]) => b.cur.abs().cmp(a.cur.abs()))
        .map(([line, a]) => ({ line, cur: a.cur, pm: a.pm, d_pm: a.cur.minus(a.pm), py: a.py, d_py: a.cur.minus(a.py) }));
      return {
        datasets: ['gl_pl'], total: true, rows,
        cols: [
          { key: 'line', label: L('Line', 'Línea'), unit: 'text' },
          { key: 'cur', label: () => mLabel(p.month, loc), unit: 'usd' },
          { key: 'pm', label: () => mLabel(pm, loc), unit: 'usd' },
          { key: 'd_pm', label: L('Change vs prior month', 'Cambio vs mes anterior'), unit: 'usd' },
          { key: 'py', label: () => mLabel(py, loc), unit: 'usd' },
          { key: 'd_py', label: L('Change vs last year', 'Cambio vs año anterior'), unit: 'usd' },
        ],
      };
    },
  };
}
const mLabel = (m: string, loc: Locale) =>
  new Intl.DateTimeFormat(loc === 'es' ? 'es-US' : 'en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7) - 1, 1)));

/** The last 13 months of chosen fields from a monthly calculation, newest first. */
function monthsView(key: string, label: L, src: 'fin' | 'ops', cols: Col[]): View {
  return {
    key, label, datasets: src === 'fin' ? ['gl_pl', 'gl_bs'] : ['fulfillment', 'ship_daily', 'gl_pl', 'deliveries'],
    build: (_d, c, p, loc) => {
      const m = c.calcs[src] as Monthly;
      const rows = [...m.rows].filter(([k]) => k <= p.month).slice(-13).reverse()
        .map(([k, v]) => ({ line: mLabel(k, loc), ...Object.fromEntries(cols.map(col => [col.key, v[col.key] ?? null])) }));
      return { datasets: [], rows, cols: [{ key: 'line', label: L('Month', 'Mes'), unit: 'text' }, ...cols] };
    },
  };
}

const AGING: Col[] = [
  { key: 'total', label: L('Total', 'Total'), unit: 'usd' },
  { key: 'current_amt', label: L('Current', 'Corriente'), unit: 'usd' },
  { key: 'd1_30', label: L('1–30', '1–30'), unit: 'usd' },
  { key: 'd31_60', label: L('31–60', '31–60'), unit: 'usd' },
  { key: 'd61_90', label: L('61–90', '61–90'), unit: 'usd' },
  { key: 'd90_plus', label: L('90+', '90+'), unit: 'usd' },
];
const agingRow = (r: Row) => Object.fromEntries(AGING.map(c => [c.key, nn(r[c.key])]));

function salesBy(key: string, label: L, dim: 'segment' | 'category' | 'region', ds: 'sales_monthly' | 'sales_cat'): View {
  return {
    key, label, datasets: [ds],
    build: (d, _c, p, loc) => {
      const py = addMonths(p.month, -12);
      const acc = new Map<string, { revenue: Decimal; py: Decimal; gm: Decimal; cases: Decimal }>();
      let tot = ZERO;
      for (const r of d[ds] ?? []) {
        if ((r.month !== p.month && r.month !== py) || !regOk(r, p.region)) continue;
        if (ds === 'sales_monthly' && p.segment !== 'All' && r.segment !== p.segment) continue;
        const k = r[dim] ?? '', a = acc.get(k) ?? { revenue: ZERO, py: ZERO, gm: ZERO, cases: ZERO };
        if (r.month === p.month) { a.revenue = a.revenue.plus(n(r.revenue)); a.gm = a.gm.plus(n(r.gm)); a.cases = a.cases.plus(n(r.cases)); tot = tot.plus(n(r.revenue)); }
        else a.py = a.py.plus(n(r.revenue));
        acc.set(k, a);
      }
      const rows = [...acc].map(([line, a]) => ({
        line, revenue: a.revenue, share: div(a.revenue, tot), py: a.py, growth: a.py.isZero() ? null : a.revenue.div(a.py).minus(1),
        gm_pct: div(a.gm, a.revenue), cases: a.cases, price: div(a.revenue, a.cases),
      })).sort((a, b) => b.revenue.cmp(a.revenue));
      return {
        datasets: [ds], total: true, rows,
        cols: [
          { key: 'line', label, unit: 'text' },
          { key: 'revenue', label: () => mLabel(p.month, loc), unit: 'usd' },
          { key: 'share', label: L('Mix', 'Mezcla'), unit: 'pct' },
          { key: 'py', label: () => mLabel(py, loc), unit: 'usd' },
          { key: 'growth', label: L('Growth', 'Crecimiento'), unit: 'pct' },
          { key: 'gm_pct', label: L('GM %', 'Margen %'), unit: 'pct' },
          { key: 'cases', label: L('Cases', 'Cajas'), unit: 'num' },
          { key: 'price', label: L('Price / case', 'Precio / caja'), unit: 'usd2' },
        ],
      };
    },
  };
}

/** Fleet cost per stop for the drill window, from the operations calculation. */
function windowCostPerStop(c: Computed, p: Params): Decimal {
  const { start, end } = windowRange(p.month, p.win);
  let fleet = ZERO, stops = ZERO;
  for (const [m, r] of (c.calcs.ops as Monthly).rows) if (m >= start && m <= end) { fleet = plus(fleet, r.fleet_cost ?? null); stops = plus(stops, r.stops ?? null); }
  return stops.isZero() ? ZERO : fleet.div(stops);
}
const monthsInWindow = (p: Params) => { const { start, end } = windowRange(p.month, p.win); let k = 0; for (let m = start; m <= end; m = addMonths(m, 1)) k++; return k; };

export const VIEWS: readonly View[] = [
  glView('gl_l3_rev', L('Revenue lines', 'Líneas de ingreso'), r => r.l2 === 'Net revenue', r => r.l3 ?? '', 1),
  glView('gl_l3_cogs', L('Cost of goods sold lines', 'Líneas de costo de ventas'), r => r.l2 === 'Cost of goods sold', r => r.l3 ?? '', -1),
  glView('gl_l3_opex', L('Operating expense lines', 'Líneas de gastos de operación'), r => r.l2 === 'Operating expenses', r => r.l3 ?? '', -1),
  glView('gl_l2', L('P&L summary', 'Resumen de resultados'), () => true, r => r.l2 ?? '', 1),
  glView('gl_pool', L('Cost-to-serve pools', 'Costos de servir'),
    r => r.cost_pool !== 'Other' && !/Sales payroll|Admin payroll|Benefits/.test(r.cost_pool ?? ''), r => r.cost_pool ?? '', -1),
  glView('gl_payroll', L('Payroll by department', 'Nómina por departamento'), r => /payroll|labor/i.test(r.cost_pool ?? ''), r => r.cost_pool ?? '', -1),
  {
    key: 'gl_region', label: L('By GL region', 'Por región del mayor'), datasets: ['gl_pl'],
    build: (d, _c, p) => {
      const py = addMonths(p.month, -12);
      const acc = new Map<string, { rev: Decimal; cogs: Decimal; opex: Decimal; py: Decimal }>();
      for (const r of d.gl_pl ?? []) {
        if (r.month !== p.month && r.month !== py) continue;
        const a = acc.get(r.region ?? '') ?? { rev: ZERO, cogs: ZERO, opex: ZERO, py: ZERO }, v = n(r.amount);
        if (r.month === p.month) {
          if (r.l2 === 'Net revenue') a.rev = a.rev.plus(v);
          if (r.l2 === 'Cost of goods sold') a.cogs = a.cogs.minus(v);
          if (r.l2 === 'Operating expenses') a.opex = a.opex.minus(v);
        } else if (r.l2 === 'Net revenue') a.py = a.py.plus(v);
        acc.set(r.region ?? '', a);
      }
      return {
        datasets: ['gl_pl'], total: true,
        note: L('Austin/San Antonio posts inside the Houston GL segment. Corporate/Other holds unsegmented accounts, including COGS adjustments, so regional margins read high.',
          'Austin/San Antonio se registra dentro del segmento Houston. Corporativo/Otros agrupa cuentas sin segmento, incluidos ajustes al costo de ventas, por lo que los márgenes por región se ven altos.'),
        rows: [...acc].map(([line, a]) => ({ line, rev: a.rev, rev_py: a.py, growth: a.py.isZero() ? null : a.rev.div(a.py).minus(1),
          gp: a.rev.minus(a.cogs), gm: div(a.rev.minus(a.cogs), a.rev), opex: a.opex })),
        cols: [
          { key: 'line', label: L('GL region', 'Región del mayor'), unit: 'text' },
          { key: 'rev', label: L('Net revenue', 'Ingresos netos'), unit: 'usd' },
          { key: 'rev_py', label: L('Last year', 'Año anterior'), unit: 'usd' },
          { key: 'growth', label: L('Growth', 'Crecimiento'), unit: 'pct' },
          { key: 'gp', label: L('Gross profit', 'Utilidad bruta'), unit: 'usd' },
          { key: 'gm', label: L('GM %', 'Margen %'), unit: 'pct' },
          { key: 'opex', label: L('Operating expenses', 'Gastos de operación'), unit: 'usd' },
        ],
      };
    },
  },
  {
    key: 'bs_lines', label: L('Balance sheet lines', 'Líneas del balance'), datasets: ['gl_bs'],
    build: (d, _c, p, loc) => {
      const pm = addMonths(p.month, -1), py = addMonths(p.month, -12);
      const acc = new Map<string, { cur: Decimal; pm: Decimal; py: Decimal; o: number }>();
      for (const r of d.gl_bs ?? []) {
        if (r.month !== p.month && r.month !== pm && r.month !== py) continue;
        const k = `${r.l2} · ${r.l3}`, sign = r.l1 === 'Assets' ? 1 : -1;
        const a = acc.get(k) ?? { cur: ZERO, pm: ZERO, py: ZERO, o: r.l1 === 'Assets' ? 0 : r.l1 === 'Liabilities' ? 1 : 2 };
        const v = n(r.balance).times(sign);
        if (r.month === p.month) a.cur = a.cur.plus(v); else if (r.month === pm) a.pm = a.pm.plus(v); else a.py = a.py.plus(v);
        acc.set(k, a);
      }
      return {
        datasets: ['gl_bs'],
        rows: [...acc].filter(([, a]) => !a.cur.isZero() || !a.pm.isZero() || !a.py.isZero())
          .sort(([ka, a], [kb, b]) => a.o - b.o || ka.localeCompare(kb))
          .map(([line, a]) => ({ line, cur: a.cur, pm: a.pm, d_pm: a.cur.minus(a.pm), py: a.py, d_py: a.cur.minus(a.py) })),
        cols: [
          { key: 'line', label: L('Balance sheet line (assets +, liabilities & equity +)', 'Línea del balance (activo +, pasivo y capital +)'), unit: 'text' },
          { key: 'cur', label: () => mLabel(p.month, loc), unit: 'usd' },
          { key: 'pm', label: () => mLabel(pm, loc), unit: 'usd' },
          { key: 'd_pm', label: L('Change vs prior month', 'Cambio vs mes anterior'), unit: 'usd' },
          { key: 'py', label: () => mLabel(py, loc), unit: 'usd' },
          { key: 'd_py', label: L('Change vs last year', 'Cambio vs año anterior'), unit: 'usd' },
        ],
      };
    },
  },
  monthsView('cash_flow', L('Cash flow by month', 'Flujo de efectivo por mes'), 'fin', [
    { key: 'cash_in', label: L('Receipts (cash debits)', 'Entradas (cargos a efectivo)'), unit: 'usd' },
    { key: 'cash_out', label: L('Disbursements (cash credits)', 'Salidas (abonos a efectivo)'), unit: 'usd' },
    { key: 'net_cash_flow', label: L('Net cash flow', 'Flujo neto'), unit: 'usd' },
    { key: 'cash_run_rate', label: L('3-mo run rate', 'Promedio 3 meses'), unit: 'usd' },
    { key: 'cash', label: L('Month-end cash', 'Efectivo al cierre'), unit: 'usd' },
    { key: 'cash_months', label: L('Coverage', 'Cobertura'), unit: 'mo' },
  ]),
  monthsView('ccc_parts', L('Working capital by month', 'Capital de trabajo por mes'), 'fin', [
    { key: 'ar', label: L('AR', 'CxC'), unit: 'usd' }, { key: 'inventory', label: L('Inventory', 'Inventario'), unit: 'usd' },
    { key: 'ap', label: L('AP', 'CxP'), unit: 'usd' }, { key: 'dso', label: L('DSO', 'DSO'), unit: 'days' },
    { key: 'dio', label: L('DIO', 'DIO'), unit: 'days' }, { key: 'dpo', label: L('DPO', 'DPO'), unit: 'days' },
    { key: 'ccc', label: L('CCC', 'Ciclo'), unit: 'days' }, { key: 'inv_turns', label: L('Turns', 'Rotación'), unit: 'x' },
  ]),
  monthsView('routes', L('Routes by month', 'Rutas por mes'), 'ops', [
    { key: 'routes', label: L('Routes', 'Rutas'), unit: 'num' }, { key: 'stops', label: L('Stops', 'Paradas'), unit: 'num' },
    { key: 'miles', label: L('Miles', 'Millas'), unit: 'num' }, { key: 'dsd_cases', label: L('DSD cases', 'Cajas de reparto'), unit: 'num' },
    { key: 'cases_per_stop', label: L('Cases / stop', 'Cajas / parada'), unit: 'num1' },
    { key: 'fleet_cost', label: L('Fleet cost', 'Costo de flotilla'), unit: 'usd' },
    { key: 'delivery_cost_per_stop', label: L('Cost / stop', 'Costo / parada'), unit: 'usd2' },
  ]),
  {
    key: 'ar', label: L('AR aging by customer (today)', 'Antigüedad de CxC por cliente (hoy)'), datasets: ['ar_aging'],
    build: (d, _c, p) => ({
      datasets: ['ar_aging'], total: true,
      rows: (d.ar_aging ?? []).filter(r => (p.region === 'All' || regionOfDivision(r.division) === p.region) && (p.segment === 'All' || r.segment === p.segment))
        .map(r => ({ line: r.customer_name ?? r.customer_key ?? '', account: r.account ?? '', segment: r.segment ?? '', salesperson: r.salesperson ?? '',
          terms: r.terms ?? '', ...agingRow(r), oldest_dpd: nn(r.oldest_dpd) })),
      cols: [
        { key: 'line', label: L('Customer', 'Cliente'), unit: 'text' }, { key: 'account', label: L('Account', 'Cuenta'), unit: 'text' },
        { key: 'segment', label: L('Segment', 'Segmento'), unit: 'text' }, { key: 'salesperson', label: L('Salesperson', 'Vendedor'), unit: 'text' },
        { key: 'terms', label: L('Terms', 'Términos'), unit: 'text' }, ...AGING,
        { key: 'oldest_dpd', label: L('Oldest days past due', 'Días de vencido (máx.)'), unit: 'int' },
      ],
    }),
  },
  {
    key: 'ap', label: L('AP aging by vendor (today)', 'Antigüedad de CxP por proveedor (hoy)'), datasets: ['ap_aging'],
    build: d => ({
      datasets: ['ap_aging'], total: true,
      rows: (d.ap_aging ?? []).map(r => ({ line: r.vendor_name ?? '', ...agingRow(r), on_hold: nn(r.on_hold), oldest_dpd: nn(r.oldest_dpd) })),
      cols: [{ key: 'line', label: L('Vendor', 'Proveedor'), unit: 'text' }, ...AGING,
        { key: 'on_hold', label: L('On hold', 'Retenido'), unit: 'usd' },
        { key: 'oldest_dpd', label: L('Oldest days past due', 'Días de vencido (máx.)'), unit: 'int' }],
    }),
  },
  {
    key: 'ful_region', label: L('By region and channel', 'Por región y canal'), datasets: ['fulfillment'],
    build: (d, _c, p) => ({
      datasets: ['fulfillment'],
      rows: (d.fulfillment ?? []).filter(r => r.month === p.month && regOk(r, p.region)).map(r => ({
        line: `${r.region} · ${r.channel}`, lines: n(r.lines), otif: div(n(r.lines_otif), n(r.lines)), fill: div(n(r.cases_shipped), n(r.cases_ordered)),
        line_fill: div(n(r.lines_complete), n(r.lines)), on_time: div(n(r.lines_on_time), n(r.lines)), short: n(r.cases_short), stockout: n(r.cases_short_stockout),
      })),
      cols: [
        { key: 'line', label: L('Region · channel', 'Región · canal'), unit: 'text' }, { key: 'lines', label: L('Order lines', 'Líneas'), unit: 'num' },
        { key: 'otif', label: L('OTIF', 'OTIF'), unit: 'pct' }, { key: 'fill', label: L('Fill (cases)', 'Surtido (cajas)'), unit: 'pct' },
        { key: 'line_fill', label: L('Line fill', 'Surtido por línea'), unit: 'pct' }, { key: 'on_time', label: L('On time', 'A tiempo'), unit: 'pct' },
        { key: 'short', label: L('Cases short', 'Cajas faltantes'), unit: 'num' }, { key: 'stockout', label: L('Short: stockout', 'Faltante por desabasto'), unit: 'num' },
      ],
    }),
  },
  {
    key: 'ful_acct', label: L('By account (drill window)', 'Por cuenta (ventana)'), datasets: ['fill_accounts_monthly'], window: true,
    build: (d, _c, p) => {
      const { start, end } = windowRange(p.month, p.win);
      const acc = new Map<string, { segment: string; lines: Decimal; complete: Decimal; onTime: Decimal; otif: Decimal; ordered: Decimal; shipped: Decimal; stockout: Decimal }>();
      for (const r of d.fill_accounts_monthly ?? []) {
        if (r.month! < start || r.month! > end) continue;
        const a = acc.get(r.account ?? '') ?? { segment: r.segment ?? '', lines: ZERO, complete: ZERO, onTime: ZERO, otif: ZERO, ordered: ZERO, shipped: ZERO, stockout: ZERO };
        a.lines = a.lines.plus(n(r.lines)); a.complete = a.complete.plus(n(r.lines_complete)); a.onTime = a.onTime.plus(n(r.lines_on_time));
        a.otif = a.otif.plus(n(r.lines_otif)); a.ordered = a.ordered.plus(n(r.cases_ordered)); a.shipped = a.shipped.plus(n(r.cases_shipped));
        a.stockout = a.stockout.plus(n(r.cases_short_stockout));
        acc.set(r.account ?? '', a);
      }
      return {
        datasets: ['fill_accounts_monthly'],
        rows: [...acc].filter(([, a]) => p.segment === 'All' || a.segment === p.segment).sort(([, a], [, b]) => b.lines.cmp(a.lines)).map(([line, a]) => ({
          line, segment: a.segment, lines: a.lines, otif: div(a.otif, a.lines), fill: div(a.shipped, a.ordered), line_fill: div(a.complete, a.lines),
          on_time: div(a.onTime, a.lines), stockout: a.stockout })),
        cols: [
          { key: 'line', label: L('Account', 'Cuenta'), unit: 'text' }, { key: 'segment', label: L('Segment', 'Segmento'), unit: 'text' },
          { key: 'lines', label: L('Order lines', 'Líneas'), unit: 'num' }, { key: 'otif', label: L('OTIF', 'OTIF'), unit: 'pct' },
          { key: 'fill', label: L('Fill (cases)', 'Surtido (cajas)'), unit: 'pct' }, { key: 'line_fill', label: L('Line fill', 'Surtido por línea'), unit: 'pct' },
          { key: 'on_time', label: L('On time', 'A tiempo'), unit: 'pct' }, { key: 'stockout', label: L('Cases short: stockout', 'Faltante por desabasto'), unit: 'num' },
        ],
        note: L('Accounts with at least 5 order lines in a month.', 'Cuentas con al menos 5 líneas de pedido en el mes.'),
      };
    },
  },
  {
    key: 'ship_days', label: L('By shipping day', 'Por día de envío'), datasets: ['ship_daily'],
    build: (d, _c, p) => {
      const acc = new Map<string, { cases: Decimal; lines: Decimal; invoices: Decimal; ret: Decimal; revenue: Decimal }>();
      for (const r of d.ship_daily ?? []) {
        if (`${r.day!.slice(0, 7)}-01` !== p.month || !regOk(r, p.region)) continue;
        const a = acc.get(r.day!) ?? { cases: ZERO, lines: ZERO, invoices: ZERO, ret: ZERO, revenue: ZERO };
        a.cases = a.cases.plus(n(r.cases)); a.lines = a.lines.plus(n(r.lines)); a.invoices = a.invoices.plus(n(r.invoices));
        a.ret = a.ret.plus(n(r.return_lines)); a.revenue = a.revenue.plus(n(r.revenue));
        acc.set(r.day!, a);
      }
      return {
        datasets: ['ship_daily'], total: true,
        rows: [...acc].sort(([a], [b]) => a.localeCompare(b)).map(([line, a]) => ({ line, ...a,
          acc: a.lines.isZero() ? null : new Decimal(1).minus(a.ret.div(a.lines)) })),
        cols: [
          { key: 'line', label: L('Day', 'Día'), unit: 'text' }, { key: 'cases', label: L('Cases', 'Cajas'), unit: 'num' },
          { key: 'lines', label: L('Invoice lines', 'Líneas facturadas'), unit: 'num' }, { key: 'invoices', label: L('Invoices', 'Facturas'), unit: 'num' },
          { key: 'revenue', label: L('Net revenue', 'Ingresos netos'), unit: 'usd' }, { key: 'ret', label: L('Return lines', 'Líneas devueltas'), unit: 'num' },
          { key: 'acc', label: L('Accuracy', 'Exactitud'), unit: 'pct' },
        ],
      };
    },
  },
  {
    key: 'inv_wh', label: L('By warehouse (month-end)', 'Por almacén (cierre)'), datasets: ['inv_health'],
    build: (d, _c, p) => {
      const rows = (d.inv_health ?? []).filter(r => r.month === p.month && (!isGl(p.region) || r.region === p.region)).map(r => ({
        line: `${r.warehouse_code} ${r.warehouse_name}`, value: n(r.inventory_value), qty: n(r.qty_on_hand), skus: n(r.skus),
        cover: div(n(r.inventory_value), n(r.daily_usage_value)), slow: div(n(r.value_doh_over_90), n(r.inventory_value)),
        exp90: n(r.value_expiring_90), expired: n(r.value_expired),
      })).sort((a, b) => b.value.cmp(a.value));
      return {
        datasets: ['inv_health'], total: true, rows,
        note: rows.length ? undefined : L('No inventory snapshot for this month (daily snapshots start Jun-2026).', 'Sin foto de inventario para este mes (las fotos diarias inician en jun-2026).'),
        cols: [
          { key: 'line', label: L('Warehouse', 'Almacén'), unit: 'text' }, { key: 'value', label: L('Value', 'Valor'), unit: 'usd' },
          { key: 'qty', label: L('Units', 'Unidades'), unit: 'num' }, { key: 'skus', label: L('SKUs', 'SKU'), unit: 'num' },
          { key: 'cover', label: L('Days of supply', 'Días de abasto'), unit: 'days' }, { key: 'slow', label: L('Slow-moving %', 'Lento movimiento %'), unit: 'pct' },
          { key: 'exp90', label: L('Expiring ≤90 d', 'Caduca ≤90 d'), unit: 'usd' }, { key: 'expired', label: L('Expired', 'Caducado'), unit: 'usd' },
        ],
      };
    },
  },
  {
    key: 'inv_items', label: L('By item (latest snapshot)', 'Por artículo (última foto)'), datasets: ['inv_items'],
    build: (d, _c, p) => {
      const rows = (d.inv_items ?? []).filter(r => !isGl(p.region) || (p.region === 'Dallas') === ['100', '901', '998'].includes(r.warehouse_code ?? ''))
        .map(r => ({ line: r.item_code ?? '', description: r.description ?? '', category: r.category ?? '', wh: r.warehouse_code ?? '',
          value: n(r.inventory_value), qty: n(r.qty_on_hand), doh: nn(r.days_on_hand), exp90: n(r.value_expiring_90), expired: n(r.value_expired) }));
      return {
        datasets: ['inv_items'], total: true, rows,
        note: L('Latest inventory snapshot, not the selected month. Top 800 item-warehouse lines by value.', 'Última foto de inventario, no el mes elegido. Las 800 líneas artículo-almacén de mayor valor.'),
        cols: [
          { key: 'line', label: L('Item', 'Artículo'), unit: 'text' }, { key: 'description', label: L('Description', 'Descripción'), unit: 'text' },
          { key: 'category', label: L('Category', 'Categoría'), unit: 'text' }, { key: 'wh', label: L('Whse', 'Alm.'), unit: 'text' },
          { key: 'value', label: L('Value', 'Valor'), unit: 'usd' }, { key: 'qty', label: L('Units', 'Unidades'), unit: 'num' },
          { key: 'doh', label: L('Days on hand', 'Días de existencia'), unit: 'num1' }, { key: 'exp90', label: L('Expiring ≤90 d', 'Caduca ≤90 d'), unit: 'usd' },
          { key: 'expired', label: L('Expired', 'Caducado'), unit: 'usd' },
        ],
      };
    },
  },
  {
    key: 'adj_wh', label: L('Adjustments by warehouse', 'Ajustes por almacén'), datasets: ['inv_adjust'],
    build: (d, _c, p) => ({
      datasets: ['inv_adjust'], total: true,
      rows: (d.inv_adjust ?? []).filter(r => r.month === p.month && (!isGl(p.region) || r.region === p.region)).map(r => ({
        line: r.warehouse_code ?? '', category: r.category ?? '', lines: n(r.lines), net: n(r.net_cost),
        absv: r.category === 'Count variance' ? n(r.abs_count_variance) : null, items: r.category === 'Count variance' ? n(r.items_counted) : null,
      })).sort((a, b) => b.net.abs().cmp(a.net.abs())),
      cols: [
        { key: 'line', label: L('Warehouse', 'Almacén'), unit: 'text' }, { key: 'category', label: L('Type', 'Tipo'), unit: 'text' },
        { key: 'lines', label: L('Lines', 'Líneas'), unit: 'num' }, { key: 'net', label: L('Net cost', 'Costo neto'), unit: 'usd' },
        { key: 'absv', label: L('|Count variance| by item', '|Diferencia de conteo| por artículo'), unit: 'usd' },
        { key: 'items', label: L('Items with variance', 'Artículos con diferencia'), unit: 'num' },
      ],
    }),
  },
  {
    key: 'accts', label: L('By account (drill window)', 'Por cuenta (ventana)'), datasets: ['accounts_monthly'], window: true,
    build: (d, _c, p) => {
      const months = monthsInWindow(p);
      return {
        datasets: ['accounts_monthly'], total: true,
        rows: accountsInWindow(d.accounts_monthly ?? [], p).sort((a, b) => b.revenue.cmp(a.revenue)).map(a => ({
          line: a.account, segment: a.segment, region: a.region, revenue: a.revenue,
          growth: a.pyRevenue.isZero() ? null : a.revenue.div(a.pyRevenue).minus(1), gm: div(a.gm, a.revenue), run_rate: a.rev3.times(4),
          cases: a.cases, invoices: a.invoices, stores: a.stores, freq: div(a.invoices, a.stores.times(months)), aov: div(a.revenue, a.invoices),
          last: a.lastInvoice ?? '', salesperson: a.salesperson,
        })),
        note: L('Stores = the largest monthly count of ship-tos buying in the window.', 'Tiendas = el mayor número mensual de destinos que compraron en la ventana.'),
        cols: [
          { key: 'line', label: L('Account', 'Cuenta'), unit: 'text' }, { key: 'segment', label: L('Segment', 'Segmento'), unit: 'text' },
          { key: 'region', label: L('Region', 'Región'), unit: 'text' }, { key: 'revenue', label: L('Net sales', 'Ventas netas'), unit: 'usd' },
          { key: 'growth', label: L('vs last year', 'vs año anterior'), unit: 'pct' }, { key: 'gm', label: L('GM %', 'Margen %'), unit: 'pct' },
          { key: 'run_rate', label: L('Run rate (annual)', 'Anualizado'), unit: 'usd' }, { key: 'cases', label: L('Cases', 'Cajas'), unit: 'num' },
          { key: 'invoices', label: L('Orders', 'Pedidos'), unit: 'num' }, { key: 'stores', label: L('Stores', 'Tiendas'), unit: 'num' },
          { key: 'freq', label: L('Orders / store / month', 'Pedidos / tienda / mes'), unit: 'num1' }, { key: 'aov', label: L('Avg order', 'Pedido promedio'), unit: 'usd' },
          { key: 'last', label: L('Last invoice', 'Última factura'), unit: 'text' }, { key: 'salesperson', label: L('Salesperson', 'Vendedor'), unit: 'text' },
        ],
      };
    },
  },
  {
    key: 'acct_profit', label: L('Profit by account (drill window)', 'Rentabilidad por cuenta (ventana)'), datasets: ['accounts_monthly', 'deliveries', 'gl_pl'], window: true,
    build: (d, c, p) => {
      const cps = windowCostPerStop(c, p);
      return {
        datasets: ['accounts_monthly'], total: true,
        rows: accountsInWindow(d.accounts_monthly ?? [], p).sort((a, b) => b.revenue.cmp(a.revenue)).map(a => {
          const del = a.stops.times(cps), con = a.gm.plus(a.freightBilled).minus(a.freightCost).minus(del);
          return { line: a.account, segment: a.segment, revenue: a.revenue, gm: a.gm, gm_pct: div(a.gm, a.revenue), fb: a.freightBilled,
            fc: a.freightCost, stops: a.stops, del, con, con_pct: div(con, a.revenue) };
        }),
        note: L(`Delivery cost = stops × the window's fleet cost per stop ($${cps.toFixed(2)}). Stops count only Samsara places matched to a Sage customer.`,
          `Costo de reparto = paradas × costo de flotilla por parada de la ventana ($${cps.toFixed(2)}). Solo cuenta paradas de Samsara ligadas a un cliente de Sage.`),
        cols: [
          { key: 'line', label: L('Account', 'Cuenta'), unit: 'text' }, { key: 'segment', label: L('Segment', 'Segmento'), unit: 'text' },
          { key: 'revenue', label: L('Net sales', 'Ventas netas'), unit: 'usd' }, { key: 'gm', label: L('Gross margin', 'Margen bruto'), unit: 'usd' },
          { key: 'gm_pct', label: L('GM %', 'Margen %'), unit: 'pct' }, { key: 'fb', label: L('Freight billed', 'Flete cobrado'), unit: 'usd' },
          { key: 'fc', label: L('Freight cost', 'Costo de flete'), unit: 'usd' }, { key: 'stops', label: L('DSD stops', 'Paradas'), unit: 'num' },
          { key: 'del', label: L('Delivery cost (allocated)', 'Costo de reparto (asignado)'), unit: 'usd' },
          { key: 'con', label: L('Contribution', 'Contribución'), unit: 'usd' }, { key: 'con_pct', label: L('Contribution %', 'Contribución %'), unit: 'pct' },
        ],
      };
    },
  },
  {
    key: 'acct_deliv', label: L('Delivery by account (drill window)', 'Reparto por cuenta (ventana)'), datasets: ['accounts_monthly', 'deliveries', 'gl_pl'], window: true,
    build: (d, c, p) => {
      const cps = windowCostPerStop(c, p);
      return {
        datasets: ['accounts_monthly'], total: true,
        rows: accountsInWindow(d.accounts_monthly ?? [], p).filter(a => a.stops.gt(0)).sort((a, b) => b.stops.cmp(a.stops)).map(a => ({
          line: a.account, segment: a.segment, stops: a.stops, cases: a.cases, cps: div(a.cases, a.stops), revenue: a.revenue,
          del: a.stops.times(cps), del_pct: div(a.stops.times(cps), a.revenue), dwell: div(a.dwell, a.stops) })),
        cols: [
          { key: 'line', label: L('Account', 'Cuenta'), unit: 'text' }, { key: 'segment', label: L('Segment', 'Segmento'), unit: 'text' },
          { key: 'stops', label: L('Stops', 'Paradas'), unit: 'num' }, { key: 'cases', label: L('Cases', 'Cajas'), unit: 'num' },
          { key: 'cps', label: L('Cases / stop', 'Cajas / parada'), unit: 'num1' }, { key: 'revenue', label: L('Net sales', 'Ventas netas'), unit: 'usd' },
          { key: 'del', label: L('Delivery cost (allocated)', 'Costo de reparto (asignado)'), unit: 'usd' },
          { key: 'del_pct', label: L('Delivery % of sales', 'Reparto % de ventas'), unit: 'pct' },
          { key: 'dwell', label: L('Dwell min / stop', 'Min. en parada'), unit: 'num1' },
        ],
      };
    },
  },
  {
    key: 'items', label: L('By item (drill window)', 'Por artículo (ventana)'), datasets: ['items_monthly'], window: true,
    build: (d, _c, p) => ({
      datasets: ['items_monthly'], total: true,
      rows: itemsInWindow(d.items_monthly ?? [], p).filter(i => !i.revenue.isZero() || !i.pyRevenue.isZero()).sort((a, b) => b.revenue.cmp(a.revenue)).map(i => ({
        line: i.item, description: i.description, category: i.category, revenue: i.revenue,
        growth: i.pyRevenue.isZero() ? null : i.revenue.div(i.pyRevenue).minus(1), gm: div(i.gm, i.revenue), cases: i.cases, stores: i.storesAvg,
        velocity: i.storesAvg.isZero() ? null : i.cases.div(i.storesAvg).div(i.weeks), price: div(i.revenue, i.cases), py_price: div(i.pyRevenue, i.pyCases),
      })),
      note: L('All regions and segments (item view is company-wide). Stores = average monthly ship-tos buying.',
        'Todas las regiones y segmentos (la vista por artículo es de toda la compañía). Tiendas = promedio mensual de destinos que compran.'),
      cols: [
        { key: 'line', label: L('Item', 'Artículo'), unit: 'text' }, { key: 'description', label: L('Description', 'Descripción'), unit: 'text' },
        { key: 'category', label: L('Category', 'Categoría'), unit: 'text' }, { key: 'revenue', label: L('Net sales', 'Ventas netas'), unit: 'usd' },
        { key: 'growth', label: L('vs last year', 'vs año anterior'), unit: 'pct' }, { key: 'gm', label: L('GM %', 'Margen %'), unit: 'pct' },
        { key: 'cases', label: L('Cases', 'Cajas'), unit: 'num' }, { key: 'stores', label: L('Stores buying', 'Tiendas que compran'), unit: 'num1' },
        { key: 'velocity', label: L('Cases / store / week', 'Cajas / tienda / semana'), unit: 'num1' },
        { key: 'price', label: L('Price / case', 'Precio / caja'), unit: 'usd2' }, { key: 'py_price', label: L('LY price / case', 'Precio / caja año ant.'), unit: 'usd2' },
      ],
    }),
  },
  {
    key: 'price', label: L('Price sensitivity by item', 'Sensibilidad al precio por artículo'), datasets: ['price_sens'],
    build: (d, _c, _p, loc) => ({
      datasets: ['price_sens'],
      rows: (d.price_sens ?? []).map(r => {
        const e = nn(r.elasticity), r2 = nn(r.r2);
        const cls = r2 === null || r2.lt(0.3) ? L('No clear pattern', 'Sin patrón claro') : e !== null && e.lt(-1) ? L('Sensitive', 'Sensible')
          : e !== null && e.lt(0) ? L('Low sensitivity', 'Poco sensible') : L('Volume rose with price', 'El volumen subió con el precio');
        return { line: r.item_code ?? '', description: r.description ?? '', category: r.category ?? '', cls: cls[loc], e, r2,
          p12: nn(r.price_l12m), pp12: nn(r.price_p12m), pchg: div(n(r.price_l12m).minus(n(r.price_p12m)), nn(r.price_p12m)),
          q12: n(r.cases_l12m), qp12: n(r.cases_p12m), qchg: div(n(r.cases_l12m).minus(n(r.cases_p12m)), nn(r.cases_p12m)), rev: n(r.revenue_24m) };
      }),
      note: L('Elasticity = slope of log(cases) on log(price per case) over 24 monthly points. Promotions, distribution gains and seasonality also move volume, so read with R².',
        'Elasticidad = pendiente de log(cajas) sobre log(precio por caja) en 24 puntos mensuales. Promociones, nueva distribución y estacionalidad también mueven el volumen; léase junto con R².'),
      cols: [
        { key: 'line', label: L('Item', 'Artículo'), unit: 'text' }, { key: 'description', label: L('Description', 'Descripción'), unit: 'text' },
        { key: 'category', label: L('Category', 'Categoría'), unit: 'text' }, { key: 'cls', label: L('Read', 'Lectura'), unit: 'text' },
        { key: 'e', label: L('Elasticity', 'Elasticidad'), unit: 'num1' }, { key: 'r2', label: L('Fit R²', 'Ajuste R²'), unit: 'x' },
        { key: 'p12', label: L('Price/case L12M', 'Precio/caja últ. 12m'), unit: 'usd2' }, { key: 'pp12', label: L('Price/case P12M', 'Precio/caja 12m ant.'), unit: 'usd2' },
        { key: 'pchg', label: L('Price change', 'Cambio de precio'), unit: 'pct' }, { key: 'q12', label: L('Cases L12M', 'Cajas últ. 12m'), unit: 'num' },
        { key: 'qp12', label: L('Cases P12M', 'Cajas 12m ant.'), unit: 'num' }, { key: 'qchg', label: L('Volume change', 'Cambio de volumen'), unit: 'pct' },
        { key: 'rev', label: L('Sales 24M', 'Ventas 24m'), unit: 'usd' },
      ],
    }),
  },
  salesBy('sales_seg', L('By segment', 'Por segmento'), 'segment', 'sales_monthly'),
  salesBy('sales_cat', L('By category', 'Por categoría'), 'category', 'sales_cat'),
  salesBy('sales_region', L('By region', 'Por región'), 'region', 'sales_monthly'),
  {
    key: 'adp_dept', label: L('By department (ADP)', 'Por departamento (ADP)'), datasets: ['adp_people'],
    build: (d, _c, p) => {
      const acc = new Map<string, { hc: Decimal; hires: Decimal; terms: Decimal; hourly: Decimal; reg: Decimal; ot: Decimal; pto: Decimal }>();
      for (const r of d.adp_people ?? []) {
        if (r.month !== p.month || (isGl(p.region) && r.location !== p.region)) continue;
        const k = `${r.department} · ${r.location}`, a = acc.get(k) ?? { hc: ZERO, hires: ZERO, terms: ZERO, hourly: ZERO, reg: ZERO, ot: ZERO, pto: ZERO };
        a.hc = a.hc.plus(n(r.headcount)); a.hires = a.hires.plus(n(r.hires)); a.terms = a.terms.plus(n(r.terms));
        a.hourly = a.hourly.plus(n(r.hourly_employees)); a.reg = a.reg.plus(n(r.regular_hours)); a.ot = a.ot.plus(n(r.overtime_hours)); a.pto = a.pto.plus(n(r.pto_hours));
        acc.set(k, a);
      }
      const rows = [...acc].filter(([, a]) => !a.hc.isZero() || !a.terms.isZero() || !a.reg.isZero() || !a.ot.isZero())
        .sort(([, a], [, b]) => b.hc.cmp(a.hc))
        .map(([line, a]) => ({ line, ...a, turn: div(a.terms, a.hc), otp: div(a.ot, a.reg.plus(a.ot)) }));
      return {
        datasets: ['adp_people'], total: true, rows,
        note: L('Headcount is month-end by home department (ADP census); hours are from ADP timecards for hourly staff.',
          'La plantilla es al cierre por departamento (censo de ADP); las horas vienen de las tarjetas de tiempo del personal por hora.'),
        cols: [
          { key: 'line', label: L('Department · location', 'Departamento · ubicación'), unit: 'text' },
          { key: 'hc', label: L('Headcount', 'Plantilla'), unit: 'num' }, { key: 'hires', label: L('Hires', 'Altas'), unit: 'num' },
          { key: 'terms', label: L('Terminations', 'Bajas'), unit: 'num' }, { key: 'turn', label: L('Turnover', 'Rotación'), unit: 'pct' },
          { key: 'hourly', label: L('Hourly staff on timecards', 'Personal por hora con tarjeta'), unit: 'num' },
          { key: 'reg', label: L('Regular hours', 'Horas regulares'), unit: 'num' }, { key: 'ot', label: L('OT hours', 'Horas extra'), unit: 'num' },
          { key: 'otp', label: L('OT % of hours', 'Horas extra %'), unit: 'pct' }, { key: 'pto', label: L('PTO hours', 'Horas de PTO'), unit: 'num' },
        ],
      };
    },
  },
];

export const VIEW_BY_KEY: ReadonlyMap<string, View> = new Map(VIEWS.map(v => [v.key, v]));

export const colLabel = (c: Col, loc: Locale) => (typeof c.label === 'function' ? c.label(loc) : c.label[loc]);

/** Column totals for money, counts and units; ratios and "oldest" or "last" columns are not summed. */
export function totals(t: Table): Record<string, Decimal | null> {
  const out: Record<string, Decimal | null> = {};
  for (const c of t.cols) {
    if (!['usd', 'num', 'int'].includes(c.unit) || /^(oldest|last)/.test(c.key)) { out[c.key] = null; continue; }
    out[c.key] = t.rows.reduce<Decimal>((s, r) => { const v = r[c.key]; return v instanceof Decimal ? s.plus(v) : s; }, ZERO);
  }
  return out;
}
