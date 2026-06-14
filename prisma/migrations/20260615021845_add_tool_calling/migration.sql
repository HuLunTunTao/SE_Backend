-- AlterTable: AiProvider — add tool/stream capability fields
ALTER TABLE "AiProvider" ADD COLUMN "supportsTools" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "AiProvider" ADD COLUMN "supportsParallelTools" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "AiProvider" ADD COLUMN "supportsStream" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable: AiToolExecution
CREATE TABLE "AiToolExecution" (
    "id" SERIAL NOT NULL,
    "runId" INTEGER NOT NULL,
    "toolCallId" TEXT NOT NULL,
    "toolName" TEXT NOT NULL,
    "argumentsJson" JSONB NOT NULL,
    "status" TEXT NOT NULL,
    "resultSummaryJson" JSONB,
    "errorCode" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "durationMs" INTEGER,

    CONSTRAINT "AiToolExecution_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AiToolExecution_runId_toolCallId_key" ON "AiToolExecution"("runId", "toolCallId");
CREATE INDEX "AiToolExecution_runId_startedAt_idx" ON "AiToolExecution"("runId", "startedAt");
CREATE INDEX "AiToolExecution_toolName_status_idx" ON "AiToolExecution"("toolName", "status");

ALTER TABLE "AiToolExecution"
    ADD CONSTRAINT "AiToolExecution_runId_fkey"
    FOREIGN KEY ("runId") REFERENCES "AiAgentRun"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
