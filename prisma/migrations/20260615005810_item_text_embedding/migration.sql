-- ItemTextEmbedding: 商品文本向量索引，固定 1024 维
CREATE TABLE "ItemTextEmbedding" (
    "itemId" INTEGER NOT NULL,
    "embedding" vector(1024) NOT NULL,
    "modelName" TEXT NOT NULL,
    "dimensions" INTEGER NOT NULL DEFAULT 1024,
    "contentHash" TEXT NOT NULL,
    "sourceText" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ItemTextEmbedding_pkey" PRIMARY KEY ("itemId")
);

ALTER TABLE "ItemTextEmbedding"
    ADD CONSTRAINT "ItemTextEmbedding_itemId_fkey"
    FOREIGN KEY ("itemId") REFERENCES "Item"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

-- ItemTextEmbeddingTask: 轻量任务调度，不新增独立常驻 Worker
CREATE TABLE "ItemTextEmbeddingTask" (
    "id" SERIAL NOT NULL,
    "itemId" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "lockedAt" TIMESTAMP(3),
    "leaseUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ItemTextEmbeddingTask_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ItemTextEmbeddingTask_status_check"
        CHECK ("status" IN ('pending', 'processing', 'done', 'failed'))
);

-- 同一商品只允许一个 active 任务
CREATE UNIQUE INDEX "ItemTextEmbeddingTask_one_active_per_item"
    ON "ItemTextEmbeddingTask"("itemId")
    WHERE "status" IN ('pending', 'processing');

CREATE INDEX "ItemTextEmbeddingTask_status_lease_idx"
    ON "ItemTextEmbeddingTask"("status", "leaseUntil", "createdAt");

ALTER TABLE "ItemTextEmbeddingTask"
    ADD CONSTRAINT "ItemTextEmbeddingTask_itemId_fkey"
    FOREIGN KEY ("itemId") REFERENCES "Item"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
