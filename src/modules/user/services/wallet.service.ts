// 钱包 service —— 查询钱包余额（课程演示用模拟钱包，非真实支付）。

import { prisma } from '../../../database/db-client';
import type { Result } from '../../../utils/result';
import type { AuthenticatedUser } from '../../../middleware/auth-user';
import type { WalletBalanceDto } from '../dto';

export type WalletError = 'not_found' | 'internal_error';

/**
 * 获取当前登录用户的钱包余额。
 * 钱包在登录时自动创建（initial_balance=DEMO_WALLET_INITIAL_BALANCE），此处只做查询。
 */
export async function getWalletBalance(
  actor: AuthenticatedUser,
): Promise<Result<WalletBalanceDto, WalletError>> {
  try {
    const wallet = await prisma.wallet.findUnique({
      where: { userId: actor.userId },
      select: {
        availableBalance: true,
        frozenBalance: true,
        status: true,
      },
    });

    if (wallet === null) {
      return { ok: false, error: 'not_found' };
    }

    return {
      ok: true,
      value: {
        available_balance: Number(wallet.availableBalance),
        frozen_balance: Number(wallet.frozenBalance),
        status: wallet.status,
      },
    };
  } catch {
    return { ok: false, error: 'internal_error' };
  }
}
