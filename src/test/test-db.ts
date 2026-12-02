import postgres from "postgres";
import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import path from "node:path";

/**
 * Opt-in Postgres for integration tests (`*.db.test.ts`). TEST_DATABASE_URL is
 * a maintenance connection (e.g. postgres://postgres@localhost:5433/postgres)
 * whose user can CREATE DATABASE. Each createTestDatabase() call creates a
 * fresh database, applies every migration in ./drizzle through drizzle's migrator (the same
 * path CI uses via `drizzle-kit migrate`) and returns a plain postgres.js client plus drop().
 *
 * Locally: TEST_DATABASE_URL=postgresql://revops:<pw>@localhost:5433/postgres (the dev
 * container's maintenance database; the revops role can CREATE DATABASE).
 *
 * Usage: `// @vitest-environment node` and describe.skipIf(!hasTestDb)(...).
 * Suites exercising modules that import @/lib/db call `await bindAppDb(t.url)`
 * BEFORE dynamically importing them (never import them statically). In
 * afterAll: closeRecipeClient(), end `client`, then t.drop().
 */
export const TEST_DATABASE_URL: string | undefined = process.env.TEST_DATABASE_URL || undefined;
export const hasTestDb = !!TEST_DATABASE_URL;

/** Applies every migration in ./drizzle to the database at `url`. */
export async function applyMigrations(url: string): Promise<void> {
  const conn = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await migrate(drizzle(conn), { migrationsFolder: path.resolve(process.cwd(), "drizzle") });
  } finally {
    await conn.end({ timeout: 5 });
  }
}

export interface TestDatabase {
  /** Plain postgres.js client (not drizzle-wrapped): for seeding and reading back raw state. */
  sql: postgres.Sql;
  /** Connection URL of the fresh database. */
  url: string;
  /** Ends `sql` and drops the database WITH (FORCE), closing any other connection to it. Idempotent. */
  drop(): Promise<void>;
}

const NAME_RE = /^[a-z_][a-z0-9_]*$/;

function databaseUrl(name: string): string {
  const url = new URL(TEST_DATABASE_URL!);
  url.pathname = `/${name}`;
  return url.toString();
}

export async function createTestDatabase(
  prefix = "revops_test",
  opts: { migrate?: boolean } = {}
): Promise<TestDatabase> {
  if (!TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL is not set");
  const name = `${prefix}_${process.pid}_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  if (!NAME_RE.test(name) || name.length > 63) {
    throw new Error(`Invalid test database prefix "${prefix}" (lowercase identifier, at most 34 characters)`);
  }
  const url = databaseUrl(name);
  const admin = postgres(TEST_DATABASE_URL, { max: 1, onnotice: () => {} });
  let sql: postgres.Sql | undefined;
  let dropping: Promise<void> | null = null;
  const drop = () =>
    (dropping ??= (async () => {
      try {
        await sql?.end({ timeout: 5 });
        await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      } finally {
        await admin.end();
      }
    })());

  try {
    await admin.unsafe(`CREATE DATABASE "${name}"`);
    // Every connection (harness, @/lib/db, recipe pools, migrator) runs in UTC like the
    // production containers: `timestamp` columns and now() defaults are UTC wall-clock time,
    // which is how drizzle reads and writes them, whatever the server's default TimeZone.
    await admin.unsafe(`ALTER DATABASE "${name}" SET timezone TO 'UTC'`);
    if (opts.migrate !== false) await applyMigrations(url);
    sql = postgres(url, { max: 4, onnotice: () => {} });
  } catch (error) {
    await drop().catch(() => {});
    throw error;
  }
  return { sql, url, drop };
}

/**
 * Points the app's @/lib/db at `url` (sets DATABASE_URL, then dynamic-imports
 * it). Throws if @/lib/db was already loaded in this test file against
 * another database.
 */
export async function bindAppDb(url: string): Promise<typeof import("@/lib/db")> {
  process.env.DATABASE_URL = url;
  const appDb = await import("@/lib/db");
  const expected = decodeURIComponent(new URL(url).pathname.slice(1));
  const bound = appDb.client.options.database;
  if (bound !== expected) {
    throw new Error(
      `@/lib/db is bound to database "${bound}", not "${expected}": call bindAppDb() before anything imports @/lib/db`
    );
  }
  return appDb;
}

export const SEED_ACCESS_TOKEN = "test-access-token";
export const SEED_REFRESH_TOKEN = "test-refresh-token";

/**
 * Inserts an organization and returns its id. Its tokens are SEED_ACCESS_TOKEN and
 * SEED_REFRESH_TOKEN encrypted with @/lib/crypto (so getOrgAccessToken decrypts them),
 * expiring in one hour; the hub id is random.
 */
export async function seedOrg(
  sql: postgres.Sql,
  opts: { name?: string; hubId?: string; schemaSnapshot?: unknown } = {}
): Promise<string> {
  // Imported lazily: @/lib/crypto loads @/lib/env, which captures DATABASE_URL once. A static
  // import would freeze it before bindAppDb() can point it at the test database.
  const { encrypt } = await import("@/lib/crypto");
  const suffix = randomUUID().slice(0, 8);
  const snapshot = opts.schemaSnapshot === undefined ? null : sql.json(opts.schemaSnapshot as postgres.JSONValue);
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO organizations (name, hub_id, access_token_encrypted, refresh_token_encrypted, token_expires_at, schema_snapshot)
    VALUES (${opts.name ?? `Test Org ${suffix}`}, ${opts.hubId ?? `hub-${suffix}`},
            ${encrypt(SEED_ACCESS_TOKEN)}, ${encrypt(SEED_REFRESH_TOKEN)},
            (now() AT TIME ZONE 'UTC') + interval '1 hour', ${snapshot})
    RETURNING id`;
  return row.id;
}

/** Inserts a user of `orgId` (default role "admin", random email); returns its id. */
export async function seedUser(
  sql: postgres.Sql,
  orgId: string,
  opts: { role?: "admin" | "manager" | "viewer"; email?: string } = {}
): Promise<string> {
  const email = opts.email ?? `user-${randomUUID().slice(0, 8)}@example.com`;
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO users (org_id, email, name, role)
    VALUES (${orgId}, ${email}, ${email.split("@")[0]}, ${opts.role ?? "admin"})
    RETURNING id`;
  return row.id;
}

/**
 * Inserts sync-shaped crm_objects rows in one statement. `associations`
 * undefined stores `{}` (the column default), null stores SQL NULL;
 * `lastModifiedAt` (default now()) is stored as UTC wall-clock time, like the
 * app's drizzle writes.
 */
export async function seedCrmObjects(
  sql: postgres.Sql,
  orgId: string,
  objectType: string,
  rows: {
    hubspotId: string;
    properties: Record<string, string | null>;
    associations?: Record<string, string[]> | null;
    lastModifiedAt?: Date;
  }[]
): Promise<void> {
  if (rows.length === 0) return;
  const payload = rows.map((r) => ({
    hubspot_id: r.hubspotId,
    properties: r.properties,
    associations: r.associations === undefined ? {} : r.associations,
    last_modified_at: r.lastModifiedAt ? r.lastModifiedAt.toISOString() : null,
  }));
  await sql`
    INSERT INTO crm_objects (org_id, object_type, hubspot_id, properties, associations, last_modified_at)
    SELECT ${orgId}::uuid, ${objectType}, r.hubspot_id, r.properties, r.associations,
           coalesce(r.last_modified_at::timestamptz, now()) AT TIME ZONE 'UTC'
    FROM jsonb_to_recordset(${sql.json(payload)}) AS r(hubspot_id text, properties jsonb, associations jsonb, last_modified_at text)`;
}
