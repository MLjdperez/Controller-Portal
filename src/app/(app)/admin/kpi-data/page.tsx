import { requirePagePermission } from '@/lib/auth';
import { messages } from '@/lib/i18n';
import { loadKpiData } from '@/lib/kpi/load';
import { SNOWFLAKE_DATASETS } from '@/lib/kpi/queries';
import { ADP_DATASET } from '@/lib/kpi/adp';
import { dateTimeLabel } from '@/lib/kpi/format';
import { AdminTabs } from '../admin-tabs';
import { snowflakeEnv } from '@/lib/kpi/snowflake';
import { refreshKpisAction, uploadAdpAction, uploadBundleAction } from './actions';

export const dynamic = 'force-dynamic';

type Search = { error?: string; refreshed?: string; adp?: string; from?: string; to?: string; bundle?: string; at?: string; missing?: string };

export default async function KpiDataPage({ searchParams }: { searchParams: Promise<Search> }) {
  const s = await requirePagePermission('REFRESH_KPIS');
  const t = messages(s.locale);
  const tk = t.kpiData;
  const q = await searchParams;
  const { freshness } = await loadKpiData([...SNOWFLAKE_DATASETS, ADP_DATASET]);
  const [ok, failed] = (q.refreshed ?? '').split('.').map(Number);
  const snowflakeOn = snowflakeEnv().ok;
  const at = q.at ? new Date(q.at) : null;

  return (
    <>
      <AdminTabs s={s} t={t} active="kpiData" />
      <h2 style={{ margin: '0 0 4px', fontSize: 20 }}>{tk.title}</h2>
      <p className="muted" style={{ marginTop: 0, maxWidth: 820 }}>{tk.intro}</p>
      {q.error && <p className="notice error-notice" role="alert">{tk.errors[q.error] ?? q.error}</p>}
      {q.refreshed && <p className="notice" role="status">{tk.refreshed(ok ?? 0, failed ?? 0)}</p>}
      {q.adp && <p className="notice" role="status">{tk.adpDone(Number(q.adp), q.from ?? '', q.to ?? '')}</p>}

      {q.bundle && <p className="notice" role="status">{tk.bundleDone(Number(q.bundle), at && !Number.isNaN(at.getTime()) ? dateTimeLabel(at, s.locale) : '', q.missing ?? '')}</p>}

      <form action={uploadBundleAction} className="card" style={{ maxWidth: 640, marginBottom: 16 }}>
        <h3 style={{ marginTop: 0 }}>{tk.bundleTitle}</h3>
        <p className="muted" style={{ marginTop: 0, fontSize: 13 }}>{tk.bundleIntro}</p>
        <label htmlFor="bundle-file">{tk.bundleFile}</label>
        <input id="bundle-file" name="file" type="file" accept=".json,application/json" required />
        <div><button type="submit">{tk.bundleSend}</button></div>
      </form>

      <form action={uploadAdpAction} className="card" style={{ maxWidth: 640 }}>
        <h3 style={{ marginTop: 0 }}>{tk.adpTitle}</h3>
        <p className="muted" style={{ marginTop: 0, fontSize: 13 }}>{tk.adpIntro}</p>
        <label htmlFor="files">{tk.adpFiles}</label>
        <input id="files" name="files" type="file" accept=".xlsx" multiple required />
        <div><button type="submit">{tk.adpSend}</button></div>
      </form>

      <div className="card" style={{ maxWidth: 640, marginTop: 16 }}>
        <h3 style={{ marginTop: 0 }}>{tk.snowflakeTitle}</h3>
        {snowflakeOn ? (
          <form action={refreshKpisAction}>
            <button type="submit" style={{ marginTop: 0 }}>{tk.refresh}</button>
            <p className="muted" style={{ margin: '8px 0 0', fontSize: 13 }}>{tk.refreshHelp}</p>
          </form>
        ) : <p className="muted" style={{ margin: 0, fontSize: 13 }}>{tk.snowflakeOff}</p>}
      </div>

      <h3>{t.kpi.sources}</h3>
      <div className="scroll">
        <table>
          <thead><tr><th>{tk.dataset}</th><th>{tk.source}</th><th>{tk.lastGood}</th><th className="num">{tk.rows}</th><th>{tk.lastFailure}</th></tr></thead>
          <tbody>
            {freshness.map(f => (
              <tr key={f.dataset}>
                <td style={{ fontFamily: 'monospace', fontSize: 13 }}>{f.dataset}</td>
                <td>{f.source === 'ARTIFACT' ? 'Claude' : f.source ?? '–'}</td>
                <td>{f.okAt ? dateTimeLabel(f.okAt, s.locale) : <span className="pill missing">{tk.never}</span>}</td>
                <td className="num">{f.rowCount?.toLocaleString(s.locale === 'es' ? 'es-US' : 'en-US') ?? '–'}</td>
                <td className={f.lastFailure ? 'bad' : 'muted'}>
                  {f.lastFailure ? `${dateTimeLabel(f.lastFailure.at, s.locale)} · ${f.lastFailure.error ?? ''}` : '–'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
