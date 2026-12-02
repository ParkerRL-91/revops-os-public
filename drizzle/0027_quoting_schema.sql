CREATE TABLE "quoting_approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"build_id" uuid NOT NULL,
	"step_order" integer NOT NULL,
	"approver_user_id" uuid,
	"approver_group" jsonb,
	"state" varchar(20) DEFAULT 'PENDING' NOT NULL,
	"reason" text,
	"section_anchor" varchar(100),
	"content_hash" varchar(64) NOT NULL,
	"self_approved" boolean DEFAULT false NOT NULL,
	"decided_by_user_id" uuid,
	"decided_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quoting_branding" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"logo_data" "bytea",
	"logo_mime_type" varchar(100),
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quoting_export_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"deal_id" varchar(50) NOT NULL,
	"quote_id" uuid,
	"lineage_key" varchar(150) NOT NULL,
	"version" integer NOT NULL,
	"build_id" uuid NOT NULL,
	"pdf_id" uuid,
	"hubspot_file_id" varchar(50),
	"hubspot_file_url" text,
	"approval_ref" varchar(100),
	"exported_at" timestamp DEFAULT now() NOT NULL,
	"exported_by_user_id" uuid,
	"superseded_by_id" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quoting_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"deal_id" varchar(50),
	"deal_name" varchar(255),
	"body" text NOT NULL,
	"color" varchar(20) DEFAULT 'neutral' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quoting_notification_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"build_id" uuid,
	"type" varchar(30) NOT NULL,
	"sent_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quoting_pdf_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"build_id" uuid,
	"quote_id" uuid,
	"version" integer NOT NULL,
	"bytes" "bytea",
	"sha256" varchar(64) NOT NULL,
	"size_bytes" integer NOT NULL,
	"mime_type" varchar(100) DEFAULT 'application/pdf' NOT NULL,
	"retain_until" timestamp,
	"purged_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quoting_price_overrides" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"deal_id" varchar(50) NOT NULL,
	"line_item_id" varchar(50) NOT NULL,
	"sku" varchar(100),
	"override_price" numeric(14, 2) NOT NULL,
	"currency" varchar(3) NOT NULL,
	"reason" text NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"status" varchar(20) DEFAULT 'PENDING' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"resolved_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "quoting_pricing_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"description" text,
	"active" boolean DEFAULT true NOT NULL,
	"priority" integer NOT NULL,
	"rule_json" jsonb NOT NULL,
	"is_builtin" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quoting_pricing_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"deal_id" varchar(50) NOT NULL,
	"trigger" varchar(20) NOT NULL,
	"input_hash" varchar(64) NOT NULL,
	"result_json" jsonb NOT NULL,
	"status" varchar(20) NOT NULL,
	"error" text,
	"written_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quoting_quote_builds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"build_key" varchar(100) NOT NULL,
	"deal_id" varchar(50) NOT NULL,
	"deal_owner_id" varchar(50),
	"hubspot_quote_id" varchar(50),
	"quote_id" uuid,
	"status" varchar(20) DEFAULT 'PENDING' NOT NULL,
	"title" text,
	"valid_until" date,
	"comments" text,
	"template_id" uuid,
	"template_version" integer,
	"approval_state" varchar(30) DEFAULT 'DRAFT' NOT NULL,
	"approved_content_hash" varchar(64),
	"approved_snapshot" jsonb,
	"exported_content_hash" varchar(64),
	"created_by_user_id" uuid,
	"hubspot_file_id" varchar(50),
	"hubspot_file_url" text,
	"attach_error" text,
	"exported_at" timestamp,
	"exported_by_user_id" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quoting_quotes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"deal_id" varchar(50) NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"deal_owner_id" varchar(50),
	"team_id" uuid,
	"name" varchar(255) NOT NULL,
	"status" varchar(30) DEFAULT 'draft' NOT NULL,
	"is_primary" boolean DEFAULT false NOT NULL,
	"content_hash" varchar(64),
	"payload" jsonb,
	"context_loaded_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quoting_sections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"section_key" varchar(100) NOT NULL,
	"name" varchar(255) NOT NULL,
	"body" text NOT NULL,
	"rule_json" jsonb,
	"sort_order" integer NOT NULL,
	"default_on" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"is_builtin" boolean DEFAULT false NOT NULL,
	"notes" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quoting_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"approval_threshold_amount" numeric(14, 2),
	"require_approval_on_override" boolean DEFAULT true NOT NULL,
	"require_approval_always" boolean DEFAULT false NOT NULL,
	"style_locked" boolean DEFAULT false NOT NULL,
	"approval_chain" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"stale_approval_hours" integer DEFAULT 48 NOT NULL,
	"auto_reprice_enabled" boolean DEFAULT false NOT NULL,
	"reprice_write_target" varchar(20) DEFAULT 'deal' NOT NULL,
	"max_discount_percent" numeric(5, 2),
	"webhook_secret_encrypted" text,
	"access_mode" varchar(30) DEFAULT 'OPEN' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quoting_team_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"team_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quoting_teams" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" varchar(200) NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quoting_template_sections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"template_id" uuid NOT NULL,
	"section_key" varchar(100) NOT NULL,
	"sort_order" integer NOT NULL,
	"mandatory" boolean DEFAULT false NOT NULL,
	"default_on" boolean,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quoting_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"description" text,
	"active" boolean DEFAULT true NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"is_builtin" boolean DEFAULT false NOT NULL,
	"column_config" jsonb NOT NULL,
	"header_config" jsonb NOT NULL,
	"style_config" jsonb,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quoting_variables" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" varchar(100) NOT NULL,
	"value" text NOT NULL,
	"description" text,
	"active" boolean DEFAULT true NOT NULL,
	"is_builtin" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "hubspot_granted_scopes" text[];--> statement-breakpoint
ALTER TABLE "quoting_approvals" ADD CONSTRAINT "quoting_approvals_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_approvals" ADD CONSTRAINT "quoting_approvals_build_id_quoting_quote_builds_id_fk" FOREIGN KEY ("build_id") REFERENCES "public"."quoting_quote_builds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_approvals" ADD CONSTRAINT "quoting_approvals_approver_user_id_users_id_fk" FOREIGN KEY ("approver_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_approvals" ADD CONSTRAINT "quoting_approvals_decided_by_user_id_users_id_fk" FOREIGN KEY ("decided_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_branding" ADD CONSTRAINT "quoting_branding_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_export_versions" ADD CONSTRAINT "quoting_export_versions_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_export_versions" ADD CONSTRAINT "quoting_export_versions_quote_id_quoting_quotes_id_fk" FOREIGN KEY ("quote_id") REFERENCES "public"."quoting_quotes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_export_versions" ADD CONSTRAINT "quoting_export_versions_build_id_quoting_quote_builds_id_fk" FOREIGN KEY ("build_id") REFERENCES "public"."quoting_quote_builds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_export_versions" ADD CONSTRAINT "quoting_export_versions_pdf_id_quoting_pdf_documents_id_fk" FOREIGN KEY ("pdf_id") REFERENCES "public"."quoting_pdf_documents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_export_versions" ADD CONSTRAINT "quoting_export_versions_exported_by_user_id_users_id_fk" FOREIGN KEY ("exported_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_notes" ADD CONSTRAINT "quoting_notes_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_notes" ADD CONSTRAINT "quoting_notes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_notification_log" ADD CONSTRAINT "quoting_notification_log_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_notification_log" ADD CONSTRAINT "quoting_notification_log_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_notification_log" ADD CONSTRAINT "quoting_notification_log_build_id_quoting_quote_builds_id_fk" FOREIGN KEY ("build_id") REFERENCES "public"."quoting_quote_builds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_pdf_documents" ADD CONSTRAINT "quoting_pdf_documents_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_pdf_documents" ADD CONSTRAINT "quoting_pdf_documents_build_id_quoting_quote_builds_id_fk" FOREIGN KEY ("build_id") REFERENCES "public"."quoting_quote_builds"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_pdf_documents" ADD CONSTRAINT "quoting_pdf_documents_quote_id_quoting_quotes_id_fk" FOREIGN KEY ("quote_id") REFERENCES "public"."quoting_quotes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_price_overrides" ADD CONSTRAINT "quoting_price_overrides_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_price_overrides" ADD CONSTRAINT "quoting_price_overrides_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_pricing_rules" ADD CONSTRAINT "quoting_pricing_rules_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_pricing_runs" ADD CONSTRAINT "quoting_pricing_runs_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_quote_builds" ADD CONSTRAINT "quoting_quote_builds_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_quote_builds" ADD CONSTRAINT "quoting_quote_builds_quote_id_quoting_quotes_id_fk" FOREIGN KEY ("quote_id") REFERENCES "public"."quoting_quotes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_quote_builds" ADD CONSTRAINT "quoting_quote_builds_template_id_quoting_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."quoting_templates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_quote_builds" ADD CONSTRAINT "quoting_quote_builds_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_quote_builds" ADD CONSTRAINT "quoting_quote_builds_exported_by_user_id_users_id_fk" FOREIGN KEY ("exported_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_quotes" ADD CONSTRAINT "quoting_quotes_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_quotes" ADD CONSTRAINT "quoting_quotes_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_quotes" ADD CONSTRAINT "quoting_quotes_team_id_quoting_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."quoting_teams"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_sections" ADD CONSTRAINT "quoting_sections_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_settings" ADD CONSTRAINT "quoting_settings_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_team_members" ADD CONSTRAINT "quoting_team_members_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_team_members" ADD CONSTRAINT "quoting_team_members_team_id_quoting_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."quoting_teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_team_members" ADD CONSTRAINT "quoting_team_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_teams" ADD CONSTRAINT "quoting_teams_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_template_sections" ADD CONSTRAINT "quoting_template_sections_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_template_sections" ADD CONSTRAINT "quoting_template_sections_template_id_quoting_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."quoting_templates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_templates" ADD CONSTRAINT "quoting_templates_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_variables" ADD CONSTRAINT "quoting_variables_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_quoting_approvals_build_step" ON "quoting_approvals" USING btree ("build_id","step_order");--> statement-breakpoint
CREATE INDEX "idx_quoting_approvals_org_state" ON "quoting_approvals" USING btree ("org_id","state");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_quoting_branding_org" ON "quoting_branding" USING btree ("org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_quoting_export_versions_quote_version" ON "quoting_export_versions" USING btree ("quote_id","version");--> statement-breakpoint
CREATE INDEX "idx_quoting_export_versions_org_lineage" ON "quoting_export_versions" USING btree ("org_id","lineage_key","version");--> statement-breakpoint
CREATE INDEX "idx_quoting_notes_org_user" ON "quoting_notes" USING btree ("org_id","user_id","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_quoting_notification_log_user_build_type" ON "quoting_notification_log" USING btree ("user_id","build_id","type");--> statement-breakpoint
CREATE INDEX "idx_quoting_notification_log_org" ON "quoting_notification_log" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "idx_quoting_pdf_documents_org_quote" ON "quoting_pdf_documents" USING btree ("org_id","quote_id");--> statement-breakpoint
CREATE INDEX "idx_quoting_pdf_documents_org_retain" ON "quoting_pdf_documents" USING btree ("org_id","retain_until");--> statement-breakpoint
CREATE INDEX "idx_quoting_price_overrides_org_deal_status" ON "quoting_price_overrides" USING btree ("org_id","deal_id","status");--> statement-breakpoint
CREATE INDEX "idx_quoting_price_overrides_deal_line_status" ON "quoting_price_overrides" USING btree ("deal_id","line_item_id","status");--> statement-breakpoint
CREATE INDEX "idx_quoting_pricing_rules_org_active_priority" ON "quoting_pricing_rules" USING btree ("org_id","active","priority");--> statement-breakpoint
CREATE INDEX "idx_quoting_pricing_runs_org_deal" ON "quoting_pricing_runs" USING btree ("org_id","deal_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_quoting_quote_builds_org_key" ON "quoting_quote_builds" USING btree ("org_id","build_key");--> statement-breakpoint
CREATE INDEX "idx_quoting_quote_builds_org_deal" ON "quoting_quote_builds" USING btree ("org_id","deal_id");--> statement-breakpoint
CREATE INDEX "idx_quoting_quote_builds_org_status" ON "quoting_quote_builds" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "idx_quoting_quotes_org_deal" ON "quoting_quotes" USING btree ("org_id","deal_id");--> statement-breakpoint
CREATE INDEX "idx_quoting_quotes_org_owner" ON "quoting_quotes" USING btree ("org_id","created_by_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_quoting_sections_org_key" ON "quoting_sections" USING btree ("org_id","section_key");--> statement-breakpoint
CREATE INDEX "idx_quoting_sections_org_active_sort" ON "quoting_sections" USING btree ("org_id","active","sort_order");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_quoting_settings_org" ON "quoting_settings" USING btree ("org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_quoting_team_members_team_user" ON "quoting_team_members" USING btree ("team_id","user_id");--> statement-breakpoint
CREATE INDEX "idx_quoting_team_members_org_user" ON "quoting_team_members" USING btree ("org_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_quoting_teams_org_name" ON "quoting_teams" USING btree ("org_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_quoting_template_sections_template_key" ON "quoting_template_sections" USING btree ("template_id","section_key");--> statement-breakpoint
CREATE INDEX "idx_quoting_template_sections_org" ON "quoting_template_sections" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "idx_quoting_templates_org_active" ON "quoting_templates" USING btree ("org_id","active");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_quoting_variables_org_name" ON "quoting_variables" USING btree ("org_id","name");