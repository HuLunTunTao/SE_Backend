// 校园邮箱白名单工具。规则由 YAML 的 emailVerification.allowedPattern 配置。

import { EMAIL_VERIFICATION_CONFIG } from '../config/env';

const ALLOWED_EMAIL_DOMAIN = 'cau.edu.cn';
const MAX_EMAIL_LENGTH = 254;

const allowedEmailRegex = buildAllowedEmailRegex(EMAIL_VERIFICATION_CONFIG.allowedPattern);

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isAllowedEduEmail(email: string): boolean {
  return isAllowedEduEmailWithPattern(email, allowedEmailRegex);
}

export function isCauEmailDomain(email: string): boolean {
  const normalizedEmail = normalizeEmail(email);
  if (normalizedEmail.length === 0 || normalizedEmail.length > MAX_EMAIL_LENGTH) {
    return false;
  }

  const atIndex = normalizedEmail.lastIndexOf('@');
  if (atIndex <= 0 || atIndex === normalizedEmail.length - 1) {
    return false;
  }

  return normalizedEmail.slice(atIndex + 1) === ALLOWED_EMAIL_DOMAIN;
}

export function isAppealableCauEmail(email: string): boolean {
  return isCauEmailDomain(email) && !isAllowedEduEmail(email);
}

export type EmailVerificationAddressError =
  | 'email_required'
  | 'email_domain_not_allowed'
  | 'email_identity_format_not_allowed';

export function getEmailVerificationAddressError(
  email: string,
): EmailVerificationAddressError | null {
  return getEmailVerificationAddressErrorWithPattern(email, allowedEmailRegex);
}

export function getEmailVerificationAddressErrorWithPattern(
  email: string,
  pattern: RegExp,
): EmailVerificationAddressError | null {
  const normalizedEmail = normalizeEmail(email);
  if (normalizedEmail.length === 0) {
    return 'email_required';
  }
  if (!isCauEmailDomain(normalizedEmail)) {
    return 'email_domain_not_allowed';
  }
  if (!isAllowedEduEmailWithPattern(normalizedEmail, pattern)) {
    return 'email_identity_format_not_allowed';
  }
  return null;
}

export function isAllowedEduEmailWithPattern(email: string, pattern: RegExp): boolean {
  const normalizedEmail = normalizeEmail(email);
  if (normalizedEmail.length === 0 || normalizedEmail.length > MAX_EMAIL_LENGTH) {
    return false;
  }

  pattern.lastIndex = 0;
  return pattern.test(normalizedEmail);
}

export function buildAllowedEmailRegex(pattern: string): RegExp {
  return new RegExp(pattern, 'iu');
}

export const EMAIL_DOMAIN = ALLOWED_EMAIL_DOMAIN;
