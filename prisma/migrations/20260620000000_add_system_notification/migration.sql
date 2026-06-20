-- CreateTable
CREATE TABLE "SystemNotification" (
    "id" SERIAL NOT NULL,
    "recipientId" INTEGER NOT NULL,
    "event" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "itemId" INTEGER,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SystemNotification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SystemNotification_recipientId_createdAt_idx" ON "SystemNotification"("recipientId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "SystemNotification_recipientId_readAt_idx" ON "SystemNotification"("recipientId", "readAt");

-- AddForeignKey
ALTER TABLE "SystemNotification" ADD CONSTRAINT "SystemNotification_recipientId_fkey" FOREIGN KEY ("recipientId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SystemNotification" ADD CONSTRAINT "SystemNotification_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "Item"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ─────────────────────────────────────────────────────────────────────────────
-- 脏数据清理：删除"管理员当成 User"那个 bug 产生的 admin↔卖家错误会话。
-- 这类会话唯一键为 (adminId, sellerId, itemId)，只承载过商品审核系统消息
-- (item_approved / item_rejected / item_off_shelf)，与真实 buyer-seller 会话键不同。
-- 整条删除会话即可，其 Message 经 Message.conversationId 外键 (onDelete: Cascade) 连带删除。
-- ─────────────────────────────────────────────────────────────────────────────
DELETE FROM "Conversation" c
WHERE EXISTS (
  SELECT 1 FROM "Message" m
  WHERE m."conversationId" = c."id"
    AND m."kind" = 'system'
    AND m."systemEvent" IN ('item_approved', 'item_rejected', 'item_off_shelf')
);
