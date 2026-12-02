// Take today's KPI snapshot from Snowflake into the portal database.
//   npm run kpi:refresh                     every Snowflake dataset
//   npm run kpi:refresh -- gl_pl gl_bs      only these datasets
// Run daily by the Railway cron service (docs/KPI_DASHBOARD.md). Exits 1 if anything failed, so the cron shows red.

import { PrismaClient } from '@prisma/client';
import { refreshFromSnowflake } from '../src/lib/kpi/refresh';
import { SNOWFLAKE_DATASETS, type SnowflakeDataset } from '../src/lib/kpi/queries';

async function main() {
  const asked = process.argv.slice(2).filter(a => !a.startsWith('--'));
  const unknown = asked.filter(a => !(SNOWFLAKE_DATASETS as string[]).includes(a));
  if (unknown.length) throw new Error(`Unknown dataset(s): ${unknown.join(', ')}. Known: ${SNOWFLAKE_DATASETS.join(', ')}`);

  const db = new PrismaClient();
  try {
    const t0 = Date.now();
    const r = await refreshFromSnowflake(db, { userId: null, datasets: asked.length ? (asked as SnowflakeDataset[]) : undefined });
    if (!r.ok) {
      console.error(r.error === 'NOT_CONFIGURED' ? `Snowflake is not configured; missing ${r.missing.join(', ')}` : `Could not connect: ${r.message}`);
      process.exitCode = 1;
      return;
    }
    for (const x of r.results)
      console.log(`${x.status.padEnd(6)} ${x.dataset.padEnd(22)} ${String(x.rows).padStart(7)} rows ${String(x.ms).padStart(7)} ms${x.error ? `  ${x.error}` : ''}`);
    const failed = r.results.filter(x => x.status === 'FAILED').length;
    console.log(`${r.results.length - failed} ok, ${failed} failed in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    if (failed) process.exitCode = 1;
  } finally {
    await db.$disconnect();
  }
}

main().catch(e => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
