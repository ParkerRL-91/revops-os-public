CREATE TABLE "forecast_driver_definitions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"key" varchar(50) NOT NULL,
	"label" varchar(255) NOT NULL,
	"default_value" real DEFAULT 0 NOT NULL,
	"archived" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "forecast_driver_values" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scenario_id" uuid NOT NULL,
	"driver_id" uuid NOT NULL,
	"segment_key" varchar(50) DEFAULT '_all' NOT NULL,
	"value" real NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "forecast_scenarios" ADD COLUMN "seasonality_curve" varchar(50);--> statement-breakpoint
ALTER TABLE "forecast_driver_definitions" ADD CONSTRAINT "forecast_driver_definitions_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_driver_values" ADD CONSTRAINT "forecast_driver_values_scenario_id_forecast_scenarios_id_fk" FOREIGN KEY ("scenario_id") REFERENCES "public"."forecast_scenarios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_driver_values" ADD CONSTRAINT "forecast_driver_values_driver_id_forecast_driver_definitions_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."forecast_driver_definitions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "idx_forecast_driver_definitions_org_key" ON "forecast_driver_definitions" USING btree ("org_id","key");--> statement-breakpoint
CREATE INDEX "idx_forecast_driver_definitions_org" ON "forecast_driver_definitions" USING btree ("org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_forecast_driver_values_scenario_driver_segment" ON "forecast_driver_values" USING btree ("scenario_id","driver_id","segment_key");--> statement-breakpoint
CREATE INDEX "idx_forecast_driver_values_scenario" ON "forecast_driver_values" USING btree ("scenario_id");