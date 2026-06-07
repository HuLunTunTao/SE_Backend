import { describe, expect, test } from 'bun:test';

const { assertDatabaseResetIsSafe, parseDatabaseName } = await import('./support/api-client');

const safeUrl = 'postgresql://user:secret-password@localhost:5432/swe_test';

describe('database reset guard', () => {
  test('allows explicit reset for clearly named test databases', () => {
    for (const databaseName of ['swe_test', 'foo_test', 'test_foo']) {
      expect(() =>
        assertDatabaseResetIsSafe({
          appEnv: 'test',
          allowReset: 'true',
          databaseUrl: `postgresql://user:password@localhost:5432/${databaseName}`,
        }),
      ).not.toThrow();
    }
  });

  test('rejects non-test APP_ENV', () => {
    expect(() =>
      assertDatabaseResetIsSafe({
        appEnv: 'development',
        allowReset: 'true',
        databaseUrl: safeUrl,
      }),
    ).toThrow('APP_ENV must be "test"');
  });

  test('rejects missing explicit reset confirmation', () => {
    expect(() =>
      assertDatabaseResetIsSafe({
        appEnv: 'test',
        allowReset: undefined,
        databaseUrl: safeUrl,
      }),
    ).toThrow('ALLOW_TEST_DB_RESET must be "true"');
  });

  test('rejects unsafe database names', () => {
    for (const databaseName of ['swe_dev', 'mydatabase', 'postgres']) {
      expect(() =>
        assertDatabaseResetIsSafe({
          appEnv: 'test',
          allowReset: 'true',
          databaseUrl: `postgresql://user:password@localhost:5432/${databaseName}`,
        }),
      ).toThrow('database name must be swe_test');
    }
  });

  test('does not leak URL passwords in errors', () => {
    expect(() =>
      assertDatabaseResetIsSafe({
        appEnv: 'development',
        allowReset: undefined,
        databaseUrl: safeUrl,
      }),
    ).toThrow(/^(?!.*secret-password).*$/u);
  });

  test('parses database name from URL without exposing credentials', () => {
    expect(parseDatabaseName('postgresql://user:password@localhost:5432/foo_test')).toBe(
      'foo_test',
    );
  });
});
