// The KPI page's filters live in the URL (GET forms, shareable links). Anything not recognised falls back to a default.
import type { Area } from './defs';
import { AREAS } from './defs';
import type { Data, Params, Win } from './engine';
import { defaultMonth, glMonths, segments } from './load';
import { currentMonth } from './num';

export const REGIONS = ['All', 'Houston', 'Dallas', 'Austin/San Antonio'] as const;
export const WINS: readonly Win[] = ['1', '3', 'ytd', '12'];

export type Search = { month?: string; region?: string; segment?: string; win?: string; tab?: string; view?: string; period?: string };
export type PageParams = Params & { tab: Area; months: string[]; segments: string[] };

export function readParams(q: Search, data: Data, now = new Date()): PageParams {
  const months = glMonths(data);
  const segs = segments(data);
  return {
    month: q.month && months.includes(q.month) ? q.month : defaultMonth(data, now) ?? currentMonth(now),
    region: (REGIONS as readonly string[]).includes(q.region ?? '') ? q.region! : 'All',
    segment: q.segment && segs.includes(q.segment) ? q.segment : 'All',
    win: (WINS as readonly string[]).includes(q.win ?? '') ? (q.win as Win) : '3',
    tab: (AREAS as readonly string[]).includes(q.tab ?? '') ? (q.tab as Area) : 'fin',
    months, segments: segs,
  };
}

/** Query string carrying the filters (and any extra keys), for links between the page and the drill-downs. */
export function qs(p: Params & { tab?: Area }, extra: Record<string, string | undefined> = {}): string {
  const u = new URLSearchParams({ month: p.month, region: p.region, segment: p.segment, win: p.win });
  if (p.tab) u.set('tab', p.tab);
  for (const [k, v] of Object.entries(extra)) if (v) u.set(k, v);
  return `?${u.toString()}`;
}
