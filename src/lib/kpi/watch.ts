// "Moved the wrong way": KPIs whose month-over-month change went against their good direction by more than a
// threshold. There are no targets in the portal yet, so this is the only exception list.
import type { Area, KpiDef } from './defs';
import { KPIS } from './defs';
import type { Computed } from './engine';
import { Decimal, type Num } from './num';

/** 5% relative change, or 1 percentage point for % KPIs. */
export const WATCH_REL = new Decimal('0.05');
export const WATCH_PP = new Decimal('0.01');

export type WatchItem = { def: KpiDef; value: Num; mom: Decimal; severity: Decimal };

export function watchList(c: Computed, opts: { areas?: readonly Area[]; limit?: number } = {}): WatchItem[] {
  const out: WatchItem[] = [];
  for (const def of KPIS) {
    if (!def.better || (opts.areas && !opts.areas.includes(def.area))) continue;
    const v = c.get(def);
    if (v.status !== 'ok' || v.mom === null) continue;
    const adverse = def.better === 'up' ? v.mom.neg() : v.mom;
    const limit = def.unit === 'pct' ? WATCH_PP : WATCH_REL;
    if (adverse.lte(limit)) continue;
    // Rank % KPIs alongside the others: 1 pp counts like 5%.
    out.push({ def, value: v.value, mom: v.mom, severity: def.unit === 'pct' ? adverse.times(5) : adverse });
  }
  return out.sort((a, b) => b.severity.cmp(a.severity)).slice(0, opts.limit ?? 8);
}
