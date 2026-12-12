-- Bills are immutable, so a cancellation is a separate append-only row. Bills are cancelled, never deleted: the number stays used and the record stays for audit.
CREATE TABLE "bill_cancellations" (
    "id" TEXT NOT NULL,
    "billId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "cancelledBy" TEXT NOT NULL,
    "cancelledAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "bill_cancellations_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "bill_cancellations_billId_key" ON "bill_cancellations"("billId");
ALTER TABLE "bill_cancellations" ADD CONSTRAINT "bill_cancellations_billId_fkey" FOREIGN KEY ("billId") REFERENCES "bills"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Per-IP failed login log (rate limiting / lockout).
CREATE TABLE "login_failures" (
    "id" TEXT NOT NULL,
    "ip" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "login_failures_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "login_failures_ip_createdAt_idx" ON "login_failures"("ip", "createdAt");

-- Hard deletion of bills is gone, so remove the "discard a test bill" escape hatch from the ledger guard.
CREATE OR REPLACE FUNCTION forbid_ledger_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Rows in % are immutable; append a compensating entry instead', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

-- A cancellation can never be edited or undone.
CREATE TRIGGER bill_cancellations_immutable BEFORE UPDATE OR DELETE ON "bill_cancellations" FOR EACH ROW EXECUTE FUNCTION forbid_ledger_mutation();
