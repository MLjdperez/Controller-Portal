import { AuthError, requirePagePermission } from '@/lib/auth';
import { messages } from '@/lib/i18n';
import { ADP_DATASET } from '@/lib/kpi/adp';
import { AREAS, GROUPS, HEADLINE, KPI_BY_ID, KPIS, type KpiDef } from '@/lib/kpi/defs';
import { computeAll, type Computed } from '@/lib/kpi/engine';
import { dateTimeLabel, fmt, fmtChange, monthLabel, tone } from '@/lib/kpi/format';
import { loadKpiData, type Freshness } from '@/lib/kpi/load';
import { qs, readParams, type PageParams, type Search } from '@/lib/kpi/params';
import { SNOWFLAKE_DATASETS } from '@/lib/kpi/queries';
import { watchList } from '@/lib/kpi/watch';
import type { Messages } from '@/messages/en';
import type { Locale } from '@prisma/client';
import { Sparkline } from './kpis/charts';
import { KpiFilters } from './kpi-filters';
import { TbStatus } from './tb-status';

export const dynamic = 'force-dynamic';

/** Executive Dashboard: the Controller KPIs, then trial balance status. Each part shows only with its permission. */
export default async function Dashboard({ searchParams }: { searchParams: Promise<Search> }) {
  const s = await requirePagePermission();
  const canKpi = s.permissions.has('VIEW_KPIS'), canTb = s.permissions.has('VIEW_TB');
  if (!canKpi && !canTb) throw new AuthError('FORBIDDEN', 'VIEW_KPIS or VIEW_TB');
  const t = messages(s.locale);
  const q = await searchParams;

  let hidden: Record<string, string> = {};
  let kpis: React.ReactNode = null;
  if (canKpi) {
    const { data, freshness } = await loadKpiData();
    const p = readParams(q, data);
    hidden = { month: p.month, region: p.region, segment: p.segment, win: p.win, tab: p.tab };
    kpis = Object.keys(data).length === 0
      ? <p className="notice">{t.kpi.noData}</p>
      : <Kpis p={p} c={computeAll(data, p)} freshness={freshness} t={t} locale={s.locale} period={q.period} />;
  }

  return (
    <>
      {canKpi && <h2 style={{ margin: '0 0 12px', fontSize: 20 }}>{t.kpi.title}</h2>}
      {kpis}
      {canTb && (
        <>
          {canKpi && <h2 style={{ margin: '32px 0 12px', fontSize: 18 }}>{t.kpi.tbTitle}</h2>}
          <TbStatus s={s} t={t} period={q.period} hidden={hidden} />
        </>
      )}
    </>
  );
}

function Notices({ freshness, p, t, locale }: { freshness: Freshness[]; p: PageParams; t: Messages; locale: Locale }) {
  const tk = t.kpi;
  const expected = [...SNOWFLAKE_DATASETS, ADP_DATASET] as string[];
  const stale = freshness.filter(f => f.lastFailure && f.okAt).map(f => f.dataset);
  const notLoaded = expected.filter(ds => !freshness.some(f => f.dataset === ds && f.okAt));
  const sfTimes = freshness.filter(f => f.okAt && f.dataset !== ADP_DATASET).map(f => f.okAt!.getTime());
  const adp = freshness.find(f => f.dataset === ADP_DATASET)?.okAt;
  return (
    <>
      <p className="muted" style={{ margin: '0 0 12px', fontSize: 13 }}>
        {sfTimes.length > 0 && tk.asOf(dateTimeLabel(new Date(Math.min(...sfTimes)), locale))}
        {adp && ` · ADP ${dateTimeLabel(adp, locale)}`}
      </p>
      {stale.length > 0 && <p className="notice" role="status">{tk.stale(stale.join(', '))}</p>}
      {notLoaded.length > 0 && <p className="notice" role="status">{tk.notLoaded(notLoaded.join(', '))}</p>}
      {p.region !== 'All' && <p className="notice">{tk.regionNote}</p>}
    </>
  );
}

function ValueCell({ def, c, t, locale }: { def: KpiDef; c: Computed; t: Messages; locale: Locale }) {
  const v = c.get(def);
  if (v.status === 'missing') return <span className="pill missing" title={t.kpi.missingHelp}>{t.kpi.missing}</span>;
  return <>{fmt(v.value, def.unit, locale)}{v.label ? <span className="muted"> · {v.label}</span> : null}</>;
}

function Change({ def, value }: { def: KpiDef; value: Parameters<typeof fmtChange>[0] }) {
  return <span className={tone(value, def.better)}>{fmtChange(value, def.unit)}</span>;
}

function Kpis({ p, c, freshness, t, locale, period }: {
  p: PageParams; c: Computed; freshness: Freshness[]; t: Messages; locale: Locale; period?: string;
}) {
  const tk = t.kpi;
  const link = (def: KpiDef) => `/kpis/${def.id}${qs(p)}`;
  const label = (def: KpiDef) => def[locale].label;
  const get = (id: string) => { const d = KPI_BY_ID.get(id)!; const v = c.get(d); return v.status === 'ok' ? fmt(v.value, d.unit, locale) : tk.missing; };
  const watch = watchList(c);
  const tabKpis = KPIS.filter(d => d.area === p.tab);

  return (
    <>
      <KpiFilters p={p} t={t} locale={locale} action="/" extra={period ? { period } : {}} />
      <Notices freshness={freshness} p={p} t={t} locale={locale} />
      <p className="kpi-summary">{tk.summary(monthLabel(p.month, locale), get('revenue'), get('gm_pct'), get('ebitda'))}</p>

      <div className="tiles">
        {HEADLINE.map(id => {
          const def = KPI_BY_ID.get(id)!;
          const v = c.get(def);
          return (
            <a key={id} className="tile" href={link(def)}>
              <div className="label">{label(def)}</div>
              <div className="value"><ValueCell def={def} c={c} t={t} locale={locale} /></div>
              <div className="change">
                <span><span className="muted">{tk.mom} </span><Change def={def} value={v.mom} /></span>
              </div>
              <div className="change">
                <span><span className="muted">{tk.yoy} </span><Change def={def} value={v.yoy} /></span>
              </div>
              <Sparkline points={c.series(def).map(x => ({ label: x.month, value: x.value }))} title={`${label(def)} · ${tk.trend}`} />
            </a>
          );
        })}
      </div>

      <h3>{tk.watch}</h3>
      <p className="muted" style={{ margin: '0 0 8px', fontSize: 13 }}>{tk.watchRule}</p>
      {watch.length === 0 ? <p className="muted">{tk.watchNone}</p> : (
        <ul className="watch">
          {watch.map(w => (
            <li key={w.def.id}>
              <span className="bad" aria-hidden="true">●</span>
              <a href={link(w.def)}>{label(w.def)}</a>
              <span>{fmt(w.value, w.def.unit, locale)}</span>
              <Change def={w.def} value={w.mom} />
              <span className="muted">{tk.areas[w.def.area]}</span>
            </li>
          ))}
        </ul>
      )}

      <nav className="tabs" style={{ display: 'inline-flex', margin: '8px 0 12px' }} aria-label={tk.title}>
        {AREAS.map(a => (
          <a key={a} href={`/${qs({ ...p, tab: a }, { period })}`} className={`tab${a === p.tab ? ' active' : ''}`} aria-current={a === p.tab ? 'page' : undefined}>
            {tk.areas[a]}
          </a>
        ))}
      </nav>

      <div className="scroll">
        <table className="scorecard">
          <thead>
            <tr><th>{tk.kpi}</th><th className="num">{tk.value}</th><th className="num">{tk.mom}</th><th className="num">{tk.yoy}</th><th>{tk.trend}</th></tr>
          </thead>
          <tbody>
            {GROUPS[p.tab].flatMap(g => {
              const defs = tabKpis.filter(d => d.group === g);
              if (!defs.length) return [];
              return [
                <tr key={`g-${g}`} className="group"><td colSpan={5}>{tk.groups[g]}</td></tr>,
                ...defs.map(def => {
                  const v = c.get(def);
                  return (
                    <tr key={def.id}>
                      <td title={def[locale].def}>
                        <a href={link(def)}>{label(def)}</a>
                        {tk.scope[def.scope] && <span className="scope">{tk.scope[def.scope]}</span>}
                      </td>
                      <td className="num"><ValueCell def={def} c={c} t={t} locale={locale} /></td>
                      <td className="num"><Change def={def} value={v.mom} /></td>
                      <td className="num"><Change def={def} value={v.yoy} /></td>
                      <td><Sparkline points={c.series(def).map(x => ({ label: x.month, value: x.value }))} title={`${label(def)} · ${tk.trend}`} /></td>
                    </tr>
                  );
                }),
              ];
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
