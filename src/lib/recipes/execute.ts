import type { BuildResult } from "./engine";

/**
 * Runs a built recipe query inside a transaction with a statement timeout
 * (`SET LOCAL` only binds inside a transaction). Every route that
 * executes recipe SQL goes through here, so raw SQL can never run without the
 * restricted role.
 *
 * A restricted (raw SQL) query additionally runs:
 *  - READ ONLY, so no statement in it can write;
 *  - with the caller's org in the transaction-local setting app.recipe_org_id,
 *    which the recipe_scoped_objects view filters on;
 *  - as recipe_sql_reader, which can SELECT only that view.
 * `SET LOCAL` and `set_config(..., true)` both end with the transaction, so a
 * pooled connection never keeps the role or the org.
 */

export const RECIPE_RUN_TIMEOUT_MS = 30000;
export const RAW_SQL_ROLE = "recipe_sql_reader";

type Row = Record<string, unknown>;
type SqlParam = string | number | boolean | null;

interface RecipeTx {
  unsafe: (query: string, params?: SqlParam[]) => Promise<ArrayLike<Row> & Iterable<Row>>;
}

export interface RecipeSqlClient {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  begin: <T>(cb: (tx: any) => Promise<T>) => Promise<T>;
}

export const RAW_SQL_DISABLED_MESSAGE =
  "Raw SQL is disabled on this database: the recipe_sql_reader protections from migration 0017 are missing or incomplete. Run the database migrations, then try again.";

/**
 * Fail closed: raw SQL runs only when the role and view exist and the role
 * cannot call set_config(), which would let a query switch back to the
 * session user or to another org (see drizzle/0017_recipe_sql_reader.sql).
 */
async function assertRawSqlHardened(tx: RecipeTx): Promise<void> {
  const [row] = [
    ...(await tx.unsafe(
      `SELECT r.oid IS NOT NULL AS has_role,
              to_regclass('public.recipe_scoped_objects') IS NOT NULL AS has_view,
              CASE WHEN r.oid IS NULL THEN true
                   ELSE has_function_privilege(r.oid, 'pg_catalog.set_config(text, text, boolean)', 'EXECUTE')
              END AS can_set_config
         FROM (SELECT 1) AS one
         LEFT JOIN pg_roles r ON r.rolname = $1`,
      [RAW_SQL_ROLE]
    )),
  ];
  if (!row || row.has_role !== true || row.has_view !== true || row.can_set_config !== false) {
    throw new Error(RAW_SQL_DISABLED_MESSAGE);
  }
}

export async function executeRecipeQuery(
  dbClient: RecipeSqlClient,
  built: BuildResult,
  orgId: string,
  opts: { timeoutMs?: number } = {}
): Promise<Row[]> {
  const timeoutMs = Math.trunc(opts.timeoutMs ?? RECIPE_RUN_TIMEOUT_MS);
  return dbClient.begin(async (tx: RecipeTx) => {
    if (built.restricted) {
      await tx.unsafe("SET TRANSACTION READ ONLY");
    }
    await tx.unsafe(`SET LOCAL statement_timeout = ${timeoutMs}`);
    if (built.restricted) {
      await assertRawSqlHardened(tx);
      await tx.unsafe("SELECT set_config('app.recipe_org_id', $1, true)", [orgId]);
      await tx.unsafe(`SET LOCAL ROLE ${RAW_SQL_ROLE}`);
    }
    return [...(await tx.unsafe(built.sql, built.params as SqlParam[]))];
  });
}
