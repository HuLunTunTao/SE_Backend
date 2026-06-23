// calculate 工具 —— 安全表达式解析器，不使用 eval()

import type { ToolDefinition, ToolResult } from './types';

interface CalcArgs {
  expression: string;
}
interface CalcResult {
  expression: string;
  result: number;
  formatted: string;
}

// 小型递归下降解析器：数字 + - * / % ( )
// 最多 50 token, 10 层括号

function safeEval(expr: string): number {
  const tokens = tokenize(expr);
  if (tokens.length === 0) throw new Error('empty');
  if (tokens.length > 50) throw new Error('too many tokens');
  const parser = new Parser(tokens);
  const result = parser.parseExpression(0);
  if (parser.pos < tokens.length) throw new Error('unexpected token');
  if (!Number.isFinite(result)) throw new Error('division by zero');
  return result;
}

type Token =
  | { type: 'num'; value: number }
  | { type: 'op'; value: string }
  | { type: 'lparen' }
  | { type: 'rparen' };

function tokenize(s: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < s.length) {
    const ch = s[i]!;
    if (ch === ' ') {
      i += 1;
      continue;
    }
    if ((ch >= '0' && ch <= '9') || ch === '.') {
      let num = '';
      while (i < s.length && ((s[i]! >= '0' && s[i]! <= '9') || s[i] === '.')) {
        num += s[i];
        i += 1;
      }
      tokens.push({ type: 'num', value: parseFloat(num) });
    } else if ('+-*/%'.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i += 1;
    } else if (ch === '(') {
      tokens.push({ type: 'lparen' });
      i += 1;
    } else if (ch === ')') {
      tokens.push({ type: 'rparen' });
      i += 1;
    } else {
      throw new Error(`invalid char: ${ch}`);
    }
  }
  return tokens;
}

class Parser {
  tokens: Token[];
  pos = 0;
  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }
  depth = 0;

  parseExpression(minPrec: number): number {
    let left = this.parsePrimary();
    while (this.pos < this.tokens.length) {
      const t = this.tokens[this.pos];
      if (t?.type !== 'op') break;
      const prec = precedence(t.value);
      if (prec < minPrec) break;
      this.pos += 1;
      const right = this.parseExpression(prec + 1);
      switch (t.value) {
        case '+':
          left += right;
          break;
        case '-':
          left -= right;
          break;
        case '*':
          left *= right;
          break;
        case '/':
          if (right === 0) throw new Error('division by zero');
          left /= right;
          break;
        case '%':
          left %= right;
          break;
      }
    }
    return left;
  }

  parsePrimary(): number {
    const t = this.tokens[this.pos];
    if (!t) throw new Error('unexpected end');
    if (t.type === 'num') {
      this.pos += 1;
      return t.value;
    }
    if (t.type === 'lparen') {
      this.depth += 1;
      if (this.depth > 10) throw new Error('too many parens');
      this.pos += 1;
      const v = this.parseExpression(0);
      const close = this.tokens[this.pos];
      if (close?.type !== 'rparen') throw new Error('missing )');
      this.pos += 1;
      this.depth -= 1;
      return v;
    }
    if (t.type === 'op' && t.value === '-') {
      this.pos += 1;
      return -this.parsePrimary();
    }
    throw new Error('unexpected token');
  }
}

function precedence(op: string): number {
  if (op === '+' || op === '-') return 1;
  if (op === '*' || op === '/' || op === '%') return 2;
  return 0;
}

export const calculateTool: ToolDefinition<CalcArgs, CalcResult> = {
  name: 'calculate',
  description: '安全计算数学表达式，支持 + - * / % 和括号。',
  parameters: {
    type: 'object',
    properties: { expression: { type: 'string', minLength: 1, maxLength: 200 } },
    required: ['expression'],
    additionalProperties: false,
  },
  risk: 'read_only',
  timeoutMs: 3000,
  validateArgs(raw) {
    if (typeof raw !== 'object' || raw === null) return { ok: false, error: 'args must be object' };
    const a = raw as Record<string, unknown>;
    if (typeof a['expression'] !== 'string') return { ok: false, error: 'expression required' };
    return { ok: true, value: { expression: a['expression'] } };
  },
  // eslint-disable-next-line @typescript-eslint/require-await -- ToolDefinition.execute 签名要求返回 Promise,去掉 async 会改变对外类型
  async execute(args): Promise<ToolResult<CalcResult>> {
    try {
      // 只允许数字、空格、小数点、括号和 + - * / %
      if (/[^0-9.+\-*/%()\s]/.test(args.expression)) {
        return {
          ok: false,
          error: 'INVALID_EXPRESSION',
          message: '表达式包含非法字符。',
          retryable: false,
        };
      }
      const value = safeEval(args.expression);
      return {
        ok: true,
        data: { expression: args.expression, result: value, formatted: stripTrailingZeros(value) },
        meta: {},
      };
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'unknown';
      return {
        ok: false,
        error: 'CALCULATION_FAILED',
        message: `计算失败：${msg}。`,
        retryable: false,
      };
    }
  },
  buildUiArtifacts() {
    return [];
  },
};

function stripTrailingZeros(n: number): string {
  const s = n.toFixed(8);
  return parseFloat(s).toString();
}
