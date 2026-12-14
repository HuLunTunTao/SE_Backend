<div align="center">
  <img src="./docs/images/icon-256.png" alt="禾易遗 Icon" height="88" />
  &nbsp;&nbsp;&nbsp;
  <img src="./docs/images/logo-banner.png" alt="中国农业大学 禾易遗 Logo" height="88" />
  <h1>禾易遗 · SE Backend</h1>
  <p><strong>中国农业大学校园二手交易平台后端核心服务（《软件工程》课程设计）</strong></p>
  <p>为学生端和管理后台提供 156 个 REST 和 WebSocket 接口，处理交易、私信、商品搜索、推荐和「问 AI」请求。</p>
  <p>
    <a href="#核心亮点与-ai-引擎">功能概览</a> ·
    <a href="#系统架构图">系统架构</a> ·
    <a href="#核心设计对象存储图片直传cos">图片直传设计</a> ·
    <a href="#api-端点总览">API 端点</a> ·
    <a href="./docs/architecture-and-ai.md">架构与状态机图集</a> ·
    <a href="#相关仓库">相关仓库</a>
  </p>
</div>

---

## 项目简介

**SE Backend** 为「禾易遗」学生端（`SE_Frontend`）和独立 Web 管理后台（`SE_Admin`）提供 API。服务使用 Bun、Elysia 和 TypeScript 开发，通过 Prisma ORM 访问 PostgreSQL 16，并用 pgvector 检索向量。识图任务写入 PostgreSQL 队列后，由本地 Rust 服务（`SE_ImageSearch`）异步处理。

> 钱包和担保托管仅用于课程模拟，不涉及真实支付、资金清算或商业物流。

---

## 核心亮点与 AI 引擎

| 模块 | 实现方式 |
| --- | --- |
| **问 AI** | 模型通过 Vercel AI SDK 的 `streamText` 按需调用 7 个工具（`search_items`、`recommend_for_me`、`get_item_detail`、`compare_items`、`calculate`、`get_platform_help`、`display_items`）。每次请求最多推理 6 步、调用工具 8 次，总超时为 35 秒。服务通过 SSE 返回文字和商品卡片，将运行记录写入 `AiAgentRun` 和 `AiToolExecution` 供管理员查阅。服务商和功能路由可通过数据库配置，修改后无需重启。 |
| **混合搜索** | 商品发布或编辑后，后台通过 `FOR UPDATE SKIP LOCKED` 领取任务，拼接商品文本（商品名权重为 3 倍），用智谱 GLM `embedding-3` 生成 1024 维向量并写入 `ItemTextEmbedding`。搜索时并行执行关键词匹配和 `pgvector` 余弦距离检索，用 RRF（Reciprocal Rank Fusion，`K=60`）合并排名，再用断崖检测（Cliff Detection）截断结果。文本距离上限为 `0.55`。 |
| **首页推荐** | `ItemPreferenceEmbedding` 记录商品名、分类、成色、校区和价格区间。`UserInterestEmbedding` 根据最近 20 条收藏和 10 条有效购买按时间衰减加权，延迟 60 秒合并更新。首页按 `0.8 × 相似度 + 0.15 × 新鲜度 + 0.05 × 每日稳定抖动` 排序，给较少出现的品类预留 10% 的位置，各品类交错展示。没有兴趣记录时，首页均衡展示各类商品。 |
| **以图搜图** | 后端校验自托管 ALTCHA 的一次性 `proof_token`，将任务写入 PostgreSQL 的 `ImageSearchTask` 表。Rust Worker（`SE_ImageSearch`）用 MobileCLIP-S1 提取特征，优先处理 `query`，再处理 `index_item`。后端用 `pgvector` 在 `ItemImageEmbedding` 中按余弦距离检索 512 维向量，再用断崖检测过滤结果。 |
| **辅助发布** | 根据表单内容生成标题和描述。如果当前服务商支持图片输入，模型也会参考商品实拍图。请求出错或超过 30 秒时，改用模板生成。 |
| **COS 图片直传** | 后端签发腾讯云 COS `PostObject` Policy，限制上传路径、MIME 类型和文件大小，并禁止覆盖。客户端直传后，后端用 `HeadObject` 核对元数据，确认无误后写入 `Image` 表。公开图片通过 302 跳转访问。后台定期清理未被引用的图片。 |
| **人机验证与交易** | 自托管的 ALTCHA 使用 PBKDF2 SHA-256 工作量证明，无需第三方验证服务。下单时，数据库事务将商品从 `on_sale` 改为 `reserved`，防止重复下单。金额以分为单位，用整数计算。WebSocket（`/api/v1/ws`）推送私信和系统事件。 |

---

## 系统架构图

### 1. 服务部署与通信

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

### 2. 后端分层与请求流程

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

课程服务器只有 2 vCPU 和 2 GiB 内存。为了减少带宽和内存占用，客户端把图片直接上传到腾讯云 COS。后端负责签发上传凭证，确认文件符合要求后才允许业务接口引用。访问公开图片时，后端返回 302 跳转。定时任务负责清理上传中断或不再使用的图片。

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

### 上传校验与文件清理

1. **按用途校验权限**。签发和确认时都要检查权限，并核对图片用途（`purpose`）。`default` 用于商品和私信，`image_search` 用于以图搜图，`appeal_evidence` 允许未认证的访客提交邮箱申诉凭证，`profile_avatar` 用于头像。
2. **限制上传条件**。后端在 COS Policy 的 `conditions` 中指定唯一的 `storage_key`、`Content-Type` 和 `content-length-range`，并设置 `x-cos-forbid-overwrite: true`，防止覆盖已有文件。
3. **确认上传**。发布商品、发送图片消息和识图等接口只接受经 `/image/confirm` 确认且归属校验通过的 `image_id`。`confirm` 用 `HeadObject` 核对文件元数据，只更新满足 `confirmedAt IS NULL` 的记录，避免并发请求重复确认。
4. **清理过期凭证和图片**。定时任务检查 `User.avatarImageId`、`Message.imageId`、`Item.imageIds`、`VerificationAppeal.evidenceImageIds`、`Report.evidenceImageIds` 和 `Order` 的发货及争议凭证，清理过期的上传授权和已无引用的图片。

---

## 问 AI、搜索与推荐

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

> [架构与状态机图集](./docs/architecture-and-ai.md)展示了「问 AI」调用 7 个工具的流程、混合搜索和偏好推荐的异步处理过程、ALTCHA 自托管 PoW 验证时序，以及商品和模拟担保订单的状态变化。

---

## API 端点总览

所有接口共用 `/api/v1` 前缀。访问 `/api/v1/openapi` 即可打开由 `@elysiajs/openapi` 自动生成的 Scalar 文档。

<div align="center">
  <img src="./docs/demo/openapi.png" alt="SE Backend OpenAPI Scalar 交互文档" width="90%" />
  <br />
  <sub>在 Scalar OpenAPI 3.1 文档左侧选择接口，右侧可以查看请求体并发送测试请求。</sub>
</div>

### 全部 156 个 `/api/v1` 端点

接口按业务模块分组，点击组名可展开查看方法和路径。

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

### 错误处理与响应格式

- **业务错误**由服务层以 `Result<T, E>` 返回。路由层调用 `respond()` 映射到预定义的错误码（`400 / 401 / 403 / 404 / 409 / 413 / 415 / 429 / 500 / 502`）。
- **JSON 响应**格式为 `{ code, message, data, request_id }`。分页数据的格式为 `{ list, pagination: { page, page_size, total, total_pages } }`。
- **链路追踪**：`request-id` 中间件通过 `AsyncLocalStorage` 将 `X-Request-Id` 透传至 Pino 日志与响应体。

### 核心数据模型与状态机

- **核心表**：`User`、`Item`、`Order`、`Wallet` / `WalletTransaction`、`EscrowAccount`、`Conversation` / `Message`、`Report`、`Review`、`Admin` / `AdminOperationLog`、`Image` / `ImageUploadGrant`、`Category`、`AiProvider` / `AiConversation` / `AiAgentRun` / `AiToolExecution`，以及 `ItemTextEmbedding`、`ItemPreferenceEmbedding`、`UserInterestEmbedding`、`ItemImageEmbedding` 等 `pgvector` 向量表与对应任务队列。
- **商品状态**：`pending_review` → `on_sale` → `reserved` / `trading` → `sold` | `off_shelf` | `rejected`（下单即锁定商品，禁止同一商品存在多个有效订单）。
- **订单状态**：`pending_payment` → `escrowed` → `shipped` → `completed` | `disputed` | `cancelled` | `refunded` | `closed`。
- **托管状态**：`held` | `released` | `refunded` | `frozen` | `closed`。

### 静态检查、单元测试与集成测试

| 层级 | 命令 | 说明 |
| --- | --- | --- |
| **单元测试** | `bun run test:unit` | Mock Prisma Client，**无需数据库**，秒级完成核心 Service 与 AI 工具单测 |
| **契约测试** | `bun run test:contract` | 验证完整 HTTP 管道与前后端 DTO 契约一致 |
| **集成 / E2E 测试** | `bun run test:integration` / `bun run e2e:reset` | 连接 PostgreSQL 测试库，执行真实事务与正/负向端到端校验 |

> 请用 `bun run test:unit` 运行单元测试。直接运行 `bun test src/` 时，不同文件中的 Bun `mock.module` 可能相互覆盖。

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
