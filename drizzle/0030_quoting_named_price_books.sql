CREATE TABLE "quoting_price_books" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" varchar(120) NOT NULL,
	"description" text,
	"when" jsonb,
	"priority" integer DEFAULT 100 NOT NULL,
	"created_by_user_id" uuid,
	"updated_by_user_id" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
DROP INDEX "uq_quoting_product_prices_org_product";--> statement-breakpoint
ALTER TABLE "quoting_price_book_previews" ADD COLUMN "book_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "quoting_product_prices" ADD COLUMN "book_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "quoting_price_books" ADD CONSTRAINT "quoting_price_books_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_price_books" ADD CONSTRAINT "quoting_price_books_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_price_books" ADD CONSTRAINT "quoting_price_books_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_quoting_price_books_org_name" ON "quoting_price_books" USING btree ("org_id","name");--> statement-breakpoint
CREATE INDEX "idx_quoting_price_books_org_priority" ON "quoting_price_books" USING btree ("org_id","priority");--> statement-breakpoint
ALTER TABLE "quoting_price_book_previews" ADD CONSTRAINT "quoting_price_book_previews_book_id_quoting_price_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."quoting_price_books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_product_prices" ADD CONSTRAINT "quoting_product_prices_book_id_quoting_price_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."quoting_price_books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_quoting_product_prices_org_book_product" ON "quoting_product_prices" USING btree ("org_id","book_id","product_id");