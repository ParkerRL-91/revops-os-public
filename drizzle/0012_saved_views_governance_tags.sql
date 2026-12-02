CREATE TABLE "saved_views" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"created_by" uuid NOT NULL,
	"module" varchar(100) NOT NULL,
	"name" varchar(255) NOT NULL,
	"filters" jsonb DEFAULT '{"match":"all","rules":[]}'::jsonb NOT NULL,
	"columns" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"sort" jsonb,
	"visibility" varchar(20) DEFAULT 'private' NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "metric_definitions" ADD COLUMN "verified" boolean;--> statement-breakpoint
ALTER TABLE "metric_definitions" ADD COLUMN "deprecated" boolean;--> statement-breakpoint
ALTER TABLE "metric_definitions" ADD COLUMN "tags" jsonb;--> statement-breakpoint
ALTER TABLE "recipes" ADD COLUMN "verified" boolean;--> statement-breakpoint
ALTER TABLE "recipes" ADD COLUMN "deprecated" boolean;--> statement-breakpoint
ALTER TABLE "recipes" ADD COLUMN "tags" jsonb;--> statement-breakpoint
ALTER TABLE "segment_definitions" ADD COLUMN "verified" boolean;--> statement-breakpoint
ALTER TABLE "segment_definitions" ADD COLUMN "deprecated" boolean;--> statement-breakpoint
ALTER TABLE "segment_definitions" ADD COLUMN "tags" jsonb;--> statement-breakpoint
ALTER TABLE "saved_views" ADD CONSTRAINT "saved_views_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_views" ADD CONSTRAINT "saved_views_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_saved_views_org_module" ON "saved_views" USING btree ("org_id","module");--> statement-breakpoint
CREATE INDEX "idx_saved_views_org_creator" ON "saved_views" USING btree ("org_id","created_by");