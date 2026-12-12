"use server";
import { revalidatePath } from "next/cache";
import { runAction } from "@/lib/action-result";
import { getSession } from "@/lib/session";
import { createBill, previewBill } from "@/domain/billing";
import { submitIrpForBill } from "@/domain/irp";

export async function previewBillAction(draft: unknown) {
  return runAction(async () => previewBill(await getSession(), draft));
}

export async function createBillAction(input: unknown) {
  return runAction(async () => {
    const bill = await createBill(await getSession(), input);
    // Send the e-invoice now if one is due; if it fails it stays queued for the nightly retry.
    await submitIrpForBill(bill.id);
    for (const path of ["/bills", "/inventory", "/inventory/counts", "/dashboard"]) revalidatePath(path);
    for (const line of bill.lineItems) revalidatePath(`/inventory/${line.productId}`);
    return { id: bill.id, invoiceNumber: bill.invoiceNumber, stockUpdated: true };
  });
}
