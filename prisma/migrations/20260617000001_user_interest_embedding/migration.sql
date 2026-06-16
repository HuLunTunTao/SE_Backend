-- UserInterestEmbedding: 用户兴趣画像向量，用于首页偏好推荐
CREATE TABLE "UserInterestEmbedding" (
    "userId" INTEGER NOT NULL,
    "embedding" vector(1024) NOT NULL,
    "modelName" TEXT NOT NULL,
    "dimensions" INTEGER NOT NULL DEFAULT 1024,
    "contentHash" TEXT NOT NULL,
    "sourceText" TEXT NOT NULL,
    "signalSummary" JSONB,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserInterestEmbedding_pkey" PRIMARY KEY ("userId")
);

ALTER TABLE "UserInterestEmbedding"
    ADD CONSTRAINT "UserInterestEmbedding_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

-- UserInterestEmbeddingTask: 用户兴趣向量生成任务
CREATE TABLE "UserInterestEmbeddingTask" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "lockedAt" TIMESTAMP(3),
    "leaseUntil" TIMESTAMP(3),
    "notBefore" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserInterestEmbeddingTask_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "UserInterestEmbeddingTask_status_check"
        CHECK ("status" IN ('pending', 'processing', 'done', 'failed'))
);

-- 同一用户只允许一个 active 任务
CREATE UNIQUE INDEX "UserInterestEmbeddingTask_one_active_per_user"
    ON "UserInterestEmbeddingTask"("userId")
    WHERE "status" IN ('pending', 'processing');

CREATE INDEX "UserInterestEmbeddingTask_status_lease_idx"
    ON "UserInterestEmbeddingTask"("status", "notBefore", "leaseUntil", "createdAt");

ALTER TABLE "UserInterestEmbeddingTask"
    ADD CONSTRAINT "UserInterestEmbeddingTask_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
