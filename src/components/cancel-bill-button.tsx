"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cancelBillAction } from "@/actions/bills";
import { callAction } from "@/lib/client/call-action";

/** Cancels a bill. The bill stays on record and its number is never reused. */
export function CancelBillButton({ billId, invoiceNumber, customerName }: { billId: string; invoiceNumber: string; customerName: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  async function cancel() {
    setBusy(true);
    const done = await callAction(cancelBillAction({ billId, reason }));
    setBusy(false);
    if (!done) return;
    setOpen(false);
    toast.success(`Bill ${done.invoiceNumber} cancelled.`);
    router.refresh();
  }

  return (
    <>
      <Button type="button" variant="ghost" size="sm" className="text-destructive" aria-label={`Cancel bill ${invoiceNumber}`} onClick={() => { setReason(""); setOpen(true); }}>Cancel bill</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Cancel bill {invoiceNumber}?</DialogTitle></DialogHeader>
          <div className="space-y-3 text-sm">
            <p>This bill is for <b>{customerName}</b>. Cancelling it:</p>
            <ul className="list-disc space-y-1 pl-5">
              <li>Keeps the bill on record, marked Cancelled. Its number is never used again.</li>
              <li>Puts the stock it took back.</li>
              <li>Removes it from sales, reports and money still to collect.</li>
            </ul>
            <p className="rounded-lg bg-warning/20 p-2.5">A bill with payments must have them refunded first. A bill that already has an e-invoice number or a return is corrected with a return (credit note) instead.</p>
            <label className="block space-y-1 font-medium">Reason
              <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="e.g. wrong customer" />
            </label>
            <div className="grid grid-cols-2 gap-2">
              <Button variant="outline" onClick={() => setOpen(false)}>Keep it</Button>
              <Button variant="destructive" disabled={reason.trim().length < 3 || busy} onClick={cancel}>Cancel this bill</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
