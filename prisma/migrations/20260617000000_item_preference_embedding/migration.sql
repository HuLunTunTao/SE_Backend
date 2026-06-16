-- ItemPreferenceEmbedding: 商品兴趣匹配向量，用于偏好推荐
CREATE TABLE "ItemPreferenceEmbedding" (
    "itemId" INTEGER NOT NULL,
    "embedding" vector(1024) NOT NULL,
    "modelName" TEXT NOT NULL,
    "dimensions" INTEGER NOT NULL DEFAULT 1024,
    "contentHash" TEXT NOT NULL,
    "sourceText" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ItemPreferenceEmbedding_pkey" PRIMARY KEY ("itemId")
);

ALTER TABLE "ItemPreferenceEmbedding"
    ADD CONSTRAINT "ItemPreferenceEmbedding_itemId_fkey"
    FOREIGN KEY ("itemId") REFERENCES "Item"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

-- ItemPreferenceEmbeddingTask: 偏好向量生成任务
CREATE TABLE "ItemPreferenceEmbeddingTask" (
    "id" SERIAL NOT NULL,
    "itemId" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "lockedAt" TIMESTAMP(3),
    "leaseUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ItemPreferenceEmbeddingTask_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ItemPreferenceEmbeddingTask_status_check"
        CHECK ("status" IN ('pending', 'processing', 'done', 'failed'))
);

-- 同一商品只允许一个 active 任务
CREATE UNIQUE INDEX "ItemPreferenceEmbeddingTask_one_active_per_item"
    ON "ItemPreferenceEmbeddingTask"("itemId")
    WHERE "status" IN ('pending', 'processing');

CREATE INDEX "ItemPreferenceEmbeddingTask_status_lease_idx"
    ON "ItemPreferenceEmbeddingTask"("status", "leaseUntil", "createdAt");

ALTER TABLE "ItemPreferenceEmbeddingTask"
    ADD CONSTRAINT "ItemPreferenceEmbeddingTask_itemId_fkey"
    FOREIGN KEY ("itemId") REFERENCES "Item"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
