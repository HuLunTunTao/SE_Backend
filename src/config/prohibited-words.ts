// 商品发布/编辑使用的违禁词词库。
// 维护方式：直接编辑本文件后重启服务进程，无后台 API。
// 词条要求：
//   - 去除前后空白
//   - 英文一律小写（匹配端会做大小写折叠）
//   - 词条数量预期 < 1000；超过 5000 时考虑改用 Aho-Corasick
// 已知绕过手段（零宽字符插入、空格分隔、谐音/拆字）本期不处理。

export const PROHIBITED_WORDS = ['示例违禁词1', 'badword'] as const;

export type ProhibitedWord = (typeof PROHIBITED_WORDS)[number];
