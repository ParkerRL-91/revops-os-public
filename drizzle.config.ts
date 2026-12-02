import { defineConfig } from "drizzle-kit";

export default defineConfig({
  schema: ["./src/lib/db/schema.ts", "./src/lib/db/reports-schema.ts", "./src/lib/db/forecast-schema.ts", "./src/lib/db/rev-rec-schema.ts", "./src/lib/db/pipeline-snapshots-schema.ts", "./src/lib/db/data-quality-schema.ts", "./src/lib/db/gtm-schema.ts", "./src/lib/db/quoting-schema.ts"],
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: {
    url: process.env.DATABASE_URL!,
  },
});
