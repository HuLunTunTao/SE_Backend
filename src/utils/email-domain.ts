// 校园邮箱白名单工具。当前仅放行 @cau.edu.cn —— 后续如需扩展白名单，把常量改成数组。

const ALLOWED_EMAIL_DOMAIN = 'cau.edu.cn';
const MAX_EMAIL_LENGTH = 254;

const EMAIL_LOCAL_REGEX = /^[a-z0-9._%+-]+$/u;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isAllowedEduEmail(email: string): boolean {
  if (email.length === 0 || email.length > MAX_EMAIL_LENGTH) {
    return false;
  }

  const atIndex = email.lastIndexOf('@');
  if (atIndex <= 0 || atIndex === email.length - 1) {
    return false;
  }

  const local = email.slice(0, atIndex);
  const domain = email.slice(atIndex + 1);

  if (!EMAIL_LOCAL_REGEX.test(local)) {
    return false;
  }

  return domain === ALLOWED_EMAIL_DOMAIN;
}

export const EMAIL_DOMAIN = ALLOWED_EMAIL_DOMAIN;
