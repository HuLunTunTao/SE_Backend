// get_platform_help 工具 —— 固定规则常量
import type { ToolDefinition, ToolResult } from './types';

interface HelpArgs {
  topic: string;
}
interface HelpResult {
  topic: string;
  content: string;
}

const HELP_CONTENTS: Record<string, string> = {
  publishing:
    '发布商品流程：1. 填写商品信息（名称、分类、成色、价格、描述、交易地点）。2. 上传商品图片。3. 提交审核。4. 管理员审核通过后商品上架。每个用户发布商品数量无限制。',
  buying:
    '购买流程：1. 浏览商品并下单。2. 在订单中确认交易方式。3. 平台使用模拟钱包和模拟托管进行课程演示。4. 卖家发货后买家确认收货。5. 交易完成后可评价。',
  payment_simulation:
    '本平台为课程演示项目。钱包和托管均为模拟实现，不使用真实货币。付款时从模拟钱包扣款、资金进入模拟托管；买家确认收货后从模拟托管释放给卖家。所有操作均为演示性质。',
  dispute:
    '争议流程：1. 买家可在交易过程中发起争议。2. 描述争议理由并上传凭证。3. 管理员审核争议并做出裁决。4. 裁决结果包括继续交易、退款或平台强制关闭。',
  reporting:
    '举报流程：1. 用户可举报违规商品。2. 选择举报类型并描述原因。3. 管理员审核举报。4. 举报成立后商品可能被下架。',
  verification:
    '邮箱认证：用户需使用学校邮箱完成认证后才能发布商品和进行交易。认证流程：输入学校邮箱 → 接收验证码 → 填写验证码完成认证。注意，必须使用cau学工号邮箱（如202x307120335@cau.edu.cn），不能使用别名邮箱。如果有平台不能识别的特殊情况，请提交申述，等待管理员手动审核。',
  image_search:
    '识图搜索：用户上传图片后，系统使用图像向量技术搜索外观相似的在售商品。注意：当前 AI Agent 暂不接入识图搜索功能，请使用首页的识图按钮。',
};

export const getPlatformHelpTool: ToolDefinition<HelpArgs, HelpResult> = {
  name: 'get_platform_help',
  description: '查询平台规则和使用方法。',
  parameters: {
    type: 'object',
    properties: {
      topic: { type: 'string', enum: Object.keys(HELP_CONTENTS) },
    },
    required: ['topic'],
    additionalProperties: false,
  },
  risk: 'read_only',
  timeoutMs: 2000,
  validateArgs(raw) {
    if (typeof raw !== 'object' || raw === null) return { ok: false, error: 'args must be object' };
    const a = raw as Record<string, unknown>;
    const topic = typeof a['topic'] === 'string' ? a['topic'] : '';
    if (!(topic in HELP_CONTENTS)) return { ok: false, error: `unknown topic: ${topic}` };
    return { ok: true, value: { topic } };
  },
  // eslint-disable-next-line @typescript-eslint/require-await -- ToolDefinition.execute 签名要求返回 Promise,去掉 async 会改变对外类型
  async execute(args): Promise<ToolResult<HelpResult>> {
    return {
      ok: true,
      data: { topic: args.topic, content: HELP_CONTENTS[args.topic] ?? '未找到相关内容。' },
      meta: {},
    };
  },
  buildUiArtifacts() {
    return [];
  },
};
