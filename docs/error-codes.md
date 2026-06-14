# 错误码参考

## HTTP 状态码

| 状态码 | 错误消息 | 语义 | 使用场景 |
|--------|---------|------|---------|
| 400 | invalid_params | 请求参数无效 | 缺少必填字段、格式错误、校验失败 |
| 400 | email_required | 需要邮箱 | 邮箱认证相关 |
| 400 | email_domain_not_allowed | 邮箱域名不允许 | 非校内邮箱 |
| 400 | email_identity_format_not_allowed | 邮箱身份格式无效 | 不符合学号/工号规则 |
| 400 | altcha_expired | ALTCHA 挑战已过期 | 验证码超时 |
| 400 | altcha_invalid | ALTCHA 挑战无效 | 验证码校验失败 |
| 401 | unauthorized | 未授权 | Token 缺失/无效/过期 |
| 403 | forbidden | 禁止访问 | 权限不足、被封禁 |
| 404 | not_found | 资源不存在 | GET_BY_ID 时资源未找到 |
| 404 | wallet_not_found | 钱包不存在 | 防御性检查（理论上不会触发） |
| 409 | conflict | 状态冲突 | 重复操作、状态不允许 |
| 409 | email_already_verified | 邮箱已认证 | 重复认证 |
| 409 | email_already_bound | 邮箱已绑定其他用户 | 绑定冲突 |
| 409 | email_rate_limited | 邮箱发送频率限制 | 短时间内重复发送 |
| 409 | altcha_replayed | ALTCHA 重放攻击 | 重复使用 proof |
| 409 | wallet_unavailable | 钱包不可用 | 钱包被冻结 |
| 409 | insufficient_balance | 余额不足 | 支付时余额不够 |
| 413 | payload_too_large | 请求体过大 | 图片/文件超过大小限制 |
| 415 | unsupported_media_type | 不支持的媒体类型 | 上传了不允许的文件格式 |
| 429 | altcha_rate_limited | ALTCHA 频率限制 | 短时间内请求过多 challenge |
| 500 | internal_error | 内部错误 | 未预期的服务端异常 |
| 500 | email_send_failed | 邮件发送失败 | SMTP 发送错误 |
| 502 | ai_test_failed | AI 提供商测试失败 | AI 接口连通性测试失败 |

## 空结果处理规范

| 端点类型 | 空结果 HTTP 状态 | 响应体 | 示例 |
|---------|-----------------|--------|------|
| LIST（列表查询） | 200 | `{ list: [], pagination: { total: 0 } }` | GET /conversations |
| GET_BY_ID（按 ID 获取） | 404 | `{ code: 404, message: 'not_found' }` | GET /items/:id |
| GET_MY_LATEST（获取我的最新） | 200 | `{ data: null }` | GET /appeals/latest |

## 开发规范

1. 服务层所有业务错误必须通过 `Result<T, E>` 返回，禁止 `throw`
2. 新增错误字符串必须先注册到 `src/utils/errors.ts` 的 `apiErrorDefinitions`
3. 路由层统一使用 `respond(result)` 映射错误，禁止手写 `status(NNN, buildErrorResponse(...))`
4. HTTP 状态码必须在 `ApiErrorCode` 类型定义中（10 个值）
