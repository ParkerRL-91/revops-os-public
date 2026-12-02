ALTER TABLE "report_snapshots" DROP CONSTRAINT "report_snapshots_report_id_reports_id_fk";
--> statement-breakpoint
ALTER TABLE "report_snapshots" ADD CONSTRAINT "report_snapshots_report_id_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."reports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "idx_rev_rec_org_deal_li" ON "rev_rec_schedules" USING btree ("org_id","deal_hubspot_id",COALESCE("line_item_hubspot_id", '__DEAL__'));