// 邮件投递抽象。当前阶段仅实现 mock 通道（写日志），真实 SMTP/服务商 API 留待上线前接入。
//
// 设计：调用方拿到 Result，路由层把 'send_failed' 折叠成 500 internal_error。
// mock 模式与 WECHAT_MOCK_ENABLED 同样仅供本地开发 / 集成测试使用，
// 生产环境必须保持 EMAIL_MOCK_ENABLED=false（默认值）。

/* eslint-disable @typescript-eslint/require-await -- placeholder real-sender path returns a Result without awaiting yet; will await SMTP in a follow-up PR */

import { EMAIL_SENDER_CONFIG } from '../config/env';
import { logger } from './logger';
import type { Result } from './result';

export type SendEmailError = 'send_failed';

export async function sendVerificationEmail(
  email: string,
  code: string,
): Promise<Result<void, SendEmailError>> {
  if (EMAIL_SENDER_CONFIG.mockEnabled) {
    // 注意：明文 code 进日志仅在 mock 模式发生，禁止在生产收集 mock 日志。
    logger.warn(
      { email, code },
      'Email mock mode active — verification code is being logged instead of sent',
    );
    return { ok: true, value: undefined };
  }

  // TODO: 接入真实 SMTP / 第三方邮件 API（Resend / SendGrid / 阿里云邮件推送等）。
  logger.error({ email }, 'Email sender not configured — refusing to send verification email');
  return { ok: false, error: 'send_failed' };
}
