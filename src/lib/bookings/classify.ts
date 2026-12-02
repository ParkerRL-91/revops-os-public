/**
 * Bookings taxonomy rule-based deal classifier
 *
 * `classifyDeal` evaluates an org's `orgConfig.bookingsConfig` rules, in
 * order, against a deal's properties using the shared rules module's
 * in-memory evaluator (src/lib/rules/memory.ts). The first matching rule's
 * `typeId` wins; a deal matching no rule gets `fallbackTypeId`. Because the
 * same `FilterGroup` shape also compiles to SQL (src/lib/rules/sql.ts), a
 * classification rule translates verbatim into a drill-down filter — a deal
 * classified as "renewal" in an aggregate is guaranteed to appear when that
 * cell's drill-down filters by the same rule.
 *
 * `DEFAULT_BOOKINGS_CONFIG` (src/lib/config/registry.ts) ships one rule that
 * reproduces cash.ts:110's `dealType.toLowerCase().includes("renewal")`
 * substring check bit-for-bit via the rules module's `contains` operator
 * (see classify.test.ts's legacy-parity guard) — an org with no
 * bookingsConfig classifies identically to today.
 */

import { evaluateInMemory } from "@/lib/rules";
import type { BookingsRule, BookingsType } from "@/lib/config/registry";

export interface BookingsConfigForClassify {
  types: BookingsType[];
  rules: BookingsRule[];
  fallbackTypeId: string;
}

/**
 * Classify a deal (by its raw CRM properties) into a booking type id.
 * Rules are evaluated in array order; the first whose `scope` matches wins.
 * Archived types remain valid classification targets (archived-not-deleted:
 * historical deals already classified into an archived type must keep
 * rendering under that type), so archival is not consulted here at all.
 */
export function classifyDeal(
  properties: Record<string, unknown>,
  config: BookingsConfigForClassify
): string {
  for (const rule of config.rules) {
    if (evaluateInMemory(properties, rule.scope)) {
      return rule.typeId;
    }
  }
  return config.fallbackTypeId;
}

/** Look up a booking type's display name by id, falling back to the id itself. */
export function getBookingsTypeName(typeId: string, types: BookingsType[]): string {
  return types.find((t) => t.id === typeId)?.name ?? typeId;
}
