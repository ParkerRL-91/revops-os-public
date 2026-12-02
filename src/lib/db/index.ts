import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "./schema";
import { env } from "@/lib/env";

export * from "./pipeline-snapshots-schema";

// next dev re-evaluates this module on every hot reload; without a cached client each reload opens
// a fresh pool and the old one is never closed, until Postgres refuses connections.
const globalForDb = globalThis as unknown as { __revopsPgClient?: postgres.Sql };

const client = globalForDb.__revopsPgClient ?? postgres(env.DATABASE_URL);
if (env.NODE_ENV !== "production") globalForDb.__revopsPgClient = client;

export const db = drizzle(client, { schema });

export { client };
export { schema };
