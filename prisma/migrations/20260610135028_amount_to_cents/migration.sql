/*
  Warnings:

  - You are about to alter the column `amount` on the `EscrowAccount` table. The data in that column could be lost. The data in that column will be cast from `Decimal(10,2)` to `Integer`.
  - You are about to alter the column `price` on the `Item` table. The data in that column could be lost. The data in that column will be cast from `Decimal(10,2)` to `Integer`.
  - You are about to drop the column `closedReason` on the `Order` table. All the data in the column will be lost.
  - You are about to alter the column `priceAtOrder` on the `Order` table. The data in that column could be lost. The data in that column will be cast from `Decimal(10,2)` to `Integer`.
  - You are about to alter the column `availableBalance` on the `Wallet` table. The data in that column could be lost. The data in that column will be cast from `Decimal(10,2)` to `Integer`.
  - You are about to alter the column `frozenBalance` on the `Wallet` table. The data in that column could be lost. The data in that column will be cast from `Decimal(10,2)` to `Integer`.
  - You are about to alter the column `amount` on the `WalletTransaction` table. The data in that column could be lost. The data in that column will be cast from `Decimal(10,2)` to `Integer`.
  - You are about to alter the column `balanceAfter` on the `WalletTransaction` table. The data in that column could be lost. The data in that column will be cast from `Decimal(10,2)` to `Integer`.

*/
-- AlterTable
ALTER TABLE "EscrowAccount" ALTER COLUMN "amount" SET DATA TYPE INTEGER;

-- AlterTable
ALTER TABLE "Item" ADD COLUMN     "customFields" JSONB,
ADD COLUMN     "offShelfPreviousStatus" TEXT,
ADD COLUMN     "offShelfReason" TEXT,
ADD COLUMN     "templateFields" JSONB,
ALTER COLUMN "price" SET DEFAULT 0,
ALTER COLUMN "price" SET DATA TYPE INTEGER,
ALTER COLUMN "imageIds" DROP DEFAULT;

-- AlterTable
ALTER TABLE "Order" DROP COLUMN "closedReason",
ADD COLUMN     "bargainNote" TEXT,
ADD COLUMN     "disputeDescription" TEXT,
ADD COLUMN     "disputeEvidenceImageIds" INTEGER[],
ADD COLUMN     "disputeReason" TEXT,
ADD COLUMN     "disputeResult" TEXT,
ADD COLUMN     "endReason" TEXT,
ADD COLUMN     "handoverLocation" TEXT,
ADD COLUMN     "handoverMethod" TEXT,
ADD COLUMN     "proposedPrice" INTEGER,
ADD COLUMN     "quantity" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "remark" TEXT,
ADD COLUMN     "sellerNote" TEXT,
ADD COLUMN     "shippedAt" TIMESTAMP(3),
ADD COLUMN     "shippingEvidenceImageIds" INTEGER[],
ADD COLUMN     "shippingLocation" TEXT,
ADD COLUMN     "shippingMethod" TEXT,
ADD COLUMN     "shippingNote" TEXT,
ALTER COLUMN "priceAtOrder" SET DATA TYPE INTEGER;

-- AlterTable
ALTER TABLE "Report" ADD COLUMN     "evidenceImageIds" INTEGER[],
ADD COLUMN     "reportType" TEXT;

-- AlterTable
ALTER TABLE "Wallet" ALTER COLUMN "availableBalance" SET DEFAULT 0,
ALTER COLUMN "availableBalance" SET DATA TYPE INTEGER,
ALTER COLUMN "frozenBalance" SET DEFAULT 0,
ALTER COLUMN "frozenBalance" SET DATA TYPE INTEGER;

-- AlterTable
ALTER TABLE "WalletTransaction" ALTER COLUMN "amount" SET DATA TYPE INTEGER,
ALTER COLUMN "balanceAfter" SET DATA TYPE INTEGER;

-- CreateTable
CREATE TABLE "Review" (
    "id" SERIAL NOT NULL,
    "orderId" INTEGER NOT NULL,
    "buyerId" INTEGER NOT NULL,
    "sellerId" INTEGER NOT NULL,
    "descriptionScore" INTEGER NOT NULL,
    "communicationScore" INTEGER NOT NULL,
    "fulfillmentScore" INTEGER NOT NULL,
    "content" TEXT NOT NULL,
    "hiddenAt" TIMESTAMP(3),
    "hiddenByAdminId" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Review_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Review_orderId_key" ON "Review"("orderId");

-- CreateIndex
CREATE INDEX "Review_buyerId_idx" ON "Review"("buyerId");

-- CreateIndex
CREATE INDEX "Review_sellerId_idx" ON "Review"("sellerId");

-- AddForeignKey
ALTER TABLE "Review" ADD CONSTRAINT "Review_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Review" ADD CONSTRAINT "Review_buyerId_fkey" FOREIGN KEY ("buyerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Review" ADD CONSTRAINT "Review_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Review" ADD CONSTRAINT "Review_hiddenByAdminId_fkey" FOREIGN KEY ("hiddenByAdminId") REFERENCES "Admin"("id") ON DELETE SET NULL ON UPDATE CASCADE;
