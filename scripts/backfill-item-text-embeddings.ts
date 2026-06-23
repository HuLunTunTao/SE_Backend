// 商品文本向量回填脚本
//
/* eslint-disable no-console -- CLI 回填脚本,需向操作者输出执行进度到 stdout */
// 用法：bun run scripts/backfill-item-text-embeddings.ts [--batch-size 20] [--missing-only]
//
// 选项：
//   --batch-size N    每批处理商品数（默认 20）
//   --missing-only    仅回填缺失或 hash 变化的记录
//   --dry-run         只输出将要处理的商品数量，不实际调用 API
//   --start-id N      从指定商品 ID 开始

import { prisma } from '../src/database/db-client';
import { generateEmbedding } from '../src/utils/embedding';
import {
  buildItemText,
  computeContentHash,
} from '../src/modules/ai/services/item-text-embedding.service';
import { logger } from '../src/utils/logger';

interface CliOptions {
  batchSize: number;
  missingOnly: boolean;
  dryRun: boolean;
  startId: number;
}

function parseArgs(): CliOptions {
  const args = process.argv.slice(2);
  const options: CliOptions = { batchSize: 20, missingOnly: false, dryRun: false, startId: 0 };

  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case '--batch-size':
        i += 1;
        options.batchSize = parseInt(args[i]!, 10);
        break;
      case '--missing-only':
        options.missingOnly = true;
        break;
      case '--dry-run':
        options.dryRun = true;
        break;
      case '--start-id':
        i += 1;
        options.startId = parseInt(args[i]!, 10);
        break;
    }
  }

  return options;
}

async function main(): Promise<void> {
  const opts = parseArgs();
  console.log('商品文本向量回填脚本');
  console.log(`  批大小: ${opts.batchSize}`);
  console.log(`  仅缺失: ${opts.missingOnly}`);
  console.log(`  模拟运行: ${opts.dryRun}`);
  console.log(`  起始 ID: ${opts.startId}`);
  console.log('');

  let processed = 0;
  let succeeded = 0;
  let failed = 0;
  let skipped = 0;
  let cursor = opts.startId;

  while (true) {
    const where: Record<string, unknown> = { id: { gt: cursor } };

    const items = await prisma.item.findMany({
      where,
      orderBy: { id: 'asc' },
      take: opts.batchSize,
      select: {
        id: true,
        name: true,
        category: true,
        condition: true,
        description: true,
        tradeLocations: true,
        templateFields: true,
        customFields: true,
      },
    });

    if (items.length === 0) break;

    cursor = items[items.length - 1]!.id;

    for (const item of items) {
      processed += 1;

      const text = buildItemText(item);

      if (text.length === 0) {
        skipped += 1;
        console.log(`  [SKIP] item ${item.id}: empty source text`);
        continue;
      }

      const hash = computeContentHash('embedding-3', 1024, text);

      if (opts.missingOnly) {
        const existing = await prisma.$queryRawUnsafe<{ contentHash: string }[]>(
          `SELECT "contentHash" FROM "ItemTextEmbedding" WHERE "itemId" = $1`,
          item.id,
        );
        if (existing.length > 0 && existing[0]!.contentHash === hash) {
          skipped += 1;
          continue;
        }
      }

      if (opts.dryRun) {
        console.log(
          `  [DRY] item ${item.id}: would embed (${text.length} chars, hash=${hash.slice(0, 12)}…)`,
        );
        succeeded += 1;
        continue;
      }

      const result = await generateEmbedding(text);
      if (!result.ok) {
        failed += 1;
        console.error(`  [FAIL] item ${item.id}: embedding API failed`);
        continue;
      }

      const embedding = result.value.embeddings[0]!;
      const vectorLiteral = `[${embedding.join(',')}]`;

      try {
        await prisma.$executeRawUnsafe(
          `INSERT INTO "ItemTextEmbedding" ("itemId", "embedding", "modelName", "dimensions", "contentHash", "sourceText", "updatedAt")
           VALUES ($1, $2::vector, 'embedding-3', 1024, $3, $4, NOW())
           ON CONFLICT ("itemId") DO UPDATE SET
             "embedding" = EXCLUDED."embedding",
             "modelName" = EXCLUDED."modelName",
             "dimensions" = EXCLUDED."dimensions",
             "contentHash" = EXCLUDED."contentHash",
             "sourceText" = EXCLUDED."sourceText",
             "updatedAt" = EXCLUDED."updatedAt"`,
          item.id,
          vectorLiteral,
          hash,
          text,
        );
        succeeded += 1;
        console.log(
          `  [OK] item ${item.id}: embed dim=${embedding.length}, hash=${hash.slice(0, 12)}…`,
        );
      } catch (err) {
        failed += 1;
        logger.warn({ err, itemId: item.id }, 'Failed to upsert embedding');
        console.error(`  [FAIL] item ${item.id}: DB upsert failed`);
      }
    }

    console.log(`  进度: processed=${processed}, ok=${succeeded}, skip=${skipped}, fail=${failed}`);
  }

  console.log('');
  console.log('回填完成');
  console.log(`  处理: ${processed}`);
  console.log(`  成功: ${succeeded}`);
  console.log(`  跳过: ${skipped}`);
  console.log(`  失败: ${failed}`);

  await prisma.$disconnect();
}

void main();
