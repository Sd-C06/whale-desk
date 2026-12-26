import React, { useEffect, useSyncExternalStore } from 'react';

// 发布锁优先于旧缓存；只切默认值则保留老用户偏好。
export const ALLOW_DEV_MODE = true;
export const DEFAULT_DEV_MODE = true;
const key = 'dafeiyu.soul.devMode';
const allowKey = 'dafeiyu.soul.allowDevMode';
function initialMode() {
  if (!ALLOW_DEV_MODE) return false;
  try {
    const value = localStorage.getItem(key);
    if (value != null) return value === 'true' || value === '1';
  } catch {}
  return DEFAULT_DEV_MODE;
}
let currentDevMode = initialMode();
try {
  localStorage.setItem(allowKey, String(ALLOW_DEV_MODE));
  localStorage.setItem(key, String(currentDevMode));
} catch {}
const listeners = new Set();
function setMode(enabled, persist = true) {
  currentDevMode = ALLOW_DEV_MODE && !!enabled;
  if (persist) try {
    localStorage.setItem(allowKey, String(ALLOW_DEV_MODE));
    localStorage.setItem(key, String(currentDevMode));
  } catch {}
  listeners.forEach(fn => fn());
}
function syncMode(e) {
  if (e.key === key || e.key === null) setMode(initialMode(), false);
}
function subscribeMode(fn) {
  if (!listeners.size) window.addEventListener('storage', syncMode);
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
    if (!listeners.size) window.removeEventListener('storage', syncMode);
  };
}
export function useDevMode() {
  return [useSyncExternalStore(subscribeMode, () => currentDevMode), setMode];
}

const reason = err => String(err?.message ?? err ?? '');
const status = err => err?.status || reason(err).match(/\b(401|403|404|5\d\d)\b/)?.[1];
export function humanizeError(err, fallback = '暂时没有完成，请稍后再试。') {
  const text = reason(err);
  if (err?.name === 'TimeoutError' || /timeout|timed out|超时/i.test(text)) return '等得有点久，请稍后刷新核对。';
  if (/failed to fetch|network|load failed|网络|连接失败|offline/i.test(text)) return '暂时连不上服务，请检查连接后重试。';
  const code = Number(status(err));
  if (code === 401) return '登录已过期，请重新登录。';
  if (code === 403) return '当前没有访问权限。';
  if (code === 404) return '暂时找不到这项服务。';
  if (code >= 500) return '服务暂时繁忙，请稍后再试。';
  if (err?.name === 'SyntaxError' || /JSON|unexpected token/i.test(text)) return '没能读懂返回的数据，请刷新试试。';
  return fallback;
}

// Only keep protocol facts. Response text, request bodies, URLs and stacks can contain private data.
let errors = [];
const subscribers = new Set();
const subscribe = fn => { subscribers.add(fn); return () => subscribers.delete(fn); };
function publish(next) {
  errors = next;
  subscribers.forEach(fn => fn());
}
export function diagnostic(err) {
  const code = /^[1-5]\d{2}$/.test(status(err)) ? status(err) : '';
  const known = reason(err).match(/Failed to fetch|NetworkError|Load failed|Timed out|Unexpected end of JSON input|TimeoutError|AbortError|offline|暂时无法刷新|待办回执不一致|决定回执不一致|最新事项与提交的决定不一致|硬件采样数据无效|工作台暂时无法打开|小屋画面未加载/i);
  return [code && 'HTTP ' + code, known?.[0] || (err instanceof SyntaxError ? 'SyntaxError (JSON)' :
    ['TypeError','TimeoutError','NotAllowedError','AbortError'].includes(err?.name) ? err.name : 'Error')].filter(Boolean).join(' · ');
}
export function recordDiagError(source, error, context) {
  const method = ['GET', 'POST'].includes(context?.method) ? context.method : '';
  const endpoint = context?.endpoint || '';
  const code = diagnostic(error);
  const last = errors[0];
  const repeat = last && last.source === source && last.method === method && last.endpoint === endpoint && last.code === code;
  publish([{ at: Date.now(), source, method, endpoint, code, count: repeat ? last.count + 1 : 1 },
    ...errors.slice(repeat ? 1 : 0, repeat ? 30 : 29)]);
}
export const useDiagErrors = () => useSyncExternalStore(subscribe, () => errors);
export const clearDiagErrors = () => publish([]);

export function InlineAlert({ message, rawError, source, onRetry, onDismiss }) {
  const [devMode] = useDevMode();
  useEffect(() => {
    if (devMode && rawError) recordDiagError(source, rawError, rawError);
  }, [devMode, source, rawError]);
  const h = React.createElement;
  return h('div', { className: 'vz-alert', role: 'alert' },
    h('span', null, humanizeError(rawError, message)),
    onRetry && h('button', { type: 'button', onClick: onRetry }, '重试'),
    onDismiss && h('button', { type: 'button', onClick: onDismiss, 'aria-label': '关闭提示' }, '×'),
    devMode && rawError && h('details', null, h('summary', null, '详情'),
      h('code', null, [source, rawError.method, rawError.endpoint, diagnostic(rawError)].filter(Boolean).join(' · '))));
}
