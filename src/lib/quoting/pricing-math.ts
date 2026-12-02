// Pure money helpers shared by the pricing service and client-safe modules (staged-lines.ts).
// Kept free of server imports so client components can use them.

export const roundMoney = (n: number): number => Math.round(n * 100) / 100;

/**
 * The amount HubSpot holds for a line at this unit price: price x quantity, less the line's own
 * discount (a percentage, then a flat amount per unit), never below zero. This is what the deal
 * carries after a reprice writes the price, so the quote shows it rather than price x quantity.
 */
export function hubspotLineAmount(unitPrice: number, quantity: number, discount: { discountPercent?: number; discountPerUnit?: number } = {}): number {
  const percent = Math.min(Math.max(discount.discountPercent ?? 0, 0), 100);
  const perUnit = Math.max(discount.discountPerUnit ?? 0, 0);
  return roundMoney(Math.max(unitPrice * quantity * (1 - percent / 100) - perUnit * quantity, 0));
}
