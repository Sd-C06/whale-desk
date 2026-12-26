import React, { useCallback, useEffect, useRef, useState } from 'react';
import { requestDafeiyu } from './config';
import { InlineAlert, humanizeError, useDevMode } from './devMode';
import { cleanChatDisplayName, clockFmt, formatBj } from './agendaHelpers';

const SLOT_NAMES = {
  group_notes: '会话速记',
  coordination: '统筹',
  soul_wakeup: 'Soul 唤醒',
  soul_chat: 'Soul 自由问答',
};

const SERVICE_STATUS_LABELS = {
  running: '运行中',
  starting: '启动中',
  stopped: '未运行',
  unconfigured: '未配置',
  failed: '异常',
};

const SERVICE_ACTION_LABELS = {
  started: '已启动',
  already_running: '已在运行',
  starting: '启动中',
  failed: '失败',
  already_stopped: '已是关闭状态',
  stopped: '已关闭',
};

const OUTBOX_META = {
  platform_accepted: { label: '平台已确认', cls: 'vz-badge-ok' },
  pending: { label: '待发出', cls: 'vz-badge-brand' },
  sending: { label: '发送中', cls: 'vz-badge-brand' },
  waiting_context: { label: '待刷新上下文', cls: 'vz-badge-warn' },
  unknown: { label: '平台结果未知', cls: 'vz-badge-err' },
  failed: { label: '发送失败', cls: 'vz-badge-err' },
  expired: { label: '已过期', cls: '' },
};

const OUTBOX_REASONS = {
  segment_rejected: '消息段发送失败',
  context_expired: '会话上下文已失效',
  request_timeout: '平台响应超时',
  connection_failed: '平台连接失败',
  rate_limited: '平台限流',
  platform_failure: '未取得平台回执',
  unknown_failure: '未取得明确回执',
  unknown_retry_exhausted: '自动补发已达上限，请核对平台实际送达',
  clawbot_disabled: '已关闭 ClawBot 推送，停止自动补发',
  lease_expired: '发送租约已过期',
  interrupted: '提交被中断',
};

const pendingSystemUncertain = new Set();

function isUncertainWriteError(err) {
  if (!err) return true;
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return true;
  if (typeof err.status === 'number' && err.status >= 400 && err.status < 500) return false;
  return true;
}

function fmtInt(n) {
  return n == null ? '—' : Number(n).toLocaleString('zh-CN');
}

function fmtPct(rate) {
  return rate == null ? '—' : (rate * 100).toFixed(2) + '%';
}

function cacheRate(r) {
  return r && r.inputs > 0 ? r.hits / r.inputs : null;
}

function aggregateTokens(tokens) {
  let prompt = 0;
  let completion = 0;
  let hit = 0;
  let measuredPrompt = 0;
  let cost = 0;
  let covered = 0;
  let receipts = 0;
  let settled = 0;
  let hasCost = false;
  for (const rows of Object.values(tokens || {})) {
    for (const r of rows || []) {
      settled += r.settled_tokens ?? 0;
      prompt += r.prompt_tokens ?? 0;
      completion += r.completion_tokens ?? 0;
      hit += r.covered_hit_tokens ?? 0;
      measuredPrompt += r.covered_prompt_tokens ?? 0;
      if (r.flash_offpeak_cny != null) {
        cost += r.flash_offpeak_cny;
        hasCost = true;
      }
      covered += r.covered_count ?? 0;
      receipts += r.receipt_count ?? 0;
    }
  }
  const hitRate = measuredPrompt > 0 ? hit / measuredPrompt : null;
  return { settled, prompt, completion, hit, measuredPrompt, hitRate, cost: hasCost ? cost : null, covered, receipts };
}

function isOutboxExhausted(o) {
  return o?.status === 'unknown' && o?.last_error_code === 'unknown_retry_exhausted';
}

function isOutboxDisabled(o) {
  return o?.last_error_code === 'clawbot_disabled';
}

// Structured clean-mode service summary: never leaks raw ports, IPs, PIDs, paths, or technical adapter strings.
function cleanServiceDetail(row) {
  if (row?.running) return '服务运行正常';
  if (row?.status === 'starting') return '正在启动中';
  if (row?.status === 'unconfigured') return '尚未配置，按需启用';
  if (row?.status === 'failed') return '服务状态异常，可点启动重试';
  return '当前未运行，按需手动开启';
}

const INIT_SOURCES = {
  services: { status: 'idle', updatedAt: null },
  usage: { status: 'idle', updatedAt: null },
  warnings: { status: 'idle', updatedAt: null },
  settings: { status: 'idle', updatedAt: null },
};

export function SystemWorkspace({ paused }) {
  const [devMode] = useDevMode();
  const [servicesSnap, setServicesSnap] = useState(null);
  const [usageSnap, setUsageSnap] = useState(null);
  const [warnings, setWarnings] = useState(null);
  const [settingsMeta, setSettingsMeta] = useState(null);
  const [sourceState, setSourceState] = useState(INIT_SOURCES);
  const [fullUsage, setFullUsage] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [feedback, setFeedback] = useState('');
  const [reconcile, setReconcile] = useState('');
  const [rowErrors, setRowErrors] = useState({});
  const [busyServices, setBusyServices] = useState(() => new Map());
  const [resettingCoord, setResettingCoord] = useState(false);
  const [serviceUncertain, setServiceUncertain] = useState(() => pendingSystemUncertain.has('service'));
  const [coordUncertain, setCoordUncertain] = useState(() => pendingSystemUncertain.has('coord'));

  const mountedRef = useRef(true);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const seqRef = useRef(0);
  const pendingRef = useRef(null);
  const busyServicesRef = useRef(new Map()); // key -> { action, ctrl }
  const serviceCtrlsRef = useRef(new Set());
  const coordCtrlRef = useRef(null);
  const resettingCoordRef = useRef(false);
  const coordPostPendingRef = useRef(false);

  const syncBusyView = useCallback(() => {
    const view = new Map();
    for (const [k, rec] of busyServicesRef.current) view.set(k, rec.action);
    setBusyServices(view);
  }, []);

  const abortInFlight = useCallback(() => {
    const hadSvc = serviceCtrlsRef.current.size > 0;
    const hadCoord = coordPostPendingRef.current;
    for (const c of [...serviceCtrlsRef.current]) c.abort();
    serviceCtrlsRef.current.clear();
    busyServicesRef.current.clear();
    coordCtrlRef.current?.abort();
    coordCtrlRef.current = null;
    resettingCoordRef.current = false;
    coordPostPendingRef.current = false;
    if (hadSvc) pendingSystemUncertain.add('service');
    if (hadCoord) pendingSystemUncertain.add('coord');
    if (mountedRef.current) {
      setBusyServices(new Map());
      setResettingCoord(false);
      if (hadSvc) setServiceUncertain(true);
      if (hadCoord) setCoordUncertain(true);
    }
  }, []);

  useEffect(
    () => () => {
      mountedRef.current = false;
      seqRef.current += 1;
      pendingRef.current?.abort();
      abortInFlight();
    },
    [abortInFlight],
  );

  const refresh = useCallback(async (force = false) => {
    if (!mountedRef.current) return null;
    if (busyServicesRef.current.size > 0 || resettingCoordRef.current) return null;
    if (force !== true && (document.hidden || pausedRef.current)) return null;
    const id = ++seqRef.current;
    pendingRef.current?.abort();
    const ctrl = (pendingRef.current = new AbortController());
    const sig = AbortSignal.any([ctrl.signal, AbortSignal.timeout(12000)]);
    try {
      const [svcRes, useRes, warnRes, setRes] = await Promise.allSettled([
        requestDafeiyu('services/status', undefined, sig),
        requestDafeiyu('overview?scope=usage', undefined, sig),
        requestDafeiyu('usage-warnings', undefined, sig),
        requestDafeiyu('settings', undefined, sig),
      ]);
      if (!mountedRef.current || id !== seqRef.current || ctrl.signal.aborted) return null;
      const now = Date.now();
      let anyOk = false;
      let firstErr = null;
      const nextSources = {};
      if (svcRes.status === 'fulfilled') {
        setServicesSnap(svcRes.value);
        nextSources.services = { status: 'ok', updatedAt: now };
        anyOk = true;
      } else {
        firstErr ||= svcRes.reason;
        nextSources.services = { status: 'error' };
      }
      if (useRes.status === 'fulfilled') {
        setUsageSnap(useRes.value);
        nextSources.usage = { status: 'ok', updatedAt: now };
        anyOk = true;
      } else {
        firstErr ||= useRes.reason;
        nextSources.usage = { status: 'error' };
      }
      if (warnRes.status === 'fulfilled') {
        setWarnings(Array.isArray(warnRes.value) ? warnRes.value : []);
        nextSources.warnings = { status: 'ok', updatedAt: now };
        anyOk = true;
      } else {
        firstErr ||= warnRes.reason;
        nextSources.warnings = { status: 'error' };
      }
      if (setRes.status === 'fulfilled') {
        setSettingsMeta({
          memory_bank: setRes.value?.memory_bank ?? null,
          binding: setRes.value?.binding ?? null,
        });
        nextSources.settings = { status: 'ok', updatedAt: now };
        anyOk = true;
      } else {
        firstErr ||= setRes.reason;
        nextSources.settings = { status: 'error' };
      }
      setSourceState(prev => ({
        services: { ...prev.services, ...nextSources.services },
        usage: { ...prev.usage, ...nextSources.usage },
        warnings: { ...prev.warnings, ...nextSources.warnings },
        settings: { ...prev.settings, ...nextSources.settings },
      }));
      setLoadError(firstErr);
      if (svcRes.status === 'fulfilled') setRowErrors({});
      if (useRes.status === 'fulfilled') {
        setFeedback(old => (old.includes('刷新最新用量失败') ? '统筹上下文已重置，最新用量已同步' : old));
      }
      const cleared = [];
      if (svcRes.status === 'fulfilled' && pendingSystemUncertain.has('service') && !pausedRef.current) {
        pendingSystemUncertain.delete('service');
        setServiceUncertain(false);
        cleared.push('服务状态');
      }
      if (useRes.status === 'fulfilled' && pendingSystemUncertain.has('coord') && !pausedRef.current) {
        pendingSystemUncertain.delete('coord');
        setCoordUncertain(false);
        cleared.push('统筹代次');
      }
      if (cleared.length > 0) {
        setReconcile(`上次操作在等待中中断或超时，已重新核对最新${cleared.join('与')}，请确认后再决定是否重复操作。`);
      }
      return anyOk;
    } catch (err) {
      if (mountedRef.current && id === seqRef.current && !ctrl.signal.aborted) setLoadError(err);
      return null;
    }
  }, []);

  useEffect(() => {
    if (paused) {
      abortInFlight();
      return;
    }
    void refresh(true);
    const timer = setInterval(() => void refresh(false), 15000);
    const onSync = () => void refresh(false);
    window.addEventListener('dafeiyu:soul-session-updated', onSync);
    return () => {
      clearInterval(timer);
      window.removeEventListener('dafeiyu:soul-session-updated', onSync);
      seqRef.current += 1;
      pendingRef.current?.abort();
    };
  }, [paused, refresh, abortInFlight]);

  const anyStarting = Boolean(servicesSnap?.services?.some(s => s.status === 'starting'));
  useEffect(() => {
    if (!anyStarting || paused || busyServices.size > 0) return;
    const timer = setTimeout(() => void refresh(false), 3000);
    return () => clearTimeout(timer);
  }, [anyStarting, paused, busyServices, refresh]);

  async function controlService(action, row = null) {
    if (serviceUncertain) return;
    const key = row?.id ?? 'all';
    if (busyServicesRef.current.has(key) || busyServicesRef.current.has('all') || (!row && busyServicesRef.current.size > 0)) {
      return;
    }
    // Invalidate any in-flight background poll so stale GET snapshots can never overwrite a newer POST receipt.
    seqRef.current += 1;
    pendingRef.current?.abort();
    const ctrl = new AbortController();
    busyServicesRef.current.set(key, { action, ctrl });
    syncBusyView();
    serviceCtrlsRef.current.add(ctrl);
    setActionError(null);
    setFeedback('');
    setReconcile('');
    try {
      const data = await requestDafeiyu(
        'services/' + action,
        row ? { service_id: row.id } : {},
        AbortSignal.any([ctrl.signal, AbortSignal.timeout(20000)]),
      );
      if (!mountedRef.current || ctrl.signal.aborted) return;
      seqRef.current += 1;
      pendingRef.current?.abort();
      const now = Date.now();
      setServicesSnap(old =>
        !row || !old
          ? data
          : {
              ...old,
              services: (old.services || []).map(svc =>
                svc.id === key ? (data.services || []).find(s => s.id === key) ?? svc : svc,
              ),
            },
      );
      setSourceState(prev => ({ ...prev, services: { status: 'ok', updatedAt: now } }));
      setRowErrors(old => {
        const next = { ...old };
        for (const r of data.results || []) next[r.id] = r.status === 'failed' ? r.detail : null;
        return next;
      });
      const failed = (data.results || []).some(r => r.status === 'failed');
      const counts = new Map();
      for (const r of data.results || []) counts.set(r.status, (counts.get(r.status) ?? 0) + 1);
      const text =
        row && data.results?.[0]
          ? `${SERVICE_ACTION_LABELS[data.results[0].status] || data.results[0].status} · ${row.name}`
          : [...counts].map(([st, n]) => `${SERVICE_ACTION_LABELS[st] || st} ${n} 项`).join('，');
      if (failed) setActionError(new Error(text));
      else setFeedback(text || '服务操作已执行');
      window.dispatchEvent(new Event('dafeiyu:soul-session-updated'));
    } catch (err) {
      if (!mountedRef.current || ctrl.signal.aborted) return;
      if (isUncertainWriteError(err)) {
        pendingSystemUncertain.add('service');
        setServiceUncertain(true);
      }
      if (row) setRowErrors(old => ({ ...old, [key]: err }));
      setActionError(err);
    } finally {
      serviceCtrlsRef.current.delete(ctrl);
      if (busyServicesRef.current.get(key)?.ctrl === ctrl) {
        busyServicesRef.current.delete(key);
        if (mountedRef.current) syncBusyView();
      }
    }
  }

  async function resetCoordThread() {
    if (resettingCoordRef.current || coordUncertain) return;
    // Invalidate any in-flight poll before resetting so stale generation cannot overwrite POST response.
    seqRef.current += 1;
    pendingRef.current?.abort();
    coordCtrlRef.current?.abort();
    const ctrl = (coordCtrlRef.current = new AbortController());
    resettingCoordRef.current = true;
    coordPostPendingRef.current = true;
    setResettingCoord(true);
    setActionError(null);
    setFeedback('');
    setReconcile('');
    try {
      const nextThread = await requestDafeiyu('coord-reset', {}, AbortSignal.any([ctrl.signal, AbortSignal.timeout(15000)]));
      coordPostPendingRef.current = false;
      if (!mountedRef.current || ctrl.signal.aborted) return;
      seqRef.current += 1;
      pendingRef.current?.abort();
      if (nextThread && typeof nextThread.generation === 'number') {
        setUsageSnap(old => (old ? { ...old, coord_thread: nextThread } : old));
      }
      setFeedback(
        nextThread?.generation != null
          ? `已重置统筹上下文（已切至第 ${nextThread.generation} 代）`
          : '已重置统筹上下文（切换至下一代）',
      );
      try {
        const nextUsage = await requestDafeiyu(
          'overview?scope=usage',
          undefined,
          AbortSignal.any([ctrl.signal, AbortSignal.timeout(12000)]),
        );
        if (mountedRef.current && !ctrl.signal.aborted) {
          setUsageSnap(nextUsage);
          setSourceState(prev => ({ ...prev, usage: { status: 'ok', updatedAt: Date.now() } }));
          setLoadError(null);
          window.dispatchEvent(new Event('dafeiyu:soul-session-updated'));
        }
      } catch (readErr) {
        if (!ctrl.signal.aborted && mountedRef.current) {
          setFeedback(
            nextThread?.generation != null
              ? `统筹上下文已重置至第 ${nextThread.generation} 代，但刷新最新用量失败或超时，请点击「重试」或「刷新」。`
              : '统筹上下文已重置，但刷新最新用量失败或超时，请点击「重试」或「刷新」。',
          );
          setLoadError(readErr);
        }
      }
    } catch (err) {
      if (mountedRef.current && !ctrl.signal.aborted) {
        if (isUncertainWriteError(err)) {
          pendingSystemUncertain.add('coord');
          setCoordUncertain(true);
        }
        setActionError(err);
      }
    } finally {
      if (coordCtrlRef.current === ctrl) {
        coordCtrlRef.current = null;
        resettingCoordRef.current = false;
        coordPostPendingRef.current = false;
        if (mountedRef.current) setResettingCoord(false);
      }
    }
  }

  const serviceRows = servicesSnap?.services || [];
  const runningCount = serviceRows.filter(s => s.running).length;
  const totals = usageSnap ? aggregateTokens(usageSnap.tokens) : null;
  const dsCache = (usageSnap?.model_cache || []).find(r => r.model === 'DeepSeek');
  const dsRate = cacheRate(dsCache);
  const price = factor => (!totals || totals.cost == null ? '—' : '¥' + (totals.cost * factor).toFixed(4));
  const policyNames = new Map((usageSnap?.policy_names || usageSnap?.policies || []).map(p => [p.scope_key, p.display_name]));
  const outbox = usageSnap?.outbox || [];
  const warningDays = new Map();
  for (const row of warnings || []) {
    const day = warningDays.get(row.biz_date_bj) || { slots: [], cost: null };
    if (row.low_hit_rate != null) day.slots.push(`${SLOT_NAMES[row.slot_role] || row.slot_role} ${fmtPct(row.low_hit_rate)}`);
    day.cost = row.daily_flash_offpeak_cny;
    warningDays.set(row.biz_date_bj, day);
  }
  const anyBusy = busyServices.size > 0 || resettingCoord;
  const sourceValues = Object.values(sourceState);
  const okTimestamps = sourceValues.map(s => s.updatedAt).filter(Boolean);
  const latestSyncAt = okTimestamps.length ? Math.max(...okTimestamps) : null;
  const anySourceErr = sourceValues.some(s => s.status === 'error');
  const anySourceOk = sourceValues.some(s => s.status === 'ok');

  return (
    <section
      className="vz-glass vz-focused-pane"
      data-vizor-workspace="system"
      data-system-panel="services-usage"
      aria-label="后台服务与用量"
    >
      <header className="vz-ws-head">
        <div>
          <span className="vz-ws-eyebrow">SYSTEM / 偏好与系统</span>
          <h2>后台服务与用量</h2>
        </div>
        <div className="vz-ws-head-tools">
          {servicesSnap && (
            <span className={`vz-badge ${runningCount === serviceRows.length && serviceRows.length > 0 ? 'vz-badge-ok' : 'vz-badge-brand'}`}>
              服务 {runningCount} / {serviceRows.length} 运行中
            </span>
          )}
          {latestSyncAt ? (
            <small className="vz-ws-stamp">
              {anySourceErr ? '部分同步 ' : '同步 '}
              {clockFmt.format(latestSyncAt)}
            </small>
          ) : anySourceErr && !anySourceOk ? (
            <span className="vz-badge vz-badge-warn">读取失败</span>
          ) : null}
          <button type="button" disabled={anyBusy} aria-label="刷新后台服务与用量" onClick={() => void refresh(true)}>
            ↻ 刷新
          </button>
        </div>
      </header>

      {(actionError || loadError) && (
        <InlineAlert
          source="后台服务与用量"
          rawError={actionError || loadError}
          message={actionError ? '服务或重置操作未能完成，请核对后重试。' : '部分运行状态暂时无法读取，请点重试。'}
          onRetry={
            anyBusy
              ? undefined
              : () => {
                  if (busyServicesRef.current.size > 0 || resettingCoordRef.current) return;
                  setActionError(null);
                  setLoadError(null);
                  void refresh(true);
                }
          }
          onDismiss={() => {
            setActionError(null);
            setLoadError(null);
          }}
        />
      )}

      {(serviceUncertain || coordUncertain) && (
        <div className="vz-ws-banner" role="status" data-system-uncertain="1">
          <span>
            上次{[serviceUncertain && '服务启停', coordUncertain && '统筹上下文重置'].filter(Boolean).join('或')}结果未确认，为防重复操作已暂时锁定，请先刷新核对服务器最新状态。
          </span>
          <button type="button" disabled={anyBusy} onClick={() => void refresh(true)}>
            立即核对
          </button>
        </div>
      )}

      {feedback && (
        <div className="vz-ws-status" role="status" data-system-feedback="1">
          <span>{feedback}</span>
          <button type="button" aria-label="关闭提示" onClick={() => setFeedback('')}>
            ×
          </button>
        </div>
      )}

      {reconcile && (
        <div className="vz-ws-status" role="status" data-system-reconcile="1">
          <span>{reconcile}</span>
          <button type="button" aria-label="关闭核对提示" onClick={() => setReconcile('')}>
            ×
          </button>
        </div>
      )}

      <div className="vz-ws-body">
        <div className="vz-ws-stack">
          <article className="vz-ws-card" data-system-services="1">
            <div className="vz-ws-card-head">
              <div>
                <strong>后台服务巡检与启停</strong>
                <small className="vz-ws-hint">
                  开机自启默认关闭；需要采集或手机能力时可按需单项或一键检查启动，停止微信采集器绝不关闭微信客户端。
                </small>
              </div>
              <button
                type="button"
                className="vz-btn-primary"
                disabled={busyServices.size > 0 || !servicesSnap || serviceUncertain}
                onClick={() => void controlService('ensure-started')}
              >
                {busyServices.has('all') ? '正在检查并启动…' : '一键检查并启动全部'}
              </button>
            </div>
            {!servicesSnap ? (
              <p className="vz-ws-empty">
                {sourceState.services.status === 'error' ? '后台服务状态暂时无法读取，请点击上方「刷新」重试。' : '正在检查后台服务状态…'}
              </p>
            ) : serviceRows.length === 0 ? (
              <p className="vz-ws-empty">当前环境未注册可巡检的后台服务。</p>
            ) : (
              <div className="vz-ws-stack">
                {serviceRows.map(row => {
                  const op = busyServices.get(row.id) ?? (row.controllable ? busyServices.get('all') : undefined);
                  const rErr = rowErrors[row.id];
                  const state = rErr ? 'failed' : row.status;
                  const act = row.running || row.status === 'starting' ? 'stop' : 'ensure-started';
                  const lbl = act === 'stop' ? '关闭' : '启动';
                  return (
                    <div key={row.id} className="vz-ws-toggle-row" data-service-row={row.id}>
                      <div className="vz-ws-toggle-copy">
                        <div className="vz-ws-title-row">
                          <strong>{row.name}</strong>
                          <span
                            className={`vz-badge ${
                              state === 'running'
                                ? 'vz-badge-ok'
                                : state === 'failed'
                                  ? 'vz-badge-err'
                                  : state === 'starting'
                                    ? 'vz-badge-brand'
                                    : ''
                            }`}
                          >
                            {SERVICE_STATUS_LABELS[state] || state}
                          </span>
                        </div>
                        <small className="vz-ws-hint">
                          {devMode
                            ? [row.detail, row.endpoint, row.pid ? `PID ${row.pid}` : null].filter(Boolean).join(' · ')
                            : cleanServiceDetail(row)}
                        </small>
                        {rErr && (
                          <small className="vz-ws-hint">
                            {devMode ? String(rErr?.message || rErr) : humanizeError(rErr)}
                          </small>
                        )}
                      </div>
                      <div className="vz-actions">
                        {row.cleanup_pending && (
                          <button
                            type="button"
                            disabled={Boolean(op) || serviceUncertain}
                            onClick={() => void controlService('stop', row)}
                          >
                            关闭残留数据库
                          </button>
                        )}
                        {row.controllable ? (
                          <button
                            type="button"
                            disabled={Boolean(op) || serviceUncertain}
                            onClick={() => void controlService(act, row)}
                          >
                            {op ? (op === 'stop' ? '关闭中…' : '检查中…') : rErr ? `重试${lbl}` : lbl}
                          </button>
                        ) : (
                          <span className="vz-badge">核心宿主</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </article>

          <article className="vz-ws-card" data-system-usage="1">
            <div className="vz-ws-card-head">
              <div>
                <strong>今日用量与前缀缓存命中率（北京时间）</strong>
                {totals ? (
                  <small className="vz-ws-hint">
                    输入 {fmtInt(totals.prompt)} · 输出 {fmtInt(totals.completion)} · 全模型命中率 {fmtPct(totals.hitRate)} · 回执覆盖{' '}
                    {fmtPct(totals.receipts ? totals.covered / totals.receipts : null)}（{totals.covered}/{totals.receipts}）
                  </small>
                ) : (
                  <small className="vz-ws-hint">
                    {sourceState.usage.status === 'error' ? '今日用量暂时无法读取，请点上方「刷新」重试。' : '正在统计今日 Token 用量…'}
                  </small>
                )}
              </div>
              {totals && (
                <div className="vz-actions">
                  <span className="vz-badge vz-badge-brand">结算 {fmtInt(totals.settled)} Token</span>
                  <span className="vz-badge">离峰 {price(1)}</span>
                </div>
              )}
            </div>
            {totals && (
              <>
                <div className="vz-ws-bar-track" aria-label="缓存命中率进度条">
                  <div
                    className="vz-ws-bar-fill"
                    style={{ width: `${Math.min(100, Math.round(((dsRate ?? totals.hitRate) || 0) * 100))}%` }}
                  />
                </div>
                {(usageSnap?.model_cache || []).map(r => (
                  <small key={r.model} className="vz-ws-hint">
                    {r.model} · 缓存命中率 {fmtPct(cacheRate(r))} · {fmtInt(r.hits)} / {fmtInt(r.inputs)} 完整回执输入 Token
                  </small>
                ))}
                <small className="vz-ws-hint">
                  Flash 离峰折算 {price(1)} · 高峰 2× 参考 {price(2)}
                </small>
              </>
            )}
          </article>

          {warningDays.size > 0 ? (
            <article className="vz-ws-card vz-ws-card-warn" role="status" data-usage-warnings="1">
              <strong>0-Token 本地用量提醒</strong>
              {[...warningDays].map(([date, day]) => (
                <div key={date} className="vz-ws-stack">
                  <span className="vz-badge vz-badge-warn">{date}</span>
                  {day.slots.length > 0 && (
                    <small className="vz-ws-hint">缓存命中率低于 40%（至少 3 笔完整回执）：{day.slots.join('、')}</small>
                  )}
                  {day.cost != null && (
                    <small className="vz-ws-hint">当日 Flash 离峰折算已达 ¥{day.cost.toFixed(4)}（提醒额度 ¥0.50）</small>
                  )}
                </div>
              ))}
            </article>
          ) : warnings === null && sourceState.warnings.status === 'error' ? (
            <article className="vz-ws-card vz-ws-card-warn" role="status" data-usage-warnings-error="1">
              <div className="vz-ws-card-head">
                <div>
                  <strong>0-Token 本地用量提醒</strong>
                  <small className="vz-ws-hint">用量提醒暂时无法读取，请点击上方「刷新」重试。</small>
                </div>
                <span className="vz-badge vz-badge-err">读取失败</span>
              </div>
            </article>
          ) : null}

          {usageSnap?.coord_thread && (
            <article className="vz-ws-card" data-system-coord="1">
              <div className="vz-ws-card-head">
                <div>
                  <strong>统一统筹上下文</strong>
                  <small className="vz-ws-hint">
                    第 {usageSnap.coord_thread.generation} 代 · 已延续 {usageSnap.coord_thread.turn_count} /{' '}
                    {usageSnap.coord_thread.max_turns} 轮 · 最近前缀约 {fmtInt(usageSnap.coord_thread.last_prompt_tokens)} /{' '}
                    {fmtInt(usageSnap.coord_thread.max_prompt_tokens)} Token
                  </small>
                </div>
                <button type="button" disabled={resettingCoord || coordUncertain} onClick={() => void resetCoordThread()}>
                  {resettingCoord ? '正在重置…' : coordUncertain ? '待刷新核对' : '重置统筹上下文'}
                </button>
              </div>
            </article>
          )}

          <article className="vz-ws-card" data-system-ledger="1">
            <div className="vz-ws-card-head">
              <strong>今日 Token 账本明细</strong>
              <button type="button" onClick={() => setFullUsage(v => !v)}>
                {fullUsage ? '收起明细列' : '展开明细列'}
              </button>
            </div>
            {!usageSnap ? (
              <p className="vz-ws-empty">
                {sourceState.usage.status === 'error' ? '今日账本暂时无法读取，请点上方「刷新」重试。' : '正在读取今日账本…'}
              </p>
            ) : (
              <div className="vz-ws-stack">
                {Object.entries(usageSnap.tokens || {}).map(([slot, rows]) => (
                  <details key={slot} className="vz-ws-subtle-fold" open={(rows || []).length > 0}>
                    <summary>
                      {SLOT_NAMES[slot] || slot} · {rows?.length ?? 0} 条记录
                    </summary>
                    <div className="vz-ws-fold-body">
                      {rows?.length ? (
                        <div className="vz-ws-table-wrap">
                          <table className="vz-ws-table">
                            <thead>
                              <tr>
                                <th>会话</th>
                                <th>结算</th>
                                <th>输入</th>
                                <th>输出</th>
                                <th>命中率</th>
                                <th>回执覆盖</th>
                                {fullUsage && (
                                  <>
                                    <th>预占</th>
                                    <th>缓存命中</th>
                                    <th>未命中</th>
                                    <th>离峰(元)</th>
                                  </>
                                )}
                              </tr>
                            </thead>
                            <tbody>
                              {rows.map((r, idx) => {
                                const rawPolicyName = policyNames.get(r.scope_key);
                                const cleanedName = rawPolicyName
                                  ? cleanChatDisplayName({ display_name: rawPolicyName, scope_key: r.scope_key }, devMode)
                                  : null;
                                const friendly =
                                  slot === 'soul_chat'
                                    ? devMode
                                      ? `主会话 · ${r.scope_key.slice(-8)}`
                                      : '大肥鱼主会话'
                                    : cleanedName && cleanedName !== '未命名会话'
                                      ? cleanedName
                                      : devMode
                                        ? rawPolicyName || r.scope_key
                                        : `会话 #${idx + 1}`;
                                return (
                                  <tr key={r.scope_key}>
                                    <td title={devMode ? r.scope_key : undefined}>{friendly}</td>
                                    <td>{fmtInt(r.settled_tokens)}</td>
                                    <td>{fmtInt(r.prompt_tokens)}</td>
                                    <td>{fmtInt(r.completion_tokens)}</td>
                                    <td>{fmtPct(r.cache_hit_rate)}</td>
                                    <td>
                                      {fmtPct(r.coverage_rate)}
                                      {r.receipt_count ? ` (${r.covered_count}/${r.receipt_count})` : ''}
                                    </td>
                                    {fullUsage && (
                                      <>
                                        <td>{fmtInt(r.reserved_tokens)}</td>
                                        <td>{fmtInt(r.cache_hit_tokens)}</td>
                                        <td>{fmtInt(r.cache_miss_tokens)}</td>
                                        <td>{r.flash_offpeak_cny != null ? r.flash_offpeak_cny.toFixed(6) : '—'}</td>
                                      </>
                                    )}
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      ) : (
                        <small className="vz-ws-hint">今日暂无记录</small>
                      )}
                    </div>
                  </details>
                ))}
              </div>
            )}
          </article>

          <article className="vz-ws-card" data-system-outbox="1">
            <div className="vz-ws-card-head">
              <div>
                <strong>ClawBot 主动投递回执</strong>
                <small className="vz-ws-hint">结果未知最多自动补发一次；平台接收后主人是否已读保持「已读未知」。</small>
              </div>
              <span className="vz-badge">{usageSnap ? `${outbox.length} 条` : '—'}</span>
            </div>
            {!usageSnap ? (
              <p className="vz-ws-empty">
                {sourceState.usage.status === 'error' ? '投递回执暂时无法读取，请点刷新重试。' : '正在读取投递回执…'}
              </p>
            ) : outbox.length ? (
              <div className="vz-ws-stack">
                {outbox.map(o => {
                  const m = OUTBOX_META[o.status] || { label: '状态未知', cls: '' };
                  const exhausted = isOutboxExhausted(o);
                  const disabled = isOutboxDisabled(o);
                  const reasonText =
                    o.last_error_code && Object.hasOwn(OUTBOX_REASONS, o.last_error_code)
                      ? OUTBOX_REASONS[o.last_error_code]
                      : null;
                  return (
                    <details key={o.delivery_id} className="vz-ws-subtle-fold" data-outbox-id={o.delivery_id}>
                      <summary>
                        <span className={`vz-badge ${m.cls}`}>{m.label}</span>{' '}
                        {disabled && <span className="vz-badge vz-badge-warn">通道已关闭</span>}{' '}
                        {devMode ? `${o.event_id} v${o.version}` : '主动投递'} · 尝试 {o.attempt} 次
                        {exhausted ? ' · 重试已耗尽' : ''} · 已读未知
                      </summary>
                      <div className="vz-ws-fold-body">
                        {reasonText && (
                          <small className="vz-ws-hint">
                            原因：{reasonText}
                            {devMode && o.last_error_code ? ` (${o.last_error_code})` : ''}
                          </small>
                        )}
                        {o.updated_at && <small className="vz-ws-hint">更新时间：{formatBj(o.updated_at, true)}</small>}
                        <p className="vz-matter-summary">{o.body}</p>
                      </div>
                    </details>
                  );
                })}
              </div>
            ) : (
              <p className="vz-ws-empty">暂无 ClawBot 主动投递记录。</p>
            )}
          </article>

          <article className="vz-ws-card" data-system-connections="1">
            <strong>连接状态与凭据分离（只读）</strong>
            <div className="vz-ws-kv-grid">
              <div className="vz-ws-kv" data-conn-memory="1">
                <span>精选记忆库（Hindsight）</span>
                {settingsMeta === null ? (
                  <span className={`vz-badge ${sourceState.settings.status === 'error' ? 'vz-badge-err' : ''}`}>
                    {sourceState.settings.status === 'error' ? '状态读取失败' : '读取中…'}
                  </span>
                ) : (
                  <span className={`vz-badge ${settingsMeta.memory_bank ? 'vz-badge-ok' : 'vz-badge-warn'}`}>
                    {settingsMeta.memory_bank ? `已沉淀 ${settingsMeta.memory_bank.document_count} 条` : '未初始化'}
                  </span>
                )}
              </div>
              <div className="vz-ws-kv" data-conn-clawbot="1">
                <span>微信 ClawBot 通道</span>
                {settingsMeta === null ? (
                  <span className={`vz-badge ${sourceState.settings.status === 'error' ? 'vz-badge-err' : ''}`}>
                    {sourceState.settings.status === 'error' ? '状态读取失败' : '读取中…'}
                  </span>
                ) : (
                  <span className={`vz-badge ${settingsMeta.binding ? 'vz-badge-ok' : 'vz-badge-warn'}`}>
                    {settingsMeta.binding ? `已绑定 · v${settingsMeta.binding.binding_version}` : '尚未绑定'}
                  </span>
                )}
              </div>
            </div>
            <small className="vz-ws-hint">
              常规配置保存在本机用户目录台账库；自定义模型 API Key 独立存放在本机凭据文件，界面仅展示脱敏尾号。
            </small>
          </article>
        </div>
      </div>
    </section>
  );
}
