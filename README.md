<div align="center">
  <img src="./docs/images/icon-256.png" alt="禾易遗 Icon" height="88" />
  &nbsp;&nbsp;&nbsp;
  <img src="./docs/images/logo-banner.png" alt="中国农业大学 禾易遗 Logo" height="88" />
  <h1>禾易遗 · SE Backend</h1>
  <p><strong>中国农业大学校园二手交易平台后端核心服务（《软件工程》课程设计）</strong></p>
  <p>基于 Bun + Elysia + TypeScript + Prisma + PostgreSQL / pgvector，提供 156 个 REST/WS 端点、AI Agent、混合语义检索、偏好向量推荐与 COS 图片直传</p>
  <p>
    <a href="#核心亮点与-ai-引擎">AI 引擎亮点</a> ·
    <a href="#系统架构图">系统架构</a> ·
    <a href="#核心设计对象存储图片直传cos">图片直传设计</a> ·
    <a href="#api-端点总览">API 端点</a> ·
    <a href="./docs/architecture-and-ai.md">深度设计图集</a> ·
    <a href="#相关仓库">相关仓库</a>
  </p>
</div>

---

## 项目简介

**SE Backend** 是「禾易遗」校园二手交易平台的后端核心服务，运行于 **Bun + Elysia + TypeScript**，持久化层采用 **PostgreSQL 16 + pgvector + Prisma ORM**。服务同时支撑学生端小程序（`SE_Frontend`）与独立 Web 管理后台（`SE_Admin`），并通过 PostgreSQL 队列与本地 Rust 识图服务（`SE_ImageSearch`）异步解耦协同。

> **课程演示定位说明**：钱包与担保托管模块为**课程演示级模拟实现**，不涉及真实支付、资金清算或商业物流。

---

## 核心亮点与 AI 引擎

| 模块 | 核心设计与技术亮点 |
| --- | --- |
| **🤖 问 AI（真 Tool-Calling Agent）** | 基于 **Vercel AI SDK (`streamText`)**，大模型自主决策并调用 **7 个真实业务工具**（`search_items`、`recommend_for_me`、`get_item_detail`、`compare_items`、`calculate`、`get_platform_help`、`display_items`），支持最多 6 步推理 / 8 次工具调用 / 35s 总超时保护，通过 **SSE 流式推送**文字与真实商品卡片，全部执行细节写入 `AiAgentRun` 与 `AiToolExecution` 供后台审计；AI 供应商与功能路由支持数据库热配置。 |
| **🔎 混合向量化语义搜索** | 商品发布/编辑后经后台调度器（`FOR UPDATE SKIP LOCKED`）异步拼接文本（**商品名 3× 加权**）并调用**智谱 GLM `embedding-3`（1024 维）**写入 `ItemTextEmbedding`。在线检索时**关键词 + `pgvector` 余弦距离并行召回**，采用 **RRF（Reciprocal Rank Fusion, `K=60`）融合**与**断崖检测（Cliff Detection，文本距离上限 `0.55`）**动态截断无关噪声。 |
| **✨ 个性化喜好推荐（双向量空间）** | 独立维护**商品偏好向量**（`ItemPreferenceEmbedding`，融合商品名、分类、成色、校区、价格带）与**用户兴趣画像向量**（`UserInterestEmbedding`，基于最近 20 条收藏与 10 条有效购买衰减加权，60s 延迟合并异步更新）。首页推荐池按 `0.8 × 相似度 + 0.15 × 新鲜度 + 0.05 × 每日稳定抖动` 排序，保留 **10% 稀少类别探索名额**并进行**类别均匀交错**；无画像用户走类别均衡冷启动。 |
| **📷 以图搜图协同** | 结合自托管 ALTCHA 一次性 `proof_token` 防滥用，经 PostgreSQL `ImageSearchTask` 队列与独立 Rust Worker（`SE_ImageSearch` + MobileCLIP-S1）解耦，实时 `query` 优先于批量 `index_item`，最终在 `ItemImageEmbedding`（512 维）上执行 `pgvector` 余弦检索与断崖过滤。 |
| **✍️ 多模态 AI 辅助发布** | 根据商品实拍图（当激活供应商支持视觉时自动构造多模态消息）与表单信息一键生成标题与描述；上游超时（30s）或异常时自动降级到模板兜底。 |
| **☁️ 对象存储图片直传（零带宽代理）** | 后端签发限定路径、MIME、大小区间与禁止覆盖的腾讯云 COS `PostObject` Policy，客户端直传对象存储；上传后服务端通过 `HeadObject` 复核元数据才落库 `Image`，配合 302 公开直读与后台孤儿清理闭环。 |
| **🛡️ 自托管 ALTCHA PoW & 交易一致性** | 无第三方 SaaS 依赖的 PBKDF2 SHA-256 工作量证明防刷；下单即通过数据库事务将商品从 `on_sale` 锁定为 `reserved` 防止多单超卖；金额内部以整数“分”计算；内置 WebSocket（`/api/v1/ws`）实时私信与系统事件推送。 |

---

## 系统架构图

### 1. 整体部署与服务协同拓扑

```mermaid
flowchart TB
    subgraph clients["客户端"]
        WX["微信小程序 / H5 (SE_Frontend)"]
        ADM["Web 管理后台 (SE_Admin)"]
    end

    subgraph server["生产服务器 Ubuntu 24.04 LTS"]
        NGINX["Nginx :80 / :443 (HTTPS 反向代理 + 管理端静态托管)"]

        subgraph internal["内网服务 (127.0.0.1)"]
            BE["SE_Backend :3000 (Bun + Elysia REST /api/v1 + WS)"]
            EMAIL["邮件微服务 go_email_service :3001 (Go + Gin)"]
            IMG["SE_ImageSearch Worker (Rust + tract-onnx MobileCLIP-S1)"]
            PG[("PostgreSQL 16 + pgvector :5432")]
        end
    end

    subgraph cloud["云服务与外部模型"]
        COS["腾讯云 COS (图片直传 / 公开直读)"]
        GLM["智谱 GLM embedding-3 (1024 维文本向量)"]
        LLM["OpenAI / Claude 兼容大模型 (问AI Agent / 辅助发布)"]
        WXAPI["微信 code2Session API"]
        SMTP["校园邮箱 SMTP"]
    end

    WX -->|"HTTPS / WSS"| NGINX
    ADM -->|"HTTPS"| NGINX
    NGINX -->|"/api/v1, /ws"| BE

    BE --> PG
    BE -->|"发验证码"| EMAIL --> SMTP
    BE -->|"签发直传策略 / HeadObject / 清理"| COS
    WX -.->|"图片二进制直传 / 302 直读"| COS
    BE -->|"文本 / 偏好向量"| GLM
    BE -->|"Agent / 文案生成"| LLM
    BE -->|"登录鉴权"| WXAPI

    BE <-->|"ImageSearchTask 队列"| PG
    IMG <-->|"SKIP LOCKED 领取 / 写回 512 维向量"| PG
    IMG -.->|"下载图片推理"| COS
```

### 2. 后端模块化分层与请求管线

```mermaid
flowchart LR
    REQ["HTTP / WS 请求"] --> RID["request-id 中间件 (AsyncLocalStorage)"]
    RID --> OAPI["OpenAPI / Scalar 文档插件"]
    OAPI --> AUTH["双端 JWT 鉴权插件 (User / Admin)"]

    subgraph MOD["业务领域模块 /api/v1"]
        USER["user 域: 认证 · 商品 · 订单 · 钱包 · 私信 · 评价"]
        AI["ai 域: 问AI Agent · 混合语义检索 · 偏好向量推荐"]
        IMAGE["image 域: COS 直传签发 · HeadObject 确认 · 302 直读"]
        ALTCHA["altcha 域: PoW 会话 · 挑战签发 · 一次性校验"]
        ADMIN["admin 域: 审核 · 纠纷 · 统计 · AI 审计 · 供应商配置"]
        WS["ws 域: WebSocket 实时消息推送"]
    end

    AUTH --> MOD
    MOD --> RES["Service 返回 Result 联合类型 + 封闭错误码"]
    RES --> JSON["统一 JSON 信封 code / message / data / request_id"]
    MOD --> PRISMA["Prisma ORM + 原始 pgvector SQL"] --> DB[("PostgreSQL 16 + pgvector")]
```

---

## 核心设计：对象存储图片直传（COS）

为了避免用户上传的图片二进制流占用业务服务器（2 vCPU / 2 GiB）带宽与内存，同时防止匿名滥用、伪造文件类型、覆盖既有文件或产生无限膨胀的孤儿垃圾文件，后端设计了**「分级签发 Policy → 前端直传 COS → 服务端 HeadObject 复核确认 → 302 公开直读 + 异步孤儿清理」**的完整闭环。

```mermaid
sequenceDiagram
    autonumber
    participant Client as 客户端 (小程序 / H5)
    participant BE as SE_Backend (/api/v1/image)
    participant DB as PostgreSQL (Grant / Image)
    participant COS as 腾讯云 COS
    participant GC as 后台孤儿清理任务

    rect rgb(240, 248, 244)
        Note over Client,COS: 阶段一：分级鉴权并签发 COS PostObject 直传策略
        Client->>BE: POST /api/v1/image/upload-policy (mime, size, purpose)
        BE->>BE: 按 purpose 校验权限 (写权限 / guest 申诉 / 头像) + MIME 与大小上限检查
        BE->>BE: 生成唯一 storage_key (prefix/YYYY/MM/DD/user-id/uuid.ext)
        BE->>BE: 构造 PostObject Policy (锁定 key, Content-Type, immutable, forbid-overwrite, content-length-range) + HMAC-SHA1 签名
        BE->>DB: 创建 ImageUploadGrant (记录 userId, storageKey, mime, purpose, expiresAt)
        BE-->>Client: 返回 upload_url, storage_key, form_fields, expires_at
    end

    rect rgb(255, 248, 238)
        Note over Client,COS: 阶段二：图片二进制直传对象存储（不经过业务后端带宽）
        Client->>COS: POST multipart/form-data (form_fields + file 二进制)
        COS->>COS: 校验签名、有效期、key、Content-Type、文件大小范围与禁止覆盖
        COS-->>Client: 204 / 200 OK (返回 ETag)
    end

    rect rgb(238, 245, 255)
        Note over Client,COS: 阶段三：服务端 HeadObject 复核并签发业务 image_id
        Client->>BE: POST /api/v1/image/confirm (storage_key, etag, purpose)
        BE->>DB: 查询 ImageUploadGrant (校验归属、purpose、未过期；已确认则幂等返回)
        BE->>COS: HeadObject(storage_key) 复核真实对象元数据
        alt 对象不存在 / 超大 / MIME 与授权不一致
            BE->>COS: DeleteMultipleObject 立即清理非法或过期对象
            BE-->>Client: 返回 404 / 413 / 415 错误
        else 校验通过 (含可选 ETag 核对)
            BE->>DB: 原子 CAS 更新 Grant.confirmedAt (防并发重放)
            BE->>DB: 插入 Image 元数据 (uploaderId, mime, size, storageKey, url, etag)
            BE-->>Client: 返回 image_id, url, mime, size (后续业务均以 image_id 引用)
        end
    end

    rect rgb(248, 244, 255)
        Note over Client,GC: 阶段四：公开直读与低频孤儿清理
        Client->>BE: GET /api/v1/image/:id
        BE->>DB: 查询未软删的 Image.url 与 etag
        BE-->>Client: 302 Redirect 到 COS/CDN 公开 URL (Cache-Control: immutable)
        loop 低频定时调度 (orphan-image-cleanup.service.ts)
            GC->>DB: 扫描过期未确认 Grant & 超保留期且 6 张业务表均无引用的 Image
            GC->>COS: 批量 DeleteMultipleObject 删除 COS 孤儿对象
            GC->>DB: 删除失效 Grant / 软删已清理的 Image 记录
        end
    end
```

### 关键安全与可靠性要点

1. **按业务用途分级控权（`purpose`）**：支持 `default`（商品/私信）、`image_search`（以图搜图）、`appeal_evidence`（未认证游客提交邮箱申诉凭证）与 `profile_avatar`（个人头像）四类用途，签发与确认阶段均执行严格权限与用途一致性校验，防止越权套用凭证。
2. **Policy 级强约束防篡改**：签发时在 COS `conditions` 中写死唯一 `storage_key`、`Content-Type`、`x-cos-forbid-overwrite: true` 与 `content-length-range`，杜绝覆盖他人文件或绕过体积限制。
3. **两阶段确认 + 幂等 CAS**：业务接口（发商品、发图消息、识图等）只接受经过 `/image/confirm` 且校验归属权的 `image_id`；`confirm` 通过 `HeadObject` 二次验证真实元数据，并以条件更新 `confirmedAt IS NULL` 保证并发安全与幂等。
4. **全引用扫描孤儿清理**：定时任务交叉检查 `User.avatarImageId`、`Message.imageId`、`Item.imageIds`、`VerificationAppeal.evidenceImageIds`、`Report.evidenceImageIds` 与 `Order` 发货/争议凭证 6 处引用，既清理上传一半放弃的过期 Grant，也回收解绑后的孤儿图片，确保 COS 存储不泄漏。

---

## 核心 AI 引擎协同设计

```mermaid
flowchart LR
    subgraph ONLINE["在线 AI 入口"]
        ASK["问 AI Agent (SSE /api/v1/user/ai/...)"]
        SEARCH["混合搜索 (GET /api/v1/user/items?keyword=)"]
        FEED["首页喜好推荐 (GET /api/v1/user/items)"]
        IMGQ["以图搜图 (POST /api/v1/user/items/image-search)"]
        SUGG["AI 生成标题描述 (POST /api/v1/user/items/ai-suggest)"]
    end

    subgraph ENGINE["检索 · 推荐 · 推理引擎"]
        AGENT["Vercel AI SDK streamText (7 工具 + 6 步上限 + 审计)"]
        RRF["关键词 + 语义 RRF 融合 + 断崖检测 (0.55)"]
        REC["偏好相似度 0.8 + 新鲜度 0.15 + 稳定抖动 0.05 + 10% 探索 + 类别交错"]
        RUST["SE_ImageSearch Rust Worker (MobileCLIP-S1 512 维)"]
    end

    subgraph VEC["PostgreSQL 16 + pgvector 向量存储"]
        T_VEC[("ItemTextEmbedding 1024d")]
        P_VEC[("ItemPreferenceEmbedding 1024d")]
        U_VEC[("UserInterestEmbedding 1024d")]
        I_VEC[("ItemImageEmbedding 512d")]
    end

    ASK --> AGENT
    AGENT --> RRF
    AGENT --> REC
    SEARCH --> RRF --> T_VEC
    FEED --> REC
    REC --> P_VEC
    REC --> U_VEC
    IMGQ --> RUST --> I_VEC
    SUGG -->|"多模态看图写文案 + 模板兜底"| LLM["可热配置大模型供应商"]
    AGENT --> LLM
```

> 📘 **更多深度架构与状态机图示**：查看 [**`docs/architecture-and-ai.md`**](./docs/architecture-and-ai.md)，包含「问 AI」7 工具执行流、混合语义检索与偏好推荐异步管道、ALTCHA 自托管 PoW 时序图、商品状态机与模拟担保订单状态机。

---

## API 端点总览

服务挂载于 `/api/v1`，内置 `@elysiajs/openapi` 自动生成交互式 **Scalar** 接口文档（访问 `/api/v1/openapi`）：

<div align="center">
  <img src="./docs/demo/openapi.png" alt="SE Backend OpenAPI Scalar 交互文档" width="90%" />
  <br />
  <sub>运行中的 Scalar OpenAPI 3.1 交互文档界面（左侧端点树，右侧支持在线查看请求体与调试）</sub>
</div>

### 全部 156 个 `/api/v1` 端点清单（点击展开）

接口共 **156** 个，前缀 `/api/v1`，交互文档：`/api/v1/openapi`。

<details>
<summary><strong>管理端 · 会话与账号</strong> · 10</summary>

| 方法 | 路径 |
| --- | --- |
| `POST` | `/api/v1/admin/login` |
| `GET` | `/api/v1/admin/test` |
| `POST` | `/api/v1/admin/logout` |
| `GET` | `/api/v1/admin/profile` |
| `POST` | `/api/v1/admin/change_password` |
| `POST` | `/api/v1/admin/bootstrap` |
| `POST` | `/api/v1/admin/register` |
| `POST` | `/api/v1/admin/{admin_id}/delete` |
| `GET` | `/api/v1/admin/admins` |
| `GET` | `/api/v1/admin/roles` |

</details>

<details>
<summary><strong>管理端 · 用户与处罚</strong> · 11</summary>

| 方法 | 路径 |
| --- | --- |
| `GET` | `/api/v1/admin/users` |
| `GET` | `/api/v1/admin/users/{user_id}` |
| `POST` | `/api/v1/admin/users/{user_id}/ban` |
| `POST` | `/api/v1/admin/users/{user_id}/unban` |
| `POST` | `/api/v1/admin/users/{user_id}/revoke-email-verification` |
| `GET` | `/api/v1/admin/users/{user_id}/punishments` |
| `GET` | `/api/v1/admin/users/{user_id}/items` |
| `GET` | `/api/v1/admin/users/{user_id}/orders` |
| `GET` | `/api/v1/admin/users/{user_id}/wallet` |
| `POST` | `/api/v1/admin/users/{user_id}/wallet/adjust` |
| `GET` | `/api/v1/admin/users/{user_id}/wallet/transactions` |

</details>

<details>
<summary><strong>管理端 · 商品审核与向量索引运维</strong> · 14</summary>

| 方法 | 路径 |
| --- | --- |
| `GET` | `/api/v1/admin/items` |
| `GET` | `/api/v1/admin/items/{item_id}` |
| `POST` | `/api/v1/admin/items/{item_id}/review` |
| `POST` | `/api/v1/admin/items/{item_id}/off_shelf` |
| `POST` | `/api/v1/admin/items/{item_id}/restore` |
| `POST` | `/api/v1/admin/items/{item_id}/reindex-text` |
| `POST` | `/api/v1/admin/items/{item_id}/reindex-image` |
| `POST` | `/api/v1/admin/items/reindex-all-text` |
| `POST` | `/api/v1/admin/items/backfill-missing-embeddings` |
| `POST` | `/api/v1/admin/items/{item_id}/reindex-preference` |
| `POST` | `/api/v1/admin/items/reindex-all-preference` |
| `POST` | `/api/v1/admin/items/backfill-missing-preference-embeddings` |
| `POST` | `/api/v1/admin/items/reindex-all-image` |
| `POST` | `/api/v1/admin/items/backfill-missing-image-embeddings` |

</details>

<details>
<summary><strong>管理端 · 订单与争议</strong> · 8</summary>

| 方法 | 路径 |
| --- | --- |
| `GET` | `/api/v1/admin/orders` |
| `GET` | `/api/v1/admin/orders/{order_id}` |
| `POST` | `/api/v1/admin/orders/{order_id}/close` |
| `POST` | `/api/v1/admin/orders/{order_id}/mark_disputed` |
| `POST` | `/api/v1/admin/orders/{order_id}/resolve_dispute` |
| `GET` | `/api/v1/admin/orders/{order_id}/conversations` |
| `GET` | `/api/v1/admin/orders/{order_id}/conversations/{conversation_id}/messages` |
| `POST` | `/api/v1/admin/orders/{order_id}/conversations/{conversation_id}/messages/{message_id}/hide` |

</details>

<details>
<summary><strong>管理端 · 举报</strong> · 3</summary>

| 方法 | 路径 |
| --- | --- |
| `GET` | `/api/v1/admin/reports` |
| `GET` | `/api/v1/admin/reports/{report_id}` |
| `POST` | `/api/v1/admin/reports/{report_id}/handle` |

</details>

<details>
<summary><strong>管理端 · 邮箱申诉</strong> · 3</summary>

| 方法 | 路径 |
| --- | --- |
| `GET` | `/api/v1/admin/appeals` |
| `GET` | `/api/v1/admin/appeals/{appeal_id}` |
| `POST` | `/api/v1/admin/appeals/{appeal_id}/handle` |

</details>

<details>
<summary><strong>管理端 · 统计</strong> · 3</summary>

| 方法 | 路径 |
| --- | --- |
| `GET` | `/api/v1/admin/statistics/overview` |
| `GET` | `/api/v1/admin/statistics/trends` |
| `GET` | `/api/v1/admin/statistics/categories` |

</details>

<details>
<summary><strong>管理端 · 操作日志</strong> · 2</summary>

| 方法 | 路径 |
| --- | --- |
| `GET` | `/api/v1/admin/operation_logs` |
| `POST` | `/api/v1/admin/logs/export` |

</details>

<details>
<summary><strong>管理端 · 评价</strong> · 3</summary>

| 方法 | 路径 |
| --- | --- |
| `GET` | `/api/v1/admin/reviews` |
| `POST` | `/api/v1/admin/reviews/{review_id}/hide` |
| `POST` | `/api/v1/admin/reviews/{review_id}/restore` |

</details>

<details>
<summary><strong>管理端 · 图片治理</strong> · 3</summary>

| 方法 | 路径 |
| --- | --- |
| `GET` | `/api/v1/admin/images` |
| `POST` | `/api/v1/admin/images/{image_id}/soft_delete` |
| `POST` | `/api/v1/admin/images/{image_id}/restore` |

</details>

<details>
<summary><strong>管理端 · 分类与违禁词</strong> · 7</summary>

| 方法 | 路径 |
| --- | --- |
| `GET` | `/api/v1/admin/categories` |
| `POST` | `/api/v1/admin/categories` |
| `PUT` | `/api/v1/admin/categories/{category_id}` |
| `DELETE` | `/api/v1/admin/categories/{category_id}` |
| `GET` | `/api/v1/admin/banned_keywords` |
| `POST` | `/api/v1/admin/banned_keywords` |
| `POST` | `/api/v1/admin/banned_keywords/{keyword_id}/delete` |

</details>

<details>
<summary><strong>管理端 · AI 提供商</strong> · 7</summary>

| 方法 | 路径 |
| --- | --- |
| `GET` | `/api/v1/admin/ai-providers` |
| `POST` | `/api/v1/admin/ai-providers` |
| `POST` | `/api/v1/admin/ai-providers/{id}/update` |
| `POST` | `/api/v1/admin/ai-providers/{id}/delete` |
| `POST` | `/api/v1/admin/ai-providers/{id}/test` |
| `GET` | `/api/v1/admin/ai-providers/{id}/features` |
| `POST` | `/api/v1/admin/ai-providers/{id}/features` |

</details>

<details>
<summary><strong>管理端 · 钱包与流水</strong> · 4</summary>

| 方法 | 路径 |
| --- | --- |
| `GET` | `/api/v1/admin/wallets` |
| `GET` | `/api/v1/admin/wallets/{user_id}` |
| `POST` | `/api/v1/admin/wallets/{user_id}/adjust` |
| `GET` | `/api/v1/admin/transactions` |

</details>

<details>
<summary><strong>管理端 · 文本向量测试</strong> · 1</summary>

| 方法 | 路径 |
| --- | --- |
| `POST` | `/api/v1/admin/glm-embedding/test` |

</details>

<details>
<summary><strong>管理端 · AI 对话审计</strong> · 5</summary>

| 方法 | 路径 |
| --- | --- |
| `GET` | `/api/v1/admin/ai/conversations` |
| `GET` | `/api/v1/admin/ai/conversations/{id}` |
| `GET` | `/api/v1/admin/ai/conversations/{id}/messages` |
| `GET` | `/api/v1/admin/ai/conversations/{id}/runs` |
| `GET` | `/api/v1/admin/ai/conversations/{id}/runs/{run_id}` |

</details>

<details>
<summary><strong>学生端 · 登录</strong> · 2</summary>

| 方法 | 路径 |
| --- | --- |
| `POST` | `/api/v1/user/login` |
| `POST` | `/api/v1/user/dev-login` |

</details>

<details>
<summary><strong>学生端 · 商品与检索</strong> · 14</summary>

| 方法 | 路径 |
| --- | --- |
| `GET` | `/api/v1/user/items` |
| `GET` | `/api/v1/user/items/{item_id}` |
| `GET` | `/api/v1/user/items/templates` |
| `POST` | `/api/v1/user/items/image-search` |
| `POST` | `/api/v1/user/items/publish` |
| `POST` | `/api/v1/user/items/{item_id}/edit` |
| `POST` | `/api/v1/user/items/{item_id}/off_shelf` |
| `POST` | `/api/v1/user/items/{item_id}/restore` |
| `POST` | `/api/v1/user/items/{item_id}/report` |
| `POST` | `/api/v1/user/items/{item_id}/price` |
| `POST` | `/api/v1/user/items/ai-suggest` |
| `GET` | `/api/v1/user/items/{item_id}/favorite` |
| `POST` | `/api/v1/user/items/{item_id}/favorite` |
| `POST` | `/api/v1/user/items/{item_id}/unfavorite` |

</details>

<details>
<summary><strong>学生端 · 卖家主页</strong> · 3</summary>

| 方法 | 路径 |
| --- | --- |
| `GET` | `/api/v1/user/sellers/{seller_id}` |
| `GET` | `/api/v1/user/sellers/{seller_id}/reviews` |
| `GET` | `/api/v1/user/sellers/{seller_id}/items` |

</details>

<details>
<summary><strong>学生端 · 资料与 ALTCHA 会话</strong> · 5</summary>

| 方法 | 路径 |
| --- | --- |
| `POST` | `/api/v1/user/logout` |
| `GET` | `/api/v1/user/profile` |
| `POST` | `/api/v1/user/profile/update` |
| `POST` | `/api/v1/user/altcha/sessions` |
| `POST` | `/api/v1/user/altcha/verify` |

</details>

<details>
<summary><strong>学生端 · 邮箱认证</strong> · 2</summary>

| 方法 | 路径 |
| --- | --- |
| `POST` | `/api/v1/user/email/send-code` |
| `POST` | `/api/v1/user/email/verify` |

</details>

<details>
<summary><strong>学生端 · 我的</strong> · 6</summary>

| 方法 | 路径 |
| --- | --- |
| `GET` | `/api/v1/user/my/items` |
| `GET` | `/api/v1/user/my/items/{item_id}` |
| `GET` | `/api/v1/user/my/reports` |
| `GET` | `/api/v1/user/my/orders` |
| `GET` | `/api/v1/user/my/reviews` |
| `GET` | `/api/v1/user/my/statistics` |

</details>

<details>
<summary><strong>学生端 · 订单与模拟钱包</strong> · 10</summary>

| 方法 | 路径 |
| --- | --- |
| `POST` | `/api/v1/user/orders/create` |
| `POST` | `/api/v1/user/orders/{order_id}/pay` |
| `GET` | `/api/v1/user/orders/{order_id}` |
| `POST` | `/api/v1/user/orders/{order_id}/ship` |
| `POST` | `/api/v1/user/orders/{order_id}/cancel` |
| `POST` | `/api/v1/user/orders/{order_id}/confirm_receipt` |
| `POST` | `/api/v1/user/orders/{order_id}/review` |
| `POST` | `/api/v1/user/orders/{order_id}/dispute` |
| `GET` | `/api/v1/user/wallet` |
| `GET` | `/api/v1/user/wallet/transactions` |

</details>

<details>
<summary><strong>学生端 · 私信</strong> · 6</summary>

| 方法 | 路径 |
| --- | --- |
| `POST` | `/api/v1/user/conversations/start` |
| `GET` | `/api/v1/user/conversations` |
| `GET` | `/api/v1/user/conversations/{conversation_id}` |
| `GET` | `/api/v1/user/conversations/{conversation_id}/messages` |
| `POST` | `/api/v1/user/conversations/{conversation_id}/messages` |
| `POST` | `/api/v1/user/conversations/{conversation_id}/read` |

</details>

<details>
<summary><strong>学生端 · 申诉</strong> · 4</summary>

| 方法 | 路径 |
| --- | --- |
| `POST` | `/api/v1/user/appeals` |
| `GET` | `/api/v1/user/appeals/latest` |
| `GET` | `/api/v1/user/appeals/{appeal_id}` |
| `POST` | `/api/v1/user/appeals/{appeal_id}/claim` |

</details>

<details>
<summary><strong>学生端 · 收藏</strong> · 2</summary>

| 方法 | 路径 |
| --- | --- |
| `GET` | `/api/v1/user/favorites` |
| `POST` | `/api/v1/user/favorites/batch-remove` |

</details>

<details>
<summary><strong>学生端 · 系统通知</strong> · 3</summary>

| 方法 | 路径 |
| --- | --- |
| `GET` | `/api/v1/user/notifications` |
| `GET` | `/api/v1/user/notifications/unread-count` |
| `POST` | `/api/v1/user/notifications/read-all` |

</details>

<details>
<summary><strong>学生端 · 问 AI</strong> · 7</summary>

| 方法 | 路径 |
| --- | --- |
| `POST` | `/api/v1/user/ai/conversations` |
| `GET` | `/api/v1/user/ai/conversations` |
| `GET` | `/api/v1/user/ai/conversations/{id}` |
| `GET` | `/api/v1/user/ai/conversations/{id}/messages` |
| `POST` | `/api/v1/user/ai/conversations/{id}/messages` |
| `POST` | `/api/v1/user/ai/conversations/{id}/delete` |
| `POST` | `/api/v1/user/ai/conversations/{id}/messages/stream` |

</details>

<details>
<summary><strong>图片直传（COS）</strong> · 3</summary>

| 方法 | 路径 |
| --- | --- |
| `GET` | `/api/v1/image/{id}` |
| `POST` | `/api/v1/image/upload-policy` |
| `POST` | `/api/v1/image/confirm` |

</details>

<details>
<summary><strong>ALTCHA 人机验证</strong> · 1</summary>

| 方法 | 路径 |
| --- | --- |
| `POST` | `/api/v1/altcha/challenges` |

</details>

<details>
<summary><strong>实时消息（WebSocket）</strong> · 1</summary>

| 方法 | 路径 |
| --- | --- |
| `WS` | `/api/v1/ws` |

</details>

<details>
<summary><strong>运行状态与基础</strong> · 3</summary>

| 方法 | 路径 |
| --- | --- |
| `GET` | `/api/v1/` |
| `GET` | `/api/v1/health` |
| `GET` | `/api/v1/runtime-config` |

</details>

---

## 工程规范与数据设计

### 错误处理与响应信封

- **业务错误不抛异常**：Service 层统一返回 `Result<T, E>`，路由层通过 `respond()` 映射至封闭错误码集合（`400 / 401 / 403 / 404 / 409 / 413 / 415 / 429 / 500 / 502`）。
- **统一 JSON 信封**：`{ code, message, data, request_id }`；分页返回 `{ list, pagination: { page, page_size, total, total_pages } }`。
- **链路追踪**：`request-id` 中间件通过 `AsyncLocalStorage` 将 `X-Request-Id` 透传至 Pino 日志与响应体。

### 核心数据模型与状态机

- **核心表**：`User`、`Item`、`Order`、`Wallet` / `WalletTransaction`、`EscrowAccount`、`Conversation` / `Message`、`Report`、`Review`、`Admin` / `AdminOperationLog`、`Image` / `ImageUploadGrant`、`Category`、`AiProvider` / `AiConversation` / `AiAgentRun` / `AiToolExecution`，以及 `ItemTextEmbedding`、`ItemPreferenceEmbedding`、`UserInterestEmbedding`、`ItemImageEmbedding` 等 `pgvector` 向量表与对应任务队列。
- **商品状态**：`pending_review` → `on_sale` → `reserved` / `trading` → `sold` | `off_shelf` | `rejected`（下单即锁定商品，禁止同一商品存在多个有效订单）。
- **订单状态**：`pending_payment` → `escrowed` → `shipped` → `completed` | `disputed` | `cancelled` | `refunded` | `closed`。
- **托管状态**：`held` | `released` | `refunded` | `frozen` | `closed`。

### 三层测试金字塔

| 层级 | 命令 | 说明 |
| --- | --- | --- |
| **单元测试** | `bun run test:unit` | Mock Prisma Client，**无需数据库**，秒级完成核心 Service 与 AI 工具单测 |
| **契约测试** | `bun run test:contract` | 验证完整 HTTP 管道与前后端 DTO 契约一致 |
| **集成 / E2E 测试** | `bun run test:integration` / `bun run e2e:reset` | 连接 PostgreSQL 测试库，执行真实事务与正/负向端到端校验 |

> 注意：因 Bun `mock.module` 跨文件隔离限制，请始终通过 `bun run test:unit` 运行单元测试，勿直接执行 `bun test src/`。

---

## 快速开始

### 1. 环境与配置

依赖：Bun、PostgreSQL 16（需启用 `pgvector` 扩展）、`config/` 下的 YAML 配置文件。

```bash
bun install
cp config/config.example.yaml config/config.development.yaml
```

按 `APP_ENV` 自动加载配置：`development`（默认）→ `config/config.development.yaml`，`test` → `config/config.test.yaml`，`production` → `config/config.production.yaml`（均已加入 `.gitignore`，切勿提交真实密钥）。

### 2. 数据库迁移与启动

```bash
APP_ENV=development bun --bun run prisma migrate deploy
APP_ENV=development bun run dev
```

服务默认监听 `http://localhost:3000`，API 位于 `/api/v1`，Scalar 文档位于 `/api/v1/openapi`。

### 3. 常用开发与运维命令

```bash
bun run check                   # typecheck + lint + format:check（提交前必跑）
bun run test:unit               # 单元测试（无需数据库）
bun run test:contract           # 契约测试
bun run test:all                # 单元 + 契约 + 集成测试
bun run cleanup:orphan-images   # 手动触发 COS 孤儿图片清理
bun run backfill:image-search   # 回填在售商品识图向量任务
```

---

## 相关仓库

| 仓库 | 定位 | 核心技术栈 |
| --- | --- | --- |
| **[SE_Backend](https://github.com/HuLunTunTao/SE_Backend)**（当前仓库） | 后端核心 API、AI Agent 与向量检索 | Bun · Elysia · Prisma · PostgreSQL / pgvector · Vercel AI SDK |
| **[SE_Frontend](https://github.com/HuLunTunTao/SE_Frontend)** | 学生端小程序 / H5 | Uni-app 3 · Vue 3 · TypeScript · SCSS |
| **[SE_Admin](https://github.com/HuLunTunTao/SE_Admin)** | 独立 Web 管理后台与 AI 审计台 | React 19 · TypeScript · Vite 8 · Tailwind CSS 4 · TanStack Query |
| **[SE_ImageSearch](https://github.com/HuLunTunTao/SE_ImageSearch)** | 本地 Rust 识图搜索 Worker | Rust · `tract-onnx` · MobileCLIP-S1 · pgvector |
| *[altcha-pow-client-for-uniapp-mp-weixin](https://github.com/HuLunTunTao/altcha-pow-client-for-uniapp-mp-weixin)* | 微信小程序原生 ALTCHA PoW 求解组件 | Uni-app · WebAssembly · PBKDF2 / SHA-256 |
| *[go_email_service](https://github.com/HuLunTunTao/go_email_service)* | 校园邮箱验证码邮件发送微服务 | Go · Gin · SMTP |
