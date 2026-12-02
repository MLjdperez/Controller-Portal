import { describe, expect, it } from 'vitest';
import { fmt, fmtCell, fmtChange, tone } from '@/lib/kpi/format';
import { Decimal } from '@/lib/kpi/num';

const D = (v: string) => new Decimal(v);

describe('KPI formatting', () => {
  it('shortens headline money and puts negatives in parentheses', () => {
    expect(fmt(D('7724913.12'), 'usd', 'en')).toBe('$7.72M');
    expect(fmt(D('-688655'), 'usd', 'en')).toBe('($689K)');
    expect(fmt(D('0.231'), 'pct', 'en')).toBe('23.1%');
    expect(fmt(null, 'usd', 'en')).toBe('—');
  });

  it('shows whole dollars in breakdown tables', () => {
    expect(fmtCell(D('1234567.6'), 'usd', 'en')).toBe('$1,234,568');
    expect(fmtCell(D('-0.4'), 'usd', 'en')).toBe('$0');
    expect(fmtCell('Houston', 'text', 'en')).toBe('Houston');
  });

  it('shows change in points for % KPIs and colors it by the good direction', () => {
    expect(fmtChange(D('-0.039'), 'pct')).toBe('▼ 3.9 pp');
    expect(fmtChange(D('0.1'), 'usd')).toBe('▲ 10.0%');
    expect(tone(D('0.1'), 'down')).toBe('bad');
    expect(tone(D('0.1'), 'up')).toBe('good');
    expect(tone(D('0.1'), null)).toBe('flat');
  });
});
