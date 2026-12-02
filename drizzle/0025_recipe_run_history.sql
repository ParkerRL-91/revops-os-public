ALTER TABLE "recipe_runs" ADD COLUMN "trigger" varchar(20) DEFAULT 'manual' NOT NULL;--> statement-breakpoint
ALTER TABLE "recipe_runs" ADD COLUMN "truncated" boolean DEFAULT false NOT NULL;
