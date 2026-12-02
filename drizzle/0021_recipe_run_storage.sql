ALTER TABLE "organizations" ADD COLUMN "recipes_seeded_at" timestamp;--> statement-breakpoint
UPDATE "organizations" SET "recipes_seeded_at" = (now() AT TIME ZONE 'UTC') WHERE "recipes_seeded_at" IS NULL AND EXISTS (SELECT 1 FROM "recipes" WHERE "recipes"."org_id" = "organizations"."id");--> statement-breakpoint
CREATE INDEX "idx_recipe_runs_recipe_started" ON "recipe_runs" USING btree ("recipe_id","started_at");--> statement-breakpoint
CREATE INDEX "idx_recipe_runs_status_started" ON "recipe_runs" USING btree ("status","started_at");--> statement-breakpoint
UPDATE "recipe_runs" SET "status" = 'error', "error" = 'run abandoned — process died or timed out', "completed_at" = (now() AT TIME ZONE 'UTC') WHERE "status" = 'running' AND "started_at" < (now() AT TIME ZONE 'UTC') - interval '35 minutes';--> statement-breakpoint
UPDATE "recipe_runs" SET "status" = 'error', "error" = 'run superseded by a newer running run', "completed_at" = (now() AT TIME ZONE 'UTC') WHERE "status" = 'running' AND "id" NOT IN (SELECT DISTINCT ON ("recipe_id") "id" FROM "recipe_runs" WHERE "status" = 'running' ORDER BY "recipe_id", "started_at" DESC);--> statement-breakpoint
UPDATE "recipes" "r" SET "last_run_status" = 'error', "last_run_error" = 'run abandoned — process died or timed out' WHERE "r"."last_run_status" = 'running' AND NOT EXISTS (SELECT 1 FROM "recipe_runs" "ru" WHERE "ru"."recipe_id" = "r"."id" AND "ru"."status" = 'running');--> statement-breakpoint
CREATE UNIQUE INDEX "idx_recipe_runs_one_running" ON "recipe_runs" USING btree ("recipe_id") WHERE "recipe_runs"."status" = 'running';--> statement-breakpoint
ALTER TABLE "recipe_runs" DROP COLUMN "data";
