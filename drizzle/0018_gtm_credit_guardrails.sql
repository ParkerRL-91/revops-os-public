CREATE TABLE "gtm_credit_budget_periods" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"budget_id" uuid NOT NULL,
	"period_start" timestamp with time zone NOT NULL,
	"used" numeric(20, 4) DEFAULT '0' NOT NULL,
	"alerted_80_at" timestamp,
	"alerted_100_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gtm_credit_budgets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"provider" varchar(50) NOT NULL,
	"scope_type" varchar(20) NOT NULL,
	"scope_id" varchar(100) NOT NULL,
	"name" varchar(255),
	"monthly_budget" numeric(20, 4) NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gtm_credit_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"provider" varchar(50) NOT NULL,
	"monthly_cap" numeric(20, 4),
	"credit_price" numeric(20, 6),
	"price_currency" varchar(3),
	"updated_by" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "gtm_credit_ledger" ADD COLUMN "scope_type" varchar(20);--> statement-breakpoint
ALTER TABLE "gtm_credit_ledger" ADD COLUMN "scope_id" varchar(100);--> statement-breakpoint
ALTER TABLE "gtm_credit_ledger" ADD COLUMN "budget_id" uuid;--> statement-breakpoint
ALTER TABLE "gtm_credit_periods" ADD COLUMN "alerted_80_at" timestamp;--> statement-breakpoint
ALTER TABLE "gtm_credit_periods" ADD COLUMN "alerted_100_at" timestamp;--> statement-breakpoint
ALTER TABLE "gtm_credit_budget_periods" ADD CONSTRAINT "gtm_credit_budget_periods_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_credit_budget_periods" ADD CONSTRAINT "gtm_credit_budget_periods_budget_id_gtm_credit_budgets_id_fk" FOREIGN KEY ("budget_id") REFERENCES "public"."gtm_credit_budgets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_credit_budgets" ADD CONSTRAINT "gtm_credit_budgets_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_credit_policies" ADD CONSTRAINT "gtm_credit_policies_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_credit_policies" ADD CONSTRAINT "gtm_credit_policies_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "idx_gtm_credit_budget_periods_unique" ON "gtm_credit_budget_periods" USING btree ("budget_id","period_start");--> statement-breakpoint
CREATE INDEX "idx_gtm_credit_budget_periods_org" ON "gtm_credit_budget_periods" USING btree ("org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_gtm_credit_budgets_scope" ON "gtm_credit_budgets" USING btree ("org_id","provider","scope_type","scope_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_gtm_credit_policies_org_provider" ON "gtm_credit_policies" USING btree ("org_id","provider");