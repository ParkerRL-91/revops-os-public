CREATE TABLE "gtm_list_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"list_id" uuid NOT NULL,
	"member_key" varchar(500) NOT NULL,
	"hubspot_company_id" varchar(50),
	"hubspot_contact_id" varchar(50),
	"name" varchar(500),
	"domain" varchar(255),
	"country_code" varchar(10),
	"source" varchar(20) NOT NULL,
	"added_by" uuid,
	"added_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gtm_lists" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"kind" varchar(20) NOT NULL,
	"name" varchar(255) NOT NULL,
	"description" text,
	"created_by" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "gtm_list_members" ADD CONSTRAINT "gtm_list_members_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_list_members" ADD CONSTRAINT "gtm_list_members_list_id_gtm_lists_id_fk" FOREIGN KEY ("list_id") REFERENCES "public"."gtm_lists"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_list_members" ADD CONSTRAINT "gtm_list_members_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_lists" ADD CONSTRAINT "gtm_lists_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm_lists" ADD CONSTRAINT "gtm_lists_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "idx_gtm_list_members_list_key" ON "gtm_list_members" USING btree ("list_id","member_key");--> statement-breakpoint
CREATE INDEX "idx_gtm_list_members_org" ON "gtm_list_members" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "idx_gtm_lists_org" ON "gtm_lists" USING btree ("org_id");