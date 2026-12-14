# 禾易遗 · 后端核心 AI 与关键机制设计图集

> 返回主说明文档：[SE_Backend README](../README.md)

本文档补充展示后端五大核心机制的详细流程图与状态机，所有设计均对应当前真实代码实现。

---

## 1. 「问 AI」真 Tool-Calling Agent 执行流程

基于 Vercel AI SDK `streamText`，大模型可自主决策是否以及如何组合调用 7 个真实业务工具，结果经 SSE 实时流式推送，并全量写入 `AiAgentRun` / `AiToolExecution` 审计表。

```mermaid
flowchart TD
    U["用户发送自然语言提问"] --> PREP["并发: 创建 AiAgentRun + 加载历史对话上下文"]
    PREP --> LLM["大模型 streamText (供应商数据库可热配置)"]
    LLM --> DEC{"模型自主决策"}
    DEC -->|"需要查询或计算"| TOOLS
    DEC -->|"信息充分, 输出答复"| STREAM["SSE 流式推送 text_delta 与 item_cards"]

    subgraph TOOLS["7 个真实业务工具"]
        direction LR
        T1["search_items 混合检索"]
        T2["recommend_for_me 兴趣推荐"]
        T3["get_item_detail 商品详情"]
        T4["compare_items 多商品对比"]
        T5["calculate 数学计算"]
        T6["get_platform_help 平台规则"]
        T7["display_items 渲染商品卡片"]
    end

    TOOLS --> EXEC["超时保护执行工具 (查 PostgreSQL / pgvector)"]
    EXEC --> AUDIT["写入 AiToolExecution 审计表"]
    AUDIT --> LLM
    STREAM --> SAVE["持久化最终消息 + 命中商品 ID + Run 元数据"]

    DEC -.->|"运行硬约束"| LIM["最多 6 步 / 8 次工具调用 / 同参重复 <= 2 次 / 总超时 35s"]
```

---

## 2. 混合向量化语义搜索（RRF + 断崖检测）

文本搜索向量（`ItemTextEmbedding`）采用智谱 GLM `embedding-3`（1024 维），建索引时对商品名做 **3 倍加权**；检索时关键词与语义向量并行执行，经 RRF（`K=60`）融合排序，语义分支通过**断崖检测**（绝对上限 `0.55`）自动裁去低相关尾部噪声。

```mermaid
flowchart LR
    subgraph IDX["1. 离线异步建索引"]
        P["商品发布 / 编辑"] --> EQ["入队 ItemTextEmbeddingTask"]
        EQ --> SCH["每 5s 扫描 FOR UPDATE SKIP LOCKED"]
        SCH --> TXT["拼接文本: 商品名x3 + 分类 + 模板字段 + 成色 + 描述"]
        TXT --> GLM["智谱 GLM embedding-3 (1024 维)"]
        GLM --> UP[("Upsert ItemTextEmbedding + contentHash")]
    end

    subgraph QUERY["2. 在线混合检索"]
        Q["用户输入搜索词"] --> KW["关键词分支: name / description 子串匹配"]
        Q --> QE["生成查询 1024 维向量"] --> VS["pgvector 余弦距离检索 (distance < 0.55)"]
        VS --> CL["断崖检测: 在相邻距离最大跳变处截断"]
        KW --> RRF["RRF 融合排序 (K=60, 同权 1.0)"]
        CL --> RRF
        RRF --> OUT["返回融合后的在售商品列表"]
    end

    UP -.-> VS
```

---

## 3. 个性化喜好推荐（双向量空间 + 多样性交错）

推荐系统将「搜什么」和「喜欢什么」解耦为两套 1024 维向量：商品偏好向量额外编码**成色、交易校区与价格带**；用户兴趣向量根据最近 20 条收藏（权重 3/2/1 衰减）和最近 10 条有效购买（权重 2/1 衰减）经 **60 秒延迟合并**异步生成。

```mermaid
flowchart TD
    subgraph USER_SIG["用户兴趣画像异步管道"]
        ACT["收藏商品 / 有效购买 (escrowed, shipped, completed)"] --> DELAY["入队 UserInterestEmbeddingTask (60s 延迟合并)"]
        DELAY --> BUILD["加权拼接收藏与购买商品偏好文本 (contentHash 去重)"]
        BUILD --> UGLM["智谱 GLM embedding-3 (1024 维)"]
        UGLM --> UVEC[("UserInterestEmbedding")]
    end

    subgraph ITEM_SIG["商品偏好向量异步管道"]
        PUB["商品发布 / 编辑"] --> IBUILD["拼接: 商品名x2 + 分类 + 成色 + 校区 + 价格带 + 描述"]
        IBUILD --> IGLM["智谱 GLM embedding-3 (1024 维)"]
        IGLM --> IVEC[("ItemPreferenceEmbedding")]
    end

    subgraph RANK["首页推荐池与问 AI 推荐"]
        UVEC --> SCORE["余弦相似度x0.8 + 新鲜度x0.15 + 每日稳定抖动x0.05"]
        IVEC --> SCORE
        SCORE --> EXP["90% 高相关主体 + 10% 稀少类别探索名额"]
        EXP --> INTER["类别均匀交错 interleaveByCategory (防止同类霸屏)"]
        INTER --> FEED["返回分页推荐流 (无画像走类别均衡冷启动)"]
    end
```

---

## 4. 自托管 ALTCHA 工作量证明（PoW）人机验证

不依赖任何第三方验证码 SaaS，前后端完全自托管 PBKDF2 SHA-256 工作量证明。验证成功后签发**一次性 `proof_token`**，供校园邮箱发码与以图搜图接口消费即焚。

```mermaid
sequenceDiagram
    autonumber
    participant Client as 小程序原生组件 (WASM 求解器)
    participant ALT as 后端 altcha 模块
    participant BIZ as 受保护业务 (发验证码 / 以图搜图)

    Client->>ALT: POST /api/v1/user/altcha/sessions (purpose)
    ALT-->>Client: session_id + ticket (单用户频率限流)
    Client->>ALT: POST /api/v1/altcha/challenges (session_id, ticket)
    ALT-->>Client: challenge (PBKDF2 参数 + HMAC 签名)
    Note over Client: 本地 WASM 暴力求解工作量证明 nonce
    Client->>ALT: POST /api/v1/user/altcha/verify (payload)
    ALT->>ALT: 校验解正确性、HMAC 签名与防重放
    ALT-->>Client: 签发一次性 proof_token (带 TTL)
    Client->>BIZ: 携带 proof_token 调用业务接口
    BIZ->>ALT: consumeAltchaProof(purpose, token)
    ALT-->>BIZ: 校验匹配且未过期 -> 立即销毁 token
    BIZ-->>Client: 放行并执行业务
```

---

## 5. 领域状态机（商品与模拟担保订单）

### 5.1 商品状态机

买家下单通过数据库事务立即将商品从 `on_sale` 锁定为 `reserved`，杜绝同一件校园闲置商品被多人同时下单。

```mermaid
stateDiagram-v2
    [*] --> pending_review: 卖家提交发布
    pending_review --> on_sale: 审核通过
    pending_review --> rejected: 审核驳回
    on_sale --> reserved: 买家下单立即锁定
    reserved --> trading: 买家付款进入担保
    reserved --> on_sale: 未付款取消或超时释放
    trading --> sold: 买家确认收货完成
    trading --> on_sale: 退款或纠纷释放
    on_sale --> off_shelf: 卖家或管理员下架
    off_shelf --> on_sale: 重新上架
    sold --> [*]
    rejected --> [*]
```

### 5.2 模拟钱包与模拟担保订单状态机

`cancelled` 表示未付款取消或超时；`refunded` 表示模拟担保退款；`closed` 表示管理员介入争议或治理关闭。

```mermaid
stateDiagram-v2
    [*] --> pending_payment: 买家下单锁定商品
    pending_payment --> escrowed: 模拟钱包付款冻结至担保
    pending_payment --> cancelled: 未付款取消或超时
    escrowed --> shipped: 卖家发货或交付
    shipped --> completed: 买家确认收货释放资金给卖家
    escrowed --> disputed: 发起订单争议
    shipped --> disputed: 发起订单争议
    disputed --> refunded: 管理员裁决担保退款
    disputed --> completed: 管理员裁决打款卖家
    disputed --> closed: 管理员介入治理关闭
    cancelled --> [*]
    completed --> [*]
    refunded --> [*]
    closed --> [*]
```
