import React, { useCallback, useEffect, useRef, useState } from 'react';
import { apiUrl, requestDafeiyu } from './config';
import { InlineAlert, humanizeError, useDevMode } from './devMode';
import { clockFmt, safeClientError } from './agendaHelpers';

const NOTIF_LIMIT = 10;

const MATCH_LABELS = {
  linked: '同号已关联 PC 原文',
  truncated_pending: '截断待补全',
  unmatched: '未匹配',
};

const TASK_STATUS_META = {
  running: { label: '运行中', cls: 'vz-badge-brand' },
  completed: { label: '已完成', cls: 'vz-badge-ok' },
  failed: { label: '失败', cls: 'vz-badge-err' },
  cancelled: { label: '已取消', cls: 'vz-badge-warn' },
};

const bjSecFmt = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

// Keep uncertain write locks and unsent dispatch draft across sub-tab switches, pauses, and chat/room unmounts.
const pendingDevicesUncertain = new Set();
let savedDispatchDraft = { goal: '', instructions: '', maxSteps: '25' };

function isUncertainWriteError(err) {
  if (!err) return true;
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return true;
  if (typeof err.status === 'number' && err.status >= 400 && err.status < 500) return false;
  return true;
}

function fmtInt(n) {
  return n == null ? '—' : Number(n).toLocaleString('zh-CN');
}

function fmtBjSec(iso) {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '—';
  return bjSecFmt.format(ms);
}

function formatSourceLabel(source, devMode) {
  if (devMode) return source === 'webhook-notification' ? 'webhook' : String(source || 'unknown');
  if (source === 'webhook-notification') return '系统通知监听';
  if (source === 'adb') return '手机通知监听';
  return '系统通知';
}

function validateDispatch(goal, maxStepsRaw) {
  const cleanGoal = String(goal || '').trim();
  if (!cleanGoal) return { field: 'goal', message: '请先填写活动目标' };
  const rawSteps = String(maxStepsRaw ?? '').trim();
  if (!/^\d+$/.test(rawSteps)) return { field: 'max_steps', message: '最大步数须为 1 到 80 之间的整数' };
  const steps = Number(rawSteps);
  if (!Number.isInteger(steps) || steps < 1 || steps > 80) {
    return { field: 'max_steps', message: '最大步数须为 1 到 80 之间的整数' };
  }
  return { ok: true, goal: cleanGoal, max_steps: steps };
}

export function DevicesWorkspace({ sub = 'notifications', paused = false, onOpenSystem }) {
  const [devMode] = useDevMode();
  const isNotif = sub === 'notifications';

  // Notifications tab state
  const [monitor, setMonitor] = useState(undefined);
  const [monitorAt, setMonitorAt] = useState(null);
  const [monitorError, setMonitorError] = useState(null);
  const [receiver, setReceiver] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [offset, setOffset] = useState(0);
  const [listResult, setListResult] = useState(null);
  const [listError, setListError] = useState(null);
  const [listAt, setListAt] = useState(null);
  const [notifRev, setNotifRev] = useState(0);

  // Activities tab state
  const [activities, setActivities] = useState(null);
  const [actAt, setActAt] = useState(null);
  const [actError, setActError] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [feedback, setFeedback] = useState('');
  const [reconcile, setReconcile] = useState('');
  const [busyAction, setBusyAction] = useState(null); // 'wake' | 'dispatch' | 'cancel' | null
  const [uncertainOps, setUncertainOps] = useState(() => new Set(pendingDevicesUncertain));

  // Controlled dispatch form draft (preserved across refreshes, failures, and chat/room unmounts)
  const [goal, setGoal] = useState(() => savedDispatchDraft.goal);
  const [instructions, setInstructions] = useState(() => savedDispatchDraft.instructions);
  const [maxSteps, setMaxSteps] = useState(() => savedDispatchDraft.maxSteps);
  const [validationError, setValidationError] = useState(null);
  const draftRef = useRef(savedDispatchDraft);

  const updateDraft = useCallback(patch => {
    const next = { ...draftRef.current, ...patch };
    draftRef.current = next;
    savedDispatchDraft = next;
    if ('goal' in patch) setGoal(next.goal);
    if ('instructions' in patch) setInstructions(next.instructions);
    if ('maxSteps' in patch) setMaxSteps(next.maxSteps);
  }, []);

  // Live preview frame state (strict revokeObjectURL lifecycle)
  const [frame, setFrame] = useState(null);
  const [frameNow, setFrameNow] = useState(() => Date.now());
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState(null);

  const mountedRef = useRef(true);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const subRef = useRef(sub);
  subRef.current = sub;

  const monSeqRef = useRef(0);
  const monCtrlRef = useRef(null);
  const listSeqRef = useRef(0);
  const listCtrlRef = useRef(null);
  const lastAccountsRef = useRef([]);
  const receiverRegistryRef = useRef({ pc: new Map(), independent: new Map(), unknown: new Map() });

  const actSeqRef = useRef(0);
  const actCtrlRef = useRef(null);
  const previewSeqRef = useRef(0);
  const previewCtrlRef = useRef(null);
  const previewLoadingRef = useRef(false);
  const frameRef = useRef(null);
  const wasOnlineRef = useRef(false);

  const writingRef = useRef(false);
  const writePostPendingRef = useRef(null); // 'dispatch' | 'cancel' | 'wake' | null
  const writeCtrlRef = useRef(null);
  const goalInputRef = useRef(null);
  const stepsInputRef = useRef(null);

  const replaceFrame = useCallback(nextFrame => {
    const prev = frameRef.current;
    frameRef.current = nextFrame;
    if (prev?.url && prev.url !== nextFrame?.url) {
      try { URL.revokeObjectURL(prev.url); } catch {}
    }
    if (mountedRef.current) setFrame(nextFrame);
  }, []);

  const syncUncertainState = useCallback(() => {
    if (mountedRef.current) setUncertainOps(new Set(pendingDevicesUncertain));
  }, []);

  const abortWriteInFlight = useCallback(() => {
    const postKind = writePostPendingRef.current;
    writeCtrlRef.current?.abort();
    writeCtrlRef.current = null;
    writingRef.current = false;
    writePostPendingRef.current = null;
    if (postKind === 'dispatch' || postKind === 'cancel' || postKind === 'wake') {
      pendingDevicesUncertain.add(postKind);
      syncUncertainState();
    }
    if (mountedRef.current) setBusyAction(null);
  }, [syncUncertainState]);

  const abortNotifications = useCallback(() => {
    monSeqRef.current += 1;
    monCtrlRef.current?.abort();
    monCtrlRef.current = null;
    listSeqRef.current += 1;
    listCtrlRef.current?.abort();
    listCtrlRef.current = null;
  }, []);

  const abortActivities = useCallback(() => {
    actSeqRef.current += 1;
    actCtrlRef.current?.abort();
    actCtrlRef.current = null;
    previewSeqRef.current += 1;
    previewCtrlRef.current?.abort();
    previewCtrlRef.current = null;
    previewLoadingRef.current = false;
    if (!frameRef.current) wasOnlineRef.current = false;
    if (mountedRef.current) setPreviewLoading(false);
  }, []);

  useEffect(
    () => () => {
      mountedRef.current = false;
      abortNotifications();
      abortActivities();
      abortWriteInFlight();
      replaceFrame(null);
    },
    [abortNotifications, abortActivities, abortWriteInFlight, replaceFrame],
  );

  // Clear cross-tab transient banners and release preview blob when leaving activities
  useEffect(() => {
    setActionError(null);
    setFeedback('');
    setReconcile('');
    if (sub !== 'activities') {
      wasOnlineRef.current = false;
      abortActivities();
      abortWriteInFlight();
      setPreviewError(null);
      replaceFrame(null);
    } else {
      abortNotifications();
    }
  }, [sub, abortActivities, abortNotifications, abortWriteInFlight, replaceFrame]);

  // Build stable query string for notifications list
  const notifParams = new URLSearchParams({ limit: String(NOTIF_LIMIT), offset: String(offset) });
  if (receiver) notifParams.set('receiver_account_ref', receiver);
  if (statusFilter) notifParams.set('status', statusFilter);
  const notifQuery = notifParams.toString();

  const loadMonitor = useCallback(async (force = false) => {
    if (!mountedRef.current || subRef.current !== 'notifications') return null;
    if (force !== true && (document.hidden || pausedRef.current || monCtrlRef.current)) return null;
    const id = ++monSeqRef.current;
    monCtrlRef.current?.abort();
    const ctrl = (monCtrlRef.current = new AbortController());
    const sig = AbortSignal.any([ctrl.signal, AbortSignal.timeout(12000)]);
    try {
      const data = await requestDafeiyu('phone/notifications/status', undefined, sig);
      if (!mountedRef.current || id !== monSeqRef.current || ctrl.signal.aborted) return null;
      setMonitor(data?.monitor ?? null);
      setMonitorAt(Date.now());
      setMonitorError(null);
      return data;
    } catch (err) {
      if (!mountedRef.current || id !== monSeqRef.current || ctrl.signal.aborted) return null;
      setMonitorError(err);
      return null;
    } finally {
      if (monCtrlRef.current === ctrl) monCtrlRef.current = null;
    }
  }, []);

  const loadNotificationList = useCallback(async (query, force = false) => {
    if (!mountedRef.current || subRef.current !== 'notifications') return null;
    if (force !== true && pausedRef.current) return null;
    const id = ++listSeqRef.current;
    listCtrlRef.current?.abort();
    const ctrl = (listCtrlRef.current = new AbortController());
    const sig = AbortSignal.any([ctrl.signal, AbortSignal.timeout(12000)]);
    try {
      const data = await requestDafeiyu('phone/notifications?' + query, undefined, sig);
      if (!mountedRef.current || id !== listSeqRef.current || ctrl.signal.aborted) return null;
      if (Array.isArray(data?.accounts)) lastAccountsRef.current = data.accounts;
      setListResult({ query, data });
      setListAt(Date.now());
      setListError(null);
      return data;
    } catch (err) {
      if (!mountedRef.current || id !== listSeqRef.current || ctrl.signal.aborted) return null;
      setListError({ query, error: err });
      return null;
    } finally {
      if (listCtrlRef.current === ctrl) listCtrlRef.current = null;
    }
  }, []);

  const loadPreview = useCallback(async (fresh = true) => {
    if (!mountedRef.current || subRef.current !== 'activities' || pausedRef.current) return false;
    const id = ++previewSeqRef.current;
    previewCtrlRef.current?.abort();
    const ctrl = (previewCtrlRef.current = new AbortController());
    const sig = AbortSignal.any([ctrl.signal, AbortSignal.timeout(15000)]);
    previewLoadingRef.current = true;
    setPreviewLoading(true);
    let candidateUrl = null;
    try {
      const urlPath = 'api/dafeiyu/phone/preview' + (fresh ? '?fresh=1' : '');
      const response = await fetch(apiUrl(urlPath), { cache: 'no-store', signal: sig });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw Object.assign(
          new Error(data?.error?.message || data?.error || 'HTTP ' + response.status),
          { status: response.status, method: 'GET', endpoint: 'phone/preview' },
        );
      }
      const blob = await response.blob();
      if (!mountedRef.current || id !== previewSeqRef.current || ctrl.signal.aborted) return false;
      candidateUrl = URL.createObjectURL(blob);
      const image = new Image();
      image.src = candidateUrl;
      await image.decode();
      if (!mountedRef.current || id !== previewSeqRef.current || ctrl.signal.aborted) return false;
      const capturedAt = response.headers.get('X-Captured-At') || null;
      setFrameNow(Date.now());
      replaceFrame({ url: candidateUrl, at: capturedAt });
      candidateUrl = null; // Ownership transferred to frameRef
      setPreviewError(null);
      return true;
    } catch (err) {
      if (!mountedRef.current || id !== previewSeqRef.current || ctrl.signal.aborted) return false;
      setPreviewError(Object.assign(err instanceof Error ? err : new Error(String(err)), { method: 'GET', endpoint: 'phone/preview' }));
      return false;
    } finally {
      if (candidateUrl) {
        try { URL.revokeObjectURL(candidateUrl); } catch {}
      }
      if (previewCtrlRef.current === ctrl) {
        previewCtrlRef.current = null;
        previewLoadingRef.current = false;
        if (mountedRef.current) setPreviewLoading(false);
      }
    }
  }, [replaceFrame]);

  const refreshActivities = useCallback(async (force = false, { reconcileUncertain = false } = {}) => {
    if (!mountedRef.current || subRef.current !== 'activities') return null;
    if (writingRef.current) return null;
    if (force !== true && (document.hidden || pausedRef.current || actCtrlRef.current)) return null;
    const id = ++actSeqRef.current;
    actCtrlRef.current?.abort();
    const ctrl = (actCtrlRef.current = new AbortController());
    const sig = AbortSignal.any([ctrl.signal, AbortSignal.timeout(12000)]);
    try {
      const data = await requestDafeiyu('activities', undefined, sig);
      if (!mountedRef.current || id !== actSeqRef.current || ctrl.signal.aborted) return null;
      setActivities(data);
      setActAt(Date.now());
      setActError(null);
      setFeedback(old => (old.includes('刷新最新状态失败') ? old.replace(/，但刷新最新状态失败.*$/, '，最新状态已同步。') : old));
      const hadWakeUncertain = pendingDevicesUncertain.has('wake');
      const hadTaskUncertain = pendingDevicesUncertain.has('dispatch') || pendingDevicesUncertain.has('cancel');
      let clearedWake = false;
      let clearedTask = false;
      if (reconcileUncertain && !pausedRef.current && (hadWakeUncertain || hadTaskUncertain)) {
        if (hadTaskUncertain) {
          pendingDevicesUncertain.delete('dispatch');
          pendingDevicesUncertain.delete('cancel');
          clearedTask = true;
        }
        if (hadWakeUncertain && data?.phone?.ok === true) {
          pendingDevicesUncertain.delete('wake');
          clearedWake = true;
        }
        if (clearedTask || clearedWake) syncUncertainState();
        if (clearedTask && clearedWake) {
          setReconcile(
            data?.phone?.online
              ? '上次任务与唤醒操作结果未明，已核对最新任务状态并强制刷新设备画面。'
              : '上次任务与唤醒操作结果未明，已核对最新任务与设备连接状态。',
          );
        } else if (clearedTask && hadWakeUncertain && !clearedWake) {
          setReconcile('已核对最新任务与租约状态；但手机服务当前不可达，未能核实亮屏状态，唤醒按钮仍保持锁定。');
        } else if (clearedTask) {
          setReconcile('上次任务派发或停止操作在等待中中断或超时，已重新核对最新任务与租约状态，请确认后再决定是否继续。');
        } else if (clearedWake) {
          setReconcile(
            data?.phone?.online
              ? '上次唤醒亮屏操作结果未明，已核对设备在线并强制刷新最新画面。'
              : '上次唤醒亮屏操作结果未明，已核对手机服务在线但设备未连接。',
          );
        }
      }
      const forceWakePreview = reconcileUncertain && clearedWake && Boolean(data?.phone?.online);
      const runningAutoPreview =
        !previewLoadingRef.current &&
        Boolean(data?.phone?.online) &&
        Array.isArray(data?.tasks) &&
        data.tasks.some(t => t.status === 'running');
      if (!pausedRef.current && subRef.current === 'activities' && (forceWakePreview || runningAutoPreview)) {
        wasOnlineRef.current = true;
        void loadPreview(true);
      }
      return data;
    } catch (err) {
      if (!mountedRef.current || id !== actSeqRef.current || ctrl.signal.aborted) return null;
      setActError(err);
      return null;
    } finally {
      if (actCtrlRef.current === ctrl) actCtrlRef.current = null;
    }
  }, [syncUncertainState, loadPreview]);

  // Pause / resume coordination
  useEffect(() => {
    if (paused) {
      abortNotifications();
      abortActivities();
      abortWriteInFlight();
      return;
    }
    if (isNotif) {
      void loadMonitor(true);
      const timer = setInterval(() => void loadMonitor(false), 4000);
      return () => {
        clearInterval(timer);
        monSeqRef.current += 1;
        monCtrlRef.current?.abort();
      };
    }
    void refreshActivities(true);
    const timer = setInterval(() => void refreshActivities(false), 4000);
    return () => {
      clearInterval(timer);
      actSeqRef.current += 1;
      actCtrlRef.current?.abort();
    };
  }, [paused, isNotif, loadMonitor, refreshActivities, abortNotifications, abortActivities, abortWriteInFlight]);

  // Notifications list fetch when query / manual revision / unpause changes
  useEffect(() => {
    if (paused || !isNotif) return;
    void loadNotificationList(notifQuery, true);
    return () => {
      listSeqRef.current += 1;
      listCtrlRef.current?.abort();
    };
  }, [paused, isNotif, notifQuery, notifRev, loadNotificationList]);

  // Auto-load live preview when phone transitions to online on activities tab; release frame when offline
  const phoneOnline = Boolean(activities?.phone?.online);
  const hasActivities = activities !== null;
  useEffect(() => {
    if (paused || isNotif) return;
    if (phoneOnline) {
      if (!wasOnlineRef.current) {
        wasOnlineRef.current = true;
        void loadPreview(true);
      }
    } else if (hasActivities) {
      wasOnlineRef.current = false;
      previewSeqRef.current += 1;
      previewCtrlRef.current?.abort();
      setPreviewLoading(false);
      setPreviewError(null);
      replaceFrame(null);
    }
  }, [paused, isNotif, phoneOnline, hasActivities, loadPreview, replaceFrame]);

  // 1s frame freshness ticker strictly while activities is visible, unpaused, and has a frame
  const hasFrame = Boolean(frame?.url);
  useEffect(() => {
    if (paused || isNotif || !hasFrame) return;
    const timer = setInterval(() => {
      if (!document.hidden && !pausedRef.current) setFrameNow(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [paused, isNotif, hasFrame]);

  // Deterministic receiver account labeler (clean mode never exposes hex hash tail)
  const accounts = listResult?.data?.accounts ?? lastAccountsRef.current;
  const reg = receiverRegistryRef.current;
  for (const a of accounts) {
    const bucket = a.pc_receiver === true ? reg.pc : a.pc_receiver === false ? reg.independent : reg.unknown;
    if (!bucket.has(a.receiver_account_ref)) bucket.set(a.receiver_account_ref, bucket.size + 1);
  }
  function labelReceiver(refKey, pcReceiver) {
    if (devMode) {
      const prefix = pcReceiver == null ? '接收号' : pcReceiver ? 'PC 主号' : '独立接收号';
      return `${prefix} · ${String(refKey || '').slice(-6)}`;
    }
    if (pcReceiver === true) {
      const n = reg.pc.get(refKey) ?? 1;
      return n === 1 ? 'PC 主号' : `PC 主号 #${n}`;
    }
    if (pcReceiver === false) {
      if (!reg.independent.has(refKey)) reg.independent.set(refKey, reg.independent.size + 1);
      return `独立接收号 #${reg.independent.get(refKey)}`;
    }
    if (!reg.unknown.has(refKey)) reg.unknown.set(refKey, reg.unknown.size + 1);
    return `接收号 #${reg.unknown.get(refKey)}`;
  }
  const accountPcMap = new Map(accounts.map(a => [a.receiver_account_ref, a.pc_receiver]));

  const hasUncertainTask = uncertainOps.has('dispatch') || uncertainOps.has('cancel');
  const hasUncertainWake = uncertainOps.has('wake');
  const hasAnyUncertain = hasUncertainTask || hasUncertainWake;
  const writing = busyAction !== null;

  async function runActivitiesWrite(kind, path, payload, onConfirmed) {
    if (writingRef.current) return false;
    if ((kind === 'dispatch' || kind === 'cancel') && (pendingDevicesUncertain.has('dispatch') || pendingDevicesUncertain.has('cancel'))) {
      return false;
    }
    if (kind === 'wake' && pendingDevicesUncertain.has('wake')) return false;
    // Invalidate in-flight background polls BEFORE starting POST
    actSeqRef.current += 1;
    actCtrlRef.current?.abort();
    const ctrl = new AbortController();
    writeCtrlRef.current = ctrl;
    writingRef.current = true;
    writePostPendingRef.current = kind;
    setBusyAction(kind);
    setActionError(null);
    setFeedback('');
    setReconcile('');
    try {
      const res = await requestDafeiyu(path, payload, AbortSignal.any([ctrl.signal, AbortSignal.timeout(20000)]));
      // POST confirmed: clear post-pending flag BEFORE follow-up GET so pause during GET never falsely locks!
      if (writeCtrlRef.current === ctrl) writePostPendingRef.current = null;
      if (!mountedRef.current || ctrl.signal.aborted || writeCtrlRef.current !== ctrl) return false;
      actSeqRef.current += 1;
      actCtrlRef.current?.abort();
      const outcome = onConfirmed(res);
      if (outcome?.error) {
        setActionError(outcome.error);
      } else if (outcome?.feedback) {
        setFeedback(outcome.feedback);
      }
      window.dispatchEvent(new Event('dafeiyu:soul-session-updated'));
      try {
        const fresh = await requestDafeiyu('activities', undefined, AbortSignal.any([ctrl.signal, AbortSignal.timeout(12000)]));
        if (!mountedRef.current || ctrl.signal.aborted || writeCtrlRef.current !== ctrl) return !outcome?.error;
        setActivities(fresh);
        setActAt(Date.now());
        setActError(null);
        if (kind === 'wake' && outcome?.refreshPreview && fresh?.phone?.online) {
          wasOnlineRef.current = true;
          void loadPreview(true);
        }
      } catch (readErr) {
        if (!mountedRef.current || ctrl.signal.aborted || writeCtrlRef.current !== ctrl) return !outcome?.error;
        setActError(readErr);
        if (outcome?.feedback) {
          setFeedback(outcome.feedback + '，但刷新最新状态失败，请稍后点击刷新查看。');
        }
      }
      return !outcome?.error;
    } catch (err) {
      if (writeCtrlRef.current === ctrl) writePostPendingRef.current = null;
      if (!mountedRef.current || ctrl.signal.aborted || writeCtrlRef.current !== ctrl) return false;
      if ((kind === 'dispatch' || kind === 'cancel' || kind === 'wake') && isUncertainWriteError(err)) {
        pendingDevicesUncertain.add(kind);
        syncUncertainState();
      }
      setActionError(err);
      return false;
    } finally {
      if (writeCtrlRef.current === ctrl) {
        writeCtrlRef.current = null;
        writingRef.current = false;
        writePostPendingRef.current = null;
        if (mountedRef.current) setBusyAction(null);
      }
    }
  }

  async function handleWake() {
    await runActivitiesWrite('wake', 'phone/wake', {}, res => {
      if (res?.screen_on === true) {
        return {
          feedback: res.stay_on_usb === false ? '已唤醒手机（未开启插电常亮）' : '已唤醒手机并开启插电常亮',
          refreshPreview: true,
        };
      }
      if (res?.screen_on === false) {
        return { error: safeClientError('已发送唤醒指令，但设备屏幕仍未亮起，请检查手机电源与连接。') };
      }
      return { error: safeClientError('已发送唤醒指令，但未确认亮屏状态，请刷新画面核对。') };
    });
  }

  async function handleDispatch(e) {
    e.preventDefault();
    const check = validateDispatch(goal, maxSteps);
    if (!check.ok) {
      setValidationError(check);
      if (check.field === 'goal') goalInputRef.current?.focus();
      else stepsInputRef.current?.focus();
      return;
    }
    setValidationError(null);
    const submitted = { goal, instructions, maxSteps };
    const cleanInstructions = instructions.trim();
    await runActivitiesWrite(
      'dispatch',
      'activities/dispatch',
      {
        activity_type: 'phone',
        goal: check.goal,
        ...(cleanInstructions ? { instructions: cleanInstructions } : {}),
        max_steps: check.max_steps,
      },
      () => {
        if (
          draftRef.current.goal === submitted.goal &&
          draftRef.current.instructions === submitted.instructions &&
          draftRef.current.maxSteps === submitted.maxSteps
        ) {
          updateDraft({ goal: '', instructions: '', maxSteps: '25' });
        }
        setValidationError(null);
        return { feedback: '已向专职手机会话派活（独立上下文运行，不阻塞主对话）' };
      },
    );
  }

  async function handleCancel(taskId) {
    await runActivitiesWrite('cancel', 'activities/cancel', { task_id: taskId }, res => {
      if (!res || res.task_id !== taskId) {
        return { error: safeClientError('手机任务回执与请求不一致，请核对最新任务状态。') };
      }
      if (res.status === 'cancelled') return { feedback: '已取消任务并释放手机锁' };
      if (res.status === 'running') return { feedback: '已提交停止请求，等待活动会话退出' };
      return { error: safeClientError('手机任务已结束，未执行取消，请查看最新状态。') };
    });
  }

  function renderMonitorCard() {
    const m = monitor;
    const errAlert = monitorError ? (
      <div data-notif-status-error="1">
        <InlineAlert
          message="暂时无法读取通知监听状态，历史观察仍可查询。"
          rawError={monitorError}
          source="备用机通知监听状态"
          onRetry={() => void loadMonitor(true)}
        />
      </div>
    ) : null;
    if (m === undefined && errAlert) return errAlert;
    if (!m || !m.enabled || !m.running) {
      const msg =
        m === undefined
          ? '正在读取监听状态…'
          : !m
            ? '监听状态未知，历史观察仍可查询。'
            : !m.enabled
              ? '监听已关闭，历史观察仍可查询。'
              : m.configuration_error
                ? '监听配置异常，请检查采集与预算配置。'
                : '监听已启用，当前未运行。';
      return (
        <>
          {errAlert}
          <div className="vz-ws-card" data-device-monitor="1" aria-label="通知监听状态">
            <span className="vz-ws-hint">{msg}</span>
          </div>
        </>
      );
    }
    const nowRef = monitorAt || Date.now();
    const lastMs = Date.parse(m.last_success_at ?? '');
    const age = Number.isFinite(lastMs) ? nowRef - lastMs : -1;
    const retry = Boolean(m.consecutive_adb_errors);
    const fresh = age >= 0 && age < Math.max(10_000, (m.next_interval_ms ?? 0) * 3);
    const pipe = m.persistent_shell === true ? '独立 ADB 管道' : m.persistent_shell === false ? '独立 ADB 短连接' : 'ADB';
    const devModeLabel = retry
      ? '重连退避'
      : m.poll_mode === 'burst'
        ? '提频'
        : m.poll_mode === 'idle'
          ? '常态'
          : m.next_interval_ms === 250
            ? '默认常态周期'
            : m.next_interval_ms === 65
              ? '默认提频周期'
              : '档位未知';
    const cleanModeLabel = retry ? '自动重连中' : m.poll_mode === 'burst' ? '高频响应' : '常规省电';

    return (
      <>
        {errAlert}
        <div className="vz-ws-diag-grid" data-device-monitor="1" aria-label="通知监听状态">
        <div className="vz-ws-card">
          <div className="vz-ws-card-head">
            <strong className="vz-ws-title">
              {devMode
                ? `监听已启用 · ${pipe}${retry ? '重连中' : fresh ? '在线' : '采样待确认'}`
                : `通知监听运行中 · ${retry ? '正在重连' : fresh ? '连接正常' : '采样待确认'}`}
            </strong>
            <span className={'vz-badge ' + (retry ? 'vz-badge-warn' : fresh ? 'vz-badge-ok' : '')}>
              {retry ? '重连中' : fresh ? '在线' : '待确认'}
            </span>
          </div>
          <span className="vz-ws-hint">最近采样：{fmtBjSec(m.last_success_at)}</span>
          <span className="vz-ws-hint">
            {devMode
              ? `${devModeLabel} ${fmtInt(m.next_interval_ms)} ms · 实际周期 ${fmtInt(m.last_period_ms)} ms`
              : `监听模式：${cleanModeLabel}`}
          </span>
        </div>

        <div className="vz-ws-card">
          <strong className="vz-ws-title">
            {devMode
              ? `待传 ${fmtInt(m.pending)} · 丢弃 ${fmtInt(m.dropped)}`
              : `待处理 ${fmtInt(m.pending)} · 已跳过 ${fmtInt(m.dropped)}`}
          </strong>
          <span className="vz-ws-hint">{devMode ? '最近回执：' : '最近同步：'}{fmtBjSec(m.last_delivery_at)}</span>
          {devMode ? (
            <span className="vz-ws-hint">
              累计 ADB 异常 {fmtInt(m.adb_errors)} · 交付异常 {fmtInt(m.delivery_errors)}
            </span>
          ) : (
            <span className="vz-ws-hint">
              {(m.adb_errors ?? 0) + (m.delivery_errors ?? 0) > 0
                ? `累计连接重试 ${fmtInt((m.adb_errors ?? 0) + (m.delivery_errors ?? 0))} 次`
                : '传输链路稳定'}
            </span>
          )}
        </div>

        <div className="vz-ws-card">
          <strong className="vz-ws-title">
            {devMode
              ? `未读计数跳增 ${fmtInt(m.possible_overwrites)} 次 · 未解析 ${fmtInt(m.unparsed_active)}`
              : `未读跳增提示 ${fmtInt(m.possible_overwrites)} 次`}
          </strong>
          <span className="vz-ws-hint">未读计数跳增仅提示可能存在覆盖，不等于漏收条数。</span>
        </div>
      </div>
      </>
    );
  }

  function renderNotificationsTab() {
    const page = listResult?.query === notifQuery ? listResult.data : undefined;
    const currentListError = listError?.query === notifQuery ? listError.error : null;
    const hasFilter = Boolean(receiver || statusFilter || offset > 0);
    const total = page?.total ?? 0;
    const pageNum = Math.floor(offset / NOTIF_LIMIT) + 1;

    return (
      <div className="vz-ws-body" data-devices-panel="notifications">
        <div className="vz-ws-group">
          <div className="vz-ws-group-head">
            <span className="vz-ws-hint">按接收号分列 · 北京时间 · 回执含重复确认（只读）</span>
            <span className="vz-badge">只读</span>
          </div>
          {renderMonitorCard()}
        </div>

        {accounts.length > 0 && (
          <div className="vz-ws-group">
            <div className="vz-ws-group-head">
              <strong className="vz-ws-title">分号统计</strong>
              <span className="vz-ws-hint">仅同号匹配 PC 原文</span>
            </div>
            <div className="vz-ws-diag-grid">
              {accounts.map(a => (
                <article
                  key={a.receiver_account_ref}
                  className="vz-ws-card"
                  data-device-receiver={devMode ? a.receiver_account_ref : labelReceiver(a.receiver_account_ref, a.pc_receiver)}
                >
                  <div className="vz-ws-card-head">
                    <strong className="vz-ws-title">{labelReceiver(a.receiver_account_ref, a.pc_receiver)}</strong>
                    <span className="vz-badge vz-badge-brand">观察 {fmtInt(a.total)} 条</span>
                  </div>
                  <div className="vz-ws-meta-row">
                    <span className="vz-badge vz-badge-ok">已关联 PC {fmtInt(a.linked)}</span>
                    <span className={'vz-badge ' + (a.truncated_pending ? 'vz-badge-warn' : '')}>
                      截断待补全 {fmtInt(a.truncated_pending)}
                    </span>
                    <span className="vz-badge">未匹配 {fmtInt(a.unmatched)}</span>
                  </div>
                  <span className="vz-ws-hint">最近入库：{a.last_archived_at ? fmtBjSec(a.last_archived_at) : '暂无记录'}</span>
                </article>
              ))}
            </div>
          </div>
        )}

        <div className="vz-ws-group">
          <div className="vz-ws-toolbar">
            <select
              aria-label="按接收号筛选"
              value={receiver}
              onChange={e => {
                setReceiver(e.target.value);
                setOffset(0);
              }}
            >
              <option value="">全部接收号</option>
              {accounts.map(a => (
                <option key={a.receiver_account_ref} value={a.receiver_account_ref}>
                  {labelReceiver(a.receiver_account_ref, a.pc_receiver)}
                </option>
              ))}
            </select>
            <select
              aria-label="按关联状态筛选"
              value={statusFilter}
              onChange={e => {
                setStatusFilter(e.target.value);
                setOffset(0);
              }}
            >
              <option value="">全部状态</option>
              {Object.entries(MATCH_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            {page?.available && (
              <div className="vz-actions" data-device-pager="1">
                <button
                  type="button"
                  disabled={offset <= 0}
                  onClick={() => setOffset(o => Math.max(0, o - NOTIF_LIMIT))}
                >
                  上一页
                </button>
                <span className="vz-ws-hint">
                  第 {pageNum} 页 · 共 {fmtInt(total)} 条
                </span>
                <button
                  type="button"
                  disabled={offset + NOTIF_LIMIT >= total}
                  onClick={() => setOffset(o => o + NOTIF_LIMIT)}
                >
                  下一页
                </button>
              </div>
            )}
            {hasFilter && (
              <button
                type="button"
                onClick={() => {
                  setReceiver('');
                  setStatusFilter('');
                  setOffset(0);
                }}
              >
                清空筛选
              </button>
            )}
          </div>

          {currentListError ? (
            <div data-notif-list-error="1">
              <InlineAlert
                message="暂时无法加载通知观察记录，请稍后重试。"
                rawError={currentListError}
                source="备用机通知列表"
                onRetry={() => {
                  setListError(null);
                  setNotifRev(n => n + 1);
                }}
              />
            </div>
          ) : page === undefined ? (
            <p className="vz-ws-empty">正在读取观察…</p>
          ) : !page.available ? (
            <p className="vz-ws-empty">通知归档暂不可用</p>
          ) : !page.items?.length ? (
            <p className="vz-ws-empty">{hasFilter ? '当前筛选下暂无观察' : '暂无系统通知观察'}</p>
          ) : (
            <div className="vz-ws-body" role="list" aria-label="通知观察摘要">
              {page.items.map(item => (
                <article
                  key={item.observation_id}
                  role="listitem"
                  className="vz-ws-card"
                  data-device-notif={item.observation_id}
                >
                  <div className="vz-ws-card-head">
                    <div>
                      <strong className="vz-ws-title">
                        {labelReceiver(item.receiver_account_ref, accountPcMap.get(item.receiver_account_ref) ?? null)} ·{' '}
                        {fmtBjSec(item.observed_at)}
                      </strong>
                      <span className="vz-ws-hint">
                        {formatSourceLabel(item.source, devMode)} · 预览 {fmtInt(item.characters)} 字
                        {item.has_sender ? ' · 含发送者前缀' : ''}
                        {item.unread_count == null ? '' : ` · 未读 ${fmtInt(item.unread_count)}`}
                      </span>
                    </div>
                    <div className="vz-actions">
                      {item.truncated && <span className="vz-badge vz-badge-warn">已截断（仅前 150 字左右）</span>}
                      <span className={'vz-badge ' + (item.pc ? 'vz-badge-ok' : '')}>
                        {MATCH_LABELS[item.status] || item.status}
                      </span>
                      {item.pc && (
                        <span
                          className="vz-ws-hint"
                          title={devMode ? item.pc.record_id : undefined}
                          data-device-pc-link="1"
                        >
                          {devMode
                            ? `原文 ${String(item.pc.record_id).slice(-8)} · 修订 ${item.pc.revision}`
                            : `已关联 PC 原文 · 修订 ${item.pc.revision}`}
                        </span>
                      )}
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}

          <p className="vz-ws-hint">
            仅同号匹配 PC 原文。已关联的截断预览仍保留截断标记，未匹配数不含截断待补全。
          </p>
        </div>
      </div>
    );
  }

  function renderActivitiesTab() {
    const phone = activities?.phone;
    const tasks = activities?.tasks ?? [];
    const diaries = activities?.diaries ?? [];
    const leases = activities?.leases ?? [];
    const running = tasks.filter(t => t.status === 'running');
    const hasPhoneLease = leases.some(l => l.resource_key === 'device:phone');
    const phoneBusy = running.length > 0 || hasPhoneLease;
    const uncertainLabel = [hasUncertainTask && '任务派发或停止', hasUncertainWake && '唤醒亮屏'].filter(Boolean).join('与');

    const frameAtMs = frame?.at ? Date.parse(frame.at) : NaN;
    const frameValidAt = Number.isFinite(frameAtMs);
    const frameStale = Boolean(
      frame && (previewLoading || previewError || (frameValidAt && frameNow - frameAtMs > 15000)),
    );

    const statusBadgeText = phone?.online
      ? devMode && phone.serial
        ? `在线 · ${phone.serial}`
        : '设备在线'
      : phone?.ok
        ? '设备离线'
        : '服务离线';

    return (
      <div className="vz-ws-body" data-devices-panel="activities">
        {hasAnyUncertain && (
          <div className="vz-ws-banner" role="alert" data-devices-uncertain="1">
            <span>上次{uncertainLabel}操作因中断/超时结果未明，已暂时锁定相关按钮防止重复执行，请先核对最新状态。</span>
            <button type="button" disabled={writing} onClick={() => void refreshActivities(true, { reconcileUncertain: true })}>
              立即核对
            </button>
          </div>
        )}
        {reconcile && (
          <div className="vz-ws-banner" role="status" data-devices-reconcile="1">
            <span>{reconcile}</span>
            <button type="button" onClick={() => setReconcile('')}>
              知道了
            </button>
          </div>
        )}
        {feedback && (
          <div className="vz-ws-banner" role="status" data-devices-feedback="1">
            <span>{feedback}</span>
            <button type="button" onClick={() => setFeedback('')}>
              关闭
            </button>
          </div>
        )}
        {actionError && (
          <InlineAlert
            message={actionError.userSafe ? actionError.message : '操作暂时没有完成，请稍后重试。'}
            rawError={actionError}
            source="手机与活动操作"
            onDismiss={() => setActionError(null)}
          />
        )}
        {actError && (
          <InlineAlert
            message="暂时无法获取手机与活动状态，请稍后重试。"
            rawError={actError}
            source="手机与活动状态"
            onRetry={writing ? undefined : () => void refreshActivities(true, { reconcileUncertain: true })}
          />
        )}

        {/* 1. Phone live status + preview + manual dispatch */}
        <section className="vz-ws-card" data-device-phone="1" aria-label="备用机与实时画面">
          <div className="vz-ws-card-head">
            <div className="vz-ws-title-row">
              <strong className="vz-ws-title">备用机与实时画面</strong>
              {activities !== null && (
                <span className={'vz-badge ' + (phone?.online ? 'vz-badge-ok' : 'vz-badge-warn')}>
                  {statusBadgeText}
                </span>
              )}
            </div>
            <div className="vz-actions">
              <button type="button" disabled={writing || hasUncertainWake} onClick={() => void handleWake()}>
                {busyAction === 'wake' ? '唤醒中…' : hasUncertainWake ? '待核对亮屏…' : '唤醒亮屏'}
              </button>
              <button
                type="button"
                disabled={!phone?.online || previewLoading}
                aria-busy={previewLoading}
                onClick={() => void loadPreview(true)}
              >
                {previewLoading ? '正在刷新…' : '刷新画面'}
              </button>
            </div>
          </div>

          {activities === null && !actError ? (
            <span className="vz-ws-hint">正在检测手机与活动状态…</span>
          ) : !phone?.online ? (
            <div className="vz-ws-body">
              <p className="vz-ws-hint" style={{ margin: 0 }} data-device-offline-note="1">
                {phone?.ok
                  ? '手机服务在线，设备未连接。请检查备用机与电脑的数据线连接。'
                  : `手机服务未启动或暂时不可用${
                      phone?.error
                        ? '（' + (devMode ? phone.error : humanizeError(phone.error, '请先启动手机控制服务')) + '）'
                        : ''
                    }。可在「偏好与系统 → 后台服务与用量」启动手机适配器。`}
              </p>
              {!phone?.ok && typeof onOpenSystem === 'function' && (
                <div className="vz-actions">
                  <button type="button" className="vz-btn-primary" onClick={onOpenSystem}>
                    前往后台服务启动手机适配器
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="vz-phone-stage">
              <div className="vz-phone-frame">
                {frame?.url ? (
                  <img className="vz-phone-img" src={frame.url} alt="备用机实时画面" />
                ) : (
                  <span className="vz-ws-hint">{previewLoading ? '正在获取实时画面…' : '暂无画面，请点刷新画面'}</span>
                )}
              </div>

              <div className="vz-phone-side">
                <div className="vz-ws-meta-row" role="status" data-device-frame-status="1">
                  {previewLoading && <span className="vz-badge vz-badge-brand">正在获取新画面…</span>}
                  {frame && (
                    <span className={'vz-badge ' + (frameStale ? 'vz-badge-warn' : frameValidAt ? 'vz-badge-ok' : '')}>
                      {frameStale ? '旧帧' : frameValidAt ? '最新帧' : '帧时间未知'}
                    </span>
                  )}
                  {frame && <span className="vz-ws-hint">拍摄于 {fmtBjSec(frame.at)} 北京时间</span>}
                </div>
                {previewError && (
                  <div data-device-preview-err="1">
                    <InlineAlert
                      message="实时画面加载失败，请稍后重试。"
                      rawError={previewError}
                      source="备用机实时画面"
                      onRetry={previewLoading ? undefined : () => void loadPreview(true)}
                    />
                  </div>
                )}

                <p className="vz-ws-hint" style={{ margin: 0 }} data-device-lease-line="1">
                  分辨率：{phone.screen_size ? phone.screen_size.join('×') : '—'} · 活跃租约：
                  {leases.length > 0
                    ? devMode
                      ? leases.map(l => `${l.resource_key} (${l.task_id})`).join('、')
                      : `占用中（${leases.length} 项）`
                    : '空闲'}
                </p>

                <div className="vz-ws-edit-box" data-device-dispatch="1">
                  <strong className="vz-ws-title">手动给专职手机会话派活</strong>
                  <form className="vz-ws-form-grid" onSubmit={handleDispatch} noValidate>
                    <label className="vz-ws-span-all">
                      活动目标
                      <input
                        ref={goalInputRef}
                        type="text"
                        name="goal"
                        value={goal}
                        disabled={busyAction === 'dispatch'}
                        aria-invalid={validationError?.field === 'goal' ? 'true' : undefined}
                        placeholder="例如：打开天气应用查一下明天温度并总结"
                        onChange={e => {
                          updateDraft({ goal: e.target.value });
                          if (validationError?.field === 'goal') setValidationError(null);
                        }}
                      />
                    </label>
                    <label className="vz-ws-span-all">
                      补充说明（可选）
                      <input
                        type="text"
                        name="instructions"
                        value={instructions}
                        disabled={busyAction === 'dispatch'}
                        placeholder="例如：看完记得回桌面"
                        onChange={e => updateDraft({ instructions: e.target.value })}
                      />
                    </label>
                    <label>
                      最大步数（1–80）
                      <input
                        ref={stepsInputRef}
                        type="number"
                        name="max_steps"
                        min={1}
                        max={80}
                        step={1}
                        value={maxSteps}
                        disabled={busyAction === 'dispatch'}
                        aria-invalid={validationError?.field === 'max_steps' ? 'true' : undefined}
                        onChange={e => {
                          updateDraft({ maxSteps: e.target.value });
                          if (validationError?.field === 'max_steps') setValidationError(null);
                        }}
                      />
                    </label>
                    <div className="vz-ws-span-all vz-actions">
                      <button
                        type="submit"
                        className="vz-btn-primary"
                        disabled={writing || phoneBusy || hasUncertainTask}
                      >
                        {busyAction === 'dispatch'
                          ? '派发中…'
                          : phoneBusy
                            ? '手机占用中…'
                            : hasUncertainTask
                              ? '待核对状态…'
                              : '派发给手机会话'}
                      </button>
                      {validationError && (
                        <span className="vz-badge vz-badge-err" role="alert" data-device-validation-err="1">
                          {validationError.message}
                        </span>
                      )}
                    </div>
                  </form>
                </div>
              </div>
            </div>
          )}
        </section>

        {/* 2. Activity tasks */}
        <section className="vz-ws-group" data-device-tasks="1" aria-label="专职活动任务记录">
          <div className="vz-ws-group-head">
            <div className="vz-ws-title-row">
              <strong className="vz-ws-title">专职活动任务记录</strong>
              <span className="vz-badge">{tasks.length}</span>
            </div>
            <span className="vz-ws-hint">
              {devMode
                ? '1+2 混合架构：Soul 通过 dafeiyu_activity_dispatch 派活，专职 Session 独立执行并完工回报'
                : '独立手机会话在后台执行任务，不阻塞主对话，完成后自动沉淀活动日记'}
            </span>
          </div>

          {tasks.length === 0 ? (
            <p className="vz-ws-empty">还没有活动任务。你可以直接在大肥鱼对话里让它用备用机，或在上方手动派活。</p>
          ) : (
            <div className="vz-ws-body">
              {tasks.map(t => {
                const st = TASK_STATUS_META[t.status] || { label: t.status, cls: '' };
                return (
                  <article key={t.task_id} className="vz-ws-card" data-device-task={t.task_id}>
                    <div className="vz-ws-card-head">
                      <strong className="vz-ws-title">{t.goal}</strong>
                      <div className="vz-actions">
                        <span className={'vz-badge ' + st.cls}>{st.label}</span>
                        <span className="vz-badge">
                          {t.steps_used} / {t.max_steps} 步
                        </span>
                        {t.urgent_flag && <span className="vz-badge vz-badge-err">紧急汇报</span>}
                        {t.status === 'running' && (
                          <button
                            type="button"
                            className="vz-btn-danger"
                            disabled={writing || hasUncertainTask}
                            onClick={() => void handleCancel(t.task_id)}
                          >
                            {busyAction === 'cancel' ? '停止中…' : '停止任务'}
                          </button>
                        )}
                      </div>
                    </div>
                    {t.result_summary && (
                      <p className="vz-matter-summary" data-device-task-summary="1">
                        {t.result_summary}
                      </p>
                    )}
                    {t.error_message && (
                      <p className="vz-ws-warn-note" style={{ margin: 0 }} data-device-task-err="1">
                        {devMode ? t.error_message : humanizeError(t.error_message, '任务执行中断，请稍后重试。')}
                      </p>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {/* 3. Activity diaries */}
        <section className="vz-ws-group" data-device-diaries="1" aria-label="活动日记">
          <div className="vz-ws-group-head">
            <div className="vz-ws-title-row">
              <strong className="vz-ws-title">活动日记（只读共享记忆 · 日终精选沉淀）</strong>
              <span className="vz-badge">{diaries.length}</span>
            </div>
          </div>

          {diaries.length === 0 ? (
            <p className="vz-ws-empty">暂无活动日记</p>
          ) : (
            <div className="vz-ws-body">
              {diaries.map(d => (
                <article key={d.diary_id} className="vz-ws-card" data-device-diary={d.diary_id}>
                  <div className="vz-ws-card-head">
                    <strong className="vz-ws-title">
                      {d.biz_date_bj} · {d.title}
                    </strong>
                    <span className={'vz-badge ' + (d.reported_to_soul ? 'vz-badge-ok' : 'vz-badge-brand')}>
                      {d.reported_to_soul ? '已报主灵魂' : '待主灵魂阅读'}
                    </span>
                  </div>
                  <p className="vz-matter-summary">{d.summary}</p>
                  {Array.isArray(d.highlights) && d.highlights.length > 0 && (
                    <ul className="vz-device-highlights">
                      {d.highlights.map((hl, idx) => (
                        <li key={idx}>{hl}</li>
                      ))}
                    </ul>
                  )}
                </article>
              ))}
            </div>
          )}
        </section>
      </div>
    );
  }

  const lastAt = isNotif ? (listAt || monitorAt) : actAt;

  return (
    <section
      className="vz-glass vz-focused-pane"
      data-vizor-workspace="devices"
      data-devices-workspace="1"
      aria-label="手机与行动"
    >
      <header className="vz-ws-head">
        <div>
          <span className="vz-ws-eyebrow">DEVICES / 手机与行动</span>
          <h2>{isNotif ? '备用机系统通知' : '实时画面与活动任务'}</h2>
        </div>
        <div className="vz-ws-head-tools">
          {lastAt && <small className="vz-ws-stamp">已同步 {clockFmt.format(lastAt)}</small>}
          <button
            type="button"
            disabled={!isNotif && writing}
            onClick={() => {
              if (isNotif) {
                void loadMonitor(true);
                setListError(null);
                setNotifRev(n => n + 1);
              } else {
                void refreshActivities(true, { reconcileUncertain: true });
              }
            }}
          >
            ↻ 刷新
          </button>
        </div>
      </header>
      {isNotif ? renderNotificationsTab() : renderActivitiesTab()}
    </section>
  );
}
