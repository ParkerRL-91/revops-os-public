-- portability guard: environments that accumulated duplicate
-- (recipe_id, org_id) rows before this constraint keep only the newest.
DELETE FROM "recipe_results" a
USING "recipe_results" b
WHERE a."recipe_id" = b."recipe_id"
  AND a."org_id" = b."org_id"
  AND (a."executed_at", a."id") < (b."executed_at", b."id");--> statement-breakpoint
ALTER TABLE "recipe_results" ADD COLUMN "truncated" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "idx_recipe_results_recipe_org" ON "recipe_results" USING btree ("recipe_id","org_id");