CREATE TYPE "VerificationAppealStatus" AS ENUM ('pending', 'approved', 'rejected');

ALTER TABLE "ImageUploadGrant"
  ADD COLUMN "purpose" TEXT NOT NULL DEFAULT 'default';

CREATE TABLE "VerificationAppeal" (
  "id" SERIAL NOT NULL,
  "userId" INTEGER NOT NULL,
  "email" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "evidenceImageIds" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[],
  "status" "VerificationAppealStatus" NOT NULL DEFAULT 'pending',
  "handledByAdminId" INTEGER,
  "handledAt" TIMESTAMP(3),
  "adminNote" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "VerificationAppeal_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "VerificationAppeal_userId_status_idx" ON "VerificationAppeal"("userId", "status");
CREATE INDEX "VerificationAppeal_email_idx" ON "VerificationAppeal"("email");
CREATE INDEX "VerificationAppeal_status_createdAt_idx" ON "VerificationAppeal"("status", "createdAt");

ALTER TABLE "VerificationAppeal"
  ADD CONSTRAINT "VerificationAppeal_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "VerificationAppeal"
  ADD CONSTRAINT "VerificationAppeal_handledByAdminId_fkey"
  FOREIGN KEY ("handledByAdminId") REFERENCES "Admin"("id") ON DELETE SET NULL ON UPDATE CASCADE;
