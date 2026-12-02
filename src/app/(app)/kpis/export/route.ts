// Excel download of one KPI breakdown as shown on screen, with the filters and definition. Recorded in the audit log.
import ExcelJS from 'exceljs';
import { AuthError, requirePermission } from '@/lib/auth';
import { audit } from '@/lib/audit';
import { messages } from '@/lib/i18n';
import { KPI_BY_ID } from '@/lib/kpi/defs';
import { computeAll } from '@/lib/kpi/engine';
import { monthLabel } from '@/lib/kpi/format';
import { loadKpiData } from '@/lib/kpi/load';
import { readParams, type Search } from '@/lib/kpi/params';
import { Decimal } from '@/lib/kpi/num';
import { VIEW_BY_KEY, colLabel, totals, type ColUnit } from '@/lib/kpi/views';

export const dynamic = 'force-dynamic';

const FMT: Partial<Record<ColUnit, string>> = {
  usd: '#,##0;(#,##0);"–"', usd2: '#,##0.00;(#,##0.00);"–"', pct: '0.0%', num: '#,##0', int: '#,##0', num1: '0.0', days: '0.0', x: '0.00', mo: '0.0',
};

export async function GET(req: Request) {
  let s;
  try {
    s = await requirePermission('VIEW_KPIS');
  } catch (e) {
    if (e instanceof AuthError) return new Response(e.code, { status: e.code === 'UNAUTHENTICATED' ? 401 : 403 });
    throw e;
  }
  const loc = s.locale;
  const tk = messages(loc).kpi;
  const q = Object.fromEntries(new URL(req.url).searchParams) as Search & { id?: string };
  const def = KPI_BY_ID.get(q.id ?? '');
  const view = q.view ? VIEW_BY_KEY.get(q.view) : undefined;
  if (!def || !view || !def.views.includes(view.key)) return new Response('Unknown KPI or breakdown', { status: 404 });

  const { data } = await loadKpiData();
  const p = readParams(q, data);
  const table = view.build(data, computeAll(data, p), p, loc);

  const wb = new ExcelJS.Workbook();
  wb.creator = 'ML Controller Portal';
  wb.created = new Date();
  const ws = wb.addWorksheet(view.key.slice(0, 31), { views: [{ state: 'frozen', ySplit: 6 }] });
  ws.addRow([`${def[loc].label} — ${view.label[loc]}`]).font = { bold: true, size: 14 };
  ws.addRow([[monthLabel(p.month, loc), tk.regions[p.region] ?? p.region, p.segment === 'All' ? tk.allSegments : p.segment,
    view.window ? `${tk.window}: ${tk.windows[p.win]}` : ''].filter(Boolean).join(' · ')]);
  ws.addRow([def[loc].def]).font = { italic: true };
  ws.addRow([`${loc === 'es' ? 'Generado' : 'Generated'} ${new Date().toISOString().replace('T', ' ').slice(0, 16)} UTC · ${s.email} · USD${table.note?.[loc] ? ` · ${table.note[loc]}` : ''}`])
    .font = { color: { argb: 'FF6B6B66' } };
  ws.addRow([]);
  const header = ws.addRow(table.cols.map(c => colLabel(c, loc)));
  header.font = { bold: true };
  header.eachCell(c => { c.border = { bottom: { style: 'thin' } }; });

  const cell = (v: unknown) => (v instanceof Decimal ? (v.isFinite() ? Number(v.toDecimalPlaces(6).toString()) : null) : v ?? null);
  for (const r of table.rows) {
    const row = ws.addRow(table.cols.map(c => cell(r[c.key])));
    table.cols.forEach((c, i) => { const f = FMT[c.unit]; if (f) row.getCell(i + 1).numFmt = f; });
  }
  if (table.total) {
    const sums = totals(table);
    const row = ws.addRow(table.cols.map((c, i) => (i === 0 ? tk.total : cell(sums[c.key]))));
    row.font = { bold: true };
    table.cols.forEach((c, i) => { const f = FMT[c.unit]; if (f) row.getCell(i + 1).numFmt = f; row.getCell(i + 1).border = { top: { style: 'thin' } }; });
  }
  table.cols.forEach((c, i) => { ws.getColumn(i + 1).width = c.unit === 'text' ? (i === 0 ? 36 : 18) : 15; });

  const file = `KPI_${def.id}_${view.key}_${p.month.slice(0, 7)}.xlsx`;
  await audit({
    userId: s.id, action: 'EXPORT', objectType: 'KpiBreakdown', objectId: `${def.id}:${view.key}`,
    summary: `Downloaded ${file} (${table.rows.length} rows)`,
    after: { kpi: def.id, view: view.key, month: p.month, region: p.region, segment: p.segment, win: p.win },
  });
  const buf = await wb.xlsx.writeBuffer();
  return new Response(buf as ArrayBuffer, {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${file}"`,
      'Cache-Control': 'no-store',
    },
  });
}
