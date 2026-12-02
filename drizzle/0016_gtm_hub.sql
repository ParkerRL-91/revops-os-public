CREATE TABLE "gtm_account_matches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"match_status" varchar(20) NOT NULL,
	"hubspot_company_id" varchar(50),
	"match_method" varchar(40),
	"confidence" varchar(10),
	"candidate_ids" jsonb,
	"matcher_version" varchar(20) NOT NULL,
	"is_customer" boolean DEFAULT false NOT NULL,
	"has_open_deal" boolean DEFAULT false NOT NULL,
	"open_deal_ids" jsonb,
	"lifecycle_stage" varchar(50),
	"last_closed_lost_at" timestamp with time zone,
	"owner_hubspot_id" varchar(50),
	"matched_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gtm_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"entity_key" varchar(500) NOT NULL,
	"name" varchar(500),
	"domain" varchar(255),
	"website" text,
	"country" varchar(100),
	"country_code" varchar(10),
	"region" varchar(100),
	"city" varchar(100),
	"industry" varchar(255),
	"employee_count" integer,
	"employee_range" varchar(50),
	"annual_revenue" numeric(20, 4),
	"founded_year" integer,
	"linkedin_url" text,
	"provider_ids" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"first_seen_at" timestamp DEFAULT now() NOT NULL,
	"last_seen_at" timestamp DEFAULT now() NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gtm_credit_ledger" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"provider" varchar(50) NOT NULL,
	"period_id" uuid,
	"run_id" uuid,
	"entry_type" varchar(20) NOT NULL,
	"operation" varchar(50),
	"estimated" numeric(20, 4),
	"actual" numeric(20, 4),
	"estimate_verified" boolean,
	"balance_reported" numeric(20, 4),
	"provider_request_id" varchar(100),
	"maybe_charged" boolean DEFAULT false NOT NULL,
	"note" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gtm_credit_periods" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"provider" varchar(50) NOT NULL,
	"unit" varchar(20) DEFAULT 'credit' NOT NULL,
	"period_start" timestamp with time zone NOT NULL,
	"period_end" timestamp with time zone,
	"cap" numeric(20, 4),
	"used" numeric(20, 4) DEFAULT '0' NOT NULL,
	"balance_reported" numeric(20, 4),
	"balance_reported_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gtm_people" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"person_key" varchar(500) NOT NULL,
	"first_name" varchar(150),
	"last_name" varchar(150),
	"full_name" varchar(300),
	"title" varchar(300),
	"seniority" varchar(50),
	"department" varchar(100),
	"email" varchar(320),
	"email_status" varchar(20),
	"linkedin_url" text,
	"country_code" varchar(10),
	"storage_allowed" boolean DEFAULT true NOT NULL,
	"residency_basis" varchar(50),
	"provider_ids" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"expires_at" timestamp with time zone,
	"first_seen_at" timestamp DEFAULT now() NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gtm_play_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"play_id" uuid NOT NULL,
	"run_number" integer NOT NULL,
	"status" varchar(30) DEFAULT 'discovering' NOT NULL,
	"config_snapshot" jsonb NOT NULL,
	"matcher_version" varchar(20),
	"data_synced_at" timestamp,
	"estimated_credits" numeric(20, 4),
	"estimate_verified" boolean,
	"confirmed_credits" numeric(20, 4),
	"confirmed_by" uuid,
	"confirmed_at" timestamp,
	"actual_credits" numeric(20, 4),
	"counts" jsonb,
	"cursor" jsonb,
	"error_message" text,
	"started_at" timestamp DEFAULT now() NOT NULL,
	"completed_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "gtm_plays" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"description" text,
	"provider" varchar(50) DEFAULT 'apollo' NOT NULL,
	"config" jsonb NOT NULL,
	"config_hash" varchar(64),
	"seed_recipe_id" uuid,
	"lawful_basis_note" text,
	"schedule_enabled" boolean DEFAULT false NOT NULL,
	"schedule_cron" varchar(100),
	"schedule_timezone" varchar(64),
	"last_run_at" timestamp,
	"last_run_status" varchar(30),
	"next_run_at" timestamp,
	"created_by" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gtm_run_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"decision" varchar(20) NOT NULL,
	"suppression_reason" varchar(40),
	"suppression_evidence" jsonb NOT NULL,
	"human_decision" varchar(20),
	"decided_by" uuid,
	"decided_at" timestamp,
	"fit_score" numeric(9, 4),
	"fit_terms" jsonb,
	"is_new_since_last_run" boolean DEFAULT false NOT NULL,
	"enriched_at" timestamp,
	"credits_spent" numeric(20, 4),
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gtm_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"provider" varchar(50) NOT NULL,
	"display_name" varchar(100),
	"credentials_encrypted" text,
	"capabilities_snapshot" jsonb,
	"adapter_version" varchar(20),
	"status" varchar(30) DEFAULT 'unverified' NOT NULL,
	"status_reason" text,
	"last_verified_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gtm_suppression_list" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"scope" varchar(20) NOT NULL,
	"value_hash" varchar(64) NOT NULL,
	"hint" varchar(100),
	"reason" varchar(100),
	"added_by" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "gtm_account_matches" ADD CONSTRAINT "gtm_account_matches_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_account_matches" ADD CONSTRAINT "gtm_account_matches_account_id_gtm_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."gtm_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_accounts" ADD CONSTRAINT "gtm_accounts_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_credit_ledger" ADD CONSTRAINT "gtm_credit_ledger_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_credit_ledger" ADD CONSTRAINT "gtm_credit_ledger_period_id_gtm_credit_periods_id_fk" FOREIGN KEY ("period_id") REFERENCES "public"."gtm_credit_periods"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_credit_periods" ADD CONSTRAINT "gtm_credit_periods_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_people" ADD CONSTRAINT "gtm_people_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_people" ADD CONSTRAINT "gtm_people_account_id_gtm_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."gtm_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_play_runs" ADD CONSTRAINT "gtm_play_runs_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_play_runs" ADD CONSTRAINT "gtm_play_runs_play_id_gtm_plays_id_fk" FOREIGN KEY ("play_id") REFERENCES "public"."gtm_plays"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_play_runs" ADD CONSTRAINT "gtm_play_runs_confirmed_by_users_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_plays" ADD CONSTRAINT "gtm_plays_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_plays" ADD CONSTRAINT "gtm_plays_seed_recipe_id_recipes_id_fk" FOREIGN KEY ("seed_recipe_id") REFERENCES "public"."recipes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_plays" ADD CONSTRAINT "gtm_plays_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_run_accounts" ADD CONSTRAINT "gtm_run_accounts_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_run_accounts" ADD CONSTRAINT "gtm_run_accounts_run_id_gtm_play_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."gtm_play_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_run_accounts" ADD CONSTRAINT "gtm_run_accounts_account_id_gtm_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."gtm_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_run_accounts" ADD CONSTRAINT "gtm_run_accounts_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_sources" ADD CONSTRAINT "gtm_sources_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_suppression_list" ADD CONSTRAINT "gtm_suppression_list_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_suppression_list" ADD CONSTRAINT "gtm_suppression_list_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "idx_gtm_account_matches_account" ON "gtm_account_matches" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "idx_gtm_account_matches_org_company" ON "gtm_account_matches" USING btree ("org_id","hubspot_company_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_gtm_accounts_org_entity" ON "gtm_accounts" USING btree ("org_id","entity_key");--> statement-breakpoint
CREATE INDEX "idx_gtm_accounts_org_domain" ON "gtm_accounts" USING btree ("org_id","domain");--> statement-breakpoint
CREATE INDEX "idx_gtm_credit_ledger_org_created" ON "gtm_credit_ledger" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_gtm_credit_ledger_run" ON "gtm_credit_ledger" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "idx_gtm_credit_ledger_period" ON "gtm_credit_ledger" USING btree ("period_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_gtm_credit_periods_unique" ON "gtm_credit_periods" USING btree ("org_id","provider","unit","period_start");--> statement-breakpoint
CREATE INDEX "idx_gtm_credit_periods_org" ON "gtm_credit_periods" USING btree ("org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_gtm_people_org_key" ON "gtm_people" USING btree ("org_id","person_key");--> statement-breakpoint
CREATE INDEX "idx_gtm_people_account" ON "gtm_people" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "idx_gtm_people_expires" ON "gtm_people" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_gtm_play_runs_play_number" ON "gtm_play_runs" USING btree ("play_id","run_number");--> statement-breakpoint
CREATE INDEX "idx_gtm_play_runs_org_status" ON "gtm_play_runs" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "idx_gtm_play_runs_play" ON "gtm_play_runs" USING btree ("play_id");--> statement-breakpoint
CREATE INDEX "idx_gtm_plays_org" ON "gtm_plays" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "idx_gtm_plays_scheduled" ON "gtm_plays" USING btree ("next_run_at") WHERE "gtm_plays"."schedule_enabled";--> statement-breakpoint
CREATE UNIQUE INDEX "idx_gtm_run_accounts_run_account" ON "gtm_run_accounts" USING btree ("run_id","account_id");--> statement-breakpoint
CREATE INDEX "idx_gtm_run_accounts_run_decision" ON "gtm_run_accounts" USING btree ("run_id","decision");--> statement-breakpoint
CREATE INDEX "idx_gtm_run_accounts_org" ON "gtm_run_accounts" USING btree ("org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_gtm_sources_org_provider" ON "gtm_sources" USING btree ("org_id","provider");--> statement-breakpoint
CREATE INDEX "idx_gtm_sources_org" ON "gtm_sources" USING btree ("org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_gtm_suppression_org_scope_hash" ON "gtm_suppression_list" USING btree ("org_id","scope","value_hash");--> statement-breakpoint
CREATE INDEX "idx_gtm_suppression_org" ON "gtm_suppression_list" USING btree ("org_id");