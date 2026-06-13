CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE "ItemImageEmbedding" (
  "id" SERIAL NOT NULL,
  "itemId" INTEGER NOT NULL,
  "imageId" INTEGER NOT NULL,
  "embedding" vector(512) NOT NULL,
  "modelProfile" TEXT NOT NULL,
  "modelSha256" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "ItemImageEmbedding_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ItemImageEmbedding_itemId_modelProfile_modelSha256_key"
  ON "ItemImageEmbedding"("itemId", "modelProfile", "modelSha256");
CREATE INDEX "ItemImageEmbedding_imageId_idx" ON "ItemImageEmbedding"("imageId");

ALTER TABLE "ItemImageEmbedding"
  ADD CONSTRAINT "ItemImageEmbedding_itemId_fkey"
  FOREIGN KEY ("itemId") REFERENCES "Item"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ItemImageEmbedding"
  ADD CONSTRAINT "ItemImageEmbedding_imageId_fkey"
  FOREIGN KEY ("imageId") REFERENCES "Image"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ImageSearchTask" (
  "id" SERIAL NOT NULL,
  "taskType" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "imageId" INTEGER NOT NULL,
  "itemId" INTEGER,
  "requesterId" INTEGER,
  "embedding" vector(512),
  "modelProfile" TEXT NOT NULL,
  "modelSha256" TEXT NOT NULL,
  "error" TEXT,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "lockedAt" TIMESTAMP(3),
  "leaseUntil" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "ImageSearchTask_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ImageSearchTask_taskType_check" CHECK ("taskType" IN ('index_item', 'query')),
  CONSTRAINT "ImageSearchTask_status_check" CHECK ("status" IN ('pending', 'running', 'done', 'failed')),
  CONSTRAINT "ImageSearchTask_index_item_requires_item_check"
    CHECK ("taskType" <> 'index_item' OR "itemId" IS NOT NULL),
  CONSTRAINT "ImageSearchTask_query_requires_requester_check"
    CHECK ("taskType" <> 'query' OR "requesterId" IS NOT NULL)
);

CREATE INDEX "ImageSearchTask_status_lease_idx" ON "ImageSearchTask"("status", "leaseUntil", "createdAt");
CREATE INDEX "ImageSearchTask_imageId_idx" ON "ImageSearchTask"("imageId");
CREATE INDEX "ImageSearchTask_itemId_idx" ON "ImageSearchTask"("itemId");
CREATE INDEX "ImageSearchTask_requesterId_idx" ON "ImageSearchTask"("requesterId");

ALTER TABLE "ImageSearchTask"
  ADD CONSTRAINT "ImageSearchTask_imageId_fkey"
  FOREIGN KEY ("imageId") REFERENCES "Image"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ImageSearchTask"
  ADD CONSTRAINT "ImageSearchTask_itemId_fkey"
  FOREIGN KEY ("itemId") REFERENCES "Item"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ImageSearchTask"
  ADD CONSTRAINT "ImageSearchTask_requesterId_fkey"
  FOREIGN KEY ("requesterId") REFERENCES "User"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
