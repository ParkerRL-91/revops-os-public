-- Raw SQL recipes run as a restricted role that can read
-- only the caller's own CRM rows, enforced by Postgres rather than by a regex.
--
-- recipe_sql_reader has SELECT on recipe_scoped_objects and nothing else. The
-- view filters crm_objects by the transaction-local setting app.recipe_org_id,
-- which the executor sets before SET LOCAL ROLE. security_barrier stops the
-- planner from evaluating a caller's predicate (for example a failing cast that
-- echoes a value in its error) on other orgs' rows before the org filter runs.
--
-- set_config() is revoked from PUBLIC because, inside SET ROLE, a query could
-- otherwise call set_config('role', 'none') to switch back to the session user,
-- or set_config('app.recipe_org_id', ...) to read another org. The executor
-- refuses raw SQL unless this revoke is in place (fail closed).
--
-- The view lists its columns explicitly. Dropping or retyping one of these
-- crm_objects columns in a later migration must drop and recreate this view.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'recipe_sql_reader') THEN
    CREATE ROLE recipe_sql_reader NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
END
$$;
--> statement-breakpoint
GRANT recipe_sql_reader TO CURRENT_USER;
--> statement-breakpoint
CREATE OR REPLACE VIEW "recipe_scoped_objects" WITH (security_barrier = true) AS
  SELECT "id", "org_id", "object_type", "hubspot_id", "properties", "associations", "first_synced_at", "last_modified_at"
  FROM "crm_objects"
  WHERE "org_id" = NULLIF(current_setting('app.recipe_org_id', true), '')::uuid;
--> statement-breakpoint
REVOKE ALL ON "recipe_scoped_objects" FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT ON "recipe_scoped_objects" TO recipe_sql_reader;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION pg_catalog.set_config(text, text, boolean) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION pg_catalog.set_config(text, text, boolean) TO CURRENT_USER;
