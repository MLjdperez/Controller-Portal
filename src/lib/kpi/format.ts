// Display formatting for KPI figures. Headline money is shortened ($7.72M) because its size is the point;
// exact figures are on the Financial Statements. Negative money shows in parentheses, as elsewhere in the portal.
import type { Locale } from '@prisma/client';
import type { Unit } from './defs';
import { Decimal, type Num } from './num';

const tag = (l: Locale) => (l === 'es' ? 'es-US' : 'en-US');

function short(a: Decimal, digits: number): string {
  if (a.gte(1e9)) return `${a.div(1e9).toFixed(2)}B`;
  if (a.gte(1e6)) return `${a.div(1e6).toFixed(2)}M`;
  if (a.gte(1e4)) return `${a.div(1e3).toFixed(0)}K`;
  if (a.gte(1e3)) return `${a.div(1e3).toFixed(1)}K`;
  return a.toFixed(digits);
}
const group = (s: string, l: Locale) => {
  const [i = '0', f] = s.split('.');
  const g = new Intl.NumberFormat(tag(l)).format(BigInt(i));
  return f ? `${g}.${f}` : g;
};

/** One figure, by unit. Null reads "—": the caller decides whether that means missing or not applicable. */
export function fmt(v: Num | undefined, unit: Unit | 'int', locale: Locale): string {
  if (v === null || v === undefined || !v.isFinite()) return '—';
  const a = v.abs(), neg = v.isNegative() && !v.isZero();
  const minus = neg ? '−' : '';
  switch (unit) {
    case 'usd': return neg ? `($${short(a, 0)})` : `$${short(a, 0)}`;
    case 'usd2': return neg ? `($${group(a.toFixed(2), locale)})` : `$${group(a.toFixed(2), locale)}`;
    case 'pct': return `${minus}${a.times(100).toFixed(1)}%`;
    case 'days': return `${minus}${a.toFixed(1)} d`;
    case 'x': return `${minus}${a.toFixed(2)}×`;
    case 'mo': return `${minus}${a.toFixed(1)} ${locale === 'es' ? 'meses' : 'mo'}`;
    case 'num1': return `${minus}${a.toFixed(1)}`;
    case 'int': return `${minus}${group(a.toFixed(0), locale)}`;
    case 'num': return `${minus}${a.gte(1e5) ? short(a, 0) : group(a.toFixed(0), locale)}`;
  }
}

/** A change: percentage points for % KPIs, relative change otherwise. Arrow shows direction, not good or bad. */
export function fmtChange(c: Num | undefined, unit: Unit): string {
  if (c === null || c === undefined || !c.isFinite()) return '—';
  const arrow = c.gt(0) ? '▲ ' : c.lt(0) ? '▼ ' : '';
  const body = c.abs().times(100).toFixed(1);
  return unit === 'pct' ? `${arrow}${body} pp` : `${arrow}${body}%`;
}

/** 'good' | 'bad' | 'flat' for a change, given which direction is better for the KPI. */
export function tone(c: Num | undefined, better: 'up' | 'down' | null): 'good' | 'bad' | 'flat' {
  if (!better || c === null || c === undefined || c.isZero()) return 'flat';
  return c.gt(0) === (better === 'up') ? 'good' : 'bad';
}

export function monthLabel(m: string, locale: Locale, style: 'long' | 'short' = 'long'): string {
  const d = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7) - 1, 1));
  return new Intl.DateTimeFormat(tag(locale), { month: 'short', year: style === 'long' ? 'numeric' : '2-digit', timeZone: 'UTC' }).format(d);
}

export function dateTimeLabel(d: Date, locale: Locale): string {
  return new Intl.DateTimeFormat(tag(locale), {
    day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/Chicago', timeZoneName: 'short',
  }).format(d);
}

/** A breakdown-table cell: whole dollars rather than the shortened headline form, so columns can be added up by eye. */
export function fmtCell(v: Num | string | undefined, unit: Unit | 'int' | 'text', locale: Locale): string {
  if (typeof v === 'string') return v || '–';
  if (unit === 'text') return v === null || v === undefined ? '–' : v.toString();
  if (unit === 'usd') {
    if (v === null || v === undefined || !v.isFinite()) return '—';
    const body = group(v.abs().toFixed(0), locale);
    return v.isNegative() && !v.isZero() && body !== '0' ? `($${body})` : `$${body}`;
  }
  if (unit === 'num') return fmt(v, 'int', locale);
  return fmt(v, unit, locale);
}
