-- Demote duplicate primaries (keep the most recently updated per org and deal) so the index can apply to existing data.
UPDATE "quoting_quotes" q SET "is_primary" = false
FROM (
  SELECT "id", row_number() OVER (PARTITION BY "org_id", "deal_id" ORDER BY "updated_at" DESC, "id" DESC) AS rn
  FROM "quoting_quotes" WHERE "is_primary"
) d
WHERE q."id" = d."id" AND d.rn > 1;
--> statement-breakpoint
CREATE UNIQUE INDEX "uq_quoting_quotes_one_primary_per_deal" ON "quoting_quotes" USING btree ("org_id","deal_id") WHERE "quoting_quotes"."is_primary";
