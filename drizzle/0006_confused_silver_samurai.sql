CREATE TABLE "bookings_period_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"period" varchar(7) NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"totals" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"deal_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"frozen_by" uuid,
	"frozen_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "bookings_period_snapshots" ADD CONSTRAINT "bookings_period_snapshots_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookings_period_snapshots" ADD CONSTRAINT "bookings_period_snapshots_frozen_by_users_id_fk" FOREIGN KEY ("frozen_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_bookings_period_snapshots_org_period" ON "bookings_period_snapshots" USING btree ("org_id","period");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_bookings_period_snapshots_org_period_version" ON "bookings_period_snapshots" USING btree ("org_id","period","version");