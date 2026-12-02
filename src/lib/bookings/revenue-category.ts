/**
 * Unified revenue-category classifier
 *
 * `classifyLineItem` evaluates an org's `orgConfig.revenueCategoriesConfig`
 * rules, in order, against a line item's properties using the shared rules
 * module's in-memory evaluator (src/lib/rules/memory.ts) — the same pattern
 * as `classifyDeal` (src/lib/bookings/classify.ts). The first matching
 * rule's `categoryKey` wins; a line item matching no rule gets
 * `fallbackCategoryKey`. Because the same `FilterGroup` shape also compiles
 * to SQL (src/lib/rules/sql.ts), a classification rule translates verbatim
 * into a drill-down filter.
 *
 * This replaces the two independently-drifted substring classifiers that
 * used to live in contracted.ts and pipeline.ts:
 *   contracted.ts: type.includes("service") || type.includes("implementation") || type.includes("one-time")
 *   pipeline.ts:   type.includes("service") || type.includes("implementation")
 * `DEFAULT_REVENUE_CATEGORIES_CONFIG` (src/lib/config/registry.ts) ships the
 * UNION of both lists as its default rules — a documented, intentional
 * unification of pipeline.ts's missing "one-time" check (see
 * revenue-category.test.ts's per-engine legacy-parity guards).
 *
 * `splitNoLineItemAmount` replaces the hardcoded 80/20 software/services
 * split in pipeline.ts's no-line-item path with the configurable
 * `noLineItemSplit.recurringShare` (default 0.8, byte-identical to today).
 */

import { evaluateInMemory } from "@/lib/rules";
import type { RevenueCategory, RevenueCategoryRule } from "@/lib/config/registry";

export interface NoLineItemSplitConfig {
  recurringShare: number;
}

export interface RevenueCategoriesConfigForClassify {
  categories: RevenueCategory[];
  rules: RevenueCategoryRule[];
  fallbackCategoryKey: string;
}

/**
 * Full revenue-categories config shape, as engines that also need the
 * no-line-item split (pipeline.ts) consume it. A structural superset of
 * `RevenueCategoriesConfigForClassify`.
 */
export interface RevenueCategoriesConfigWithSplit extends RevenueCategoriesConfigForClassify {
  noLineItemSplit: NoLineItemSplitConfig;
}

/**
 * Classify a line item (by its normalized properties, e.g.
 * `{ product_type: li.productType }`) into a revenue category key. Rules
 * are evaluated in array order; the first whose `scope` matches wins.
 * Archived categories remain valid classification targets
 * (archived-not-deleted), so archival is not consulted here at all.
 */
export function classifyLineItem(
  properties: Record<string, unknown>,
  config: RevenueCategoriesConfigForClassify
): string {
  for (const rule of config.rules) {
    if (evaluateInMemory(properties, rule.scope)) {
      return rule.categoryKey;
    }
  }
  return config.fallbackCategoryKey;
}

/** Look up a revenue category's treatment ("recurring" | "one_time") by key, defaulting to "recurring" for an unknown key. */
export function getCategoryTreatment(
  categoryKey: string,
  categories: RevenueCategory[]
): "recurring" | "one_time" {
  return categories.find((c) => c.key === categoryKey)?.treatment ?? "recurring";
}

/** Look up a revenue category's display label by key, falling back to the key itself. */
export function getRevenueCategoryLabel(categoryKey: string, categories: RevenueCategory[]): string {
  return categories.find((c) => c.key === categoryKey)?.label ?? categoryKey;
}

/**
 * Split a no-line-item deal's home-currency amount into
 * { recurring, oneTime } shares using `noLineItemSplit.recurringShare`
 * (default 0.8 — byte-identical to the pre-existing hardcoded 80/20 split).
 */
export function splitNoLineItemAmount(
  amount: number,
  split: NoLineItemSplitConfig
): { recurring: number; oneTime: number } {
  const recurring = amount * split.recurringShare;
  return { recurring, oneTime: amount - recurring };
}
