CREATE TABLE "cron_leases" (
	"job_key" varchar(100) PRIMARY KEY NOT NULL,
	"holder" text NOT NULL,
	"acquired_at" timestamp DEFAULT now() NOT NULL,
	"expires_at" timestamp NOT NULL
);
