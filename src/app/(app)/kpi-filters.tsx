import type { Locale } from '@prisma/client';
import { monthLabel } from '@/lib/kpi/format';
import { REGIONS, WINS, type PageParams } from '@/lib/kpi/params';
import type { Messages } from '@/messages/en';

/** One row of filters above the figures; a GET form so every view is a shareable link. */
export function KpiFilters({ p, t, locale, action, extra = {} }: {
  p: PageParams; t: Messages; locale: Locale; action: string; extra?: Record<string, string>;
}) {
  const tk = t.kpi;
  return (
    <form className="controls" action={action}>
      {Object.entries(extra).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <input type="hidden" name="tab" value={p.tab} />
      <label>{tk.month}
        <select name="month" defaultValue={p.month}>
          {p.months.map(m => <option key={m} value={m}>{monthLabel(m, locale)}</option>)}
        </select>
      </label>
      <label>{tk.region}
        <select name="region" defaultValue={p.region}>
          {REGIONS.map(r => <option key={r} value={r}>{tk.regions[r] ?? r}</option>)}
        </select>
      </label>
      <label>{tk.segment}
        <select name="segment" defaultValue={p.segment}>
          <option value="All">{tk.allSegments}</option>
          {p.segments.map(x => <option key={x} value={x}>{x}</option>)}
        </select>
      </label>
      <label>{tk.window}
        <select name="win" defaultValue={p.win}>
          {WINS.map(w => <option key={w} value={w}>{tk.windows[w]}</option>)}
        </select>
      </label>
      <button type="submit">{tk.apply}</button>
    </form>
  );
}
