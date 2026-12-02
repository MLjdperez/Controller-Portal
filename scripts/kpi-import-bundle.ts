// Load the data file the Claude dashboard downloads ("Download data for portal") into the KPI snapshots.
//   npm run kpi:import:bundle -- "<MLF KPI data for portal YYYY-MM-DD.json>" --as controller@example.com

import { PrismaClient } from '@prisma/client';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { importBundle } from '../src/lib/kpi/bundle';

function arg(name: string, fallback?: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
}

async function main() {
  const path = process.argv[2];
  if (!path || path.startsWith('--')) throw new Error('Usage: kpi-import-bundle <file.json> --as <email>');
  const email = arg('as', process.env.SEED_ADMIN_EMAIL)?.toLowerCase();
  const db = new PrismaClient();
  try {
    const user = email ? await db.user.findUnique({ where: { email } }) : null;
    if (!user) throw new Error(`No portal user ${email ?? '(none given)'}; pass --as <email> of a seeded user`);
    const r = await importBundle(db, { name: basename(path), bytes: new Uint8Array(await readFile(path)) }, { userId: user.id });
    if (!r.ok) { console.error(`Rejected: ${r.error}${r.detail ? ` (${r.detail})` : ''}`); process.exitCode = 1; return; }
    for (const d of r.loaded) console.log(`${d.dataset.padEnd(22)} ${String(d.rows).padStart(7)} rows`);
    console.log(`Exported ${r.exportedAt.toISOString()}${r.missing.length ? `; not in the file: ${r.missing.join(', ')}` : ''}`);
  } finally {
    await db.$disconnect();
  }
}

main().catch(e => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
