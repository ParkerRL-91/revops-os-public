CREATE TABLE "rev_rec_period_locks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"period" varchar(7) NOT NULL,
	"locked_by" uuid,
	"locked_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "rev_rec_period_locks" ADD CONSTRAINT "rev_rec_period_locks_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_rev_rec_period_locks_org" ON "rev_rec_period_locks" USING btree ("org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_rev_rec_period_locks_org_period" ON "rev_rec_period_locks" USING btree ("org_id","period");