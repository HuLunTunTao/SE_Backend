// AI 辅助描述 service — 根据已填信息生成建议描述。
// MVP 阶段使用简单模板，后续可接入真实 AI API。

export interface AiSuggestInput {
  category?: string;
  name?: string;
  condition?: string;
  price?: string;
  description?: string;
}

export function generateAiSuggestion(input: AiSuggestInput): string {
  const name = input.name || '这件商品';
  const condition = input.condition || '成色良好';
  const price = input.price != null ? `¥${input.price}` : '';
  const priceText = price ? `，售价${price}` : '';

  return `${name}，${condition}${priceText}。适合校园内同学自用，支持当面交易，欢迎咨询细节。`;
}
