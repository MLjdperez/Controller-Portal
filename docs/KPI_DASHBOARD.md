# Controller KPIs (Executive Dashboard)

The home page shows the Controller KPIs above trial balance status. It is a port of the Claude
"Mama Lycha Controller KPIs" dashboard: the same Snowflake queries, the same definitions, sums in decimal.js.

| Who | Sees |
|---|---|
| `VIEW_KPIS` (Controller, CFO) | KPIs, drill-downs, Excel downloads of breakdowns |
| `REFRESH_KPIS` (Controller) | Administration → KPI data: refresh now, upload ADP files |
| `VIEW_TB` | Trial balance status (unchanged, now below the KPIs) |

The grants are added by migration `20261202000100_kpi_role_grants` and by `prisma/seed.ts` for new databases.

## How the data flows

```
Snowflake (ANALYTICS) ──daily job / "Refresh now"──► KpiSnapshot rows (Postgres) ──► / and /kpis/[id]
ADP exports (.xlsx)    ──upload on admin page────────►        〃
```

- The page **never queries Snowflake**. It reads the latest good snapshot of each dataset (`src/lib/kpi/load.ts`).
- Each refresh stores one snapshot per dataset with row count, SHA-256 of the SQL, duration, and the error if it failed.
  The last 7 good snapshots per dataset are kept; failures for 30 days. Every refresh and upload is in the audit log.
- A dataset that has never loaded makes its KPIs read **Missing**, never 0. If the latest refresh failed, the page says
  so and shows the older figures.

Code: `src/lib/kpi/` — `queries.ts` (SQL), `snowflake.ts` (driver), `refresh.ts`, `adp.ts`, `engine.ts` (calculations),
`defs.ts` (KPI catalog, EN/ES definitions), `views.ts` (breakdowns), `watch.ts`, `format.ts`.

## 1. Snowflake service user (one time, as ACCOUNTADMIN or SECURITYADMIN)

Generate a key pair on your machine (keep the private key out of the repo):

```bash
openssl genrsa 2048 | openssl pkcs8 -topk8 -inform PEM -out portal_rsa_key.p8 -nocrypt
openssl rsa -in portal_rsa_key.p8 -pubout -out portal_rsa_key.pub
```

Then in Snowflake (paste the public key body without the BEGIN/END lines):

```sql
create role if not exists PORTAL_READER;
create warehouse if not exists PORTAL_WH warehouse_size = XSMALL auto_suspend = 60 auto_resume = true initially_suspended = true;
grant usage on warehouse PORTAL_WH to role PORTAL_READER;
grant usage on database ANALYTICS to role PORTAL_READER;
grant usage on schema ANALYTICS.ANALYTICS_CORE to role PORTAL_READER;
grant usage on schema ANALYTICS.ANALYTICS_STAGING to role PORTAL_READER;
grant select on all tables in schema ANALYTICS.ANALYTICS_CORE to role PORTAL_READER;
grant select on all views  in schema ANALYTICS.ANALYTICS_CORE to role PORTAL_READER;
grant select on all tables in schema ANALYTICS.ANALYTICS_STAGING to role PORTAL_READER;
grant select on all views  in schema ANALYTICS.ANALYTICS_STAGING to role PORTAL_READER;
grant select on future tables in schema ANALYTICS.ANALYTICS_CORE to role PORTAL_READER;
grant select on future views  in schema ANALYTICS.ANALYTICS_CORE to role PORTAL_READER;
grant select on future tables in schema ANALYTICS.ANALYTICS_STAGING to role PORTAL_READER;
grant select on future views  in schema ANALYTICS.ANALYTICS_STAGING to role PORTAL_READER;

create user if not exists SVC_CONTROLLER_PORTAL
  type = SERVICE default_role = PORTAL_READER default_warehouse = PORTAL_WH
  rsa_public_key = 'MIIBIjANBgkq...';
grant role PORTAL_READER to user SVC_CONTROLLER_PORTAL;
```

If dbt rebuilds these schemas with `copy grants` off, re-run the `grant select on all …` lines after a full refresh,
or grant at the database level with `grant select on future … in database ANALYTICS`.

The role is read-only: it can't write to Snowflake, and the portal never sends anything but the fixed SELECTs in `queries.ts`.

## 2. Railway variables (web service)

Set these on the portal service (Variables tab), then redeploy:

| Variable | Value |
|---|---|
| `SNOWFLAKE_ACCOUNT` | the account identifier (`<org>-<account>`, or `KU59879.south-central-us.azure`) |
| `SNOWFLAKE_USER` | `SVC_CONTROLLER_PORTAL` |
| `SNOWFLAKE_PRIVATE_KEY` | contents of `portal_rsa_key.p8` (multi-line is fine in Railway; `\n` also works) |
| `SNOWFLAKE_WAREHOUSE` | `PORTAL_WH` |
| `SNOWFLAKE_ROLE` | `PORTAL_READER` |
| `SNOWFLAKE_DATABASE` | `ANALYTICS` |

The deploy runs `prisma migrate deploy`, which adds the `KpiSnapshot` table and the new permissions.
Then sign in as the Controller → Administration → **KPI data** → **Refresh from Snowflake now** (about a minute).

## 3. Daily refresh (Railway cron service)

In the same Railway project: **New → GitHub repo** (this repo) to make a second service, then on it:

- Settings → **Config-as-code file path**: `railway.kpi-refresh.json`. That file sets the start command
  (`npm run kpi:refresh`), the cron schedule `30 11 * * *` (05:30 Central in winter, 06:30 in summer; Railway cron is
  UTC), no healthcheck and no restarts. Without it the service would read `railway.json` and start a second web server.
- Variables: reference the web service's `DATABASE_URL` and the `SNOWFLAKE_*` variables.

The job exits 1 when any dataset fails, so the run shows red in Railway. You can run it by hand anywhere with the same
variables: `npm run kpi:refresh` (or `npm run kpi:refresh -- gl_pl gl_bs` for some datasets).

## 4. ADP People data

ADP has no Snowflake feed, so People KPIs come from report exports:

1. In ADP, export the **Employee Census** report and the **Timecard** report for the months you want (several exports
   with overlapping dates are fine; each punch is counted once).
2. Administration → KPI data → **ADP People data** → choose all the files → **Load ADP data**.
   Or from a terminal: `npm run kpi:import:adp -- census.xlsx timecard1.xlsx timecard2.xlsx --as <controller email>`.

Only monthly totals by department and location are stored (headcount, hires, terminations, hours by type). The files
and any per-person line are **not kept**; the audit log records file names and SHA-256 hashes.
Payroll Summary / Payroll History files are ignored today: the exports provided had no pay amounts, so overtime cost and
labor cost per hour are not on the page. Payroll cost comes from the GL instead.

Some departments have one or two people; the department breakdown can reveal an individual's hours. It is visible only
to `VIEW_KPIS` holders.

## Reading the figures

- **Region**: the GL splits Houston (segments 001/005) and Dallas (002). Austin/San Antonio posts inside Houston, so GL
  figures show company totals when Austin/San Antonio is picked. Corporate/Other holds unsegmented accounts, including
  COGS adjustments, so a single region's GL margin reads high.
- **Drill window** (1, 3, YTD or 12 months) applies to account and item breakdowns. Store counts don't add across
  months: accounts use the largest monthly count of ship-tos buying, items the monthly average.
- **Moved the wrong way**: worse than the prior month by more than 5% (1 percentage point for % KPIs). There are no
  targets in the portal yet.

## Not ported yet

Targets and target status, the custom-KPI builder, capacity utilization (no capacity data), and ADP pay-based KPIs.
