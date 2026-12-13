import { describe, expect, test } from 'bun:test';

const { createStreamResponse, typewriterStream } = await import('./stream.service');

describe('createStreamResponse', () => {
  test('returns a Response with correct headers', () => {
    const response = createStreamResponse((emit): Promise<void> => {
      emit({ type: 'run_start', seq: 0, run_id: 1, assistant_message_id: 2 });
      emit({ type: 'done', seq: 0, content_markdown: 'ok', status: 'completed' });
      return Promise.resolve();
    });

    expect(response.headers.get('Content-Type')).toBe('application/x-ndjson; charset=utf-8');
    expect(response.headers.get('Cache-Control')).toBe('no-cache, no-transform');
    expect(response.headers.get('X-Accel-Buffering')).toBe('no');
    expect(response.body).not.toBeNull();
  });

  test('emits NDJSON lines', async () => {
    const response = createStreamResponse((emit): Promise<void> => {
      emit({ type: 'run_start', seq: 0, run_id: 1, assistant_message_id: 2 });
      emit({ type: 'content_delta', seq: 0, delta: 'hello' });
      emit({ type: 'done', seq: 0, content_markdown: 'hello', status: 'completed' });
      return Promise.resolve();
    });

    const reader = response.body!.getReader() as ReadableStreamDefaultReader<Uint8Array>;
    const decoder = new TextDecoder();
    let fullText = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      fullText += decoder.decode(value, { stream: true });
    }
    fullText += decoder.decode();

    const lines = fullText.trim().split('\n');
    expect(lines.length).toBeGreaterThanOrEqual(3);

    for (const line of lines) {
      const parsed = JSON.parse(line) as { seq: unknown; type: unknown };
      expect(typeof parsed.seq).toBe('number');
      expect(typeof parsed.type).toBe('string');
    }
  });

  test('stream with only done event', async () => {
    const response = createStreamResponse((emit): Promise<void> => {
      emit({ type: 'done', seq: 0, content_markdown: 'test', status: 'completed' });
      return Promise.resolve();
    });

    const reader = response.body!.getReader() as ReadableStreamDefaultReader<Uint8Array>;
    const decoder = new TextDecoder();
    let fullText = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      fullText += decoder.decode(value, { stream: true });
    }
    fullText += decoder.decode();

    const lines = fullText.trim().split('\n');
    expect(lines.length).toBeGreaterThanOrEqual(1);
  });

  test('error event serialized correctly', async () => {
    const response = createStreamResponse((emit): Promise<void> => {
      emit({ type: 'error', seq: 0, code: 'chat_provider_timeout', recoverable: true });
      emit({ type: 'done', seq: 0, content_markdown: 'fallback', status: 'failed' });
      return Promise.resolve();
    });

    const reader = response.body!.getReader() as ReadableStreamDefaultReader<Uint8Array>;
    const decoder = new TextDecoder();
    let fullText = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      fullText += decoder.decode(value, { stream: true });
    }
    fullText += decoder.decode();

    const lines = fullText.trim().split('\n');
    const errorLine = JSON.parse(lines[0]!) as { type: unknown; code: unknown };
    expect(errorLine.type).toBe('error');
    expect(errorLine.code).toBe('chat_provider_timeout');
  });
});

describe('typewriterStream', () => {
  test('emits content in chunks', async () => {
    const events: { type: string; delta?: string }[] = [];
    const controller = new AbortController();

    await typewriterStream(
      '12345678901234567890', // 20 chars → at least 2 chunks of 12
      (e) => {
        if (e.type === 'content_delta' && 'delta' in e) {
          events.push({ type: e.type, delta: (e as { delta: string }).delta });
        }
      },
      controller.signal,
    );

    expect(events.length).toBeGreaterThanOrEqual(2);
    const fullText = events.map((e) => e.delta).join('');
    expect(fullText).toBe('12345678901234567890');
  });

  test('short text emits single chunk', async () => {
    const events: { type: string; delta?: string }[] = [];
    const controller = new AbortController();

    await typewriterStream(
      'hi',
      (e) => {
        if (e.type === 'content_delta' && 'delta' in e) {
          events.push({ type: e.type, delta: (e as { delta: string }).delta });
        }
      },
      controller.signal,
    );

    expect(events.length).toBe(1);
    expect(events[0]!.delta).toBe('hi');
  });

  test('stops on abort signal', async () => {
    const events: { type: string }[] = [];
    const controller = new AbortController();

    const promise = typewriterStream(
      'x'.repeat(1000),
      (e) => {
        events.push({ type: e.type });
      },
      controller.signal,
    );

    // abort after first chunk
    await new Promise((r) => setTimeout(r, 40));
    controller.abort();
    await promise;

    // should have emitted at most 2 chunks before abort
    expect(events.length).toBeLessThanOrEqual(3);
  });

  test('empty text emits nothing', async () => {
    const events: { type: string }[] = [];
    const controller = new AbortController();

    await typewriterStream(
      '',
      (e) => {
        events.push({ type: e.type });
      },
      controller.signal,
    );

    expect(events.length).toBe(0);
  });
});
