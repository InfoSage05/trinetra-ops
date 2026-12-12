import { z } from "zod";
import type Decimal from "decimal.js";
import { prisma } from "@/lib/db";
import type { CreditNote, CreditNoteLine } from "@/generated/prisma/client";
import { requireRole, type Session } from "@/lib/auth";
import { DomainError, NotFoundError, ValidationError } from "@/lib/errors";
import { D, ZERO, formatQuantity, round2, toFixed2 } from "@/lib/money";
import { financialYearOf } from "@/lib/time";
import { entityId, idempotencyKey, parseInput, quantity, requiredText } from "@/lib/validation";
import { isUniqueConstraintError } from "@/lib/prisma-errors";
import { computeTotals, isInterState } from "@/domain/tax";
import { allocateNumber } from "@/domain/numbering";
import { requireBusinessProfile } from "@/domain/settings";
import { writeLedgerEntry } from "@/domain/stock";

export const recordReturnSchema = z.object({
  billId: entityId,
  reason: requiredText("Reason", 300),
  restock: z.boolean().default(true),
  lines: z
    .array(z.object({ billLineItemId: entityId, quantity }))
    .min(1, "Choose at least one item to return.")
    .max(100)
    .refine((lines) => new Set(lines.map((l) => l.billLineItemId)).size === lines.length, "Each item can appear only once."),
  idempotencyKey,
});

export type CreatedCreditNote = CreditNote & { lines: CreditNoteLine[] };

export async function recordReturn(session: Session | null, rawInput: unknown): Promise<CreatedCreditNote> {
  requireRole(session, ["OWNER"]);
  const input = parseInput(recordReturnSchema, rawInput);
  const key = `credit-note:${input.idempotencyKey}`;

  const existing = await prisma.creditNote.findUnique({ where: { idempotencyKey: key }, include: { lines: true } });
  if (existing) return existing;

  try {
    return await prisma.$transaction(async (tx) => {
      // Serialise returns per bill so "already returned" can't race.
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "bills" WHERE "id" = ${input.billId} FOR UPDATE`;
      if (locked.length === 0) throw new NotFoundError("Bill");
      const bill = await tx.bill.findUniqueOrThrow({ where: { id: input.billId }, include: { lineItems: true } });
      if (await tx.billCancellation.findUnique({ where: { billId: bill.id } })) throw new DomainError("CANCELLED", `${bill.invoiceNumber} is cancelled, so nothing can be returned on it.`);
      const profile = await requireBusinessProfile(tx);

      const previous = await tx.creditNoteLine.groupBy({
        by: ["billLineItemId"],
        where: { billLineItemId: { in: bill.lineItems.map((l) => l.id) } },
        _sum: { quantity: true, taxableValue: true, cgstAmount: true, sgstAmount: true, igstAmount: true },
      });
      const prev = new Map(previous.map((p) => [p.billLineItemId, {
        qty: D(p._sum.quantity ?? 0), taxable: D(p._sum.taxableValue ?? 0),
        cgst: D(p._sum.cgstAmount ?? 0), sgst: D(p._sum.sgstAmount ?? 0), igst: D(p._sum.igstAmount ?? 0),
      }]));
      const interState = isInterState(bill.supplierStateCode, bill.placeOfSupply);

      const lines = input.lines.map((requested) => {
        const original = bill.lineItems.find((l) => l.id === requested.billLineItemId);
        if (!original) throw new ValidationError("That item is not on this bill.");
        const already = prev.get(original.id) ?? { qty: ZERO, taxable: ZERO, cgst: ZERO, sgst: ZERO, igst: ZERO };
        const returnable = D(original.quantity).minus(already.qty);
        const qty = D(requested.quantity);
        if (qty.greaterThan(returnable)) {
          throw new ValidationError(`Only ${formatQuantity(returnable)} of ${original.productName} can still be returned.`);
        }
        const finalReturn = qty.equals(returnable);
        const taxableValue = finalReturn
          ? D(original.taxableValue).minus(already.taxable) // last return of this line: exact remainder
          : round2(D(original.taxableValue).div(D(original.quantity)).times(qty));
        // Last return reverses exactly the tax that is still outstanding, so credits never exceed what was charged.
        // Earlier returns take their share of what the customer actually paid (the GST-inclusive line total) and
        // split it into taxable value and tax, so a refund can never exceed the price paid for those pieces.
        let tax: { cgstAmount: Decimal; sgstAmount: Decimal; igstAmount: Decimal };
        if (finalReturn) {
          tax = {
            cgstAmount: D(original.cgstAmount).minus(already.cgst),
            sgstAmount: D(original.sgstAmount).minus(already.sgst),
            igstAmount: D(original.igstAmount).minus(already.igst),
          };
        } else {
          const paidShare = round2(D(original.lineTotal).div(D(original.quantity)).times(qty));
          const taxShare = paidShare.minus(taxableValue);
          tax = interState
            ? { cgstAmount: ZERO, sgstAmount: ZERO, igstAmount: taxShare }
            : { cgstAmount: round2(taxShare.div(2)), sgstAmount: taxShare.minus(round2(taxShare.div(2))), igstAmount: ZERO };
        }
        return { original, qty, taxableValue, finalReturn, ...tax, lineTotal: taxableValue.plus(tax.cgstAmount).plus(tax.sgstAmount).plus(tax.igstAmount) };
      });

      const totals = computeTotals(lines);
      // Credit notes carry exact paise. Only the return that completes the whole invoice absorbs the
      // invoice's rupee round-off, so partial returns always add up to exactly the invoice total.
      const completesInvoice = bill.lineItems.every((l) => {
        const requested = lines.find((x) => x.original.id === l.id);
        const done = (prev.get(l.id)?.qty ?? ZERO).plus(requested?.qty ?? ZERO);
        return done.equals(D(l.quantity));
      });
      const exact = totals.taxableTotal.plus(totals.taxTotal);
      let grandTotal = exact;
      if (completesInvoice) {
        const earlier = await tx.creditNote.aggregate({ where: { billId: bill.id }, _sum: { grandTotal: true } });
        grandTotal = D(bill.grandTotal).minus(D(earlier._sum.grandTotal ?? 0));
      }
      const roundOff = grandTotal.minus(exact);
      const financialYear = financialYearOf();
      const creditNoteNumber = await allocateNumber(tx, "CREDIT_NOTE", financialYear);

      const note = await tx.creditNote.create({
        data: {
          creditNoteNumber, financialYear, billId: bill.id, reason: input.reason, restock: input.restock,
          taxableTotal: toFixed2(totals.taxableTotal), cgstTotal: toFixed2(totals.cgstTotal), sgstTotal: toFixed2(totals.sgstTotal),
          igstTotal: toFixed2(totals.igstTotal), taxTotal: toFixed2(totals.taxTotal), roundOff: toFixed2(roundOff),
          grandTotal: toFixed2(grandTotal), createdBy: session.userId, idempotencyKey: key,
          lines: {
            create: lines.map((l) => ({
              billLineItemId: l.original.id, productId: l.original.productId, quantity: toFixed2(l.qty),
              taxableValue: toFixed2(l.taxableValue), cgstAmount: toFixed2(l.cgstAmount), sgstAmount: toFixed2(l.sgstAmount),
              igstAmount: toFixed2(l.igstAmount), lineTotal: toFixed2(l.lineTotal),
            })),
          },
        },
        include: { lines: true },
      });

      if (input.restock) {
        for (const line of note.lines) {
          await writeLedgerEntry(tx, {
            productId: line.productId, quantityDelta: line.quantity, type: "RETURN",
            reason: `Credit note ${creditNoteNumber}`, sourceReference: `credit_note_line:${line.id}`,
            createdBy: session.userId, idempotencyKey: `credit-note-line:${line.id}`,
          });
        }
      }

      if (profile.einvoicingApplicable && bill.customerGstin) {
        await tx.irpSubmission.create({ data: { documentType: "CREDIT_NOTE", creditNoteId: note.id } });
      }
      return note;
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      const winner = await prisma.creditNote.findUnique({ where: { idempotencyKey: key }, include: { lines: true } });
      if (winner) return winner;
    }
    throw error;
  }
}
