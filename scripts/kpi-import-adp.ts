// Load ADP People data (headcount, hires, terminations, hours) into the KPI snapshots.
//   npm run kpi:import:adp -- <census.xlsx> <timecard.xlsx> [more timecards…] --as controller@example.com
// Pass the Employee Census report and every Timecard report export; overlapping date ranges are fine.
// Payroll Summary / Payroll History files are ignored. Only monthly totals by department are stored, never
// the files or any per-person line.

import { PrismaClient } from '@prisma/client';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { importAdp } from '../src/lib/kpi/adp';

function arg(name: string, fallback?: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
}

async function main() {
  const args = process.argv.slice(2);
  const paths = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--as');
  if (!paths.length) throw new Error('Usage: kpi-import-adp <census.xlsx> <timecard.xlsx>… --as <email>');
  const email = arg('as', process.env.SEED_ADMIN_EMAIL)?.toLowerCase();

  const db = new PrismaClient();
  try {
    const user = email ? await db.user.findUnique({ where: { email } }) : null;
    if (!user) throw new Error(`No portal user ${email ?? '(none given)'}; pass --as <email> of a seeded user`);
    const files = await Promise.all(paths.map(async p => ({ name: basename(p), bytes: new Uint8Array(await readFile(p)) })));
    const r = await importAdp(db, files, { userId: user.id });
    if (!r.ok) { console.error(`Rejected: ${r.error}${r.message ? ` (${r.message})` : ''}`); process.exitCode = 1; return; }
    console.log(`Loaded ${r.employees} employees, ${r.entries} timecard entries (${r.hoursFrom} to ${r.hoursTo}) into ${r.rows.length} rows`);
  } finally {
    await db.$disconnect();
  }
}

main().catch(e => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
