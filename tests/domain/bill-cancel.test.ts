import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "@/lib/db";
import { createBill } from "@/domain/billing";
import { cancelBill } from "@/domain/bill-cancel";
import { recordPayment } from "@/domain/payments";
import { recordReturn } from "@/domain/credit-notes";
import { getCurrentStock } from "@/domain/stock";
import { getOwnerDashboard } from "@/domain/reports";
import { listOutstandingBills } from "@/domain/payments";
import { getSalesReport } from "@/domain/sales-reports";
import { DomainError, ForbiddenError, ValidationError } from "@/lib/errors";
import { istToday } from "@/lib/time";
import { resetDb } from "../helpers/db";
import { addStock, makeBusinessProfile, makeCustomer, makeProduct, makeSeries, makeUser } from "../helpers/factories";

beforeEach(resetDb);

async function world() {
  await makeBusinessProfile();
  await makeSeries("INVOICE");
  await makeSeries("CREDIT_NOTE");
  const owner = await makeUser("OWNER");
  const worker = await makeUser("WORKER");
  const customer = await makeCustomer();
  const item = await makeProduct({ name: "Test candle", unitPrice: "100.00", gstRate: "5.00" });
  await addStock(item.id, "100.00");
  const bill = (key: string, qty = "10") =>
    createBill(owner, { customerId: customer.id, placeOfSupply: "21", idempotencyKey: key, lines: [{ productId: item.id, quantity: qty }] });
  return { owner, worker, customer, item, bill };
}

describe("cancelling a bill", () => {
  it("keeps the bill and its number, never reuses the number, and puts the stock back", async () => {
    const { owner, bill, item } = await world();
    const first = await bill("cancel-bill-0001");
    const second = await bill("cancel-bill-0002");
    await cancelBill(owner, { billId: second.id, reason: "wrong customer" });

    const kept = await prisma.bill.findUniqueOrThrow({ where: { id: second.id } });
    const c = await prisma.billCancellation.findUniqueOrThrow({ where: { billId: kept.id } });
    expect([c.reason, c.cancelledBy]).toEqual(["wrong customer", owner.userId]);
    expect(await prisma.bill.count()).toBe(2);
    expect(String(await getCurrentStock(prisma, item.id))).toBe("90"); // 100 - 10 (first) ; second's 10 came back

    const third = await bill("cancel-bill-0003");
    expect(third.invoiceNumber).not.toBe(second.invoiceNumber);
    expect(third.invoiceNumber).toMatch(/00003$/);
    void first;
  });

  it("drops the bill from dashboard, dues and sales reports", async () => {
    const { owner, bill } = await world();
    const a = await bill("cancel-rep-0001");
    const b = await bill("cancel-rep-0002");
    const before = await getSalesReport(owner, { from: istToday(), to: istToday() });
    await cancelBill(owner, { billId: b.id, reason: "test entry" });
    const after = await getSalesReport(owner, { from: istToday(), to: istToday() });
    expect(before.billCount).toBe(2);
    expect(after.billCount).toBe(1);
    expect((await getOwnerDashboard(owner)).today.billCount).toBe(1);
    expect((await listOutstandingBills(prisma)).map((o) => o.billId)).toEqual([a.id]);
  });

  it("cannot be cancelled twice, by a worker, or without a reason", async () => {
    const { owner, worker, bill } = await world();
    const b = await bill("cancel-rule-0001");
    await expect(cancelBill(worker, { billId: b.id, reason: "x y z" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(cancelBill(owner, { billId: b.id, reason: "" })).rejects.toBeInstanceOf(ValidationError);
    await cancelBill(owner, { billId: b.id, reason: "duplicate" });
    await expect(cancelBill(owner, { billId: b.id, reason: "duplicate" })).rejects.toMatchObject({ code: "ALREADY_CANCELLED" });
  });

  it("is refused while payments are recorded, and works after a full refund", async () => {
    const { owner, bill } = await world();
    const b = await bill("cancel-pay-0001");
    await recordPayment(owner, { billId: b.id, amount: "100", method: "CASH", idempotencyKey: "cancel-pay-p1" });
    await expect(cancelBill(owner, { billId: b.id, reason: "mistake" })).rejects.toMatchObject({ code: "HAS_PAYMENTS" });
    await recordPayment(owner, { billId: b.id, amount: "-100", method: "CASH", idempotencyKey: "cancel-pay-p2" });
    await cancelBill(owner, { billId: b.id, reason: "mistake" });
    expect(await prisma.billCancellation.count({ where: { billId: b.id } })).toBe(1);
  });

  it("is refused for a bill that already has a return or an accepted e-invoice number", async () => {
    const { owner, bill } = await world();
    const returned = await bill("cancel-ret-0001");
    const line = await prisma.billLineItem.findFirstOrThrow({ where: { billId: returned.id } });
    await recordReturn(owner, { billId: returned.id, reason: "damaged", restock: true, lines: [{ billLineItemId: line.id, quantity: "1" }], idempotencyKey: "cancel-ret-r1" });
    await expect(cancelBill(owner, { billId: returned.id, reason: "mistake" })).rejects.toMatchObject({ code: "HAS_RETURNS" });

    const issued = await bill("cancel-irn-0001");
    await prisma.irpSubmission.create({ data: { documentType: "INVOICE", billId: issued.id, status: "ACCEPTED", irn: "x".repeat(64) } });
    await expect(cancelBill(owner, { billId: issued.id, reason: "mistake" })).rejects.toMatchObject({ code: "IRN_ISSUED" });
  });

  it("stops a waiting e-invoice job and blocks returns on the cancelled bill", async () => {
    const { owner, bill } = await world();
    const b = await bill("cancel-irp-0001");
    await prisma.irpSubmission.create({ data: { documentType: "INVOICE", billId: b.id } });
    await cancelBill(owner, { billId: b.id, reason: "mistake" });
    expect((await prisma.irpSubmission.findUniqueOrThrow({ where: { billId: b.id } })).status).toBe("CANCELLED");
    const line = await prisma.billLineItem.findFirstOrThrow({ where: { billId: b.id } });
    await expect(recordReturn(owner, { billId: b.id, reason: "x", restock: true, lines: [{ billLineItemId: line.id, quantity: "1" }], idempotencyKey: "cancel-irp-r1" })).rejects.toBeInstanceOf(DomainError);
  });

  it("never hard-deletes: bills, ledger rows and the cancellation record cannot be removed or edited", async () => {
    const { owner, bill } = await world();
    const b = await bill("cancel-guard-0001");
    await cancelBill(owner, { billId: b.id, reason: "mistake" });
    await expect(prisma.stockLedgerEntry.deleteMany({})).rejects.toThrow(/immutable/);
    await expect(prisma.billCancellation.deleteMany({})).rejects.toThrow(/immutable/);
    await expect(prisma.bill.deleteMany({})).rejects.toThrow(/immutable/);
  });
});
