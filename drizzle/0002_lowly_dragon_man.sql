CREATE TABLE "org_config_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"section_key" varchar(100) NOT NULL,
	"config" jsonb NOT NULL,
	"version" integer NOT NULL,
	"actor_user_id" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "org_config_revisions" ADD CONSTRAINT "org_config_revisions_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_config_revisions" ADD CONSTRAINT "org_config_revisions_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_org_config_revisions_org_section" ON "org_config_revisions" USING btree ("org_id","section_key");--> statement-breakpoint
CREATE INDEX "idx_org_config_revisions_org_section_version" ON "org_config_revisions" USING btree ("org_id","section_key","version");