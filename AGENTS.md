# AGENTS.md

This file provides guidance to Codex (Codex.ai/code) when working with code in this repository.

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

Prisma commands must be run through Bun: `bun --bun run prisma <command>` (see `prisma.config.ts`).

### Testing

Three test tiers — use the fastest one that covers your change:

```bash
bun run check           # static: typecheck + lint + format:check — MUST pass before commit
bun run test:unit       # 140 unit tests, no DB, < 3 s — fast regression check after every change
bun run test            # integration tests, requires PostgreSQL swe_test, destructive DB reset
bun run test:all        # unit + integration (use before pushing to develop)
```

#### Unit test methodology

Unit tests live next to source (`src/**/*.test.ts`), use **Bun `mock.module`** to replace
the Prisma client and other service dependencies with mock functions. They do NOT require
PostgreSQL and complete in under 3 seconds total.

When adding a new service or changing business logic:

1. Add or update the corresponding `.test.ts` file alongside the service.
2. Mock `prisma` via `await mock.module('...database/db-client', () => ({ prisma: { ... } }))`.
3. For services that use `$transaction`, mock it as a function that passes a fake tx client
   to the callback — see `order.service.test.ts` or `message.service.test.ts` for the pattern.
4. Verify both the return value (`result.ok`, `result.value`) AND mock call arguments
   (`expect(mockFn).toHaveBeenCalledWith(...)`) to catch parameter drift.
5. Each exported function should have at minimum: 1 happy path + 2 error paths.

**Bun mock.module caveat:** `mock.module` is not fully isolated across test files.
When two test files mock the same module path, the last-loaded mock wins for both.
`order.service.test.ts` and `payment.service.test.ts` both mock `db-client` and must
run in separate Bun processes. The `bun run test:unit` script handles this automatically.
Do NOT use `bun test src/` directly — use `bun run test:unit` instead.

#### Integration test methodology

`bun run test` runs the integration test suite under `tests/`. Each test file calls
`resetDatabaseSync()` at load time, which runs `prisma migrate reset --force`.
Requirements: `APP_ENV=test`, `ALLOW_TEST_DB_RESET=true`, and the config must point
to a database named `swe_test` (or `*_test` / `test_*`).

## Branch And Trust Baseline

- The trusted implementation baseline is `develop`.
- As of 2026-06-07, large simulated wallet/escrow/order-state implementation commits were moved to the `try` branch because they are not trusted enough for review.
- Treat `try` as an experiment/reference only. Do not assume its schema, migrations, generated client, services, routes, tests, or scripts are correct.
- Do not restore or cherry-pick `try` in bulk. If behavior from `try` is needed, re-read `develop`, compare with `docs/spec/`, and rebuild it as small commits with focused verification.
- When updating docs or progress logs, explicitly distinguish Spec target, `develop` implementation, and `try` experiments.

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

#### Error handling conventions

See the authoritative **`SE_Backend/CLAUDE.md` section "错误处理规范 (Error Handling)"** for the full rules. Key points:

- All business errors MUST use `Result<T, E>` — never `throw` for business failures.
- New error strings MUST be registered in `apiErrorDefinitions` in `src/utils/errors.ts` first.
- Route handlers MUST use `respond(result)` for error mapping, never manual `status(NNN, buildErrorResponse(...))`.
- HTTP status codes MUST be from `ApiErrorCode` (400, 401, 403, 404, 409, 413, 415, 429, 500, 502).
- Empty result conventions: LIST → 200+`[]`, GET_BY_ID → 404, GET_MY_LATEST → 200+`null`.

### API conventions (from `docs/接口文档.md`)

- RESTful, **GET/POST only** (no PUT/DELETE).
- All admin endpoints except `/login` require `Authorization: Bearer <JWT>`.
- Timestamps are **Unix seconds (UTC)** as integers. Pagination params are `page` / `page_size`.
- Base path: `/api/v1`.

#### API contract persistence for multi-agent work

Multiple agents may work on backend routes, frontend integration, and deployment concurrently. Backend agents must persist endpoint contract details in the root Spec, not only in code or chat.

When adding or changing any route, update the shared root document `../docs/spec/03-接口文档.md` in the same task with:

- method and full `/api/v1` path
- auth requirement and role requirement
- query/path params
- JSON request body, including required/optional fields and `snake_case` wire names
- success response body
- business error codes and state-conflict cases
- any difference between the Spec target and current `develop` implementation

Do not create extra backend API note files for handoff. The allowed shared documents for cross-agent coordination are the root `docs/spec/03-接口文档.md`, `docs/spec/04-数据与状态规格.md`, `docs/spec/05-业务流程规格.md`, `docs/spec/07-实现路线图与Agent任务拆分.md`, `docs/deploy/ubuntu-server-deployment-plan.md`, and `docs/项目进展维护部署记录.md`.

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
