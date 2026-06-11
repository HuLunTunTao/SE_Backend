CREATE TABLE "ItemFavorite" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "itemId" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ItemFavorite_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ItemFavorite_userId_itemId_key" ON "ItemFavorite"("userId", "itemId");
CREATE INDEX "ItemFavorite_userId_createdAt_idx" ON "ItemFavorite"("userId", "createdAt" DESC);
CREATE INDEX "ItemFavorite_itemId_idx" ON "ItemFavorite"("itemId");

ALTER TABLE "ItemFavorite" ADD CONSTRAINT "ItemFavorite_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ItemFavorite" ADD CONSTRAINT "ItemFavorite_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "Item"("id") ON DELETE CASCADE ON UPDATE CASCADE;
