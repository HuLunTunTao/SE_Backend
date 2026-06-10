// 对账辅助函数 —— 校验钱包余额、托管金额和流水的一致性。
// 这些是只读诊断工具，仅供管理员审计或测试使用。

import { prisma } from '../database/db-client';

export interface WalletReconciliationResult {
  userId: number;
  /** wallet.availableBalance + wallet.frozenBalance */
  walletTotal: number;
  /** sum(walletTransaction.amount) per type */
  txnPaymentHold: number;
  txnSettlement: number;
  txnRefund: number;
  txnAdminAdjust: number;
  /** 理论余额：payment_hold 为扣款，settlement/refund/admin_adjust 为入账 */
  expectedAvailable: number;
  /** 是否通过校验 */
  ok: boolean;
  /** 差异（分） */
  diff: number;
}

export interface EscrowReconciliationResult {
  orderId: number;
  escrowStatus: string;
  escrowAmount: number;
  orderStatus: string;
  orderPriceAtOrder: number | null;
  walletTxnType: string | null;
  walletTxnAmount: number | null;
  /** 是否通过一致性校验 */
  ok: boolean;
  issue: string | null;
}

/**
 * 校验单个用户钱包余额与流水总额的一致性。
 * 规则：availableBalance = sum of inbound txns - sum of outbound txns
 *   - outflow: payment_hold
 *   - inflow: settlement, refund, admin_adjust
 */
export async function reconcileWallet(userId: number): Promise<WalletReconciliationResult> {
  const wallet = await prisma.wallet.findUnique({
    where: { userId },
    select: { availableBalance: true, frozenBalance: true },
  });

  const txns = await prisma.walletTransaction.findMany({
    where: { walletUserId: userId },
    select: { type: true, amount: true },
  });

  const walletTotal = wallet === null ? 0 : wallet.availableBalance + wallet.frozenBalance;

  let txnPaymentHold = 0;
  let txnSettlement = 0;
  let txnRefund = 0;
  let txnAdminAdjust = 0;

  for (const txn of txns) {
    switch (txn.type) {
      case 'payment_hold':
        txnPaymentHold += txn.amount;
        break;
      case 'settlement':
        txnSettlement += txn.amount;
        break;
      case 'refund':
        txnRefund += txn.amount;
        break;
      case 'admin_adjust':
        txnAdminAdjust += txn.amount;
        break;
    }
  }

  const expectedAvailable = txnSettlement + txnRefund + txnAdminAdjust - txnPaymentHold;
  const diff = (wallet?.availableBalance ?? 0) - expectedAvailable;

  return {
    userId,
    walletTotal,
    txnPaymentHold,
    txnSettlement,
    txnRefund,
    txnAdminAdjust,
    expectedAvailable,
    ok: diff === 0,
    diff,
  };
}

/**
 * 校验单个订单托管账户与订单状态、支付流水的一致性。
 */
export async function reconcileEscrow(orderId: number): Promise<EscrowReconciliationResult> {
  const escrow = await prisma.escrowAccount.findUnique({
    where: { orderId },
    select: { amount: true, status: true },
  });

  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: { status: true, priceAtOrder: true },
  });

  if (escrow === null) {
    return {
      orderId,
      escrowStatus: 'none',
      escrowAmount: 0,
      orderStatus: order?.status ?? 'unknown',
      orderPriceAtOrder: order?.priceAtOrder ?? null,
      walletTxnType: null,
      walletTxnAmount: null,
      ok: order === null || order.status === 'pending_payment',
      issue: order === null ? null : order.status === 'pending_payment' ? null : 'missing_escrow',
    };
  }

  const paymentTxn = await prisma.walletTransaction.findFirst({
    where: { orderId, type: 'payment_hold' },
    select: { type: true, amount: true },
  });

  const issues: string[] = [];

  if (order !== null && order.priceAtOrder !== null && escrow.amount !== order.priceAtOrder) {
    issues.push('escrow_amount_mismatch_price');
  }

  if (escrow.status === 'held' && paymentTxn === null) {
    issues.push('held_escrow_without_payment_txn');
  }

  return {
    orderId,
    escrowStatus: escrow.status,
    escrowAmount: escrow.amount,
    orderStatus: order?.status ?? 'unknown',
    orderPriceAtOrder: order?.priceAtOrder ?? null,
    walletTxnType: paymentTxn?.type ?? null,
    walletTxnAmount: paymentTxn?.amount ?? null,
    ok: issues.length === 0,
    issue: issues.length > 0 ? issues.join('; ') : null,
  };
}
