// NDJSON 流式输出服务
//
// spec 第 11.6-11.7 节：
// - 后端使用 ReadableStream<Uint8Array>
// - 每条事件序列化为单行 JSON，以 \n 结尾
// - 打字机降级：12 字符/30ms

const TYPEWRITER_CHUNK = 12;
const TYPEWRITER_INTERVAL_MS = 30;
const HEARTBEAT_INTERVAL_MS = 15000;

// ─── 事件类型 ────────────────────────────────────────────────────────────

interface RunStartEvent {
  seq: number;
  type: 'run_start';
  run_id: number;
  assistant_message_id: number;
}

interface PhaseEvent {
  seq: number;
  type: 'phase';
  phase: string;
}

interface ContentDeltaEvent {
  seq: number;
  type: 'content_delta';
  delta: string;
}

interface ItemCardsEvent {
  seq: number;
  type: 'item_cards';
  items: Array<{ item_id: number; name: string; price: string; cover_image: string | null }>;
}

interface DoneEvent {
  seq: number;
  type: 'done';
  content_markdown: string;
  status: string;
}

interface ErrorEvent {
  seq: number;
  type: 'error';
  code: string;
  recoverable: boolean;
}

interface HeartbeatEvent {
  seq: number;
  type: 'heartbeat';
}

export type StreamEvent =
  | RunStartEvent
  | PhaseEvent
  | ContentDeltaEvent
  | ItemCardsEvent
  | DoneEvent
  | ErrorEvent
  | HeartbeatEvent;

// ─── 公开 API ────────────────────────────────────────────────────────────

export function createNdjsonStream(
  emitEvent: (event: StreamEvent) => void,
  signal: AbortSignal,
  onCancel?: () => void,
): { emit: (event: StreamEvent) => void; writerClose: () => void } {
  const encoder = new TextEncoder();
  let seq = 0;

  const emit = (event: StreamEvent): void => {
    if (signal.aborted) return;
    seq++;
    const line = JSON.stringify({ ...event, seq }) + '\n';
    emitEvent({ ...event, seq });
    // 实际写入由调用方通过 emitEvent 回调处理
    void line; // 由调用方编码
    void encoder; // 由调用方使用
  };

  const writerClose = (): void => {
    if (onCancel && signal.aborted) onCancel();
  };

  return { emit, writerClose };
}

/**
 * 通过 ReadableStream 创建 NDJSON 流式响应
 */
export function createStreamResponse(
  onStream: (
    emit: (event: StreamEvent) => void,
    signal: AbortSignal,
  ) => Promise<void>,
): Response {
  const encoder = new TextEncoder();
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let seq = 0;

  const stream = new ReadableStream({
    async start(controller) {
      const emit = (event: StreamEvent): void => {
        seq++;
        const line = JSON.stringify({ ...event, seq }) + '\n';
        controller.enqueue(encoder.encode(line));
      };

      // 心跳
      heartbeatTimer = setInterval(() => {
        try {
          seq++;
          controller.enqueue(encoder.encode(JSON.stringify({ seq, type: 'heartbeat' }) + '\n'));
        } catch {
          // 流已关闭
        }
      }, HEARTBEAT_INTERVAL_MS);

      try {
        await onStream(emit, controller.signal);
      } catch (err) {
        try {
          seq++;
          controller.enqueue(
            encoder.encode(
              JSON.stringify({
                seq,
                type: 'error',
                code: 'internal_error',
                recoverable: false,
              }) + '\n',
            ),
          );
        } catch {
          // 流已关闭
        }
        void err;
      } finally {
        if (heartbeatTimer !== null) clearInterval(heartbeatTimer);
        try {
          controller.close();
        } catch {
          // already closed
        }
      }
    },
    cancel() {
      if (heartbeatTimer !== null) clearInterval(heartbeatTimer);
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    },
  });
}

/**
 * 打字机降级：将完整文本以固定间隔分块模拟流式输出
 */
export async function typewriterStream(
  fullText: string,
  emit: (event: StreamEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  let pos = 0;
  while (pos < fullText.length && !signal.aborted) {
    const chunk = fullText.slice(pos, pos + TYPEWRITER_CHUNK);
    pos += TYPEWRITER_CHUNK;
    emit({ type: 'content_delta', delta: chunk, seq: 0 });
    await sleep(TYPEWRITER_INTERVAL_MS);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
