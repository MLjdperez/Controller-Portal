// Read-only Snowflake access for the KPI snapshots. Key-pair (JWT) authentication with a service user;
// no passwords. Used by the app ("Refresh now") and by scripts/kpi-refresh.ts (scheduled), so no 'server-only'.
import * as snowflake from 'snowflake-sdk';

export type Row = Record<string, string | null>;

export type SnowflakeEnv = {
  account: string;
  username: string;
  privateKey: string;
  privateKeyPass?: string;
  warehouse: string;
  role: string;
  database: string;
};

/** Reads SNOWFLAKE_* variables. Returns the names of the missing ones instead of throwing. */
export function snowflakeEnv(env: NodeJS.ProcessEnv = process.env): { ok: true; config: SnowflakeEnv } | { ok: false; missing: string[] } {
  const need = ['SNOWFLAKE_ACCOUNT', 'SNOWFLAKE_USER', 'SNOWFLAKE_PRIVATE_KEY', 'SNOWFLAKE_WAREHOUSE', 'SNOWFLAKE_ROLE'] as const;
  const missing = need.filter(k => !env[k]?.trim());
  if (missing.length) return { ok: false, missing };
  return {
    ok: true,
    config: {
      account: env.SNOWFLAKE_ACCOUNT!.trim(),
      username: env.SNOWFLAKE_USER!.trim(),
      // Railway and .env files often store a PEM on one line with literal "\n".
      privateKey: env.SNOWFLAKE_PRIVATE_KEY!.replace(/\\n/g, '\n').trim(),
      privateKeyPass: env.SNOWFLAKE_PRIVATE_KEY_PASSPHRASE?.trim() || undefined,
      warehouse: env.SNOWFLAKE_WAREHOUSE!.trim(),
      role: env.SNOWFLAKE_ROLE!.trim(),
      database: env.SNOWFLAKE_DATABASE?.trim() || 'ANALYTICS',
    },
  };
}

/** Snowflake returns upper-case column names; the KPI engine uses lower-case. */
export function lowerKeys(raw: Record<string, unknown>): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(raw)) out[k.toLowerCase()] = v === null || v === undefined ? null : String(v);
  return out;
}

export type Runner = (sql: string) => Promise<Row[]>;

/**
 * Open one connection, hand `fn` a query runner, always close. Numbers and dates come back as strings,
 * exactly as Snowflake holds them, so nothing passes through a float before decimal.js reads it.
 */
export async function withSnowflake<T>(config: SnowflakeEnv, fn: (run: Runner) => Promise<T>): Promise<T> {
  snowflake.configure({ logLevel: 'ERROR' });
  const conn = snowflake.createConnection({
    account: config.account,
    username: config.username,
    authenticator: 'SNOWFLAKE_JWT',
    privateKey: config.privateKey,
    privateKeyPass: config.privateKeyPass,
    warehouse: config.warehouse,
    role: config.role,
    database: config.database,
    application: 'ML_Controller_Portal',
    fetchAsString: ['Number', 'Date'],
  });
  await conn.connectAsync();
  const run: Runner = sql =>
    new Promise((resolve, reject) => {
      conn.execute({
        sqlText: sql,
        complete: (err, _stmt, rows) => (err ? reject(err) : resolve((rows ?? []).map(r => lowerKeys(r as Record<string, unknown>)))),
      });
    });
  try {
    return await fn(run);
  } finally {
    await new Promise<void>(res => conn.destroy(() => res()));
  }
}
