CREATE TABLE "quota_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"metric_type" varchar(30) DEFAULT 'revenue' NOT NULL,
	"metric_unit" varchar(30),
	"attainment_basis" varchar(30),
	"cadence" varchar(20) DEFAULT 'quarterly' NOT NULL,
	"fiscal_year_start_month" integer,
	"ramp_schedule" jsonb,
	"proration_enabled" boolean DEFAULT false NOT NULL,
	"roll_up_mode" varchar(20) DEFAULT 'rep_to_team' NOT NULL,
	"status" varchar(20) DEFAULT 'active' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
DROP INDEX "idx_quotas_org_period_owner";--> statement-breakpoint
ALTER TABLE "quotas" ADD COLUMN "metric_type" varchar(30);--> statement-breakpoint
ALTER TABLE "quotas" ADD COLUMN "metric_unit" varchar(30);--> statement-breakpoint
ALTER TABLE "quotas" ADD COLUMN "currency_code" varchar(3);--> statement-breakpoint
ALTER TABLE "quotas" ADD COLUMN "plan_id" uuid;--> statement-breakpoint
ALTER TABLE "quotas" ADD COLUMN "dimension_type" varchar(30);--> statement-breakpoint
ALTER TABLE "quotas" ADD COLUMN "dimension_key" varchar(100);--> statement-breakpoint
ALTER TABLE "quotas" ADD COLUMN "effective_from" varchar(10);--> statement-breakpoint
ALTER TABLE "quotas" ADD COLUMN "effective_to" varchar(10);--> statement-breakpoint
ALTER TABLE "quota_plans" ADD CONSTRAINT "quota_plans_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_quota_plans_org" ON "quota_plans" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "idx_quota_plans_org_status" ON "quota_plans" USING btree ("org_id","status");--> statement-breakpoint
ALTER TABLE "quotas" ADD CONSTRAINT "quotas_plan_id_quota_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."quota_plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_quotas_plan" ON "quotas" USING btree ("plan_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_quotas_plan_period_owner_dimension" ON "quotas" USING btree ("plan_id","period","owner_id",COALESCE("dimension_type", ''),COALESCE("dimension_key", '')) WHERE "quotas"."plan_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "idx_quotas_org_period_owner" ON "quotas" USING btree ("org_id","period","owner_id") WHERE "quotas"."plan_id" IS NULL;