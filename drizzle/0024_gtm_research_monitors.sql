CREATE TABLE "gtm_monitor_candidates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"monitor_id" uuid NOT NULL,
	"member_key" varchar(500) NOT NULL,
	"item_key" varchar(200) NOT NULL,
	"matched_text" text NOT NULL,
	"matched_normalized" text NOT NULL,
	"confidence" numeric(4, 2) NOT NULL,
	"signal_draft" jsonb,
	"status" varchar(20) DEFAULT 'open' NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "gtm_list_members" ADD COLUMN "aliases" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "gtm_monitor_candidates" ADD CONSTRAINT "gtm_monitor_candidates_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_monitor_candidates" ADD CONSTRAINT "gtm_monitor_candidates_monitor_id_gtm_monitors_id_fk" FOREIGN KEY ("monitor_id") REFERENCES "public"."gtm_monitors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_monitor_candidates" ADD CONSTRAINT "gtm_monitor_candidates_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "idx_gtm_monitor_candidates_item" ON "gtm_monitor_candidates" USING btree ("monitor_id","member_key","item_key");--> statement-breakpoint
CREATE INDEX "idx_gtm_monitor_candidates_open" ON "gtm_monitor_candidates" USING btree ("org_id","monitor_id","status");