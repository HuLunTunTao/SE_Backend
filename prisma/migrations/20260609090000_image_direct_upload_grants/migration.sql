CREATE TABLE "ImageUploadGrant" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "storageKey" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "confirmedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ImageUploadGrant_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ImageUploadGrant_storageKey_key" ON "ImageUploadGrant"("storageKey");
CREATE INDEX "ImageUploadGrant_userId_createdAt_idx" ON "ImageUploadGrant"("userId", "createdAt");
CREATE INDEX "ImageUploadGrant_expiresAt_confirmedAt_idx" ON "ImageUploadGrant"("expiresAt", "confirmedAt");

ALTER TABLE "ImageUploadGrant"
  ADD CONSTRAINT "ImageUploadGrant_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
