// ADP people data for the KPIs: month-end headcount, hires and terminations from the Employee Census, and hours
// by pay policy from the Timecard reports, per home department and location.
//
// Privacy: the census holds names, tax IDs, salaries and addresses. Only the aggregate below is kept. Position IDs
// are used in memory to count distinct people and are never stored. Unlike TB and Databook uploads, the original
// ADP files are deliberately NOT kept in STORAGE_DIR; the audit log records their names and SHA-256.
import { createHash } from 'node:crypto';
import ExcelJS from 'exceljs';
import type { Prisma, PrismaClient } from '@prisma/client';
import { audit } from '../audit-core';
import type { Row } from './snowflake';

export const ADP_DATASET = 'adp_people';
export const ADP_COLUMNS = [
  'month', 'department', 'location', 'headcount', 'hires', 'terms', 'hourly_employees',
  'regular_hours', 'overtime_hours', 'pto_hours', 'holiday_hours', 'unpaid_hours', 'leave_hours', 'hours_covered',
] as const;

type Cell = string | number | Date | null;
export type Grid = Cell[][];

const POLICY: Record<string, 'regular_hours' | 'overtime_hours' | 'pto_hours' | 'holiday_hours' | 'unpaid_hours' | 'leave_hours'> = {
  'Regular Pay': 'regular_hours', 'Overtime': 'overtime_hours',
  'PTO': 'pto_hours', 'Confidential PTO': 'pto_hours', 'PTO Confidential': 'pto_hours',
  'Holiday Pay': 'holiday_hours', 'Holiday': 'holiday_hours', 'Holidays': 'holiday_hours', 'Floating Holiday': 'holiday_hours',
  'Unpaid Personal Time': 'unpaid_hours',
  'Bereavement': 'leave_hours', 'Paternity Leave': 'leave_hours', 'Maternity Leave': 'leave_hours',
};
const LOCATIONS: Record<string, string> = { HOU: 'Houston', DAL: 'Dallas', CALI: 'California' };

const text = (v: Cell | undefined): string => (v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : String(v)).replace(/ /g, ' ').trim();
const code = (v: string) => (v.split('-')[0] ?? '').trim() || 'UNK';
const afterCode = (v: string) => (v.includes('-') ? v.slice(v.indexOf('-') + 1).trim() : v);
const monthKey = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-01`;

/** Census dates arrive as text (MM/DD/YYYY), ISO text, or Excel dates. Birth dates are masked and never read. */
export function parseDate(v: Cell | undefined): Date | null {
  if (v instanceof Date) return new Date(Date.UTC(v.getUTCFullYear(), v.getUTCMonth(), v.getUTCDate()));
  const s = text(v);
  let m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return new Date(Date.UTC(+m[3]!, +m[1]! - 1, +m[2]!));
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!));
  return null;
}

/** Timecard hours: "8:00" text, an Excel time (fraction of a day), or a time-of-day Date from Excel's 1899 epoch. */
export function parseHours(v: Cell | undefined): number | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return v * 24;
  if (v instanceof Date) return (v.getTime() - Date.UTC(1899, 11, 30)) / 3_600_000;
  const m = text(v).match(/^(-?)(\d+):(\d{2})$/);
  return m ? (m[1] ? -1 : 1) * (+m[2]! + +m[3]! / 60) : null;
}

export type CensusPerson = { pid: string; dept: string; deptName: string; location: string; start: Date; term: Date | null };

export function readCensus(grid: Grid): CensusPerson[] {
  const head = (grid[0] ?? []).map(h => text(h).toUpperCase());
  const col = (name: string) => {
    const i = head.indexOf(name);
    if (i < 0) throw new Error(`Employee Census is missing the column "${name}"`);
    return i;
  };
  const c = { pid: col('POSITION ID'), dept: col('HOME DEPARTMENT'), loc: col('LOCATION'), hire: col('HIRE DATE'),
    rehire: head.indexOf('REHIRE DATE'), term: col('TERMINATION DATE') };
  const out: CensusPerson[] = [];
  for (const r of grid.slice(1)) {
    const pid = text(r[c.pid]);
    const hire = parseDate(r[c.hire]);
    if (!pid || !hire) continue;
    const rehire = c.rehire >= 0 ? parseDate(r[c.rehire]) : null;
    const dept = text(r[c.dept]);
    out.push({
      pid, dept: code(dept), deptName: afterCode(dept),
      location: LOCATIONS[code(text(r[c.loc]))] ?? code(text(r[c.loc])),
      start: rehire && rehire > hire ? rehire : hire,
      term: parseDate(r[c.term]),
    });
  }
  return out;
}

export type TimeEntry = { pid: string; date: Date; bucket: (typeof POLICY)[string]; hours: number; workedDept: string };

/**
 * The Timecard report is a printed layout: a "Pay Group:" line, a "Name - Position ID: … - 100123" line per person,
 * then one line per punch. A day with several punches shows its date only on the first line, so the date carries
 * down. "Workweek" and "Totals" lines are skipped. Columns (1-based): A pay group, B person, C week/totals,
 * D date ("Mon 07/14/2025"), I policy, J total hours, K worked department.
 */
export function readTimecards(grid: Grid): TimeEntry[] {
  const out: TimeEntry[] = [];
  let pid: string | null = null;
  let date: Date | null = null;
  let dept = '';
  for (const r of grid) {
    const b = text(r[1]), c = text(r[2]), d = text(r[3]), pol = text(r[8]), wd = text(r[10]);
    if (b.startsWith('Name - Position ID')) { pid = b.match(/(\d{6})\s*$/)?.[1] ?? null; date = null; dept = ''; continue; }
    if (c.startsWith('Workweek') || c.startsWith('Totals')) continue;
    const dm = d.match(/^\w{3} (\d{2})\/(\d{2})\/(\d{4})/);
    if (dm) date = new Date(Date.UTC(+dm[3]!, +dm[1]! - 1, +dm[2]!));
    if (wd) dept = wd;
    const bucket = POLICY[pol];
    const hours = parseHours(r[9] ?? null);
    if (pid && date && bucket && hours !== null) out.push({ pid, date, bucket, hours, workedDept: code(dept) });
  }
  return out;
}

/** Month × department × location. Hours are only "covered" in months the timecards reach. */
export function aggregate(people: CensusPerson[], entries: TimeEntry[], asOf: Date, monthsBack = 36): Row[] {
  const byPid = new Map(people.map(p => [p.pid, p]));
  const deptName = new Map(people.map(p => [p.dept, p.deptName]));
  const covered = new Set(entries.map(e => monthKey(e.date)));
  type Acc = Record<(typeof ADP_COLUMNS)[number], number> & { emps: Set<string> };
  const acc = new Map<string, Acc>();
  const get = (month: string, dept: string, loc: string) => {
    const k = `${month}|${dept}|${loc}`;
    let a = acc.get(k);
    if (!a) {
      a = { emps: new Set() } as Acc;
      for (const col of ADP_COLUMNS.slice(3)) a[col] = 0;
      acc.set(k, a);
    }
    return a;
  };

  const last = new Date(Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth(), 1));
  for (let i = monthsBack; i >= 0; i--) {
    const som = new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth() - i, 1));
    const monthEnd = new Date(Date.UTC(som.getUTCFullYear(), som.getUTCMonth() + 1, 0));
    const eom = monthEnd < asOf ? monthEnd : asOf;
    const m = monthKey(som);
    for (const p of people) {
      const active = p.start <= eom && (!p.term || p.term > eom);
      const hired = p.start >= som && p.start <= eom;
      const left = !!p.term && p.term >= som && p.term <= eom;
      if (!active && !hired && !left) continue;
      const a = get(m, p.dept, p.location);
      if (active) a.headcount++;
      if (hired) a.hires++;
      if (left) a.terms++;
    }
  }
  for (const e of entries) {
    const p = byPid.get(e.pid);
    const a = get(monthKey(e.date), p?.dept ?? e.workedDept, p?.location ?? 'Houston');
    a[e.bucket] += e.hours;
    if (e.bucket === 'regular_hours' || e.bucket === 'overtime_hours') a.emps.add(e.pid);
  }

  const first = monthKey(new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth() - monthsBack, 1)));
  const rows: Row[] = [];
  for (const [k, a] of [...acc].sort(([x], [y]) => x.localeCompare(y))) {
    const [month, dept, location] = k.split('|') as [string, string, string];
    if (month < first || month > monthKey(last)) continue;
    rows.push({
      month, department: `${dept} ${deptName.get(dept) ?? ''}`.trim(), location,
      headcount: String(a.headcount), hires: String(a.hires), terms: String(a.terms), hourly_employees: String(a.emps.size),
      regular_hours: a.regular_hours.toFixed(2), overtime_hours: a.overtime_hours.toFixed(2), pto_hours: a.pto_hours.toFixed(2),
      holiday_hours: a.holiday_hours.toFixed(2), unpaid_hours: a.unpaid_hours.toFixed(2), leave_hours: a.leave_hours.toFixed(2),
      hours_covered: covered.has(month) ? '1' : '0',
    });
  }
  return rows;
}

export function worksheetGrid(ws: ExcelJS.Worksheet): Grid {
  const grid: Grid = [];
  ws.eachRow({ includeEmpty: true }, (row, n) => {
    const cells: Cell[] = [];
    row.eachCell({ includeEmpty: true }, (cell, c) => {
      const v = cell.value as unknown;
      cells[c - 1] = v === null || v === undefined ? null
        : v instanceof Date || typeof v === 'number' || typeof v === 'string' ? v
        : typeof v === 'object' && v && 'richText' in v ? (v as { richText: { text: string }[] }).richText.map(t => t.text).join('')
        : typeof v === 'object' && v && 'result' in v ? ((v as { result: Cell }).result ?? null)
        : String(v);
    });
    grid[n - 1] = cells;
  });
  return grid;
}

export type AdpFile = { name: string; bytes: Uint8Array };
export type AdpResult =
  | { ok: true; rows: Row[]; employees: number; entries: number; hoursFrom: string | null; hoursTo: string | null }
  | { ok: false; error: 'NO_CENSUS' | 'NO_TIMECARDS' | 'UNREADABLE'; message?: string };

/** Sort the uploaded workbooks into census and timecards by their sheet names, then aggregate. */
export async function buildAdpPeople(files: AdpFile[], asOf = new Date()): Promise<AdpResult> {
  let people: CensusPerson[] = [];
  const perFile: TimeEntry[][] = [];
  try {
    for (const f of files) {
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(Buffer.from(f.bytes) as unknown as ArrayBuffer);
      const census = wb.getWorksheet('Employee Census Report');
      const tc = wb.getWorksheet('Timecard Report');
      if (census) people = people.concat(readCensus(worksheetGrid(census)));
      if (tc) perFile.push(readTimecards(worksheetGrid(tc)));
    }
  } catch (e) {
    return { ok: false, error: 'UNREADABLE', message: e instanceof Error ? e.message : String(e) };
  }
  if (!people.length) return { ok: false, error: 'NO_CENSUS' };
  if (!perFile.some(f => f.length)) return { ok: false, error: 'NO_TIMECARDS' };
  // A person in two census files (re-run exports) counts once: keep the latest start.
  const uniq = new Map<string, CensusPerson>();
  for (const p of people) { const q = uniq.get(p.pid); if (!q || p.start > q.start) uniq.set(p.pid, p); }
  const dedup = mergeTimecards(perFile);
  const dates = dedup.map(e => e.date.getTime()).sort((a, b) => a - b);
  return {
    ok: true,
    rows: aggregate([...uniq.values()], dedup, asOf),
    employees: uniq.size,
    entries: dedup.length,
    hoursFrom: dates.length ? new Date(dates[0]!).toISOString().slice(0, 10) : null,
    hoursTo: dates.length ? new Date(dates.at(-1)!).toISOString().slice(0, 10) : null,
  };
}

/**
 * Two identical punches on one day can both be real (two 4:00 shifts), so a punch is never dropped within a file.
 * Exports whose date ranges overlap would count the same punch twice, so across files each distinct punch counts
 * as many times as the file that shows it most.
 */
export function mergeTimecards(perFile: TimeEntry[][]): TimeEntry[] {
  const key = (e: TimeEntry) => `${e.pid}|${e.date.toISOString()}|${e.bucket}|${e.hours.toFixed(4)}|${e.workedDept}`;
  const best = new Map<string, { n: number; e: TimeEntry }>();
  for (const entries of perFile) {
    const counts = new Map<string, { n: number; e: TimeEntry }>();
    for (const e of entries) { const k = key(e); const c = counts.get(k); counts.set(k, { n: (c?.n ?? 0) + 1, e }); }
    for (const [k, c] of counts) if ((best.get(k)?.n ?? 0) < c.n) best.set(k, c);
  }
  return [...best.values()].flatMap(({ n, e }) => Array.from({ length: n }, () => e));
}

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

export async function importAdp(
  db: PrismaClient,
  files: AdpFile[],
  opts: { userId?: string | null; asOf?: Date } = {},
): Promise<AdpResult> {
  const t0 = Date.now();
  const r = await buildAdpPeople(files, opts.asOf);
  const hashes = files.map(f => ({ name: f.name, sha256: sha(f.bytes), bytes: f.bytes.length }));
  if (!r.ok) {
    await audit(db, { userId: opts.userId ?? null, action: 'IMPORT', objectType: 'KpiSnapshot',
      summary: `ADP people import rejected: ${r.error}`, after: { files: hashes } });
    return r;
  }
  const snap = await db.kpiSnapshot.create({
    data: {
      dataset: ADP_DATASET, source: 'ADP', status: 'OK', rowCount: r.rows.length,
      rows: r.rows as unknown as Prisma.InputJsonValue,
      sourceHash: createHash('sha256').update(hashes.map(h => h.sha256).sort().join('')).digest('hex'),
      durationMs: Date.now() - t0, takenById: opts.userId ?? null,
    },
  });
  await audit(db, {
    userId: opts.userId ?? null, action: 'IMPORT', objectType: 'KpiSnapshot', objectId: snap.id,
    summary: `ADP people import: ${r.employees} employees, ${r.entries} timecard entries (${r.hoursFrom} to ${r.hoursTo}), ${r.rows.length} rows`,
    after: { files: hashes },
  });
  return r;
}
