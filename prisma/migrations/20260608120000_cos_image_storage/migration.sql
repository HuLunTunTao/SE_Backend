-- Direct-cutover migration for the course/demo database.
-- Do not apply to a production database with existing Image.bytes data unless a prior
-- backfill has uploaded those bytes to COS and populated storageKey/url/etag.
ALTER TABLE "User" ADD COLUMN "avatarImageId" INTEGER;

ALTER TABLE "Image"
  DROP COLUMN "bytes",
  ADD COLUMN "storageKey" TEXT NOT NULL,
  ADD COLUMN "url" TEXT NOT NULL,
  ADD COLUMN "etag" TEXT,
  ADD COLUMN "deletedAt" TIMESTAMP(3);

ALTER TABLE "Item"
  DROP COLUMN "images",
  ADD COLUMN "imageIds" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[];

CREATE UNIQUE INDEX "Image_storageKey_key" ON "Image"("storageKey");
CREATE INDEX "Image_deletedAt_createdAt_idx" ON "Image"("deletedAt", "createdAt");

ALTER TABLE "User"
  ADD CONSTRAINT "User_avatarImageId_fkey"
  FOREIGN KEY ("avatarImageId") REFERENCES "Image"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
