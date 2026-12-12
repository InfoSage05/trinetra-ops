import Decimal from "decimal.js";
import { ValidationError } from "@/lib/errors";
import { D, round2, roundToRupee, sumDecimals, type DecimalInput } from "@/lib/money";

export type TaxSplit = { cgstAmount: Decimal; sgstAmount: Decimal; igstAmount: Decimal };
export type LineAmounts = TaxSplit & {
  grossAmount: Decimal;
  discountAmount: Decimal;
  taxableValue: Decimal;
  lineTotal: Decimal;
};
export type DocumentTotals = {
  grossTotal: Decimal; discountTotal: Decimal; taxableTotal: Decimal;
  cgstTotal: Decimal; sgstTotal: Decimal; igstTotal: Decimal; taxTotal: Decimal;
  roundOff: Decimal; grandTotal: Decimal;
};

export function isInterState(supplierStateCode: string, placeOfSupply: string): boolean {
  return supplierStateCode !== placeOfSupply;
}

export function taxOnTaxableValue(taxableValue: DecimalInput, gstRate: DecimalInput, interState: boolean): TaxSplit {
  const value = D(taxableValue);
  const rate = D(gstRate);
  if (interState) {
    return { cgstAmount: new Decimal(0), sgstAmount: new Decimal(0), igstAmount: round2(value.times(rate).div(100)) };
  }
  const half = round2(value.times(rate).div(200));
  return { cgstAmount: half, sgstAmount: half, igstAmount: new Decimal(0) };
}

export function computeLine(
  input: { quantity: DecimalInput; unitPrice: DecimalInput; discountAmount?: DecimalInput; gstRate: DecimalInput; priceIncludesGst?: boolean },
  interState: boolean
): LineAmounts {
  const grossAmount = round2(D(input.quantity).times(D(input.unitPrice)));
  const discountAmount = round2(input.discountAmount ?? 0);
  if (discountAmount.isNegative() || discountAmount.greaterThan(grossAmount)) {
    throw new ValidationError("Discount must be between 0 and the line amount.");
  }
  const amountAfterDiscount = grossAmount.minus(discountAmount);
  if (input.priceIncludesGst) {
    // The entered rate already contains GST: back it out. e.g. 10 x 118 at 18% -> taxable 1000.00, tax 180.00, total 1180.00.
    // Tax is the exact remainder, so taxable + tax always equals the amount the customer pays for the line.
    const taxableValue = round2(amountAfterDiscount.times(100).div(D(input.gstRate).plus(100)));
    const totalTax = amountAfterDiscount.minus(taxableValue);
    const tax: TaxSplit = interState
      ? { cgstAmount: new Decimal(0), sgstAmount: new Decimal(0), igstAmount: totalTax }
      : { cgstAmount: round2(totalTax.div(2)), sgstAmount: totalTax.minus(round2(totalTax.div(2))), igstAmount: new Decimal(0) };
    return { grossAmount, discountAmount, taxableValue, ...tax, lineTotal: amountAfterDiscount };
  }
  const taxableValue = amountAfterDiscount;
  const tax = taxOnTaxableValue(taxableValue, input.gstRate, interState);
  const lineTotal = taxableValue.plus(tax.cgstAmount).plus(tax.sgstAmount).plus(tax.igstAmount);
  return { grossAmount, discountAmount, taxableValue, ...tax, lineTotal };
}

export function computeTotals(
  lines: Array<TaxSplit & { taxableValue: Decimal; grossAmount?: Decimal; discountAmount?: Decimal }>,
): DocumentTotals {
  const taxableTotal = sumDecimals(lines.map((l) => l.taxableValue));
  const cgstTotal = sumDecimals(lines.map((l) => l.cgstAmount));
  const sgstTotal = sumDecimals(lines.map((l) => l.sgstAmount));
  const igstTotal = sumDecimals(lines.map((l) => l.igstAmount));
  const taxTotal = cgstTotal.plus(sgstTotal).plus(igstTotal);
  const amount = taxableTotal.plus(taxTotal);
  const { rounded, roundOff } = roundToRupee(amount);
  return {
    grossTotal: sumDecimals(lines.map((l) => l.grossAmount ?? l.taxableValue)),
    discountTotal: sumDecimals(lines.map((l) => l.discountAmount ?? 0)),
    taxableTotal, cgstTotal, sgstTotal, igstTotal, taxTotal, roundOff, grandTotal: rounded,
  };
}
