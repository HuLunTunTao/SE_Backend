import { describe, expect, test } from 'bun:test';

process.env['APP_ENV'] = 'test';

const { buildAllowedEmailRegex, isAllowedEduEmail, isAllowedEduEmailWithPattern } =
  await import('./email-domain');

const strictCauEmailPattern = String.raw`^(?:(?:\d{13}|(?:S|B|LS|SY|SZ|ZB|LB|JX|PS|PB|TS|TB|W|GJ|PJ)\d{11})|(?:\d{7}|F[A-E]\d{7}|B\d{10}|J[A-E]\d{7}|Q[A-E]\d{7}))@cau\.edu\.cn$`;

describe('email domain validation', () => {
  test('uses configured pattern with case-insensitive regex matching', () => {
    const pattern = buildAllowedEmailRegex(strictCauEmailPattern);

    expect(isAllowedEduEmailWithPattern('S12345678901@CAU.EDU.CN', pattern)).toBe(true);
    expect(isAllowedEduEmailWithPattern('s12345678901@cau.edu.cn', pattern)).toBe(true);
  });

  test('rejects cau.edu.cn addresses that do not match the configured identity pattern', () => {
    const pattern = buildAllowedEmailRegex(strictCauEmailPattern);

    expect(isAllowedEduEmailWithPattern('meizhining@cau.edu.cn', pattern)).toBe(false);
    expect(isAllowedEduEmailWithPattern('student@gmail.com', pattern)).toBe(false);
  });

  test('keeps current test config behavior for broad cau.edu.cn addresses', () => {
    expect(isAllowedEduEmail('user1@cau.edu.cn')).toBe(true);
  });
});
