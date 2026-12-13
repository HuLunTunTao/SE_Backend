<div align="center">
  <img src="./docs/images/icon-256.png" alt="SE Backend logo" height="96">
  <h1>SE Backend</h1>
  <p>校园二手交易平台后端服务，基于 Bun + Elysia + TypeScript + Prisma + PostgreSQL</p>
</div>

## 环境要求

- Bun
- PostgreSQL
- `config/` 目录下的 YAML 运行时配置文件

安装依赖：

```bash
bun install
```

## 配置

运行时配置通过 YAML 加载，`APP_ENV` 决定读取的文件：

| `APP_ENV` | 配置文件 |
| --- | --- |
| 未设置 / `development` | `config/config.development.yaml` |
| `test` | `config/config.test.yaml` |
| `production` | `config/config.production.yaml` |

从模板创建本地配置：

```bash
cp config/config.example.yaml config/config.development.yaml
```

编辑 `config/config.development.yaml`，填写真实值：

- `database.url`：PostgreSQL 连接串
- `auth.jwt.secret`：部署前必须替换占位值
- `admin.first.username` / `admin.first.password`：首个管理员引导账号
- `wechat.*`：微信小程序配置，本地测试可启用 `mockEnabled`
- `email.mockEnabled` / `email.service.*`：邮件服务配置
- `image.maxBytes`、`image.allowedMimes`：图片上传约束
- `logger.level`：pino 日志级别

`config/config.development.yaml` 和 `config/config.production.yaml` 已加入 Git 忽略，请勿提交。

## 数据库与 Prisma

Prisma 通过 `prisma.config.ts` 读取同一套 YAML 配置，因此所有 Prisma 命令都需带上 `APP_ENV`：

```bash
APP_ENV=development bun --bun run prisma migrate deploy
APP_ENV=test ALLOW_TEST_DB_RESET=true bun --bun run prisma migrate reset --force
```

## 开发服务器

```bash
APP_ENV=development bun run dev
```

服务监听 `http://localhost:3000`，API 挂载于 `/api/v1`。

## 架构设计

### 整体架构与请求流转

后端采用 **Bun + Elysia** 运行时，无额外构建步骤，`bun run dev` 直接执行 `src/index.ts`。

请求流转路径：

```
HTTP 请求
  → request-id 中间件（注入 X-Request-Id，写入 AsyncLocalStorage）
  → openapi 插件（自动生成 Swagger 文档）
  → 模块路由匹配（/user、/admin、/image、/ai、/altcha）
    → 认证中间件（JWT 校验，注入 authenticatedUser / authenticatedAdmin）
      → password-policy 宏（管理员密码复杂度校验）
        → 路由处理器
          → Service 层（业务逻辑、状态机校验、事务）
            → Prisma Client（数据库操作）
          → Result<T, E> 返回
        → respond() / buildApiResponse() 包装响应
  → 统一 JSON 响应体 { code, message, data, request_id }
```

### 核心模块划分

采用**按领域垂直切分**的模块结构，每个模块独立维护路由和服务：

| 模块 | 路由前缀 | 职责 |
|------|---------|------|
| `user` | `/user` | 用户登录、资料、商品浏览与管理、订单、钱包、私信、收藏、评价、申诉 |
| `admin` | `/admin` | 管理员账号、用户治理、商品审核、订单治理、举报处理、统计、操作日志、AI 配置 |
| `ai` | `/user` | AI 对话、商品推荐、语义检索、Agent 运行 |
| `image` | `/image` | 图片上传策略签发（COS 直传）、上传确认、公开读重定向 |
| `altcha` | — | 验证码挑战生成与校验 |

模块内部结构：

```
modules/<domain>/
  <domain>-index.ts   # 模块入口：组装公开路由 + 受保护路由
  routes/              # 路由层：声明路径、校验 schema、调用 service
  services/            # 服务层：核心业务逻辑、状态机校验、DB 事务
  dto.ts / schemas.ts  # 共享 DTO 类型和校验 schema
```

路由组织模式：每个模块将公开端点（如登录）和受保护端点分离。受保护端点统一 `.use(createXxxAuthPlugin())`，确保鉴权逻辑只应用一次。

### 认证与授权

**JWT 状态化认证**：基于 `@elysiajs/jwt`，签名密钥和声明统一从 `src/config/env.ts` 读取。Token 载荷包含 `sub`（用户 ID）、`role`（admin/user/guest）、`username`、`auth_method` 等。校验完全无状态，仅验证签名和声明。

**双端认证体系**：

1. **用户端**（`src/middleware/auth-user.ts`）
   - 微信小程序 `code2Session` 换取 `openId`，自动查找或创建用户
   - 角色分层：`guest`（未绑定邮箱）和 `user`（已验证邮箱）
   - 支持开发测试登录（`dev-login`），仅在开发环境启用
   - 提供 `createUserAuthPlugin()`（强制鉴权）和 `createOptionalUserAuthPlugin()`（可选鉴权）

2. **管理端**（`src/middleware/auth-admin.ts`）
   - username + password 登录，密码使用 Argon2 哈希校验
   - 支持"引导管理员"：数据库无管理员时允许使用环境变量硬编码账号登录，创建后自动失效
   - 提供 `createAdminAuthPlugin()` 和 `createPasswordPolicyPlugin()`（密码复杂度宏校验）

**登出与 Token 撤销**：当前使用内存中的 `Map` 作为撤销列表，按 `exp` 自动清理。生产环境建议迁移为 Redis。

### 错误处理与响应规范

**分层错误哲学**：
- **业务错误**：绝不 `throw`。Service 层返回 `Result<T, E>`，由路由层统一翻译为 HTTP 响应。
- **运行时异常**：真正的异常（数据库断开、JSON 解析失败等）才允许 `throw`，由框架兜底为 500。

**统一响应信封**（`src/utils/api-response.ts`）：

```ts
{ code: number; message: string; data: T; request_id: string }
```

分页响应：

```ts
{ data: { list: T[]; pagination: { page, page_size, total, total_pages } } }
```

**错误码封闭集合**（`src/utils/errors.ts`）：400 / 401 / 403 / 404 / 409 / 413 / 415 / 429 / 500 / 502。

**`respond()` 助手**（`src/utils/respond.ts`）：将 `Result<T, string>` 自动映射为对应 HTTP 状态码和错误响应，支持 overrides 覆盖特定路由的错误码。

**请求链路追踪**：`request-id` 中间件优先读取上游 `X-Request-Id`，否则生成 `req_<uuid>`。通过 `AsyncLocalStorage` 将 `request_id` 绑定到请求生命周期，`logger` 和响应体自动携带。

### 数据库与 ORM 设计

**ORM**：Prisma Schema 位于 `prisma/schema.prisma`，客户端生成到 `src/database/schema`，数据库为 PostgreSQL。

**核心数据模型**：

| 模型 | 说明 |
|------|------|
| `User` | 用户（微信 openId、昵称、邮箱、状态、封禁信息） |
| `Item` | 商品（卖家、名称、分类、成色、价格、状态、图片 ID 列表） |
| `Order` | 订单（买家、卖家、商品、状态、价格快照、交付信息、争议信息） |
| `Wallet` / `WalletTransaction` | 模拟钱包与流水（payment_hold / settlement / refund / admin_adjust） |
| `EscrowAccount` | 模拟托管账户（held / released / refunded / frozen / closed） |
| `Conversation` / `Message` | 站内私信会话与消息（支持文本/图片/系统消息，双侧未读计数） |
| `Report` | 举报（pending / accepted / rejected） |
| `Review` | 交易评价（订单完成后买家评价，三维度评分） |
| `Admin` / `AdminOperationLog` | 管理员账号与操作审计日志 |
| `Image` / `ImageUploadGrant` | 图片元数据与上传授权凭证 |
| `Category` | 商品分类树（自关联） |
| `AiProvider` / `AiConversation` / `AiAgentRun` | AI 提供商配置、AI 对话、Agent 运行与事件追踪 |

**关键状态枚举**：
- **商品**：`pending_review` → `on_sale` → (`reserved` | `trading`) → `sold` | `off_shelf` | `rejected`
- **订单**：`pending_payment` → `escrowed` → `shipped` → `completed` | `disputed` | `cancelled` | `refunded` | `closed`
- **用户**：`active` | `banned`
- **钱包**：`active` | `frozen`
- **托管**：`held` | `released` | `refunded` | `frozen` | `closed`

**一致性设计**：买家创建订单时通过事务将商品状态从 `on_sale` 锁定为 `reserved`，禁止同一商品存在多个有效订单。金额以"分"为单位整数存储，API 层转换为两位小数字符串。

### 测试策略

采用**三层测试金字塔**：

| 层级 | 命令 | 特点 |
|------|------|------|
| **单元测试** | `bun run test:unit` | 使用 Bun `mock.module` 替换 Prisma Client，**不连接数据库**，248 个测试，< 5 秒 |
| **契约测试** | `bun run test:contract` | Mock Prisma，测试完整 HTTP 管道，验证后端响应字段与前端期望一致 |
| **集成测试** | `bun run test` | 连接真实 PostgreSQL 测试库，执行 migrate reset，端到端场景验证 |

**Bun mock.module 注意事项**：跨文件不完全隔离，同时 mock `db-client` 的测试文件需串行执行。`bun run test:unit` 已自动处理，请勿直接运行 `bun test src/`。

### API 设计规范

- **基础路径**：`/api/v1`
- **HTTP 方法**：仅 GET / POST
- **字段命名**：API 层统一 `snake_case`
- **时间戳**：Unix 秒（整数）
- **金额**：请求/响应为两位小数字符串，内部计算使用整数分
- **分页参数**：`page`（默认 1）、`page_size`（默认 20，上限 100）
- **认证方式**：`Authorization: Bearer <JWT>`

详细接口定义见项目根目录规范文档 `docs/spec/03-接口文档.md`。

## 常用命令

### 静态检查（无需数据库）

```bash
bun run typecheck       # tsc --noEmit
bun run lint            # eslint .
bun run format:check    # prettier --check .
bun run check           # typecheck + lint + format:check — 提交前必须通过
```

### 单元测试（无需数据库）

```bash
bun run test:unit       # 248 个单元测试，< 5 秒
```

### 集成测试（需 PostgreSQL `swe_test` 数据库）

```bash
bun run test            # 有保护机制，需 APP_ENV=test + ALLOW_TEST_DB_RESET=true
bun run test:integration
bun run test:all        # 单元 + 集成
```

### E2E 冒烟测试

```bash
bun run e2e:reset           # 正向流程
bun run e2e:negative:reset  # 负向/权限流程
```

> 运行集成测试和 E2E 脚本前，请确认 `config/config.test.yaml` 指向的是可丢弃的测试数据库。

## 相关仓库

- [SE_Frontend](https://github.com/HuLunTunTao/SE_Frontend) — 微信小程序前端（Uni-app + Vue 3）
- [SE_Admin](https://github.com/HuLunTunTao/SE_Admin) — 管理后台（React 19 + Vite）
- [SE_ImageSearch](https://github.com/HuLunTunTao/SE_ImageSearch) — 识图搜索组件（Rust + ONNX + MobileCLIP）
