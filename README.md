# SE_Backend

Bun + Elysia + TypeScript backend for the course marketplace project.

## Requirements

- Bun
- PostgreSQL
- A YAML runtime config file under `config/`

Install dependencies:

```bash
bun install
```

## Configuration

Runtime configuration is loaded from YAML. `APP_ENV` selects the file:

| `APP_ENV` | Config file |
| --- | --- |
| unset / `development` | `config/config.development.yaml` |
| `test` | `config/config.test.yaml` |
| `production` | `config/config.production.yaml` |

Create a local config from the template:

```bash
cp config/config.example.yaml config/config.development.yaml
```

Then edit `config/config.development.yaml` and fill real values:

- `database.url`: PostgreSQL connection string.
- `auth.jwt.secret`: replace the placeholder before any shared deployment.
- `admin.first.username` / `admin.first.password`: first admin bootstrap credentials.
- `wechat.*`: WeChat mini-program settings. Use `mockEnabled: true` only for local demos/tests.
- `email.mockEnabled`: when `true`, verification codes are not sent through the Go email service.
- `email.service.*`: Go email service connection settings. Production normally uses:

```yaml
email:
  mockEnabled: false
  service:
    baseUrl: http://127.0.0.1:3001
    sharedSecret: replace-with-email-service-jwt-secret
    loginPath: /login
    sendVerificationPath: /send_verfication
    requestTimeoutMs: 5000
```

When `email.mockEnabled=false`, the backend calls `POST /login` with `sharedSecret`, then calls `POST /send_verfication` with the returned token in the raw `Authorization` header. Logs include the full target email and delivery stage, but must not include verification codes, service tokens, or secrets.
- `image.maxBytes`, `image.allowedMimes`, `image.cacheMaxAgeSeconds`: upload constraints.
- `logger.level`: pino log level.

Do not commit real `config/config.development.yaml` or `config/config.production.yaml`. They are ignored by Git. `config/config.test.yaml` and `config/config.example.yaml` should be committed.

## Database And Prisma

Prisma also reads the same YAML config through `prisma.config.ts`, so run Prisma commands with the intended `APP_ENV`.

Development example:

```bash
APP_ENV=development bun --bun run prisma migrate deploy
```

Test config example:

```bash
APP_ENV=test ALLOW_TEST_DB_RESET=true bun --bun run prisma migrate reset --force
```

If `APP_ENV` is omitted, Prisma tries `config/config.development.yaml`. A fresh checkout without that file will fail until you create it from the template.

## Development Server

```bash
APP_ENV=development bun run dev
```

The server listens on `http://localhost:3000` and exposes APIs under `/api/v1`.

## Checks And Tests

### Static checks (no database, no runtime)

```bash
bun run typecheck       # tsc --noEmit
bun run lint            # eslint .
bun run format:check    # prettier --check .
bun run check           # typecheck + lint + format:check — MUST pass before commit/PR
```

### Unit tests (no database)

```bash
bun run test:unit
```

Unit tests live next to source files (`*.service.test.ts`, `*.test.ts` under `src/`).
They use **Bun `mock.module`** to replace the Prisma client with mock functions,
so they run without PostgreSQL in this command:

```bash
bun run test:unit
```

Tests currently total **230 unit tests**. All are fast (< 5 seconds total).

#### Bun mock.module limitation

Bun's `mock.module` is **not fully isolated across test files** — when two test files mock
the same module path (e.g. both mock `db-client`), the last-loaded mock wins for both.
`order.service.test.ts` and `payment.service.test.ts` both mock `'../../../database/db-client'`
and must run in **separate processes**. `bun run test:unit` handles this automatically.

When writing new unit tests that mock `db-client`:

1. Use the existing patterns in `chat/conversation.service.test.ts` or `wallet.service.test.ts`
   as templates.
2. If your test mocks `db-client` and conflicts with another test, isolate it by adding your own
   script line or using `--path-ignore-patterns`.
3. Do **not** run `bun test src/` directly — use `bun run test:unit` instead.

### Integration tests (require PostgreSQL `swe_test` database)

Integration tests reset the configured PostgreSQL database. `resetDatabaseSync()` refuses to
run unless all of these are true:

- `APP_ENV=test`
- `ALLOW_TEST_DB_RESET=true`
- `config/config.test.yaml` database name is `swe_test`, starts with `test_`, or ends with `_test`

The default command is intentionally guarded and will fail before reset unless you explicitly opt in:

```bash
bun run test
```

Run destructive integration tests only after confirming `config/config.test.yaml` points to a disposable test database:

```bash
bun run test:integration
```

### All tests

```bash
bun run test:all         # unit tests + integration tests (requires DB)
```

Focused examples:

```bash
bun test src/modules/user/services/order.service.test.ts
APP_ENV=test ALLOW_TEST_DB_RESET=true bun test tests/email-verification.integration.test.ts
```

## E2E Smoke Scripts

These scripts build the Elysia app in process, use `APP_ENV=test`, and reset the configured test database. Use the `*:reset` scripts only after confirming the test database is disposable.

Positive flow:

```bash
bun run e2e:reset
```

Negative/permission flow:

```bash
bun run e2e:negative:reset
```

Do not point `config/config.test.yaml` at a database containing data you need to keep.
