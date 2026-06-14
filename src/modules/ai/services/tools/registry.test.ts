import { describe, expect, test } from 'bun:test';

const { getAgentToolDefinitions, getToolByName, executeRegisteredTool } = await import('./registry');

const mockCtx = {
  userId: 1, conversationId: 1, runId: 1,
  startedAt: Date.now(), signal: new AbortController().signal,
};

describe('Tool Registry', () => {
  // ── 工具注册 ──────────────────────────────────────────────────────
  test('returns 5 registered tools', () => {
    const defs = getAgentToolDefinitions();
    expect(defs.length).toBe(5);
  });

  test('tools have required fields', () => {
    for (const def of getAgentToolDefinitions()) {
      expect(def.type).toBe('function');
      expect(typeof def.function.name).toBe('string');
      expect(def.function.name.length).toBeGreaterThan(0);
      expect(typeof def.function.parameters).toBe('object');
    }
  });

  test('all expected tools are registered', () => {
    const names = getAgentToolDefinitions().map((d) => d.function.name);
    expect(names).toContain('search_items');
    expect(names).toContain('get_item_detail');
    expect(names).toContain('compare_items');
    expect(names).toContain('calculate');
    expect(names).toContain('get_platform_help');
  });

  test('getToolByName finds registered tools', () => {
    expect(getToolByName('search_items')).not.toBeNull();
    expect(getToolByName('calculate')).not.toBeNull();
  });

  test('getToolByName returns null for unknown tool', () => {
    expect(getToolByName('delete_item')).toBeNull();
    expect(getToolByName('')).toBeNull();
  });

  // ── 未知工具拒绝 ──────────────────────────────────────────────────
  test('rejects unknown tool name', async () => {
    const result = await executeRegisteredTool(
      { id: 'call_x', function: { name: 'hack_system', arguments: '{}' } },
      mockCtx,
    );
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe('UNKNOWN_TOOL');
  });

  // ── 非法 JSON 参数 ────────────────────────────────────────────────
  test('rejects malformed arguments JSON', async () => {
    const result = await executeRegisteredTool(
      { id: 'call_1', function: { name: 'calculate', arguments: 'not json' } },
      mockCtx,
    );
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe('INVALID_ARGS_JSON');
  });

  // ── 参数校验失败 ──────────────────────────────────────────────────
  test('rejects calculate with non-string expression', async () => {
    const result = await executeRegisteredTool(
      { id: 'call_2', function: { name: 'calculate', arguments: '{"expression": 123}' } },
      mockCtx,
    );
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe('INVALID_ARGS');
  });

  test('rejects search_items without query', async () => {
    const result = await executeRegisteredTool(
      { id: 'call_3', function: { name: 'search_items', arguments: '{}' } },
      mockCtx,
    );
    expect(result.ok).toBe(false);
  });

  // ── 成功执行 ──────────────────────────────────────────────────────
  test('executes calculate tool successfully', async () => {
    const result = await executeRegisteredTool(
      { id: 'call_4', function: { name: 'calculate', arguments: '{"expression": "2+2"}' } },
      mockCtx,
    );
    expect(result.ok).toBe(true);
    expect(result.toolMessage.role).toBe('tool');
    expect(result.toolMessage.tool_call_id).toBe('call_4');
  });

  test('executes get_platform_help successfully', async () => {
    const result = await executeRegisteredTool(
      { id: 'call_5', function: { name: 'get_platform_help', arguments: '{"topic": "payment_simulation"}' } },
      mockCtx,
    );
    expect(result.ok).toBe(true);
    expect(result.toolMessage.content).toContain('模拟');
  });
});
