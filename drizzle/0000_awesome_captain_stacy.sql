CREATE TABLE "alerts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"type" varchar(50) NOT NULL,
	"config" jsonb NOT NULL,
	"channels" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"last_triggered_at" timestamp,
	"created_by" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "api_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" varchar(100) NOT NULL,
	"key_hash" varchar(64) NOT NULL,
	"key_prefix" varchar(12) NOT NULL,
	"created_by" uuid,
	"last_used_at" timestamp,
	"revoked_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app_config" (
	"key" varchar(100) PRIMARY KEY NOT NULL,
	"value" text NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" uuid,
	"action" varchar(100) NOT NULL,
	"entity_type" varchar(50),
	"entity_id" varchar(255),
	"changes" jsonb,
	"ip_address" varchar(45),
	"user_agent" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "automation_alerts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"source_type" varchar(50) NOT NULL,
	"source_id" uuid,
	"severity" varchar(20) DEFAULT 'warning' NOT NULL,
	"channel" varchar(20) NOT NULL,
	"title" varchar(500) NOT NULL,
	"message" text NOT NULL,
	"metadata" jsonb,
	"status" varchar(20) DEFAULT 'sent' NOT NULL,
	"sent_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "crm_associations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"from_object_type" varchar(50) NOT NULL,
	"from_object_id" varchar(50) NOT NULL,
	"to_object_type" varchar(50) NOT NULL,
	"to_object_id" varchar(50) NOT NULL,
	"association_type_id" integer,
	"synced_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "crm_objects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"object_type" varchar(50) NOT NULL,
	"hubspot_id" varchar(50) NOT NULL,
	"properties" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"associations" jsonb DEFAULT '{}'::jsonb,
	"first_synced_at" timestamp DEFAULT now() NOT NULL,
	"last_modified_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dashboard_schedules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"dashboard_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"frequency" varchar(20) NOT NULL,
	"day_of_week" integer,
	"day_of_month" integer,
	"delivery_hour" integer DEFAULT 8 NOT NULL,
	"timezone" varchar(50) DEFAULT 'UTC' NOT NULL,
	"recipients" jsonb NOT NULL,
	"slack_webhook_url" text,
	"format" varchar(20) DEFAULT 'summary' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"last_delivered_at" timestamp,
	"last_status" varchar(20),
	"last_error" text,
	"next_delivery_at" timestamp,
	"created_by" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dashboards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"description" text,
	"config" jsonb NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_by" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "data_quality_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"description" varchar(1000),
	"category" varchar(50) NOT NULL,
	"object_type" varchar(50) NOT NULL,
	"severity" varchar(20) DEFAULT 'warning' NOT NULL,
	"check_config" jsonb NOT NULL,
	"built_in" boolean DEFAULT false NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"schedule" varchar(100),
	"schedule_enabled" boolean DEFAULT false NOT NULL,
	"last_run_at" timestamp,
	"next_run_at" timestamp,
	"last_run_status" varchar(20),
	"last_run_error" text,
	"alert_config" jsonb
);
--> statement-breakpoint
CREATE TABLE "data_quality_results" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"check_id" uuid NOT NULL,
	"run_at" timestamp DEFAULT now() NOT NULL,
	"total_records" integer DEFAULT 0 NOT NULL,
	"passed" integer DEFAULT 0 NOT NULL,
	"failed" integer DEFAULT 0 NOT NULL,
	"score" real DEFAULT 100 NOT NULL,
	"sample_records" jsonb
);
--> statement-breakpoint
CREATE TABLE "deal_renewals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"original_deal_hubspot_id" varchar(50) NOT NULL,
	"renewal_deal_hubspot_id" varchar(50),
	"renewal_number" integer DEFAULT 1 NOT NULL,
	"status" varchar(20) DEFAULT 'pending' NOT NULL,
	"proposal_snapshot" jsonb,
	"created_by" uuid,
	"error_message" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "deal_stage_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"deal_hubspot_id" varchar(50) NOT NULL,
	"pipeline_id" varchar(50) NOT NULL,
	"from_stage_id" varchar(50),
	"from_stage_label" varchar(255),
	"to_stage_id" varchar(50) NOT NULL,
	"to_stage_label" varchar(255) NOT NULL,
	"days_in_previous_stage" real,
	"changed_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "forecast_assumptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scenario_id" uuid NOT NULL,
	"segment_key" varchar(50) NOT NULL,
	"win_rate" real DEFAULT 0.3 NOT NULL,
	"avg_deal_size" real DEFAULT 90000 NOT NULL,
	"avg_arr" real DEFAULT 75000 NOT NULL,
	"avg_service_revenue" real DEFAULT 15000 NOT NULL,
	"time_to_close" integer DEFAULT 12 NOT NULL,
	"time_to_close_adjusted" integer DEFAULT 14 NOT NULL,
	"nrr" real DEFAULT 1 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "forecast_field_mappings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"model_field" varchar(50) NOT NULL,
	"crm_object_type" varchar(50) NOT NULL,
	"crm_property_name" varchar(255) NOT NULL,
	"transform_expression" text,
	"is_required" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "forecast_outputs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scenario_id" uuid NOT NULL,
	"period_month" varchar(7) NOT NULL,
	"segment_key" varchar(50) NOT NULL,
	"revenue_software" real DEFAULT 0 NOT NULL,
	"revenue_services" real DEFAULT 0 NOT NULL,
	"revenue_contracted" real DEFAULT 0 NOT NULL,
	"revenue_pipeline" real DEFAULT 0 NOT NULL,
	"revenue_forecasted" real DEFAULT 0 NOT NULL,
	"revenue_total" real DEFAULT 0 NOT NULL,
	"arr_contracted" real DEFAULT 0 NOT NULL,
	"arr_pipeline_new" real DEFAULT 0 NOT NULL,
	"arr_pipeline_cumulative" real DEFAULT 0 NOT NULL,
	"arr_forecasted" real DEFAULT 0 NOT NULL,
	"arr_nrr_change" real DEFAULT 0 NOT NULL,
	"arr_total" real DEFAULT 0 NOT NULL,
	"bookings_software" real DEFAULT 0 NOT NULL,
	"bookings_services" real DEFAULT 0 NOT NULL,
	"bookings_total" real DEFAULT 0 NOT NULL,
	"pipeline_software" real DEFAULT 0 NOT NULL,
	"pipeline_services" real DEFAULT 0 NOT NULL,
	"pipeline_total" real DEFAULT 0 NOT NULL,
	"cash_contracted" real DEFAULT 0 NOT NULL,
	"cash_pipeline_renewal" real DEFAULT 0 NOT NULL,
	"cash_pipeline_new_business" real DEFAULT 0 NOT NULL,
	"cash_forecasted" real DEFAULT 0 NOT NULL,
	"cash_total" real DEFAULT 0 NOT NULL,
	"total_customers" integer DEFAULT 0 NOT NULL,
	"new_customers" integer DEFAULT 0 NOT NULL,
	"deal_count" integer DEFAULT 0 NOT NULL,
	"computed_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "forecast_performance_targets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scenario_id" uuid NOT NULL,
	"role_key" varchar(50) NOT NULL,
	"segment_key" varchar(50) NOT NULL,
	"deals_per_month" real DEFAULT 1 NOT NULL,
	"customers_managed" integer,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "forecast_roles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"key" varchar(50) NOT NULL,
	"display_name" varchar(100) NOT NULL,
	"role_type" varchar(20) DEFAULT 'seller' NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "forecast_scenario_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scenario_id" uuid NOT NULL,
	"label" varchar(255),
	"assumptions" jsonb NOT NULL,
	"staffing_plans" jsonb NOT NULL,
	"performance_targets" jsonb NOT NULL,
	"outputs" jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "forecast_scenarios" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"description" text,
	"status" varchar(20) DEFAULT 'draft' NOT NULL,
	"is_baseline" boolean DEFAULT false NOT NULL,
	"last_computed_at" timestamp,
	"created_by" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "forecast_segments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"key" varchar(50) NOT NULL,
	"display_name" varchar(100) NOT NULL,
	"color" varchar(20) DEFAULT '#6366f1',
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "forecast_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"method" varchar(50) NOT NULL,
	"period_type" varchar(20) NOT NULL,
	"period_start" timestamp NOT NULL,
	"period_end" timestamp NOT NULL,
	"forecast_value" bigint NOT NULL,
	"actual_value" bigint,
	"accuracy" real,
	"details" jsonb,
	"snapshot_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "forecast_staffing_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scenario_id" uuid NOT NULL,
	"role_key" varchar(50) NOT NULL,
	"segment_key" varchar(50) NOT NULL,
	"headcount_by_month" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "forecast_submissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"scenario_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"period" varchar(10) NOT NULL,
	"forecast_category" varchar(20) NOT NULL,
	"submitted_amount" real NOT NULL,
	"override_amount" real,
	"override_by" uuid,
	"override_reason" text,
	"submitted_at" timestamp DEFAULT now() NOT NULL,
	"overridden_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "forecast_weekly_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"scenario_id" uuid NOT NULL,
	"period" varchar(10) NOT NULL,
	"week_number" integer NOT NULL,
	"week_start_date" varchar(10) NOT NULL,
	"submitted_total" real DEFAULT 0 NOT NULL,
	"overridden_total" real DEFAULT 0 NOT NULL,
	"weighted_pipeline_total" real DEFAULT 0 NOT NULL,
	"category_breakdown" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "goals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"type" varchar(50) NOT NULL,
	"target_value" bigint NOT NULL,
	"period_type" varchar(20) NOT NULL,
	"period_start" timestamp NOT NULL,
	"period_end" timestamp NOT NULL,
	"owner_id" varchar(50),
	"pipeline_id" varchar(50),
	"created_by" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "invitations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"email" varchar(255) NOT NULL,
	"role" varchar(20) DEFAULT 'viewer' NOT NULL,
	"invited_by" uuid NOT NULL,
	"token" varchar(255) NOT NULL,
	"expires_at" timestamp NOT NULL,
	"accepted_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "invitations_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "lifecycle_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"contact_hubspot_id" varchar(50) NOT NULL,
	"from_stage" varchar(100),
	"to_stage" varchar(100) NOT NULL,
	"changed_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notification_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"event_type" varchar(50) NOT NULL,
	"severity" varchar(20) DEFAULT 'info' NOT NULL,
	"entity_type" varchar(50) NOT NULL,
	"entity_id" varchar(100) NOT NULL,
	"title" varchar(500) NOT NULL,
	"details" jsonb,
	"processed_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notification_preferences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"event_type" varchar(50) NOT NULL,
	"channels" jsonb NOT NULL,
	"quiet_hours_start" integer,
	"quiet_hours_end" integer,
	"email_digest" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" uuid,
	"title" varchar(500) NOT NULL,
	"message" text NOT NULL,
	"type" varchar(50) DEFAULT 'info' NOT NULL,
	"source_type" varchar(50),
	"source_id" uuid,
	"read" boolean DEFAULT false NOT NULL,
	"read_at" timestamp,
	"entity_type" varchar(50),
	"entity_id" varchar(100),
	"severity" varchar(20) DEFAULT 'info' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "org_metric_config" (
	"org_id" uuid PRIMARY KEY NOT NULL,
	"value" text NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "organizations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(255) NOT NULL,
	"hub_id" varchar(50) NOT NULL,
	"plan" varchar(20) DEFAULT 'free' NOT NULL,
	"access_token_encrypted" text NOT NULL,
	"refresh_token_encrypted" text NOT NULL,
	"token_expires_at" timestamp NOT NULL,
	"schema_snapshot" jsonb,
	"property_mappings" jsonb,
	"org_config" jsonb,
	"sync_config" jsonb,
	"onboarding_completed" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "organizations_hub_id_unique" UNIQUE("hub_id")
);
--> statement-breakpoint
CREATE TABLE "property_change_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"object_type" varchar(50) NOT NULL,
	"hubspot_id" varchar(50) NOT NULL,
	"property_name" varchar(255) NOT NULL,
	"old_value" text,
	"new_value" text,
	"changed_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quotas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"period" varchar(20) NOT NULL,
	"total_quota" bigint NOT NULL,
	"owner_id" varchar(50) DEFAULT 'team' NOT NULL,
	"ramp_months" integer,
	"ramp_current_month" integer,
	"version" integer DEFAULT 1 NOT NULL,
	"adjusted_at" timestamp,
	"adjustment_reason" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "recipe_results" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"recipe_id" uuid NOT NULL,
	"data" jsonb NOT NULL,
	"row_count" integer NOT NULL,
	"executed_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "recipe_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"recipe_id" uuid NOT NULL,
	"status" varchar(20) DEFAULT 'running' NOT NULL,
	"data" jsonb,
	"row_count" integer,
	"duration_ms" integer,
	"error" text,
	"started_at" timestamp DEFAULT now() NOT NULL,
	"completed_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "recipes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"description" text,
	"config" jsonb NOT NULL,
	"schedule" varchar(100),
	"schedule_enabled" boolean DEFAULT false NOT NULL,
	"next_run_at" timestamp,
	"result_ttl_days" integer DEFAULT 30 NOT NULL,
	"last_run_at" timestamp,
	"last_run_status" varchar(20),
	"last_run_duration_ms" integer,
	"last_run_error" text,
	"change_alert_threshold" integer,
	"created_by" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "report_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"report_id" uuid NOT NULL,
	"data" jsonb NOT NULL,
	"row_count" integer NOT NULL,
	"executed_at" timestamp DEFAULT now() NOT NULL,
	"duration_ms" integer
);
--> statement-breakpoint
CREATE TABLE "reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"description" text,
	"source_type" varchar(20) NOT NULL,
	"recipe_id" uuid,
	"pre_built_key" varchar(100),
	"columns" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"sort_config" jsonb,
	"filter_config" jsonb,
	"chart_config" jsonb,
	"display_mode" varchar(20) DEFAULT 'table' NOT NULL,
	"schedule_enabled" boolean DEFAULT false NOT NULL,
	"schedule_cron" varchar(100),
	"schedule_recipients" jsonb DEFAULT '[]'::jsonb,
	"last_schedule_run_at" timestamp,
	"last_schedule_status" varchar(20),
	"last_schedule_error" text,
	"is_favorite" boolean DEFAULT false NOT NULL,
	"last_run_at" timestamp,
	"last_run_row_count" integer,
	"created_by" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rev_rec_schedules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"deal_hubspot_id" varchar(50) NOT NULL,
	"deal_name" varchar(500),
	"line_item_hubspot_id" varchar(50),
	"line_item_name" varchar(500),
	"owner" varchar(255),
	"company" varchar(255),
	"total_amount" numeric(14, 2) NOT NULL,
	"currency" varchar(10) DEFAULT 'USD' NOT NULL,
	"start_date" timestamp NOT NULL,
	"end_date" timestamp,
	"duration_months" integer,
	"recognition_method" varchar(30) DEFAULT 'straight_line' NOT NULL,
	"monthly_schedule" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" varchar(20) DEFAULT 'active' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "saved_filter_sets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"created_by" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"filters" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"scope" varchar(30) DEFAULT 'global' NOT NULL,
	"dashboard_id" uuid,
	"is_shared" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "segment_definitions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"type" varchar(20) NOT NULL,
	"field" varchar(255) NOT NULL,
	"operator" varchar(20) NOT NULL,
	"value" varchar(255) NOT NULL,
	"display_order" integer DEFAULT 0 NOT NULL,
	"color" varchar(20) DEFAULT '#6366f1' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sync_cursors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"object_type" varchar(50) NOT NULL,
	"last_modified_cursor" timestamp,
	"last_sync_started" timestamp,
	"last_sync_completed" timestamp,
	"status" varchar(20) DEFAULT 'idle' NOT NULL,
	"record_count" integer DEFAULT 0 NOT NULL,
	"error_message" text
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"email" varchar(255) NOT NULL,
	"name" varchar(255),
	"role" varchar(20) DEFAULT 'viewer' NOT NULL,
	"hubspot_owner_id" varchar(50),
	"last_login_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pipeline_snapshots" (
	"org_id" uuid NOT NULL,
	"deal_id" varchar(100) NOT NULL,
	"snapshot_date" date NOT NULL,
	"amount" real DEFAULT 0,
	"stage" varchar(255),
	"probability" real,
	"owner_id" varchar(100),
	"close_date" date,
	"pipeline" varchar(255),
	"forecast_category" varchar(100),
	"is_closed" boolean DEFAULT false NOT NULL,
	CONSTRAINT "pipeline_snapshots_org_id_deal_id_snapshot_date_pk" PRIMARY KEY("org_id","deal_id","snapshot_date")
);
--> statement-breakpoint
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_alerts" ADD CONSTRAINT "automation_alerts_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_associations" ADD CONSTRAINT "crm_associations_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_objects" ADD CONSTRAINT "crm_objects_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dashboard_schedules" ADD CONSTRAINT "dashboard_schedules_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dashboard_schedules" ADD CONSTRAINT "dashboard_schedules_dashboard_id_dashboards_id_fk" FOREIGN KEY ("dashboard_id") REFERENCES "public"."dashboards"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dashboard_schedules" ADD CONSTRAINT "dashboard_schedules_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dashboards" ADD CONSTRAINT "dashboards_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dashboards" ADD CONSTRAINT "dashboards_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_quality_checks" ADD CONSTRAINT "data_quality_checks_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_quality_results" ADD CONSTRAINT "data_quality_results_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_quality_results" ADD CONSTRAINT "data_quality_results_check_id_data_quality_checks_id_fk" FOREIGN KEY ("check_id") REFERENCES "public"."data_quality_checks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal_renewals" ADD CONSTRAINT "deal_renewals_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal_stage_history" ADD CONSTRAINT "deal_stage_history_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_assumptions" ADD CONSTRAINT "forecast_assumptions_scenario_id_forecast_scenarios_id_fk" FOREIGN KEY ("scenario_id") REFERENCES "public"."forecast_scenarios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_field_mappings" ADD CONSTRAINT "forecast_field_mappings_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_outputs" ADD CONSTRAINT "forecast_outputs_scenario_id_forecast_scenarios_id_fk" FOREIGN KEY ("scenario_id") REFERENCES "public"."forecast_scenarios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_performance_targets" ADD CONSTRAINT "forecast_performance_targets_scenario_id_forecast_scenarios_id_fk" FOREIGN KEY ("scenario_id") REFERENCES "public"."forecast_scenarios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_roles" ADD CONSTRAINT "forecast_roles_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_scenario_snapshots" ADD CONSTRAINT "forecast_scenario_snapshots_scenario_id_forecast_scenarios_id_fk" FOREIGN KEY ("scenario_id") REFERENCES "public"."forecast_scenarios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_scenarios" ADD CONSTRAINT "forecast_scenarios_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_scenarios" ADD CONSTRAINT "forecast_scenarios_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_segments" ADD CONSTRAINT "forecast_segments_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_snapshots" ADD CONSTRAINT "forecast_snapshots_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_staffing_plans" ADD CONSTRAINT "forecast_staffing_plans_scenario_id_forecast_scenarios_id_fk" FOREIGN KEY ("scenario_id") REFERENCES "public"."forecast_scenarios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_submissions" ADD CONSTRAINT "forecast_submissions_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_submissions" ADD CONSTRAINT "forecast_submissions_scenario_id_forecast_scenarios_id_fk" FOREIGN KEY ("scenario_id") REFERENCES "public"."forecast_scenarios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_submissions" ADD CONSTRAINT "forecast_submissions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_submissions" ADD CONSTRAINT "forecast_submissions_override_by_users_id_fk" FOREIGN KEY ("override_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_weekly_snapshots" ADD CONSTRAINT "forecast_weekly_snapshots_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_weekly_snapshots" ADD CONSTRAINT "forecast_weekly_snapshots_scenario_id_forecast_scenarios_id_fk" FOREIGN KEY ("scenario_id") REFERENCES "public"."forecast_scenarios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goals" ADD CONSTRAINT "goals_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goals" ADD CONSTRAINT "goals_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_invited_by_users_id_fk" FOREIGN KEY ("invited_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lifecycle_history" ADD CONSTRAINT "lifecycle_history_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_events" ADD CONSTRAINT "notification_events_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_metric_config" ADD CONSTRAINT "org_metric_config_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_change_log" ADD CONSTRAINT "property_change_log_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotas" ADD CONSTRAINT "quotas_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipe_results" ADD CONSTRAINT "recipe_results_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipe_results" ADD CONSTRAINT "recipe_results_recipe_id_recipes_id_fk" FOREIGN KEY ("recipe_id") REFERENCES "public"."recipes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipe_runs" ADD CONSTRAINT "recipe_runs_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipe_runs" ADD CONSTRAINT "recipe_runs_recipe_id_recipes_id_fk" FOREIGN KEY ("recipe_id") REFERENCES "public"."recipes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipes" ADD CONSTRAINT "recipes_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipes" ADD CONSTRAINT "recipes_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_snapshots" ADD CONSTRAINT "report_snapshots_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_snapshots" ADD CONSTRAINT "report_snapshots_report_id_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."reports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_recipe_id_recipes_id_fk" FOREIGN KEY ("recipe_id") REFERENCES "public"."recipes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rev_rec_schedules" ADD CONSTRAINT "rev_rec_schedules_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_filter_sets" ADD CONSTRAINT "saved_filter_sets_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_filter_sets" ADD CONSTRAINT "saved_filter_sets_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "segment_definitions" ADD CONSTRAINT "segment_definitions_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sync_cursors" ADD CONSTRAINT "sync_cursors_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pipeline_snapshots" ADD CONSTRAINT "pipeline_snapshots_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_api_keys_org" ON "api_keys" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "idx_api_keys_hash" ON "api_keys" USING btree ("key_hash");--> statement-breakpoint
CREATE INDEX "idx_audit_log_org" ON "audit_log" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "idx_audit_log_org_created" ON "audit_log" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_audit_log_action" ON "audit_log" USING btree ("action");--> statement-breakpoint
CREATE INDEX "idx_audit_log_entity" ON "audit_log" USING btree ("entity_type","entity_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_crm_assoc_unique" ON "crm_associations" USING btree ("org_id","from_object_type","from_object_id","to_object_type","to_object_id");--> statement-breakpoint
CREATE INDEX "idx_crm_assoc_from" ON "crm_associations" USING btree ("org_id","from_object_type","from_object_id");--> statement-breakpoint
CREATE INDEX "idx_crm_assoc_to" ON "crm_associations" USING btree ("org_id","to_object_type","to_object_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_crm_objects_unique" ON "crm_objects" USING btree ("org_id","object_type","hubspot_id");--> statement-breakpoint
CREATE INDEX "idx_crm_objects_org_type" ON "crm_objects" USING btree ("org_id","object_type");--> statement-breakpoint
CREATE INDEX "idx_crm_objects_org_type_updated" ON "crm_objects" USING btree ("org_id","object_type","last_modified_at");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_deal_renewals_unique" ON "deal_renewals" USING btree ("org_id","original_deal_hubspot_id","renewal_number");--> statement-breakpoint
CREATE INDEX "idx_deal_renewals_org" ON "deal_renewals" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "idx_deal_renewals_original" ON "deal_renewals" USING btree ("org_id","original_deal_hubspot_id");--> statement-breakpoint
CREATE INDEX "idx_deal_stage_history_org_deal" ON "deal_stage_history" USING btree ("org_id","deal_hubspot_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_forecast_assumptions_scenario_segment" ON "forecast_assumptions" USING btree ("scenario_id","segment_key");--> statement-breakpoint
CREATE INDEX "idx_forecast_assumptions_scenario" ON "forecast_assumptions" USING btree ("scenario_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_forecast_field_mappings_org_field" ON "forecast_field_mappings" USING btree ("org_id","model_field");--> statement-breakpoint
CREATE INDEX "idx_forecast_field_mappings_org" ON "forecast_field_mappings" USING btree ("org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_forecast_outputs_scenario_month_segment" ON "forecast_outputs" USING btree ("scenario_id","period_month","segment_key");--> statement-breakpoint
CREATE INDEX "idx_forecast_outputs_scenario" ON "forecast_outputs" USING btree ("scenario_id");--> statement-breakpoint
CREATE INDEX "idx_forecast_outputs_scenario_month" ON "forecast_outputs" USING btree ("scenario_id","period_month");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_forecast_perf_targets_scenario_role_segment" ON "forecast_performance_targets" USING btree ("scenario_id","role_key","segment_key");--> statement-breakpoint
CREATE INDEX "idx_forecast_perf_targets_scenario" ON "forecast_performance_targets" USING btree ("scenario_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_forecast_roles_org_key" ON "forecast_roles" USING btree ("org_id","key");--> statement-breakpoint
CREATE INDEX "idx_forecast_roles_org" ON "forecast_roles" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "idx_forecast_snapshots_scenario" ON "forecast_scenario_snapshots" USING btree ("scenario_id");--> statement-breakpoint
CREATE INDEX "idx_forecast_scenarios_org" ON "forecast_scenarios" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "idx_forecast_scenarios_org_baseline" ON "forecast_scenarios" USING btree ("org_id","is_baseline");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_forecast_segments_org_key" ON "forecast_segments" USING btree ("org_id","key");--> statement-breakpoint
CREATE INDEX "idx_forecast_segments_org" ON "forecast_segments" USING btree ("org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_forecast_staffing_scenario_role_segment" ON "forecast_staffing_plans" USING btree ("scenario_id","role_key","segment_key");--> statement-breakpoint
CREATE INDEX "idx_forecast_staffing_scenario" ON "forecast_staffing_plans" USING btree ("scenario_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_forecast_submissions_unique" ON "forecast_submissions" USING btree ("scenario_id","user_id","period","forecast_category");--> statement-breakpoint
CREATE INDEX "idx_forecast_submissions_scenario_period" ON "forecast_submissions" USING btree ("scenario_id","period");--> statement-breakpoint
CREATE INDEX "idx_forecast_submissions_org" ON "forecast_submissions" USING btree ("org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_forecast_weekly_snapshots_unique" ON "forecast_weekly_snapshots" USING btree ("scenario_id","period","week_number");--> statement-breakpoint
CREATE INDEX "idx_forecast_weekly_snapshots_scenario_period" ON "forecast_weekly_snapshots" USING btree ("scenario_id","period");--> statement-breakpoint
CREATE INDEX "idx_quotas_org_period" ON "quotas" USING btree ("org_id","period");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_quotas_org_period_owner" ON "quotas" USING btree ("org_id","period","owner_id");--> statement-breakpoint
CREATE INDEX "idx_rev_rec_org_deal" ON "rev_rec_schedules" USING btree ("org_id","deal_hubspot_id");--> statement-breakpoint
CREATE INDEX "idx_rev_rec_org_status" ON "rev_rec_schedules" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "idx_filter_sets_org" ON "saved_filter_sets" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "idx_filter_sets_org_user" ON "saved_filter_sets" USING btree ("org_id","created_by");--> statement-breakpoint
CREATE INDEX "idx_segment_defs_org" ON "segment_definitions" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "idx_segment_defs_org_type" ON "segment_definitions" USING btree ("org_id","type");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_sync_cursors_org_type" ON "sync_cursors" USING btree ("org_id","object_type");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_users_org_email" ON "users" USING btree ("org_id","email");--> statement-breakpoint
CREATE INDEX "idx_pipeline_snapshots_org_date" ON "pipeline_snapshots" USING btree ("org_id","snapshot_date");--> statement-breakpoint
CREATE INDEX "idx_pipeline_snapshots_org_deal_date" ON "pipeline_snapshots" USING btree ("org_id","deal_id","snapshot_date");