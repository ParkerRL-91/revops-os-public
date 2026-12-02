CREATE TABLE "gtm_routing_settings" (
	"org_id" uuid PRIMARY KEY NOT NULL,
	"timezone" varchar(64) DEFAULT 'UTC' NOT NULL,
	"deadline_days" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"pool_owner_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"email_off_owner_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"rotation_cursor" integer DEFAULT 0 NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "gtm_signals" ADD COLUMN "assigned_owner_id" varchar(50);--> statement-breakpoint
ALTER TABLE "gtm_signals" ADD COLUMN "assignment_reason" varchar(20);--> statement-breakpoint
ALTER TABLE "gtm_signals" ADD COLUMN "assignment_note" text;--> statement-breakpoint
ALTER TABLE "gtm_signals" ADD COLUMN "due_at" timestamp;--> statement-breakpoint
ALTER TABLE "gtm_signals" ADD COLUMN "assignment_notified_at" timestamp;--> statement-breakpoint
ALTER TABLE "gtm_signals" ADD COLUMN "overdue_notified_at" timestamp;--> statement-breakpoint
ALTER TABLE "gtm_routing_settings" ADD CONSTRAINT "gtm_routing_settings_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_routing_settings" ADD CONSTRAINT "gtm_routing_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_gtm_signals_org_owner" ON "gtm_signals" USING btree ("org_id","assigned_owner_id","status");--> statement-breakpoint
CREATE INDEX "idx_gtm_signals_due" ON "gtm_signals" USING btree ("status","due_at");--> statement-breakpoint
-- Signals raised before routing existed are routed by the next sweep but never emailed.
UPDATE "gtm_signals" SET "assignment_notified_at" = now(), "overdue_notified_at" = now() WHERE "assignment_reason" IS NULL;
