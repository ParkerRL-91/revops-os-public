CREATE TABLE "quoting_line_terms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"line_item_id" varchar(50) NOT NULL,
	"deal_id" varchar(50) NOT NULL,
	"uplift_percent" numeric(5, 2) NOT NULL,
	"year_index" integer NOT NULL,
	"source" varchar(10) NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quoting_price_book_previews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"product_id" varchar(30) NOT NULL,
	"action" varchar(20) NOT NULL,
	"steps_hash" varchar(64) NOT NULL,
	"version" integer NOT NULL,
	"status" varchar(20) DEFAULT 'RUNNING' NOT NULL,
	"result" jsonb,
	"error" text,
	"created_by_user_id" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"used_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "quoting_product_prices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"product_id" varchar(30) NOT NULL,
	"product_name" text NOT NULL,
	"product_sku" varchar(100),
	"steps" jsonb NOT NULL,
	"min_line" jsonb,
	"active" boolean DEFAULT false NOT NULL,
	"draft_steps" jsonb,
	"draft_min_line" jsonb,
	"draft_by_user_id" uuid,
	"draft_at" timestamp,
	"version" integer DEFAULT 1 NOT NULL,
	"notes" text,
	"created_by_user_id" uuid,
	"updated_by_user_id" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "quoting_line_terms" ADD CONSTRAINT "quoting_line_terms_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_price_book_previews" ADD CONSTRAINT "quoting_price_book_previews_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_price_book_previews" ADD CONSTRAINT "quoting_price_book_previews_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_product_prices" ADD CONSTRAINT "quoting_product_prices_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_product_prices" ADD CONSTRAINT "quoting_product_prices_draft_by_user_id_users_id_fk" FOREIGN KEY ("draft_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_product_prices" ADD CONSTRAINT "quoting_product_prices_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_product_prices" ADD CONSTRAINT "quoting_product_prices_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_quoting_line_terms_org_line" ON "quoting_line_terms" USING btree ("org_id","line_item_id");--> statement-breakpoint
CREATE INDEX "idx_quoting_line_terms_org_deal" ON "quoting_line_terms" USING btree ("org_id","deal_id");--> statement-breakpoint
CREATE INDEX "idx_quoting_price_book_previews_org_product" ON "quoting_price_book_previews" USING btree ("org_id","product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_quoting_product_prices_org_product" ON "quoting_product_prices" USING btree ("org_id","product_id");--> statement-breakpoint
CREATE INDEX "idx_quoting_product_prices_org_active" ON "quoting_product_prices" USING btree ("org_id","active");