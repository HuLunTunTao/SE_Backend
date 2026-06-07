-- Add item reserved state for order locking.
ALTER TYPE "ItemStatus" ADD VALUE IF NOT EXISTS 'reserved';

-- Replace the old light order enum with the simulated escrow order enum.
ALTER TABLE "Order" ALTER COLUMN "status" DROP DEFAULT;
ALTER TYPE "OrderStatus" RENAME TO "OrderStatus_old";
CREATE TYPE "OrderStatus" AS ENUM (
    'pending_payment',
    'escrowed',
    'shipped',
    'disputed',
    'completed',
    'cancelled',
    'refunded',
    'closed'
);
ALTER TABLE "Order"
    ALTER COLUMN "status" TYPE "OrderStatus"
    USING (
        CASE "status"::text
            WHEN 'pending' THEN 'pending_payment'
            WHEN 'trading' THEN 'escrowed'
            ELSE "status"::text
        END
    )::"OrderStatus";
ALTER TABLE "Order" ALTER COLUMN "status" SET DEFAULT 'pending_payment';
DROP TYPE "OrderStatus_old";

-- Simulated wallet and escrow enums.
CREATE TYPE "WalletStatus" AS ENUM ('normal', 'frozen');
CREATE TYPE "WalletTransactionType" AS ENUM ('payment_hold', 'settlement', 'refund', 'admin_adjust');
CREATE TYPE "EscrowStatus" AS ENUM ('held', 'released', 'refunded', 'frozen', 'closed');

-- Order price snapshot used by wallet debit and escrow amount.
ALTER TABLE "Order" ADD COLUMN "priceAtOrder" DECIMAL(10,2);
UPDATE "Order"
SET "priceAtOrder" = "Item"."price"
FROM "Item"
WHERE "Order"."itemId" = "Item"."id" AND "Order"."priceAtOrder" IS NULL;

-- Simulated wallet. Course demo users start with 1000, not real money.
-- This migration is a historical database artifact and cannot reference the TS
-- DEMO_WALLET_INITIAL_BALANCE constant used by runtime code.
CREATE TABLE "Wallet" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "availableBalance" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "frozenBalance" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "status" "WalletStatus" NOT NULL DEFAULT 'normal',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Wallet_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Wallet_userId_key" ON "Wallet"("userId");
ALTER TABLE "Wallet" ADD CONSTRAINT "Wallet_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
INSERT INTO "Wallet" ("userId", "availableBalance", "frozenBalance", "status", "updatedAt")
SELECT "id", 1000.00, 0.00, 'normal', CURRENT_TIMESTAMP
FROM "User"
ON CONFLICT ("userId") DO NOTHING;

-- Wallet ledger. walletUserId intentionally references Wallet.userId.
CREATE TABLE "WalletTransaction" (
    "id" SERIAL NOT NULL,
    "walletUserId" INTEGER NOT NULL,
    "orderId" INTEGER,
    "type" "WalletTransactionType" NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,
    "balanceAfter" DECIMAL(10,2) NOT NULL,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WalletTransaction_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "WalletTransaction_walletUserId_idx" ON "WalletTransaction"("walletUserId");
CREATE INDEX "WalletTransaction_orderId_idx" ON "WalletTransaction"("orderId");
ALTER TABLE "WalletTransaction" ADD CONSTRAINT "WalletTransaction_walletUserId_fkey" FOREIGN KEY ("walletUserId") REFERENCES "Wallet"("userId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "WalletTransaction" ADD CONSTRAINT "WalletTransaction_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Simulated escrow account. This is not a real payment account.
CREATE TABLE "EscrowAccount" (
    "id" SERIAL NOT NULL,
    "orderId" INTEGER NOT NULL,
    "buyerId" INTEGER NOT NULL,
    "sellerId" INTEGER NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,
    "status" "EscrowStatus" NOT NULL DEFAULT 'held',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EscrowAccount_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "EscrowAccount_orderId_key" ON "EscrowAccount"("orderId");
CREATE INDEX "EscrowAccount_buyerId_idx" ON "EscrowAccount"("buyerId");
CREATE INDEX "EscrowAccount_sellerId_idx" ON "EscrowAccount"("sellerId");
ALTER TABLE "EscrowAccount" ADD CONSTRAINT "EscrowAccount_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Best-effort item state alignment for pre-existing active orders.
UPDATE "Item"
SET "status" = 'reserved'
FROM "Order"
WHERE "Order"."itemId" = "Item"."id"
  AND "Order"."status" = 'pending_payment'
  AND "Item"."status" = 'on_sale';

UPDATE "Item"
SET "status" = 'trading'
FROM "Order"
WHERE "Order"."itemId" = "Item"."id"
  AND "Order"."status" IN ('escrowed', 'shipped', 'disputed')
  AND "Item"."status" IN ('on_sale', 'reserved');
