import { pgTable, uuid, varchar, boolean, integer, jsonb, timestamp, real, text } from "drizzle-orm/pg-core";
import { organizations } from "./schema";

export const dataQualityChecks = pgTable("data_quality_checks", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organizations.id),
  name: varchar("name", { length: 255 }).notNull(),
  description: varchar("description", { length: 1000 }),
  category: varchar("category", { length: 50 }).notNull(), // completeness, consistency, timeliness, validity, uniqueness
  objectType: varchar("object_type", { length: 50 }).notNull(), // deals, contacts, companies
  severity: varchar("severity", { length: 20 }).notNull().default("warning"), // error, warning, info
  checkConfig: jsonb("check_config").notNull(), // { type: "built_in", check: "..." } or { type: "filter", filters: [...] }
  builtIn: boolean("built_in").notNull().default(false),
  enabled: boolean("enabled").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
  // Scheduling fields
  schedule: varchar("schedule", { length: 100 }), // cron expression (e.g. "0 * * * *" for hourly)
  scheduleEnabled: boolean("schedule_enabled").notNull().default(false),
  lastRunAt: timestamp("last_run_at"),
  nextRunAt: timestamp("next_run_at"),
  lastRunStatus: varchar("last_run_status", { length: 20 }), // success, error
  lastRunError: text("last_run_error"),
  // Alert config
  alertConfig: jsonb("alert_config"), // { channels: ['email','slack'], severity: 'fail', recipients: ['...'] }
});

export const dataQualityResults = pgTable("data_quality_results", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organizations.id),
  checkId: uuid("check_id")
    .notNull()
    .references(() => dataQualityChecks.id),
  runAt: timestamp("run_at").notNull().defaultNow(),
  totalRecords: integer("total_records").notNull().default(0),
  passed: integer("passed").notNull().default(0),
  failed: integer("failed").notNull().default(0),
  score: real("score").notNull().default(100), // 0-100
  sampleRecords: jsonb("sample_records"), // Array of failing record IDs/names for drill-down
});

// ─── Automation Alerts ───────────────────────────────

export const automationAlerts = pgTable("automation_alerts", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organizations.id),
  sourceType: varchar("source_type", { length: 50 }).notNull(), // 'data_quality', 'pipeline', 'forecast', 'goal'
  sourceId: uuid("source_id"), // e.g. checkId for data_quality alerts
  severity: varchar("severity", { length: 20 }).notNull().default("warning"), // error, warning, info
  channel: varchar("channel", { length: 20 }).notNull(), // email, slack, in_app
  title: varchar("title", { length: 500 }).notNull(),
  message: text("message").notNull(),
  metadata: jsonb("metadata"), // additional context (check details, affected records, etc.)
  status: varchar("status", { length: 20 }).notNull().default("sent"), // sent, failed, suppressed
  sentAt: timestamp("sent_at").notNull().defaultNow(),
});

// ─── In-App Notifications ────────────────────────────

export const notifications = pgTable("notifications", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organizations.id),
  userId: uuid("user_id"), // null = org-wide notification
  title: varchar("title", { length: 500 }).notNull(),
  message: text("message").notNull(),
  type: varchar("type", { length: 50 }).notNull().default("info"), // info, warning, error, success
  sourceType: varchar("source_type", { length: 50 }), // data_quality, pipeline, forecast, etc.
  sourceId: uuid("source_id"),
  read: boolean("read").notNull().default(false),
  readAt: timestamp("read_at"),
  entityType: varchar("entity_type", { length: 50 }), // deals, goals, forecasts — for navigation
  entityId: varchar("entity_id", { length: 100 }), // hubspot ID or internal ID for click-to-navigate
  severity: varchar("severity", { length: 20 }).notNull().default("info"), // info, warning, error
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// ─── Notification Events ────────────────────────────

export const notificationEvents = pgTable("notification_events", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organizations.id),
  eventType: varchar("event_type", { length: 50 }).notNull(), // deal_stage_change, deal_stale, deal_close_date_slip, deal_amount_change, deal_new, deal_lost, goal_target_miss, forecast_deviation
  severity: varchar("severity", { length: 20 }).notNull().default("info"), // P0=error, P1=warning, P2=info
  entityType: varchar("entity_type", { length: 50 }).notNull(), // deals, goals, forecasts
  entityId: varchar("entity_id", { length: 100 }).notNull(), // hubspot ID or internal ID
  title: varchar("title", { length: 500 }).notNull(),
  details: jsonb("details"), // event-specific data (old stage, new stage, amount delta, etc.)
  processedAt: timestamp("processed_at"), // null = not yet dispatched to notifications
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// ─── Notification Preferences ───────────────────────

export const notificationPreferences = pgTable("notification_preferences", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organizations.id),
  userId: uuid("user_id").notNull(),
  eventType: varchar("event_type", { length: 50 }).notNull(), // event type or '*' for default
  channels: jsonb("channels").notNull(), // { in_app: boolean, email: boolean, slack: boolean }
  quietHoursStart: integer("quiet_hours_start"), // 0-23 UTC
  quietHoursEnd: integer("quiet_hours_end"), // 0-23 UTC
  emailDigest: boolean("email_digest").notNull().default(true), // true = digest, false = immediate
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});
