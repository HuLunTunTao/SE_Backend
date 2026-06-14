-- CreateEnum
CREATE TYPE "AiFeature" AS ENUM ('item_suggest', 'user_agent_chat');

-- CreateTable: AiProviderFeature
CREATE TABLE "AiProviderFeature" (
    "id" SERIAL NOT NULL,
    "providerId" INTEGER NOT NULL,
    "feature" "AiFeature" NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiProviderFeature_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AiProviderFeature_providerId_feature_key" ON "AiProviderFeature"("providerId", "feature");

-- CreateTable: AiConversation
CREATE TABLE "AiConversation" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "title" TEXT NOT NULL DEFAULT '新对话',
    "status" TEXT NOT NULL DEFAULT 'active',
    "lastMessageAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "AiConversation_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AiConversation_userId_lastMessageAt_idx" ON "AiConversation"("userId", "lastMessageAt" DESC);
CREATE INDEX "AiConversation_userId_deletedAt_idx" ON "AiConversation"("userId", "deletedAt");

-- CreateTable: AiMessage
CREATE TABLE "AiMessage" (
    "id" SERIAL NOT NULL,
    "conversationId" INTEGER NOT NULL,
    "role" TEXT NOT NULL,
    "contentMarkdown" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "retrievalQuery" TEXT,
    "retrievedItemIds" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "errorCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiMessage_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AiMessage_conversationId_createdAt_idx" ON "AiMessage"("conversationId", "createdAt");

-- CreateTable: AiAgentRun
CREATE TABLE "AiAgentRun" (
    "id" SERIAL NOT NULL,
    "conversationId" INTEGER NOT NULL,
    "userId" INTEGER NOT NULL,
    "requestKey" TEXT NOT NULL,
    "retryOfRunId" INTEGER,
    "userMessageId" INTEGER NOT NULL,
    "assistantMessageId" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "currentNode" TEXT,
    "stateJson" JSONB,
    "errorCode" TEXT,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiAgentRun_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AiAgentRun_userId_requestKey_key" ON "AiAgentRun"("userId", "requestKey");
CREATE UNIQUE INDEX "AiAgentRun_one_active_per_conversation" ON "AiAgentRun"("conversationId") WHERE "status" IN ('queued', 'running');
CREATE INDEX "AiAgentRun_conversationId_createdAt_idx" ON "AiAgentRun"("conversationId", "createdAt" DESC);

-- CreateTable: AiAgentRunEvent
CREATE TABLE "AiAgentRunEvent" (
    "id" SERIAL NOT NULL,
    "runId" INTEGER NOT NULL,
    "seq" INTEGER NOT NULL,
    "node" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "meta" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiAgentRunEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AiAgentRunEvent_runId_seq_key" ON "AiAgentRunEvent"("runId", "seq");

-- CreateTable: AiRateLimitBucket
CREATE TABLE "AiRateLimitBucket" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "bucketType" TEXT NOT NULL,
    "bucketStart" TIMESTAMP(3) NOT NULL,
    "requestCount" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiRateLimitBucket_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AiRateLimitBucket_userId_bucketType_bucketStart_key" ON "AiRateLimitBucket"("userId", "bucketType", "bucketStart");
CREATE INDEX "AiRateLimitBucket_bucketStart_idx" ON "AiRateLimitBucket"("bucketStart");

-- AddForeignKey: AiProviderFeature → AiProvider
ALTER TABLE "AiProviderFeature" ADD CONSTRAINT "AiProviderFeature_providerId_fkey"
    FOREIGN KEY ("providerId") REFERENCES "AiProvider"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: AiConversation → User
ALTER TABLE "AiConversation" ADD CONSTRAINT "AiConversation_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: AiMessage → AiConversation
ALTER TABLE "AiMessage" ADD CONSTRAINT "AiMessage_conversationId_fkey"
    FOREIGN KEY ("conversationId") REFERENCES "AiConversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: AiAgentRun → AiConversation
ALTER TABLE "AiAgentRun" ADD CONSTRAINT "AiAgentRun_conversationId_fkey"
    FOREIGN KEY ("conversationId") REFERENCES "AiConversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: AiAgentRun → User
ALTER TABLE "AiAgentRun" ADD CONSTRAINT "AiAgentRun_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: AiAgentRun → AiAgentRun (retry chain)
ALTER TABLE "AiAgentRun" ADD CONSTRAINT "AiAgentRun_retryOfRunId_fkey"
    FOREIGN KEY ("retryOfRunId") REFERENCES "AiAgentRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey: AiAgentRun → AiMessage (user message)
ALTER TABLE "AiAgentRun" ADD CONSTRAINT "AiAgentRun_userMessageId_fkey"
    FOREIGN KEY ("userMessageId") REFERENCES "AiMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: AiAgentRun → AiMessage (assistant message)
ALTER TABLE "AiAgentRun" ADD CONSTRAINT "AiAgentRun_assistantMessageId_fkey"
    FOREIGN KEY ("assistantMessageId") REFERENCES "AiMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: AiAgentRunEvent → AiAgentRun
ALTER TABLE "AiAgentRunEvent" ADD CONSTRAINT "AiAgentRunEvent_runId_fkey"
    FOREIGN KEY ("runId") REFERENCES "AiAgentRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: AiRateLimitBucket → User
ALTER TABLE "AiRateLimitBucket" ADD CONSTRAINT "AiRateLimitBucket_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
