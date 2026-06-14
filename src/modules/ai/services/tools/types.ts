// Tool Calling Agent —— 共享类型

export type ToolRiskLevel = 'read_only' | 'confirmation_required' | 'forbidden';

export interface AgentExecutionContext {
  userId: number;
  conversationId: number;
  runId: number;
  startedAt: number;
  signal: AbortSignal;
}

export interface ToolSuccess<TResult> {
  ok: true;
  data: TResult;
  meta: {
    durationMs?: number;
    truncated?: boolean;
    [key: string]: unknown;
  };
}

export interface ToolFailure {
  ok: false;
  error: string;
  message: string;
  retryable: false;
}

export type ToolResult<TResult> = ToolSuccess<TResult> | ToolFailure;

export interface ItemCardArtifact {
  type: 'item_card';
  itemId: number;
  name: string;
  price: string;
  coverImage: string | null;
}

export type UiArtifact = ItemCardArtifact;

export interface ToolDefinition<TArgs, TResult> {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  risk: ToolRiskLevel;
  timeoutMs: number;
  validateArgs: (raw: unknown) => { ok: true; value: TArgs } | { ok: false; error: string };
  execute: (
    args: TArgs,
    context: AgentExecutionContext,
  ) => Promise<ToolResult<TResult>>;
  buildUiArtifacts: (result: ToolResult<TResult>) => UiArtifact[];
}

export interface ParsedToolCall {
  id: string;
  function: { name: string; arguments: string };
}

export interface ExecutedToolCall {
  toolCallId: string;
  toolName: string;
  ok: boolean;
  toolMessage: { role: 'tool'; tool_call_id: string; content: string };
  uiArtifacts: UiArtifact[];
  errorCode: string | undefined;
}
