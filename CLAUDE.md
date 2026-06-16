# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## AI GUIDELINES

- everytime you start a mission, use **auggie-mcp** to know the codebase and its conventions. This will help you write code that fits well with the existing codebase and follows the team's conventions.

## Worktree Convention

When isolation is needed, create git worktrees under the shared project directory:

```bash
git worktree add -b <branch-name> /Users/hltt/projects/SWE_Project/code/worktree/backend-<task> develop
```

Remove when done:

```bash
git worktree remove /Users/hltt/projects/SWE_Project/code/worktree/backend-<task>
```

See also: `/Users/hltt/projects/SWE_Project/code/CLAUDE.md#worktree-convention`

## Runtime & Commands

Runtime is **Bun + Elysia**. There is no separate build step; `bun run dev` executes `src/index.ts` directly via Bun with `--watch`.

```bash
bun install          # install deps
bun run dev          # start dev server on :3000, watch mode
bun run typecheck    # tsc --noEmit (strict mode, see tsconfig.json)
bun run lint         # eslint .
bun run lint:fix     # auto-fix lint
bun run format       # prettier --write .
bun run format:check # prettier --check .
bun run check        # typecheck + lint + format:check — MUST pass before any commit/PR
```

### Testing

Three test tiers:

```bash
bun run check           # static: typecheck + lint + format:check — MUST pass before commit
bun run test:unit       # 248 unit tests, no DB, < 5 s — fast regression check
bun run test            # integration tests, requires PostgreSQL swe_test, destructive reset
bun run test:all        # unit + integration
```

#### Unit test patterns

Unit tests live next to source files (`src/**/*.test.ts`). They use **Bun `mock.module`** to
replace the Prisma client (and other services) with mock functions. See these files as templates:

| Reference                                           | Pattern demonstrated                          |
| --------------------------------------------------- | --------------------------------------------- |
| `src/utils/prohibited-words.test.ts`                | Pure function, no mock needed                 |
| `src/modules/user/services/wallet.service.test.ts`  | Simple Prisma mock                            |
| `src/modules/user/services/order.service.test.ts`   | Complex mock with $transaction + dependencies |
| `src/modules/user/services/payment.service.test.ts` | Decimal mock + $transaction + service deps    |

Core mock pattern:

```typescript
import { beforeEach, describe, expect, mock, test } from 'bun:test';

// 1. Create mock functions
const findUniqueMock = mock((): Promise<...> => Promise.resolve(...));

// 2. Replace module BEFORE import
await mock.module('../../../database/db-client', () => ({
  prisma: { tableName: { findUnique: findUniqueMock } },
}));

// 3. Dynamic import service under test
const { functionUnderTest } = await import('./some.service');

// 4. Reset in beforeEach
beforeEach(() => { findUniqueMock.mockReset(); /* reset defaults */ });

// 5. Test verifies return value AND mock call parameters
test('...', async () => {
  const result = await functionUnderTest(actor, input);
  expect(result).toEqual({ ok: true, value: ... });
  expect(findUniqueMock).toHaveBeenCalledWith({ where: ... });
});
```

#### Bun mock.module caveat

Bun `mock.module` is **not fully isolated across files**. Two test files mocking the same
module path will conflict — the last-loaded mock wins. `order.service.test.ts` and
`payment.service.test.ts` both mock `db-client` and must run in separate processes.
Always use `bun run test:unit` instead of `bun test src/`.

#### Integration tests

`bun run test` is wired to the integration test suite under `tests/`. It resets the configured
PostgreSQL database through Prisma migrations, so do not run it unless the local test database
is intentionally available and reset is acceptable.

Prisma commands must be run through Bun: `bun --bun run prisma <command>` (see `prisma.config.ts`).

## Branch And Trust Baseline

- The trusted implementation baseline is `develop`.
- As of 2026-06-07, large simulated wallet/escrow/order-state implementation commits were moved to the `try` branch because they are not trusted enough for review.
- Treat `try` as an experiment/reference only. Do not assume its schema, migrations, generated client, services, routes, tests, or scripts are correct.
- Do not restore or cherry-pick `try` in bulk. If behavior from `try` is needed, re-read `develop`, compare with `docs/spec/`, and rebuild it as small commits with focused verification.
- When reporting work, explicitly distinguish Spec target, `develop` implementation, and `try` experiments.

## High-Level Architecture

### Request flow & framework idioms

- Entry: `src/index.ts` mounts `openapi()` + feature modules under a global `/api/v1` prefix. `app.handle(new Request(...))` is used at startup to run an in-process health check.
- Feature modules live under `src/modules/<name>/<name>-index.ts` and **export a single Elysia instance**. The pattern (see `modules/admin/admin-index.ts`) is: build a `protectedAdminApp` that `.use(createAdminAuthPlugin())`, then a `new Elysia({ prefix: '/admin' })` that declares public endpoints (e.g. `/login`) and finally `.use(protectedAdminApp)`. This keeps auth-gated routes isolated from public ones within the same module.
- Authentication/authorization is injected via Elysia's **`.resolve`** (see `resolveAuthenticatedAdmin`), which adds `authenticatedAdmin` to the route context. Reusable request validations use Elysia **`.macro`** (see `createPasswordPolicyPlugin`).

### Auth model (currently scaffolding)

- `src/middleware/auth-shared.ts` — wraps `@elysiajs/jwt` with an `AuthJwt` helper class, a typed payload schema (`sub/role/username/iss/aud/nbf/exp/iat`), and the `authJwtPlugin` instance. Verification is **stateless** (signature + claims).
- `src/middleware/auth-admin.ts` — admin login, token issuance, and an **in-memory `revokedAdminTokens: Map<string, number | null>`** used as a logout blacklist (auto-pruned by `exp`). The only admin account right now is the hardcoded `bootstrapAdminAccount` (see `FIRST_ADMIN` in `src/config/env.ts`). Persisting admins/tokens to Prisma is still TODO.
- Most admin endpoints in `admin-index.ts` are stubs that only log; wire real handlers as features land.

### Response & error contract

- All responses go through `src/utils/api-response.ts`: `buildApiResponse(data)`, `buildEmptyApiResponse()`, `buildErrorResponse(code | message | definition)`, `buildPaginatedResponse(list, pagination)`. Shape is `{ code, message, data, request_id }`. Pagination uses `page`, `page_size` (snake_case in the wire format — ESLint's naming rule leaves `property` format unchecked for this reason).
- Errors: **do not throw for business failures.** Return tagged `Result<T, E>` from `src/utils/result.ts`, and at the route boundary translate to `status(code, buildErrorResponse(...))`. Reserve `throw` for genuine exceptions (DB down, JSON parse failure, etc.).
- Error codes are a closed set: `400 invalid_params | 401 unauthorized | 403 forbidden | 404 not_found | 409 conflict | 500 internal_error` (`src/utils/errors.ts`). `buildErrorResponse` has overloads that accept either the numeric code or the message — use whichever reads clearer at the call site.
- `request_id` is injected by **`AsyncLocalStorage`** in `src/utils/logger.ts`. The pino `mixin` pulls it automatically, so `logger.info/warn/error` always carry it; new request entry points must call `runWithRequestId(id, fn)`.

### API conventions (from `docs/接口文档.md`)

- RESTful, **GET/POST only** (no PUT/DELETE).
- All admin endpoints except `/login` require `Authorization: Bearer <JWT>`.
- Timestamps are **Unix seconds (UTC)** as integers. Pagination params are `page` / `page_size`.
- Base path: `/api/v1`.

#### API contract persistence for multi-agent work

Multiple agents may work on backend routes, frontend integration, and deployment concurrently. Endpoint request/response details must be persisted in the root Spec, not left in chat, private memory, or code-only context.

When Codex authorizes route changes, update `../docs/spec/03-接口文档.md` in the same task with:

- method and full `/api/v1` path
- auth requirement and role requirement
- query/path params
- JSON request body, including required/optional fields and `snake_case` wire names
- success response body
- business error codes and state-conflict cases
- any difference between the Spec target and current `develop` implementation

Do not create extra backend API handoff files unless Codex or the user explicitly asks. Use only the root shared documents: `docs/spec/03-接口文档.md`, `docs/spec/04-数据与状态规格.md`, `docs/spec/05-业务流程规格.md`, `docs/spec/07-实现路线图与Agent任务拆分.md`, `docs/deploy/ubuntu-server-deployment-plan.md`, and `docs/项目进展维护部署记录.md`.

### Persistence

Prisma is configured (`prisma/schema.prisma`, `prisma.config.ts` with `DATABASE_URL` from env, Postgres provider, generated client output under `src/database/schema`). The current `develop` schema already contains persisted domain models such as `User`, `Item`, `Order`, `Report`, `Conversation`, and `Message`. Always inspect the current `develop` schema before changing database code or migrations.

### Config & secrets

All environment reads must go through `src/config/env.ts` — do not sprinkle `process.env.X` through the codebase. The JWT secret and first-admin credentials are placeholders there and must be replaced via env before production.

## Repository Conventions (from `docs/团队开发指规范.md`)

- **Naming**: `camelCase` for vars/functions, `PascalCase` for types/classes/enums, `UPPER_CASE` for constants, `kebab-case` for files/dirs. No pinyin. No single-letter names except loop counters. Object property names are intentionally **not constrained** by the naming rule so API-doc `snake_case` fields can be used verbatim.
- **Typing**: `strict` is fully on (including `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noPropertyAccessFromIndexSignature`). No `any` — use `unknown` + narrowing. Explicit return types and module-boundary types are required by ESLint.
- **Language rules (ESLint-enforced)**: no `var`, no `console.*` (use the pino `logger`), no `i++` outside `for` headers, no floating/misused promises, prefer `async/await` over `.then()`.
- **Use branded types for distinct ID kinds** (e.g. `UserId`, `ItemId`) when adding new ID types; `src/utils/ids.ts` is the place for them.
- **Logging**: never log passwords, tokens, or PII; redact if you must include them. Logs at `info`/`warn`/`error` auto-carry `request_id`; `error` must include the stack (pino default).
- **Git**: `main` is protected, PR-only, Conventional Commits, squash-merge. Branches: `feature/<topic>` / `fix/<topic>` / `docs/<topic>`.

## Reference Material

- `.agents/skills/elysiajs/` — local Elysia skill pack with examples (`examples/`), plugin docs (`plugins/jwt.md`, `plugins/openapi.md`, ...), and patterns (`patterns/mvc.md`). Consult these before reaching for web docs when working on Elysia-specific patterns.
- `docs/` — Chinese-language design docs: `接口文档.md` (API contract), `产品抽象.md` (domain model), `ER图.md` (schema plan), `project_req.md` (requirements), `团队开发指规范.md` (team rules, authoritative for style decisions).

## 错误处理规范 (Error Handling)

- **All business errors MUST use `Result<T, E>` pattern, NEVER `throw`**. Reserve `throw` for genuine runtime exceptions (DB down, JSON parse failure, etc.). Business logic that can fail must return a tagged union `{ ok: true, value: T } | { ok: false, error: E }` from `src/utils/result.ts`.
- **New error strings MUST be registered in `apiErrorDefinitions`** in `src/utils/errors.ts` first, before they appear in any route handler or service.
- **Route handlers MUST use `respond(result)` for service-level error mapping**. The `respond` helper (from `src/utils/respond.ts`) takes a `Result<T, ApiErrorMessage>` and automatically maps `ok` results to `200 + buildApiResponse(value)` and `error` results to the correct status code. The only exceptions where manual `status(NNN, buildErrorResponse(...))` is acceptable: (a) parameter validation before calling a service (e.g. `!Number.isInteger(id)`), (b) business state checks that don't come from a service Result (e.g. `order.status !== 'disputed'`), (c) auth middleware resolve hooks.
- **HTTP status codes MUST be from `ApiErrorCode`**: 400, 401, 403, 404, 409, 413, 415, 429, 500, 502. No other status codes may be used for error responses.
- **Empty result conventions**:
  - LIST endpoints (plural, e.g. `GET /items`) → 200 + empty array `[]` — never 404.
  - GET_BY_ID endpoints (singular, e.g. `GET /items/:id`) → 404 `not_found` when the resource does not exist.
  - GET_MY_LATEST endpoints (e.g. `GET /appeals/my-latest`) → 200 + `null` (NOT 404). A "no result yet" state is not an error.
- **`buildErrorResponse` overloads must be updated** when adding new status codes to `ApiErrorCode`. The overload signatures in `src/utils/api-response.ts` accept either the numeric code or the string message; adding a new code requires a matching overload to keep TypeScript strict-mode satisfaction.
