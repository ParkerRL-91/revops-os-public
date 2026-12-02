CREATE TABLE "metric_definitions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"key" varchar(100) NOT NULL,
	"name" varchar(255) NOT NULL,
	"description" text,
	"format" varchar(20) DEFAULT 'number' NOT NULL,
	"object_type" varchar(50) DEFAULT 'deals' NOT NULL,
	"definition" jsonb NOT NULL,
	"status" varchar(20) DEFAULT 'active' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "segment_definitions" ADD COLUMN "object_type" varchar(50);--> statement-breakpoint
ALTER TABLE "segment_definitions" ADD COLUMN "rules" jsonb;--> statement-breakpoint
ALTER TABLE "segment_definitions" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "segment_definitions" ADD COLUMN "status" varchar(20);--> statement-breakpoint
ALTER TABLE "metric_definitions" ADD CONSTRAINT "metric_definitions_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "metric_definitions" ADD CONSTRAINT "metric_definitions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_metric_defs_org" ON "metric_definitions" USING btree ("org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_metric_defs_org_key" ON "metric_definitions" USING btree ("org_id","key");