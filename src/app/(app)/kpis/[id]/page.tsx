import { requirePagePermission } from '@/lib/auth';
import { messages } from '@/lib/i18n';
import { KPI_BY_ID, type KpiDef } from '@/lib/kpi/defs';
import { computeAll, needsFor } from '@/lib/kpi/engine';
import { fmt, fmtCell, fmtChange, monthLabel, tone } from '@/lib/kpi/format';
import { loadKpiData } from '@/lib/kpi/load';
import { qs, readParams, type Search } from '@/lib/kpi/params';
import { VIEW_BY_KEY, colLabel, totals } from '@/lib/kpi/views';
import { TrendChart } from '../charts';
import { KpiFilters } from '../../kpi-filters';

export const dynamic = 'force-dynamic';

const MAX_ROWS = 1000;

export default async function KpiDrill({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Search> }) {
  const s = await requirePagePermission('VIEW_KPIS');
  const t = messages(s.locale);
  const tk = t.kpi;
  const loc = s.locale;
  const { id } = await params;
  const def: KpiDef | undefined = KPI_BY_ID.get(id);
  if (!def) return <p className="notice error-notice">{tk.notFound} <a href="/">{tk.back}</a></p>;

  const q = await searchParams;
  const { data } = await loadKpiData();
  const p = readParams(q, data);
  const c = computeAll(data, p);
  const v = c.get(def);
  const views = def.views.map(k => VIEW_BY_KEY.get(k)).filter(x => x !== undefined);
  const view = views.find(x => x.key === q.view) ?? views[0];
  const table = view ? view.build(data, c, p, loc) : null;
  const viewMissing = view ? view.datasets.some(ds => !Array.isArray(data[ds])) : false;
  const sums = table?.total ? totals(table) : null;
  const series = c.series(def, 24);
  const f = (x: Parameters<typeof fmt>[0]) => fmt(x, def.unit, loc);

  return (
    <>
      <p style={{ margin: '0 0 8px' }}><a href={`/${qs(p)}`}>{tk.back}</a></p>
      <h2 style={{ margin: '0 0 4px', fontSize: 20 }}>{def[loc].label}</h2>
      <p className="muted" style={{ margin: '0 0 16px', maxWidth: 820 }}>{def[loc].def}</p>

      <KpiFilters p={p} t={t} locale={loc} action={`/kpis/${def.id}`} extra={view ? { view: view.key } : {}} />

      <div className="tiles" style={{ maxWidth: 560 }}>
        <div className="tile">
          <div className="label">{monthLabel(p.month, loc)}{tk.scope[def.scope] ? ` · ${tk.scope[def.scope]}` : ''}</div>
          <div className="value">
            {v.status === 'missing' ? <span className="pill missing" title={tk.missingHelp}>{tk.missing}</span> : f(v.value)}
          </div>
          {v.label && <div className="muted" style={{ fontSize: 13 }}>{v.label}</div>}
        </div>
        <div className="tile">
          <div className="label">{tk.mom}</div>
          <div className={`value ${tone(v.mom, def.better)}`}>{fmtChange(v.mom, def.unit)}</div>
        </div>
        <div className="tile">
          <div className="label">{tk.yoy}</div>
          <div className={`value ${tone(v.yoy, def.better)}`}>{fmtChange(v.yoy, def.unit)}</div>
        </div>
      </div>
      {p.region !== 'All' && <p className="notice">{tk.regionNote}</p>}

      <h3>{tk.trend24}</h3>
      {series.length < 2 ? <p className="muted">{tk.noTrend}</p> : (
        <>
          <TrendChart
            points={series.map(x => ({ label: monthLabel(x.month, loc, 'short'), value: x.value, py: x.py }))}
            fmt={f} thisYear={tk.thisYear} lastYear={tk.lastYear} title={`${def[loc].label} · ${tk.trend24}`}
          />
          <details style={{ marginBottom: 20 }}>
            <summary className="muted" style={{ cursor: 'pointer', fontSize: 13 }}>{tk.show} · {tk.trend24}</summary>
            <table>
              <thead><tr><th>{tk.month}</th><th className="num">{tk.thisYear}</th><th className="num">{tk.lastYear}</th><th className="num">{tk.yoy}</th></tr></thead>
              <tbody>
                {[...series].reverse().map(x => {
                  const ch = x.value && x.py ? (def.unit === 'pct' ? x.value.minus(x.py) : x.py.isZero() ? null : x.value.minus(x.py).div(x.py.abs())) : null;
                  return (
                    <tr key={x.month}>
                      <td>{monthLabel(x.month, loc)}</td><td className="num">{f(x.value)}</td><td className="num">{f(x.py)}</td>
                      <td className={`num ${tone(ch, def.better)}`}>{fmtChange(ch, def.unit)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </details>
        </>
      )}

      {view && table && (
        <>
          <h3>{tk.breakdown}</h3>
          <form className="controls" action={`/kpis/${def.id}`}>
            {Object.entries({ month: p.month, region: p.region, segment: p.segment, win: p.win, tab: p.tab })
              .map(([k, val]) => <input key={k} type="hidden" name={k} value={val} />)}
            <label>{tk.breakdown}
              <select name="view" defaultValue={view.key}>
                {views.map(x => <option key={x.key} value={x.key}>{x.label[loc]}</option>)}
              </select>
            </label>
            <button type="submit">{tk.show}</button>
            <a className="button" href={`/kpis/export${qs(p, { id: def.id, view: view.key })}`}>{tk.exportXlsx}</a>
          </form>
          {view.window && <p className="muted" style={{ margin: '0 0 8px', fontSize: 13 }}>{tk.window}: {tk.windows[p.win]}</p>}
          {table.note?.[loc] && <p className="muted" style={{ margin: '0 0 8px', fontSize: 13, maxWidth: 900 }}>{table.note[loc]}</p>}
          {viewMissing ? <p><span className="pill missing">{tk.missing}</span> <span className="muted">{tk.missingHelp}</span></p>
            : table.rows.length === 0 ? <p className="muted">{tk.noRows}</p> : (
              <div className="scroll">
                <table>
                  <thead><tr>{table.cols.map(col => <th key={col.key} className={col.unit === 'text' ? undefined : 'num'}>{colLabel(col, loc)}</th>)}</tr></thead>
                  <tbody>
                    {table.rows.slice(0, MAX_ROWS).map((r, i) => (
                      <tr key={i}>
                        {table.cols.map(col => (
                          <td key={col.key} className={col.unit === 'text' ? undefined : 'num'}>{fmtCell(r[col.key], col.unit, loc)}</td>
                        ))}
                      </tr>
                    ))}
                    {sums && (
                      <tr className="subtotal">
                        {table.cols.map((col, i) => (
                          <td key={col.key} className={col.unit === 'text' ? undefined : 'num'}>
                            {i === 0 ? tk.total : sums[col.key] ? fmtCell(sums[col.key], col.unit, loc) : ''}
                          </td>
                        ))}
                      </tr>
                    )}
                  </tbody>
                </table>
                {table.rows.length > MAX_ROWS && <p className="muted" style={{ fontSize: 13 }}>{MAX_ROWS} / {table.rows.length} · {tk.exportXlsx}</p>}
              </div>
            )}
        </>
      )}

      <h3>{tk.sources}</h3>
      <p className="muted" style={{ fontSize: 13, fontFamily: 'monospace' }}>{needsFor(def).join(', ')}</p>
    </>
  );
}
