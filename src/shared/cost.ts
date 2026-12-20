import { money } from './format';

// Estimated total cost = (bid + buyer's premium + lot fee [+ transfer fee]) × (1 + sales tax), with
// the premium and the tax each rounded to the cent like an invoice line.
const PREMIUM = 0.15; // 15% buyer's premium
const SALES_TAX = 0.0725; // 7.25% NC sales tax

/** The site's per-lot fee for lots whose saved detail doesn't say (it has always been $1). */
export const DEFAULT_LOT_FEE = 1;

/** Round to the cent, half up (the epsilon keeps e.g. 1.005 from landing on 1.00). */
const cents = (n: number) => Math.round(n * 100 + 1e-6) / 100;

/** Pre-tax cost of a winning bid: bid + buyer's premium + lot fee (+ transfer fee, if any). */
export function preTaxCost(bid: number, transferFee = 0, lotFee = DEFAULT_LOT_FEE): number {
  return cents(bid + cents(bid * PREMIUM) + lotFee + transferFee);
}

/** Estimated total you pay for a winning bid, including fees and tax. */
export function totalCost(bid: number, transferFee = 0, lotFee = DEFAULT_LOT_FEE): number {
  const preTax = preTaxCost(bid, transferFee, lotFee);
  return cents(preTax + cents(preTax * SALES_TAX));
}

/** Estimated retail price including sales tax, for a fairer comparison with totalCost(). */
export function retailWithTax(retail: number): number {
  return cents(retail + cents(retail * SALES_TAX));
}

/** Human-readable explanation of how totalCost() arrives at its number (for tooltips). */
export function costBreakdown(bid: number, transferFee = 0, lotFee = DEFAULT_LOT_FEE): string {
  return (
    `${money(bid)} + ${+(PREMIUM * 100).toFixed(2)}% premium + ${money(lotFee)} lot fee` +
    (transferFee ? ` + ${money(transferFee)} transfer` : '') +
    `, then ${(SALES_TAX * 100).toFixed(2)}% sales tax`
  );
}

/** Human-readable explanation of how retailWithTax() arrives at its number (for tooltips). */
export function retailBreakdown(retail: number): string {
  return `${money(retail)} + ${(SALES_TAX * 100).toFixed(2)}% sales tax`;
}

/** Largest whole-dollar bid whose estimated total cost stays at or under `targetTotal` (0 if none). */
export function maxBidForTotal(
  targetTotal: number,
  transferFee = 0,
  lotFee = DEFAULT_LOT_FEE,
): number {
  if (!Number.isFinite(targetTotal) || targetTotal <= 0) {
    return 0;
  }
  // Invert the formula without rounding, then step down to the first bid that fits once rounded.
  const estimate = (targetTotal / (1 + SALES_TAX) - lotFee - transferFee) / (1 + PREMIUM);
  let bid = Math.max(0, Math.floor(estimate) + 1);
  while (bid > 0 && totalCost(bid, transferFee, lotFee) > targetTotal) {
    bid -= 1;
  }
  return bid;
}
