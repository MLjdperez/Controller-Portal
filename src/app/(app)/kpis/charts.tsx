// Server-rendered SVG charts for the KPI pages: no client JavaScript. Hover tooltips are SVG <title>s on hit
// targets larger than the marks. One y-axis only; this year in the accent color, last year recessive and dashed.
import type { Num } from '@/lib/kpi/num';

type P = { label: string; value: Num; py?: Num };

const num = (v: Num | undefined) => (v === null || v === undefined || !v.isFinite() ? null : v.toNumber());

/** Path through the points, broken where a value is missing (a gap, never a drop to zero). */
function path(xs: number[], ys: (number | null)[]): string {
  let d = '', pen = false;
  ys.forEach((y, i) => {
    if (y === null) { pen = false; return; }
    d += `${pen ? 'L' : 'M'}${xs[i]!.toFixed(1)},${y.toFixed(1)}`;
    pen = true;
  });
  return d;
}

/** 13-month sparkline for scorecard rows; the last point is marked. */
export function Sparkline({ points, title }: { points: P[]; title: string }) {
  const W = 96, H = 24, pad = 3;
  const vals = points.map(p => num(p.value));
  const ok = vals.filter((v): v is number => v !== null);
  if (ok.length < 2) return <span className="muted">–</span>;
  const lo = Math.min(...ok), hi = Math.max(...ok), span = hi - lo || 1;
  const xs = points.map((_, i) => pad + (i * (W - 2 * pad)) / Math.max(points.length - 1, 1));
  const ys = vals.map(v => (v === null ? null : H - pad - ((v - lo) / span) * (H - 2 * pad)));
  const last = ys.length - 1;
  return (
    <svg className="spark" width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title}>
      <title>{title}</title>
      <path d={path(xs, ys)} fill="none" stroke="var(--accent)" strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />
      {ys[last] !== null && ys[last] !== undefined && <circle cx={xs[last]} cy={ys[last]!} r={2.5} fill="var(--accent)" />}
    </svg>
  );
}

/** 24-month trend with the same months a year earlier, on one axis. `fmt` formats axis ticks and tooltips. */
export function TrendChart({ points, fmt, thisYear, lastYear, title }: {
  points: P[]; fmt: (v: Num) => string; thisYear: string; lastYear: string; title: string;
}) {
  const W = 880, H = 260, L = 72, R = 16, T = 16, B = 28;
  const cur = points.map(p => num(p.value)), py = points.map(p => num(p.py));
  const all = [...cur, ...py].filter((v): v is number => v !== null);
  if (!all.length) return null;
  let lo = Math.min(...all), hi = Math.max(...all);
  if (lo > 0 && lo / (hi || 1) < 0.5) lo = 0; // anchor near-zero series at zero
  if (hi === lo) { hi += Math.abs(hi) * 0.1 || 1; lo -= Math.abs(lo) * 0.1 || 1; }
  const pad = (hi - lo) * 0.06; hi += pad; if (lo !== 0) lo -= pad;
  const x = (i: number) => L + (i * (W - L - R)) / Math.max(points.length - 1, 1);
  const y = (v: number) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const xs = points.map((_, i) => x(i));
  const ticks = [0, 1, 2, 3, 4].map(k => lo + ((hi - lo) * k) / 4);
  const D = (v: number) => ({ toNumber: () => v, isFinite: () => true }) as unknown as Num;
  const zero = lo < 0 && hi > 0 ? y(0) : null;
  const colW = (W - L - R) / Math.max(points.length, 1);
  return (
    <figure className="trend">
      <div className="legend" aria-hidden="true">
        <span><i className="swatch cur" />{thisYear}</span>
        <span><i className="swatch py" />{lastYear}</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title} style={{ width: '100%', height: 'auto' }}>
        {ticks.map((v, i) => (
          <g key={i}>
            <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="var(--line)" strokeWidth={1} />
            <text x={L - 8} y={y(v) + 4} textAnchor="end" fontSize={11} fill="var(--muted)">{fmt(D(v))}</text>
          </g>
        ))}
        {zero !== null && <line x1={L} x2={W - R} y1={zero} y2={zero} stroke="var(--muted)" strokeWidth={1} />}
        {points.map((p, i) => (i % 3 === (points.length - 1) % 3 ? (
          <text key={p.label} x={xs[i]} y={H - 8} textAnchor="middle" fontSize={11} fill="var(--muted)">{p.label}</text>
        ) : null))}
        <path d={path(xs, py.map(v => (v === null ? null : y(v))))} fill="none" stroke="var(--muted)" strokeWidth={2} strokeDasharray="4 4" />
        <path d={path(xs, cur.map(v => (v === null ? null : y(v))))} fill="none" stroke="var(--accent)" strokeWidth={2} strokeLinejoin="round" />
        {cur.map((v, i) => (v === null ? null : <circle key={i} cx={xs[i]} cy={y(v)} r={i === cur.length - 1 ? 4 : 2.5} fill="var(--accent)" />))}
        {points.map((p, i) => (
          <rect key={`hit${i}`} x={xs[i]! - colW / 2} y={T} width={colW} height={H - T - B} fill="transparent">
            <title>{`${p.label}\n${thisYear}: ${fmt(p.value)}\n${lastYear}: ${fmt(p.py ?? null)}`}</title>
          </rect>
        ))}
      </svg>
    </figure>
  );
}
