-- shorten 3 forecast FK constraint names that exceeded Postgres's
-- 63-char identifier limit. Postgres silently truncated the drizzle
-- auto-generated names when they were created (migration 0000), so the FULL
-- name drizzle expects never actually existed in any database — only the
-- 63-char truncated form does. `drizzle-kit push` therefore saw perpetual
-- non-clean drift (expected `..._fk`, found the truncated `..._`). Drop by the
-- ACTUAL truncated name (with IF EXISTS, and also IF EXISTS on the full name in
-- case any environment somehow retained it), then re-add with a short name so
-- drizzle's expected name matches what Postgres stores.
ALTER TABLE "forecast_driver_values" DROP CONSTRAINT IF EXISTS "forecast_driver_values_driver_id_forecast_driver_definitions_id";--> statement-breakpoint
ALTER TABLE "forecast_driver_values" DROP CONSTRAINT IF EXISTS "forecast_driver_values_driver_id_forecast_driver_definitions_id_fk";--> statement-breakpoint
ALTER TABLE "forecast_performance_targets" DROP CONSTRAINT IF EXISTS "forecast_performance_targets_scenario_id_forecast_scenarios_id_";--> statement-breakpoint
ALTER TABLE "forecast_performance_targets" DROP CONSTRAINT IF EXISTS "forecast_performance_targets_scenario_id_forecast_scenarios_id_fk";--> statement-breakpoint
ALTER TABLE "forecast_scenario_snapshots" DROP CONSTRAINT IF EXISTS "forecast_scenario_snapshots_scenario_id_forecast_scenarios_id_f";--> statement-breakpoint
ALTER TABLE "forecast_scenario_snapshots" DROP CONSTRAINT IF EXISTS "forecast_scenario_snapshots_scenario_id_forecast_scenarios_id_fk";--> statement-breakpoint
ALTER TABLE "forecast_driver_values" ADD CONSTRAINT "fdv_driver_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."forecast_driver_definitions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_performance_targets" ADD CONSTRAINT "fpt_scenario_id_fk" FOREIGN KEY ("scenario_id") REFERENCES "public"."forecast_scenarios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_scenario_snapshots" ADD CONSTRAINT "fss_scenario_id_fk" FOREIGN KEY ("scenario_id") REFERENCES "public"."forecast_scenarios"("id") ON DELETE cascade ON UPDATE no action;
