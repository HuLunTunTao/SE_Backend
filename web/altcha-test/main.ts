import 'altcha';
import './style.css';
import type { Challenge, VerifyResult, WidgetMethods } from 'altcha/types';

type AltchaWidgetElement = HTMLElement & WidgetMethods;

type MiniProgramWindow = Window & {
  wx?: {
    miniProgram?: {
      postMessage: (options: { data: unknown }) => void;
      navigateBack: (options?: { delta?: number }) => void;
    };
  };
};

const widget = document.querySelector<AltchaWidgetElement>('#altcha');
const statusElement = document.querySelector<HTMLElement>('#status');
const retryButton = document.querySelector<HTMLButtonElement>('#retry');
const fragment = new URLSearchParams(location.hash.slice(1));
const sessionId = fragment.get('session_id') ?? '';
const ticket = fragment.get('ticket') ?? '';
const miniProgramWindow = window as MiniProgramWindow;

history.replaceState(null, '', `${location.pathname}${location.search}`);

retryButton?.addEventListener('click', () => {
  miniProgramWindow.wx?.miniProgram?.navigateBack({ delta: 1 });
});

window.addEventListener('load', () => {
  void runVerification();
});

async function runVerification(): Promise<void> {
  if (widget === null || sessionId.length === 0 || ticket.length === 0) {
    showError('验证链接无效，请返回小程序重试。');
    return;
  }

  setStatus('正在获取验证挑战...');
  try {
    const challenge = await fetchChallenge();
    await widget.configure({
      challenge,
      language: 'zh',
      minDuration: 500,
      workers: 2,
    });
    setStatus('正在进行本地安全计算，请稍候...');
    const verified = await widget.verify();
    if (verified === null) throw new Error('verification_cancelled');
    complete(verified);
  } catch {
    showError('验证失败，正在返回小程序...');
  }
}

async function fetchChallenge(): Promise<Challenge> {
  const response = await fetch('/api/v1/altcha/challenges', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ session_id: sessionId, ticket }),
  });
  if (!response.ok) throw new Error('challenge_failed');
  const body = (await response.json()) as { data?: Challenge };
  if (body.data === undefined) throw new Error('challenge_missing');
  return body.data;
}

function complete(result: VerifyResult): void {
  setStatus('验证完成，正在返回小程序...');
  const message = {
    type: 'altcha_verified',
    session_id: sessionId,
    payload: result.payload,
    solve_time_ms: result.solution?.time ?? null,
  };
  miniProgramWindow.wx?.miniProgram?.postMessage({ data: message });
  setTimeout(() => {
    if (miniProgramWindow.wx?.miniProgram) {
      miniProgramWindow.wx.miniProgram.navigateBack({ delta: 1 });
      return;
    }
    setStatus('验证完成。当前不在微信小程序环境中。');
  }, 300);
}

function setStatus(text: string): void {
  if (statusElement !== null) statusElement.textContent = text;
}

function showError(text: string): void {
  setStatus(text);
  miniProgramWindow.wx?.miniProgram?.postMessage({
    data: {
      type: 'altcha_failed',
      session_id: sessionId,
      error: 'altcha_invalid',
    },
  });
  if (miniProgramWindow.wx?.miniProgram) {
    setTimeout(() => miniProgramWindow.wx?.miniProgram?.navigateBack({ delta: 1 }), 800);
    return;
  }
  if (retryButton !== null) retryButton.hidden = false;
}
