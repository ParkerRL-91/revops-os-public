/**
 * ARR Calculation Configuration
 *
 * Defines the 4-layer configuration system for ARR calculation:
 *   Layer 1 — Deal filters (which deals to include)
 *   Layer 2 — ARR methodology (how to compute MRR from deal amounts)
 *   Layer 3 — Term inference (how to infer contract length)
 *   Layer 4 — Active window (effective start date + renewing soon threshold)
 */

export interface ArrConfig {
  // Layer 1 — Deal filters
  includedPipelines: string[];  // HubSpot pipeline IDs; [] = all
  includedDealTypes: string[];  // HubSpot deal type values; [] = all

  // Layer 2 — ARR methodology
  methodology: "hs_arr" | "net_amount" | "hybrid";

  // Layer 3 — Term inference
  inferMultiYearTerms: boolean;
  termInferenceThreshold: number;  // min TCV/ACV ratio (default 1.1)
  termCapMonths: number;            // max inferred term (default 84)
  defaultTermMonths: number;        // fallback when no term (default 12)

  // Layer 4 — Active window
  effectiveStartBasis: "first_of_next_month" | "close_date" | "billing_start_date";
  renewingSoonDays: number;
}

export const DEFAULT_ARR_CONFIG: ArrConfig = {
  includedPipelines: [],
  includedDealTypes: [],
  methodology: "hybrid",
  inferMultiYearTerms: true,
  termInferenceThreshold: 1.1,
  termCapMonths: 84,
  defaultTermMonths: 12,
  effectiveStartBasis: "billing_start_date",
  renewingSoonDays: 90,
};
