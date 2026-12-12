import { z } from "zod";
import { prisma } from "@/lib/db";
import { requireRole, type Session } from "@/lib/auth";
import { DomainError, NotFoundError } from "@/lib/errors";
import { D } from "@/lib/money";
import { entityId, parseInput } from "@/lib/validation";
import { writeLedgerEntry } from "@/domain/stock";

/**
 * Cancels a bill. The bill and its number stay on record for good (invoice numbers are never reused and nothing is
 * deleted); the stock it took goes back through new compensating ledger entries, and the bill stops counting in
 * sales, dues and reports.
 *
 * Refused when: the bill is already cancelled; it already has an e-invoice number (IRN) or credit notes (correct those
 * with a return instead); or money has been received against it (refund the payments first).
 */
export async function cancelBill(session: Session | null, rawInput: unknown) {
  requireRole(session, ["OWNER"]);
  const input = parseInput(
    z.object({ billId: entityId, reason: z.string().trim().min(3, "Say why the bill is being cancelled.").max(300) }),
    rawInput
  );

  return prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "bills" WHERE "id" = ${input.billId} FOR UPDATE`;
    if (locked.length === 0) throw new NotFoundError("Bill");
    const bill = await tx.bill.findUniqueOrThrow({
      where: { id: input.billId },
      include: { lineItems: true, cancellation: true, creditNotes: { select: { id: true } }, irpSubmission: true },
    });
    if (bill.cancellation) throw new DomainError("ALREADY_CANCELLED", `${bill.invoiceNumber} is already cancelled.`);
    if (bill.irpSubmission?.status === "ACCEPTED") {
      throw new DomainError("IRN_ISSUED", `${bill.invoiceNumber} already has an e-invoice number, so it cannot be cancelled here. Correct it with a return (credit note) instead.`);
    }
    if (bill.creditNotes.length > 0) {
      throw new DomainError("HAS_RETURNS", `${bill.invoiceNumber} already has a return (credit note), so it cannot be cancelled.`);
    }
    const paid = await tx.paymentLogEntry.aggregate({ where: { billId: bill.id }, _sum: { amount: true } });
    if (D(paid._sum.amount ?? 0).abs().greaterThan(0)) {
      throw new DomainError("HAS_PAYMENTS", `${bill.invoiceNumber} has payments recorded. Refund them first (record a refund for the full amount), then cancel.`);
    }

    for (const line of bill.lineItems) {
      await writeLedgerEntry(tx, {
        productId: line.productId, quantityDelta: D(line.quantity), type: "RETURN",
        reason: `Cancelled invoice ${bill.invoiceNumber}`, sourceReference: `bill_cancel:${line.id}`,
        createdBy: session.userId, idempotencyKey: `bill-cancel:${line.id}`,
      });
    }
    // A waiting e-invoice job must never be sent for a cancelled bill.
    if (bill.irpSubmission) {
      await tx.irpSubmission.update({ where: { id: bill.irpSubmission.id }, data: { status: "CANCELLED", lastError: null } });
    }
    await tx.billCancellation.create({ data: { billId: bill.id, reason: input.reason, cancelledBy: session.userId } });
    return { billId: bill.id, invoiceNumber: bill.invoiceNumber };
  });
}
