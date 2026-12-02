import {
  pgTable,
  text,
  timestamp,
  uuid,
  varchar,
  jsonb,
  index,
} from "drizzle-orm/pg-core";
import { organizations, users } from "./schema";

// ─── Audit Log ─────────────────────────────────────────────────

export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    userId: uuid("user_id").references(() => users.id),
    action: varchar("action", { length: 100 }).notNull(), // e.g. "settings.update", "goal.create"
    entityType: varchar("entity_type", { length: 50 }), // e.g. "settings", "goal", "forecast_scenario"
    entityId: varchar("entity_id", { length: 255 }), // ID of the affected entity
    changes: jsonb("changes"), // { field: { before: X, after: Y } }
    ipAddress: varchar("ip_address", { length: 45 }),
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("idx_audit_log_org").on(table.orgId),
    index("idx_audit_log_org_created").on(table.orgId, table.createdAt),
    index("idx_audit_log_action").on(table.action),
    index("idx_audit_log_entity").on(table.entityType, table.entityId),
  ]
);

// ─── API Keys ──────────────────────────────────────────────────

export const apiKeys = pgTable(
  "api_keys",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    name: varchar("name", { length: 100 }).notNull(),
    keyHash: varchar("key_hash", { length: 64 }).notNull(), // SHA-256 hex
    keyPrefix: varchar("key_prefix", { length: 12 }).notNull(), // "revops_xxxx" for display
    createdBy: uuid("created_by").references(() => users.id),
    lastUsedAt: timestamp("last_used_at"),
    revokedAt: timestamp("revoked_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("idx_api_keys_org").on(table.orgId),
    index("idx_api_keys_hash").on(table.keyHash),
  ]
);
