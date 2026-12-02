import { describe, expect, it } from 'vitest';
import { aggregate, mergeTimecards, parseDate, parseHours, readCensus, readTimecards, type Grid } from '@/lib/kpi/adp';

// Synthetic exports shaped like ADP's Employee Census and Timecard reports. No real people.
const census: Grid = [
  ['POSITION ID', 'HOME DEPARTMENT', 'LOCATION', 'HIRE DATE', 'REHIRE DATE', 'TERMINATION DATE'],
  ['XYZ100001', '200-Warehouse', 'HOU-Houston', '01/15/2024', '', ''],
  ['XYZ100002', '200-Warehouse', 'HOU-Houston', '03/01/2020', '10/06/2026', ''],
  ['XYZ100003', '300-Drivers', 'DAL-Dallas', '2025-02-01', '', '10/20/2026'],
];
const row = (b: string, c: string, d: string, pol: string, hrs: string, dept = ''): Grid[number] =>
  ['', b, c, d, '', '', '', '', pol, hrs, dept];
const timecards: Grid = [
  row('Name - Position ID: Doe, A - XYZ100001', '', '', '', ''),
  row('', '', 'Mon 10/05/2026', 'Regular Pay', '8:00', '200-Warehouse'),
  row('', '', '', 'Overtime', '2:30'),
  row('', 'Workweek 10/04/2026', '', 'Regular Pay', '40:00'),
  row('', '', 'Tue 10/06/2026', 'Regular Pay', '4:00'),
  row('', '', '', 'Regular Pay', '4:00'),
  row('', 'Totals', '', '', '58:30'),
];

describe('ADP parsing', () => {
  it('reads dates and hours in the forms ADP exports', () => {
    expect(parseDate('10/06/2026')!.toISOString().slice(0, 10)).toBe('2026-10-06');
    expect(parseDate('2026-10-06')!.toISOString().slice(0, 10)).toBe('2026-10-06');
    expect(parseHours('2:30')).toBe(2.5);
    expect(parseHours(0.25)).toBe(6);
    expect(parseHours('')).toBeNull();
  });

  it('takes the later of hire and rehire as the start, and maps locations', () => {
    const p = readCensus(census);
    expect(p[1]!.start.toISOString().slice(0, 10)).toBe('2026-10-06');
    expect(p[2]!.location).toBe('Dallas');
    expect(p[0]!.dept).toBe('200');
  });

  it('carries the date down, skips workweek and total lines, keeps identical punches', () => {
    const e = readTimecards(timecards);
    expect(e.map(x => [x.date.toISOString().slice(5, 10), x.bucket, x.hours])).toEqual([
      ['10-05', 'regular_hours', 8], ['10-05', 'overtime_hours', 2.5], ['10-06', 'regular_hours', 4], ['10-06', 'regular_hours', 4],
    ]);
  });

  it('counts a punch once when two exports overlap, but keeps real repeats', () => {
    const e = readTimecards(timecards);
    expect(mergeTimecards([e, e]).length).toBe(4);
    expect(mergeTimecards([e, e.slice(0, 2)]).length).toBe(4);
  });

  it('aggregates headcount, hires, terminations and hours by month, department and location', () => {
    const rows = aggregate(readCensus(census), readTimecards(timecards), new Date(Date.UTC(2026, 10, 30)), 2);
    const oct = rows.filter(r => r.month === '2026-10-01');
    const wh = oct.find(r => r.department?.startsWith('200'))!;
    const dr = oct.find(r => r.department?.startsWith('300'))!;
    expect([wh.headcount, wh.hires, wh.regular_hours, wh.overtime_hours, wh.hours_covered]).toEqual(['2', '1', '16.00', '2.50', '1']);
    expect([dr.headcount, dr.terms, dr.location]).toEqual(['0', '1', 'Dallas']);
    expect(rows.find(r => r.month === '2026-11-01' && r.department?.startsWith('200'))!.hours_covered).toBe('0');
  });
});
