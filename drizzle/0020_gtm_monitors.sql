CREATE TABLE "gtm_monitor_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"monitor_id" uuid NOT NULL,
	"status" varchar(20) DEFAULT 'running' NOT NULL,
	"members_checked" integer DEFAULT 0 NOT NULL,
	"signals" integer DEFAULT 0 NOT NULL,
	"credits" numeric(20, 4) DEFAULT '0' NOT NULL,
	"baseline" boolean DEFAULT false NOT NULL,
	"error" text,
	"started_at" timestamp DEFAULT now() NOT NULL,
	"finished_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "gtm_monitor_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"monitor_id" uuid NOT NULL,
	"member_key" varchar(500) NOT NULL,
	"state" jsonb NOT NULL,
	"observed_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gtm_monitors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"list_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"kind" varchar(30) NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"cadence" varchar(20) NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"status" varchar(30) DEFAULT 'idle' NOT NULL,
	"status_reason" text,
	"cursor" varchar(500),
	"current_check_id" uuid,
	"last_check_at" timestamp,
	"next_check_at" timestamp,
	"created_by" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gtm_signals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"monitor_id" uuid,
	"list_id" uuid,
	"check_id" uuid,
	"type" varchar(40) NOT NULL,
	"member_key" varchar(500),
	"hubspot_contact_id" varchar(50),
	"hubspot_company_id" varchar(50),
	"subject" jsonb NOT NULL,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"credits" numeric(20, 4) DEFAULT '0' NOT NULL,
	"status" varchar(20) DEFAULT 'new' NOT NULL,
	"dismiss_reason" text,
	"acted_by" uuid,
	"acted_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "gtm_monitor_checks" ADD CONSTRAINT "gtm_monitor_checks_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_monitor_checks" ADD CONSTRAINT "gtm_monitor_checks_monitor_id_gtm_monitors_id_fk" FOREIGN KEY ("monitor_id") REFERENCES "public"."gtm_monitors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_monitor_snapshots" ADD CONSTRAINT "gtm_monitor_snapshots_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_monitor_snapshots" ADD CONSTRAINT "gtm_monitor_snapshots_monitor_id_gtm_monitors_id_fk" FOREIGN KEY ("monitor_id") REFERENCES "public"."gtm_monitors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_monitors" ADD CONSTRAINT "gtm_monitors_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_monitors" ADD CONSTRAINT "gtm_monitors_list_id_gtm_lists_id_fk" FOREIGN KEY ("list_id") REFERENCES "public"."gtm_lists"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_monitors" ADD CONSTRAINT "gtm_monitors_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_signals" ADD CONSTRAINT "gtm_signals_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_signals" ADD CONSTRAINT "gtm_signals_monitor_id_gtm_monitors_id_fk" FOREIGN KEY ("monitor_id") REFERENCES "public"."gtm_monitors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_signals" ADD CONSTRAINT "gtm_signals_list_id_gtm_lists_id_fk" FOREIGN KEY ("list_id") REFERENCES "public"."gtm_lists"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_signals" ADD CONSTRAINT "gtm_signals_acted_by_users_id_fk" FOREIGN KEY ("acted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_gtm_monitor_checks_monitor" ON "gtm_monitor_checks" USING btree ("monitor_id","started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_gtm_monitor_snapshots_member" ON "gtm_monitor_snapshots" USING btree ("monitor_id","member_key");--> statement-breakpoint
CREATE INDEX "idx_gtm_monitors_org" ON "gtm_monitors" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "idx_gtm_monitors_due" ON "gtm_monitors" USING btree ("enabled","next_check_at");--> statement-breakpoint
CREATE INDEX "idx_gtm_signals_org_created" ON "gtm_signals" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_gtm_signals_monitor" ON "gtm_signals" USING btree ("monitor_id");