-- Persist operation-log metadata used for audit context.
ALTER TABLE "AdminOperationLog" ADD COLUMN "meta" JSONB;

-- Persist admin close reasons returned by order detail DTOs.
ALTER TABLE "Order" ADD COLUMN "closedReason" TEXT;
