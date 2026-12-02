/**
 * Renewal Proposal Types
 *
 * These types represent the data structures used by the renewal engine.
 * A RenewalProposal is a pure data structure — no API calls required to build it.
 */

/** Properties for the renewal deal to be created in HubSpot. */
export interface RenewalDealProps {
  dealname: string;
  pipeline: string;
  dealstage: string;
  hubspot_owner_id: string;
  deal_currency_code: string;
  dealtype: string; // orgConfig.bookingsConfig.renewalDealTypeValue; defaults to "existingbusiness"
  closedate: string; // ISO date string — last day of original deal's end month
  amount: string; // total ACV of the renewal
  description?: string;
}

/** Properties for a renewal line item to be created in HubSpot. */
export interface RenewalLineItemProps {
  name: string;
  quantity: string;
  price: string;
  amount: string;
  hs_product_id?: string;
  hs_recurring_billing_period?: string;
  hs_recurring_billing_start_date?: string; // first day of renewal period
  hs_term_in_months?: string;
  discount?: string;
  hs_discount_percentage?: string;
  hs_sku?: string;
  description?: string;
}

/** A single renewal proposal for one deal. */
export interface RenewalProposal {
  /** The original deal being renewed. */
  originalDeal: {
    hubspotId: string;
    dealName: string;
    closeDate: string;
    endDate: string; // ISO date — last day of deal's subscription period
    billingStartDate: string; // ISO date — effective start of original deal
    termMonths: number;
    amount: number;
    pipeline: string;
    ownerId: string;
    currency: string;
    dealType?: string;
    description?: string;
  };

  /** The renewal deal to be created. */
  renewalDeal: RenewalDealProps;

  /** The renewal line items to be created. */
  renewalLineItems: RenewalLineItemProps[];

  /** Which renewal number this is (1 = first renewal, 2 = second, etc.). */
  renewalNumber: number;

  /** ISO date — first day of the renewal billing period. */
  renewalBillingStart: string;

  /** ISO date — last day of the renewal period. */
  renewalEndDate: string;
}

/** Input deal shape expected by buildRenewalProposal. */
export interface RenewalInputDeal {
  hubspotId: string;
  dealName: string;
  closeDate: string; // ISO date
  billingStartDate?: string | null;
  amount: number;
  pipeline: string;
  dealStage: string;
  ownerId: string;
  currency: string;
  dealType?: string;
  description?: string;
}

/** Input line item shape expected by buildRenewalProposal. */
export interface RenewalInputLineItem {
  hubspotId: string;
  name: string;
  quantity: number;
  price: number;
  amount: number;
  billingPeriod?: string | null;
  billingStartDate?: string | null;
  termMonths?: number | null;
  productId?: string | null;
  discount?: string | null;
  discountPercentage?: string | null;
  sku?: string | null;
  description?: string | null;
}
