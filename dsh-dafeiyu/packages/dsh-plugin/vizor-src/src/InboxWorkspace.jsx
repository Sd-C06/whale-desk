import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { requestDafeiyu } from './config';
import { InlineAlert, useDevMode } from './devMode';
import { DraftCard, PROACTIVE_KINDS } from './DraftCard';
import {
  FIELD_LABELS,
  INTENT_LABELS,
  MATTER_STATUSES,
  TIME_FIELDS,
  cleanSourceName,
  clockFmt,
  displayFieldValue,
  dueDateFmt,
  dueFlag,
  formatBj,
  formatCleanSummary,
  isTechnicalId,
  safeClientError,
  sameSource,
  useDecision,
} from './agendaHelpers';

const MEMORY_STATES = {
  upserted: '已入库',
  deleted: '已撤销',
  pending_delete: '撤销中',
  failed_delete: '撤销失败',
  failed_upsert: '投递失败',
};

function ConflictCard({ item, title, evidence, save, busy }) {
  const [choice, setChoice] = useState(null);
  const [value, setValue] = useState('');
  const decision = useDecision(item.matter_id, save);
  const name = item.field_name;
  const field = FIELD_LABELS[name] || name;
  const fields = [...(evidence?.fields || []), ...(evidence?.history || [])];

  return (
    <article className="vz-ws-card vz-ws-card-warn" data-inbox-conflict={item.conflict_id}>
      <div className="vz-ws-card-head">
        <strong>
          <span className="vz-badge vz-badge-warn">待拍板</span>
          {title || '待确认事项'} · {field}
        </strong>
        <small>{(item.description || '').replaceAll(name, field)}</small>
      </div>
      <div className="vz-ws-candidates">
        {(item.source_refs || []).map((ref, i) => {
          const from = fields.filter(f => sameSource(f.source_ref, ref));
          const candidate = from.find(f => f.field_name === name);
          const shown = candidate || (TIME_FIELDS.includes(name) && from.find(f => TIME_FIELDS.includes(f.field_name)));
          return (
            <div className="vz-ws-candidate-row" key={i}>
              <span>
                来源 {i + 1} · {shown ? FIELD_LABELS[shown.field_name] || shown.field_name : '请核对原文'}{' '}
                <b>{shown ? displayFieldValue(shown.value) : ''}</b>
              </span>
              {candidate && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    decision.clear();
                    setChoice(candidate);
                    setValue(displayFieldValue(candidate.value));
                  }}
                >
                  选用
                </button>
              )}
            </div>
          );
        })}
      </div>
      <form
        className="vz-ws-inline-form"
        onSubmit={e => {
          e.preventDefault();
          void decision.submit(name, choice ? choice.value : value);
        }}
      >
        <input
          aria-label={'确认' + field}
          value={value}
          placeholder="选用候选值或手动输入"
          aria-invalid={!!decision.error}
          disabled={busy}
          onChange={e => {
            decision.clear();
            setChoice(null);
            setValue(e.target.value);
          }}
        />
        <button type="submit" disabled={busy || !value.trim()}>
          确认决定
        </button>
      </form>
      {decision.error && <InlineAlert message={decision.error} />}
    </article>
  );
}

function TodoCard({ item, now, matterTitle, save, busy, uncertain, onChatPrompt, devMode }) {
  const sc = item.source_context;
  const open = item.status === 'open';
  const dismissed = item.status === 'dismissed';
  const due = Date.parse(item.due_at);
  const flag = open ? dueFlag(item.due_at, now) : '';
  const dueText = Number.isFinite(due)
    ? (flag ? flag + ' · ' : '截止 ') + dueDateFmt.format(due)
    : '无截止时间';

  const plat = sc?.platform === 'qq' ? 'QQ' : sc?.platform === 'wechat' ? '微信' : '';
  const kind = sc?.conversation_type === 'private' ? '私聊' : sc?.conversation_type === 'group' ? '群' : '';
  const chatName =
    (!sc?.conversation_is_id || devMode) && cleanSourceName(sc?.conversation_name, sc?.conversation_id, sc?.scope_key, devMode);
  const chatTag = sc ? ((plat + kind ? plat + kind + ' · ' : '') + (chatName || (devMode && sc.scope_key) || '未标明会话')) : '';
  const speaker =
    (!sc?.sender_is_id || devMode) && cleanSourceName(sc?.sender_name, sc?.sender_id, sc?.scope_key, devMode);
  const excerpt = !sc?.evidence_expired && sc?.excerpt ? sc.excerpt : '';
  const longQuote = excerpt.length > 90;
  const disabled = busy || uncertain;

  const act = (key, label, cls = '') => (
    <button
      type="button"
      className={cls}
      disabled={disabled}
      data-inbox-todo-action={key}
      onClick={() => void save('todo-action', { todo_id: item.todo_id, action: key })}
    >
      {label}
    </button>
  );

  return (
    <article
      className="vz-ws-card"
      data-inbox-todo={item.todo_id}
      data-due={flag || undefined}
      data-uncertain={uncertain ? '1' : undefined}
    >
      <div className="vz-ws-card-head">
        <div className="vz-ws-title-row">
          <span className={`vz-badge ${item.ownership === 'mine' ? 'vz-badge-brand' : 'vz-badge-warn'}`}>
            {item.ownership === 'mine'
              ? '本人'
              : item.assignee_name && (devMode || !isTechnicalId(item.assignee_name))
                ? '提及 · ' + item.assignee_name
                : '待确认'}
          </span>
          {item.priority === 'high' && <span className="vz-badge vz-badge-err">要紧</span>}
          {!open && (
            <span className={`vz-badge ${dismissed ? '' : 'vz-badge-ok'}`}>
              {dismissed ? '与我无关' : '已完成'}
            </span>
          )}
          <strong className="vz-ws-title">{item.title}</strong>
        </div>
        <time className="vz-ws-due" title={item.due_at ? '截止 ' + formatBj(item.due_at) + ' 北京时间' : '无截止时间'}>
          {dueText}
        </time>
      </div>
      {(sc || matterTitle) && (
        <div className="vz-ws-meta-row">
          {chatTag && (
            <span className={`vz-badge ${sc?.platform === 'qq' ? 'vz-badge-qq' : sc?.platform === 'wechat' ? 'vz-badge-wx' : ''}`}>
              {chatTag}
            </span>
          )}
          {sc && <small>发言人：{speaker || '未识别'}</small>}
          {sc?.occurred_at && <small>{formatBj(sc.occurred_at, true)}</small>}
          {matterTitle && <small>· 关联事项：{matterTitle}</small>}
        </div>
      )}
      {sc?.evidence_expired ? (
        <p className="vz-ws-quote">原消息已过留存期，无法回看原话</p>
      ) : excerpt && !longQuote ? (
        <p className="vz-ws-quote">原话：“{excerpt}”</p>
      ) : longQuote ? (
        <details className="vz-ws-quote-fold">
          <summary>原话：“{excerpt.slice(0, 88)}…”</summary>
          <p>{excerpt}</p>
        </details>
      ) : null}
      {uncertain && <p role="status">状态待核对，请先刷新收件箱</p>}
      <div className="vz-actions">
        {open && act('complete', '标记完成', 'vz-btn-primary')}
        {open && item.ownership !== 'mine' && act('claim', '认领为本人')}
        {open && act('dismiss', '与我无关')}
        {!open && act('reopen', dismissed ? '恢复待办' : '重开待办')}
        <button
          type="button"
          onClick={() =>
            onChatPrompt(
              `关于待办「${item.title}」${excerpt ? '（原话：' + excerpt.slice(0, 120) + '）' : ''}，帮我理一下下一步怎么处理。`,
            )
          }
        >
          和她聊聊
        </button>
      </div>
    </article>
  );
}

function MatterCard({ item, evidence, groupName, save, busy, paused, onChatPrompt }) {
  const [showHistory, setShowHistory] = useState(false);
  const [showAllHistory, setShowAllHistory] = useState(false);
  const [detail, setDetail] = useState(null);
  const [detailLoaded, setDetailLoaded] = useState(false);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState(null);
  const [editing, setEditing] = useState(null);
  const detailAbort = useRef(null);
  const detailSeq = useRef(0);
  const mountedRef = useRef(true);
  const decision = useDecision(item.matter_id, save);

  const evidenceKey = useMemo(
    () => JSON.stringify([item.status, item.schedule_status, item.summary, item.updated_at, evidence?.fields || item.fields || []]),
    [item.status, item.schedule_status, item.summary, item.updated_at, evidence?.fields, item.fields],
  );
  const prevEvidenceKey = useRef(evidenceKey);

  useEffect(
    () => () => {
      mountedRef.current = false;
      detailSeq.current += 1;
      detailAbort.current?.abort();
    },
    [],
  );

  const loadHistory = useCallback(async () => {
    if (paused) return;
    const id = ++detailSeq.current;
    detailAbort.current?.abort();
    const controller = (detailAbort.current = new AbortController());
    setShowHistory(true);
    setLoadingDetail(true);
    setDetailError(null);
    try {
      const res = await requestDafeiyu(
        'matters?matter_id=' + encodeURIComponent(item.matter_id),
        undefined,
        AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
      );
      if (mountedRef.current && id === detailSeq.current && !controller.signal.aborted) {
        setDetail(res ?? null);
        setDetailLoaded(true);
      }
    } catch (err) {
      if (mountedRef.current && id === detailSeq.current && !controller.signal.aborted) {
        setDetailError(err);
      }
    } finally {
      if (mountedRef.current && detailAbort.current === controller) {
        detailAbort.current = null;
        setLoadingDetail(false);
      }
    }
  }, [item.matter_id, paused]);

  useEffect(() => {
    if (!paused) return;
    detailSeq.current += 1;
    detailAbort.current?.abort();
    detailAbort.current = null;
    setLoadingDetail(false);
  }, [paused]);

  useEffect(() => {
    if (prevEvidenceKey.current === evidenceKey) return;
    prevEvidenceKey.current = evidenceKey;
    detailSeq.current += 1;
    detailAbort.current?.abort();
    detailAbort.current = null;
    setLoadingDetail(false);
    setDetail(null);
    setDetailLoaded(false);
    setDetailError(null);
  }, [evidenceKey]);

  useEffect(() => {
    if (showHistory && !detailLoaded && !loadingDetail && !detailError && !paused) {
      void loadHistory();
    }
  }, [showHistory, detailLoaded, loadingDetail, detailError, paused, loadHistory]);

  const fields = evidence?.fields || item.fields || detail?.fields || [];
  const history = detail?.field_history || evidence?.history || [];
  const newestHistory = useMemo(() => [...history].reverse(), [history]);
  const visibleHistory = showAllHistory ? newestHistory : newestHistory.slice(0, 12);
  const current = Object.fromEntries(fields.map(f => [f.field_name, f.value]));
  const scheduleKeys = ['date', 'time', 'entry_time', 'start_time', 'location'].filter(key => current[key] != null);
  const moved =
    item.schedule_status === 'rescheduled' ||
    fields.some(
      f =>
        scheduleKeys.includes(f.field_name) &&
        history.some(old => old.intent === 'reschedule' && old.field_name === f.field_name && sameSource(f.source_ref, old.source_ref)),
    );
  const badgeText = item.status === 'active' && moved ? '最新改期' : MATTER_STATUSES[item.status] || item.status;
  const tagLabel =
    item.status === 'cancelled'
      ? item.agenda_tag === 'today_cancelled' || item.agenda_tag === 'today_event'
        ? '原定今日 · 已取消'
        : '今日更新'
      : item.agenda_tag === 'today_event'
        ? '今日举行'
        : '今日更新';

  const editable = ['status', 'date', ...['time', 'start_time', 'entry_time'].filter(key => key in current), 'location'];
  if (editable.length === 3) editable.splice(2, 0, 'time');

  function startEdit(field) {
    decision.clear();
    setEditing({ field, value: field === 'status' ? item.status : String(current[field] ?? '') });
  }

  async function submitEdit(e) {
    e.preventDefault();
    if (await decision.submit(editing.field, editing.value)) {
      setEditing(null);
      if (showHistory) {
        setDetail(null);
        setDetailLoaded(false);
        setDetailError(null);
      }
    }
  }

  const scheduleText =
    scheduleKeys
      .map(key => (key.endsWith('_time') ? FIELD_LABELS[key] + ' ' : '') + displayFieldValue(current[key]))
      .join(' · ') || '时间地点待定';

  return (
    <details className="vz-ws-card vz-ws-fold vz-matter-card" data-inbox-matter={item.matter_id}>
      <summary className="vz-matter-head">
        <div className="vz-ws-title-row">
          <span
            className={`vz-badge ${item.status === 'cancelled' ? 'vz-badge-err' : moved ? 'vz-badge-warn' : 'vz-badge-ok'}`}
            data-status={item.status}
          >
            {badgeText}
          </span>
          {groupName && <span className="vz-badge vz-badge-brand">{groupName}</span>}
          <strong className="vz-ws-title">{item.title}</strong>
        </div>
        <div className="vz-matter-sub">
          <span className="vz-matter-tag">{tagLabel}</span>
          <span>{scheduleText}</span>
        </div>
      </summary>
      <div className="vz-ws-fold-body">
        {item.status === 'cancelled' && <p className="vz-ws-warn-note">该事项已取消，以下安排仅作回查留存。</p>}
        {item.summary && <p className="vz-matter-summary">{formatCleanSummary(item.summary)}</p>}
        {fields.filter(f => !scheduleKeys.includes(f.field_name) && f.field_name !== 'status').length > 0 && (
          <div className="vz-ws-kv-grid">
            {fields
              .filter(f => !scheduleKeys.includes(f.field_name) && f.field_name !== 'status')
              .map(f => (
                <div className="vz-ws-kv" key={f.field_name}>
                  <span>{FIELD_LABELS[f.field_name] || f.field_name}</span>
                  <b>{displayFieldValue(f.value)}</b>
                </div>
              ))}
          </div>
        )}
        {!editing ? (
          <div className="vz-actions">
            <button type="button" onClick={() => startEdit('location')}>
              修正字段
            </button>
            <button type="button" disabled={loadingDetail} onClick={() => void loadHistory()}>
              {loadingDetail ? '正在加载变更记录…' : detailLoaded ? '刷新变更记录' : '查看变更历史'}
            </button>
            <button
              type="button"
              onClick={() => onChatPrompt(`帮我核对一下「${item.title}」的最新安排（${scheduleText}）和来源消息。`)}
            >
              和她聊聊
            </button>
          </div>
        ) : (
          <form className="vz-ws-edit-box" onSubmit={submitEdit}>
            <div className="vz-ws-inline-form">
              <select disabled={busy} aria-label="修正字段" value={editing.field} onChange={e => startEdit(e.target.value)}>
                {editable.map(key => (
                  <option key={key} value={key}>
                    {FIELD_LABELS[key] || key}
                  </option>
                ))}
              </select>
              {editing.field === 'status' ? (
                <select
                  disabled={busy}
                  aria-label="新状态"
                  value={editing.value}
                  onChange={e => setEditing({ ...editing, value: e.target.value })}
                >
                  {Object.entries(MATTER_STATUSES).map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  aria-label={'新' + (FIELD_LABELS[editing.field] || editing.field)}
                  value={editing.value}
                  disabled={busy}
                  aria-invalid={!!decision.error}
                  onChange={e => {
                    decision.clear();
                    setEditing({ ...editing, value: e.target.value });
                  }}
                />
              )}
            </div>
            {decision.error && <InlineAlert message={decision.error} />}
            <div className="vz-actions">
              <button type="submit" className="vz-btn-primary" disabled={busy || !editing.value.trim()}>
                保存修正
              </button>
              <button type="button" onClick={() => setEditing(null)}>
                取消
              </button>
            </div>
          </form>
        )}
        {detailError && <InlineAlert source="事项详情" rawError={detailError} message="暂时无法加载变更历史。" onRetry={loadHistory} />}
        {detailLoaded && (
          <div className="vz-ws-history">
            <h4>字段变更历史（{detail ? history.length + ' 条' : '暂不可用'}）</h4>
            {!detail ? (
              <small>该事项详情暂不可用或已归档清理。</small>
            ) : visibleHistory.length ? (
              <>
                {visibleHistory.map((row, idx) => {
                  const intentLabel = INTENT_LABELS[row.intent] || '变更记录';
                  const origin = row.source_ref?.namespace === 'owner.panel' ? '主人手改' : '消息提取';
                  const ts = row.recorded_at || row.updated_at || row.source_ref?.occurred_at;
                  const metaLabel = ts ? `${formatBj(ts, true)} · ${origin}` : origin;
                  return (
                    <div className="vz-ws-history-row" key={idx}>
                      <span className="vz-badge">{intentLabel}</span>
                      <span>
                        {FIELD_LABELS[row.field_name] || row.field_name} → <b>{displayFieldValue(row.value)}</b>
                      </span>
                      <small>{metaLabel}</small>
                    </div>
                  );
                })}
                {newestHistory.length > 12 && (
                  <button type="button" onClick={() => setShowAllHistory(v => !v)}>
                    {showAllHistory ? '收起较早变更' : `展开全部 ${newestHistory.length} 条变更记录`}
                  </button>
                )}
              </>
            ) : (
              <small>暂无更多历史变更记录</small>
            )}
          </div>
        )}
      </div>
    </details>
  );
}

export function InboxWorkspace({ sub, onSubChange, paused, onChatPrompt, embedded = false }) {
  const [devMode] = useDevMode();
  const [tab, setTab] = useState(sub || 'triage');
  const [query, setQuery] = useState('');
  const [todoOwnership, setTodoOwnership] = useState('all');
  const [todoChat, setTodoChat] = useState('all');
  const [matterGroup, setMatterGroup] = useState('all');
  const [noticeFilter, setNoticeFilter] = useState('all');
  const [showAllNotices, setShowAllNotices] = useState(false);

  const [board, setBoard] = useState(null);
  const [cards, setCards] = useState([]);
  const [drafts, setDrafts] = useState([]);
  const [edits, setEdits] = useState({});
  const [updatedAt, setUpdatedAt] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [partialError, setPartialError] = useState(null);
  const [feedback, setFeedback] = useState('');
  const [uncertainTodos, setUncertainTodos] = useState(() => new Set());
  const [now, setNow] = useState(Date.now);

  const mountedRef = useRef(true);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const seq = useRef(0);
  const pending = useRef(null);
  const actionRef = useRef(null);
  const inflightTodoRef = useRef(null);
  const submitting = useRef(false);
  const uncertainCount = useRef(0);

  useEffect(
    () => () => {
      mountedRef.current = false;
      seq.current += 1;
      pending.current?.abort();
      actionRef.current?.abort();
      actionRef.current = null;
      inflightTodoRef.current = null;
      submitting.current = false;
    },
    [],
  );

  useEffect(() => {
    if (sub && ['triage', 'todos', 'matters', 'notices'].includes(sub)) {
      setTab(sub);
    }
  }, [sub]);

  function selectTab(next) {
    setTab(next);
    onSubChange?.(next);
  }

  const refresh = useCallback(async (force = false, { clearUncertain = false, clearError = clearUncertain } = {}) => {
    if (!mountedRef.current) return null;
    if (force !== true && (document.hidden || submitting.current || pausedRef.current)) return null;
    const id = ++seq.current;
    pending.current?.abort();
    const controller = (pending.current = new AbortController());
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    const [bRes, cRes, dRes] = await Promise.allSettled([
      requestDafeiyu('overview?scope=board', undefined, signal),
      requestDafeiyu('proactive/cards', undefined, signal),
      requestDafeiyu('drafts?status=active', undefined, signal),
    ]);
    if (!mountedRef.current || id !== seq.current || controller.signal.aborted) return null;
    if (bRes.status === 'fulfilled') {
      setBoard(bRes.value);
      setLoadError(null);
      setUpdatedAt(Date.now());
      if (clearUncertain && uncertainCount.current > 0) {
        uncertainCount.current = 0;
        setUncertainTodos(new Set());
        if (clearError) setError(null);
      }
    } else {
      setLoadError(bRes.reason);
    }
    if (cRes.status === 'fulfilled') {
      setCards(cRes.value?.enabled === false ? [] : cRes.value?.active ?? []);
    }
    if (dRes.status === 'fulfilled') {
      setDrafts(dRes.value?.drafts ?? []);
    }
    setPartialError(
      cRes.status === 'rejected' ? cRes.reason : dRes.status === 'rejected' ? dRes.reason : null,
    );
    return bRes.status === 'fulfilled' ? bRes.value : null;
  }, []);

  useEffect(() => {
    if (paused) {
      const prevAction = actionRef.current;
      if (prevAction) {
        const pendingTodoId = inflightTodoRef.current;
        inflightTodoRef.current = null;
        actionRef.current = null;
        submitting.current = false;
        prevAction.abort();
        setBusy(false);
        if (pendingTodoId) {
          uncertainCount.current += 1;
          setUncertainTodos(old => new Set([...old, pendingTodoId]));
        }
      }
      return;
    }
    const tick = () => setNow(Date.now());
    tick();
    void refresh(true, { clearUncertain: true });
    const clockTimer = setInterval(tick, 30000);
    const pollTimer = setInterval(() => void refresh(false), 20000);
    const onSync = () => void refresh(false);
    window.addEventListener('dafeiyu:soul-session-updated', onSync);
    document.addEventListener('visibilitychange', onSync);
    return () => {
      clearInterval(clockTimer);
      clearInterval(pollTimer);
      window.removeEventListener('dafeiyu:soul-session-updated', onSync);
      document.removeEventListener('visibilitychange', onSync);
      seq.current++;
      pending.current?.abort();
    };
  }, [paused, refresh]);

  async function save(path, body) {
    if (submitting.current) return false;
    submitting.current = true;
    pending.current?.abort();
    const actionController = (actionRef.current = new AbortController());
    if (path === 'todo-action' && body?.todo_id) {
      inflightTodoRef.current = body.todo_id;
    }
    setBusy(true);
    setError(null);
    setFeedback('');
    try {
      const result = await requestDafeiyu(
        path,
        body,
        AbortSignal.any([actionController.signal, AbortSignal.timeout(15000)]),
      );
      if (!mountedRef.current || actionController.signal.aborted) {
        if (mountedRef.current && path === 'todo-action' && body?.todo_id) {
          uncertainCount.current += 1;
          setUncertainTodos(old => new Set([...old, body.todo_id]));
        }
        return false;
      }
      const matches = fields =>
        fields?.some(
          f =>
            f.field_name === body.field_name &&
            sameSource(f.source_ref, body.source_ref) &&
            JSON.stringify(f.value) === JSON.stringify(body.value),
        );
      if (path === 'todo-action') {
        const expectedStatus =
          body.action === 'complete' ? 'done' : body.action === 'dismiss' ? 'dismissed' : body.action === 'reopen' ? 'open' : null;
        if (result.todo_id !== body.todo_id || (body.action === 'claim' ? result.ownership !== 'mine' : result.status !== expectedStatus)) {
          throw safeClientError('待办回执不一致，请刷新核对');
        }
        setBoard(old =>
          old?.board_todos
            ? { ...old, board_todos: old.board_todos.map(t => (t.todo_id === result.todo_id ? result : t)) }
            : old,
        );
        setFeedback(
          body.action === 'complete'
            ? '已标记完成'
            : body.action === 'claim'
              ? '已认领为本人'
              : body.action === 'dismiss'
                ? '已标记为与我无关'
                : '已恢复待办',
        );
      } else if (path === 'decisions') {
        if (result.status !== 'applied' || result.matter?.matter_id !== body.matter_id || !matches(result.matter.fields)) {
          await refresh(true);
          throw safeClientError('决定回执不一致，请核对最新事项');
        }
        setFeedback('决定已生效并更新台账');
      } else if (path === 'memory-review') {
        setFeedback(body.action === 'confirm' ? '已确认，等待投递回执' : '已驳回该复盘候选');
      } else if (path === 'desktop/read') {
        setFeedback('通知已标为已读');
      }
      window.dispatchEvent(new Event('dafeiyu:soul-session-updated'));
      const next = await refresh(true);
      if (!mountedRef.current || actionController.signal.aborted) {
        if (mountedRef.current && path === 'todo-action' && body?.todo_id) {
          uncertainCount.current += 1;
          setUncertainTodos(old => new Set([...old, body.todo_id]));
        }
        return false;
      }
      if ((path === 'todo-action' || path === 'decisions') && !next) {
        throw safeClientError('已收到回执，暂时无法刷新核对，请稍后重试刷新');
      }
      if (path === 'decisions' && !matches(next.evidence?.find(m => m.matter_id === body.matter_id)?.fields)) {
        throw safeClientError('最新事项与提交的决定不一致，请重新核对');
      }
      if (inflightTodoRef.current === body?.todo_id) inflightTodoRef.current = null;
      return true;
    } catch (err) {
      if (!mountedRef.current || actionController.signal.aborted) {
        if (mountedRef.current && path === 'todo-action' && body?.todo_id) {
          uncertainCount.current += 1;
          setUncertainTodos(old => new Set([...old, body.todo_id]));
        }
        return false;
      }
      setError(err);
      if (path === 'todo-action' && body?.todo_id) {
        uncertainCount.current += 1;
        setUncertainTodos(old => new Set([...old, body.todo_id]));
        const synced = await refresh(true, { clearUncertain: true, clearError: false });
        if (mountedRef.current && !actionController.signal.aborted && !synced) {
          setError(safeClientError('请求结果未知且暂时无法刷新，已锁定该待办以防误覆盖，请稍后刷新核对'));
        }
      }
      return false;
    } finally {
      if (actionRef.current === actionController) {
        actionRef.current = null;
        if (inflightTodoRef.current === body?.todo_id) inflightTodoRef.current = null;
        submitting.current = false;
        if (mountedRef.current) setBusy(false);
      }
    }
  }

  async function actDraftOrCard(run) {
    if (submitting.current) return;
    submitting.current = true;
    pending.current?.abort();
    const actionController = (actionRef.current = new AbortController());
    setBusy(true);
    setError(null);
    setFeedback('');
    try {
      const patch = await run(AbortSignal.any([actionController.signal, AbortSignal.timeout(15000)]));
      if (mountedRef.current && !actionController.signal.aborted) {
        if (patch?.cards) setCards(patch.cards);
        if (patch?.drafts) setDrafts(patch.drafts);
        window.dispatchEvent(new Event('dafeiyu:soul-session-updated'));
      }
    } catch (err) {
      if (mountedRef.current && !actionController.signal.aborted) {
        if (err.status === 409) setDrafts([]);
        setError(err);
      }
    } finally {
      if (actionRef.current === actionController) {
        actionRef.current = null;
        submitting.current = false;
        if (mountedRef.current) setBusy(false);
      }
      if (mountedRef.current && !actionController.signal.aborted && !pausedRef.current) {
        void refresh(true);
      }
    }
  }

  function cardAction(card_id, action) {
    void actDraftOrCard(async signal => {
      const result = await requestDafeiyu('proactive/action', { card_id, action }, signal);
      if (mountedRef.current && !signal.aborted) {
        setFeedback(action === 'snooze' ? '已延后提醒' : '已收起提醒');
      }
      return { cards: result.enabled === false ? [] : result.active ?? [] };
    });
  }

  async function markAllNoticesRead(unreadList) {
    if (submitting.current || !unreadList.length) return;
    submitting.current = true;
    pending.current?.abort();
    const actionController = (actionRef.current = new AbortController());
    setBusy(true);
    setError(null);
    setFeedback('');
    let ok = 0;
    let failed = 0;
    let lastErr = null;
    try {
      for (const item of unreadList) {
        if (!mountedRef.current || actionController.signal.aborted) break;
        try {
          await requestDafeiyu(
            'desktop/read',
            { event_id: item.event_id, version: item.version },
            AbortSignal.any([actionController.signal, AbortSignal.timeout(12000)]),
          );
          ok++;
        } catch (err) {
          if (!mountedRef.current || actionController.signal.aborted) break;
          failed++;
          lastErr = err;
        }
      }
      if (!mountedRef.current || actionController.signal.aborted) return;
      window.dispatchEvent(new Event('dafeiyu:soul-session-updated'));
      await refresh(true);
      if (!mountedRef.current || actionController.signal.aborted) return;
      if (failed > 0) {
        setError(lastErr || safeClientError('部分通知未能标为已读'));
        setFeedback(`已标为已读 ${ok} 条，失败 ${failed} 条`);
      } else {
        setFeedback(`已将 ${ok} 条未读通知全部标为已读`);
      }
    } finally {
      if (actionRef.current === actionController) {
        actionRef.current = null;
        submitting.current = false;
        if (mountedRef.current) setBusy(false);
      }
    }
  }

  const groupMap = useMemo(() => new Map((board?.groups || []).map(g => [g.group_id, g.name])), [board?.groups]);
  const evidenceMap = useMemo(() => new Map((board?.evidence || []).map(row => [row.matter_id, row])), [board?.evidence]);

  const allMatters = useMemo(() => {
    const map = new Map();
    for (const m of board?.agenda_matters || []) map.set(m.matter_id, m);
    for (const m of board?.overview?.matters || []) {
      if (!map.has(m.matter_id)) map.set(m.matter_id, m);
    }
    return [...map.values()];
  }, [board?.agenda_matters, board?.overview?.matters]);

  const titleMap = useMemo(() => {
    const map = new Map(allMatters.map(m => [m.matter_id, m.title]));
    if (board?.conflict_titles) {
      for (const [mid, title] of Object.entries(board.conflict_titles)) {
        if (!map.has(mid)) map.set(mid, title);
      }
    }
    return map;
  }, [allMatters, board?.conflict_titles]);

  const conflicts = useMemo(() => {
    const map = new Map();
    for (const c of [...(board?.open_conflicts || []), ...(board?.overview?.conflicts || [])]) {
      if (c.status === 'open' && !map.has(c.conflict_id)) map.set(c.conflict_id, c);
    }
    return [...map.values()];
  }, [board?.open_conflicts, board?.overview?.conflicts]);

  const q = query.trim().toLocaleLowerCase();
  const matchText = (...parts) => !q || parts.filter(Boolean).join(' ').toLocaleLowerCase().includes(q);

  const filteredConflicts = useMemo(
    () => conflicts.filter(c => matchText(titleMap.get(c.matter_id), c.description, FIELD_LABELS[c.field_name] || c.field_name)),
    [conflicts, titleMap, q],
  );

  const filteredCards = useMemo(() => cards.filter(c => matchText(c.title, c.body)), [cards, q]);
  const filteredDrafts = useMemo(() => drafts.filter(d => matchText(d.conversation_title, d.body)), [drafts, q]);
  const pendingMemories = useMemo(
    () => (board?.pending_memories || []).filter(m => matchText(m.content, m.title)),
    [board?.pending_memories, q],
  );
  const reviewedMemories = board?.reviewed_memories || [];

  const todoChatOptions = useMemo(() => {
    const map = new Map();
    for (const item of board?.board_todos || []) {
      const sc = item.source_context;
      const key = sc?.scope_key || sc?.conversation_name;
      const labelName =
        (!sc?.conversation_is_id || devMode) && cleanSourceName(sc?.conversation_name, sc?.conversation_id, sc?.scope_key, devMode);
      if (key && labelName && !map.has(key)) {
        const plat = sc.platform === 'qq' ? 'QQ · ' : sc.platform === 'wechat' ? '微信 · ' : '';
        map.set(key, plat + labelName);
      }
    }
    return [...map.entries()];
  }, [board?.board_todos, devMode]);

  const activeTodoChat = todoChat !== 'all' && todoChatOptions.some(([k]) => k === todoChat) ? todoChat : 'all';

  const todosFiltered = useMemo(() => {
    return (board?.board_todos || [])
      .filter(t => {
        if (todoOwnership !== 'all' && t.ownership !== todoOwnership) return false;
        if (activeTodoChat !== 'all' && (t.source_context?.scope_key || t.source_context?.conversation_name) !== activeTodoChat) {
          return false;
        }
        return matchText(
          t.title,
          t.assignee_name,
          t.source_context?.conversation_name,
          t.source_context?.sender_name,
          t.source_context?.excerpt,
          titleMap.get(t.matter_id),
        );
      })
      .sort((a, b) => Number(b.status === 'open') - Number(a.status === 'open') || (a.due_at ?? '9999').localeCompare(b.due_at ?? '9999'));
  }, [board?.board_todos, todoOwnership, activeTodoChat, q, titleMap]);

  const openTodos = todosFiltered.filter(t => t.status === 'open');
  const doneTodos = todosFiltered.filter(t => t.status !== 'open' && t.status !== 'dismissed');
  const dismissedTodos = todosFiltered.filter(t => t.status === 'dismissed');
  const totalOpenTodos = (board?.board_todos || []).filter(t => t.status === 'open').length;

  const filteredMatters = useMemo(() => {
    return allMatters.filter(m => {
      if (matterGroup !== 'all' && (m.group_id ?? '__none__') !== matterGroup) return false;
      return matchText(m.title, m.summary, groupMap.get(m.group_id));
    });
  }, [allMatters, matterGroup, groupMap, q]);

  const orderedNotices = useMemo(() => {
    const list = [...(board?.desktop_items || [])].sort((a, b) => Number(Boolean(a.read_at)) - Number(Boolean(b.read_at)));
    return list.filter(item => {
      if (noticeFilter === 'unread' && item.read_at) return false;
      return matchText(item.title, item.body);
    });
  }, [board?.desktop_items, noticeFilter, q]);

  const unreadNotices = (board?.desktop_items || []).filter(item => !item.read_at);
  const markableUnread = unreadNotices.filter(item => item.event_id && item.version != null);
  const visibleNotices = showAllNotices ? orderedNotices : orderedNotices.slice(0, 20);

  const triageCount = conflicts.length + cards.length + drafts.length + (board?.pending_memories?.length || 0);
  const segments = [
    ['triage', '待你处理', triageCount],
    ['todos', '待办清单', totalOpenTodos],
    ['matters', '今日日程', allMatters.length],
    ['notices', '桌面通知', unreadNotices.length],
  ];

  const headingMap = {
    triage: '待你处理',
    todos: '待办清单',
    matters: '今日日程',
    notices: '桌面通知',
  };

  return (
    <section
      className={embedded ? 'vz-glass vz-focused-pane' : 'vz-glass vz-module-stage'}
      data-vizor-workspace="inbox"
      data-inbox-unread={unreadNotices.length}
      aria-label="收件与待办工作区"
    >
      <header className="vz-ws-head">
        <div>
          <span className="vz-ws-eyebrow">{embedded ? 'INBOX / 收件与待办' : 'INBOX / DAFEIYU'}</span>
          <h2>{embedded ? headingMap[tab] || '收件与待办' : '收件与待办'}</h2>
        </div>
        <div className="vz-ws-head-tools">
          <label className="vz-ws-search">
            <input
              type="search"
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="搜索待办、冲突、日程或通知…"
              aria-label="搜索收件与待办"
            />
            {query && (
              <button type="button" aria-label="清空搜索" onClick={() => setQuery('')}>
                ×
              </button>
            )}
          </label>
          {updatedAt && <small className="vz-ws-stamp">同步 {clockFmt.format(updatedAt)}</small>}
          <button type="button" disabled={busy} aria-label="刷新收件与待办" onClick={() => void refresh(true, { clearUncertain: true })}>
            ↻ 刷新
          </button>
        </div>
      </header>

      <nav className="vz-ws-tabs" role="tablist" aria-label="收件与待办视图">
        {segments.map(([key, label, count]) => (
          <button
            key={key}
            type="button"
            role="tab"
            data-inbox-tab={key}
            aria-selected={tab === key}
            className={tab === key ? 'active' : ''}
            onClick={() => selectTab(key)}
          >
            {label}
            {count > 0 && <span className="vz-tab-count">{count}</span>}
          </button>
        ))}
      </nav>

      {(error || loadError || partialError) && (
        <InlineAlert
          source="收件与待办"
          rawError={error || loadError || partialError}
          message={
            error?.status === 409
              ? '草稿或状态已变更，请核对最新内容后重试。'
              : error?.userSafe
                ? error.message
                : error
                  ? '操作没有完成，请刷新核对。'
                  : loadError
                    ? '暂时无法读取收件与待办数据。'
                    : '部分主动提醒或拟稿未能加载，请刷新重试。'
          }
          onRetry={() => {
            setError(null);
            setLoadError(null);
            setPartialError(null);
            void refresh(true, { clearUncertain: true });
          }}
          onDismiss={() => {
            setError(null);
            setLoadError(null);
            setPartialError(null);
          }}
        />
      )}
      {feedback && (
        <div className="vz-ws-status" role="status">
          <span>{feedback}</span>
          <button type="button" aria-label="关闭提示" onClick={() => setFeedback('')}>
            ×
          </button>
        </div>
      )}

      <div className="vz-ws-body">
        {!board && !loadError ? (
          <p className="vz-ws-empty">正在读取今日收件与待办…</p>
        ) : tab === 'triage' ? (
          <div className="vz-ws-stack" data-inbox-panel="triage">
            <section className="vz-ws-group">
              <div className="vz-ws-group-head">
                <h3>待确认冲突</h3>
                <span className={`vz-badge ${conflicts.length ? 'vz-badge-warn' : 'vz-badge-ok'}`}>
                  {conflicts.length ? conflicts.length + ' 项需拍板' : '0 项冲突'}
                </span>
              </div>
              {filteredConflicts.length ? (
                <div className="vz-ws-stack">
                  {filteredConflicts.map(c => (
                    <ConflictCard
                      key={JSON.stringify([c.conflict_id, c.source_refs])}
                      item={c}
                      title={titleMap.get(c.matter_id)}
                      evidence={evidenceMap.get(c.matter_id)}
                      save={save}
                      busy={busy}
                    />
                  ))}
                </div>
              ) : (
                <p className="vz-ws-hint">所有已识别事项均无未决冲突，台账保持一致。</p>
              )}
            </section>

            <section className="vz-ws-group">
              <div className="vz-ws-group-head">
                <h3>主动提醒与受控拟稿</h3>
                <small>
                  {cards.length} 条提醒 · {drafts.length} 份拟稿
                </small>
              </div>
              {filteredCards.length || filteredDrafts.length ? (
                <div className="vz-ws-stack">
                  {filteredCards.map(c => (
                    <article className="vz-ws-card" key={c.card_id} data-inbox-proactive={c.card_id}>
                      <div className="vz-ws-card-head">
                        <strong>
                          <span className="vz-badge vz-badge-brand">{PROACTIVE_KINDS[c.kind] || '主动提醒'}</span>
                          {c.title}
                        </strong>
                      </div>
                      <p>{c.body}</p>
                      <div className="vz-actions">
                        <button type="button" onClick={() => selectTab('todos')}>
                          查看待办
                        </button>
                        <button
                          type="button"
                          onClick={() => onChatPrompt('关于「' + c.title + '」，我们一起理一下重点和下一步安排。' + c.body.slice(0, 200))}
                        >
                          和她聊聊这件事
                        </button>
                        <button type="button" disabled={busy} onClick={() => cardAction(c.card_id, 'snooze')}>
                          稍后再看
                        </button>
                        <button type="button" disabled={busy} onClick={() => cardAction(c.card_id, 'dismiss')}>
                          收起
                        </button>
                      </div>
                    </article>
                  ))}
                  {filteredDrafts.map(d => (
                    <DraftCard
                      key={d.draft_id}
                      item={d}
                      act={actDraftOrCard}
                      busy={busy}
                      edit={edits[d.draft_id]}
                      setEdit={body =>
                        setEdits(old => ({ ...old, [d.draft_id]: body == null ? null : { version: d.updated_at, body } }))
                      }
                    />
                  ))}
                </div>
              ) : (
                <p className="vz-ws-hint">当前没有待处理的主动提醒或拟稿草稿。</p>
              )}
            </section>

            <section className="vz-ws-group">
              <div className="vz-ws-group-head">
                <h3>复盘记忆审批</h3>
                <span className={`vz-badge ${pendingMemories.length ? 'vz-badge-warn' : ''}`}>{pendingMemories.length} 待确认</span>
              </div>
              <p className="vz-ws-hint">仅经你明确确认的复盘才会写入精选记忆库；查证原话不会自动写入长期记忆。</p>
              {pendingMemories.length ? (
                <div className="vz-ws-stack">
                  {pendingMemories.map(m => (
                    <article className="vz-ws-card" key={m.candidate_id} data-inbox-memory={m.candidate_id}>
                      <p>{m.content}</p>
                      <div className="vz-actions">
                        <button
                          type="button"
                          className="vz-btn-primary"
                          disabled={busy}
                          onClick={() => void save('memory-review', { action: 'confirm', candidate_id: m.candidate_id })}
                        >
                          确认入库
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void save('memory-review', { action: 'reject', candidate_id: m.candidate_id })}
                        >
                          驳回
                        </button>
                      </div>
                    </article>
                  ))}
                </div>
              ) : null}
              {reviewedMemories.length > 0 && (
                <details className="vz-ws-fold vz-ws-subtle-fold">
                  <summary>近期已审批记录（{reviewedMemories.length}）</summary>
                  <div className="vz-ws-fold-body">
                    {reviewedMemories.slice(0, 12).map(m => {
                      const state = m.status === 'rejected' ? '已驳回' : MEMORY_STATES[m.remote_status ?? ''] ?? '已确认 · 投递中';
                      return (
                        <div className="vz-ws-history-row" key={m.candidate_id}>
                          <span className={`vz-badge ${state === '已入库' ? 'vz-badge-ok' : 'vz-badge-warn'}`}>{state}</span>
                          <span>{m.title}</span>
                          <small>{formatBj(m.decided_at, true)}</small>
                        </div>
                      );
                    })}
                  </div>
                </details>
              )}
            </section>
          </div>
        ) : tab === 'todos' ? (
          <div className="vz-ws-stack" data-inbox-panel="todos">
            <div className="vz-ws-toolbar">
              <div className="vz-ws-pills" role="group" aria-label="待办归属筛选">
                {[
                  ['all', '全部'],
                  ['mine', '本人'],
                  ['organization', '待确认 · 他人'],
                ].map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={todoOwnership === k}
                    className={todoOwnership === k ? 'active' : ''}
                    onClick={() => setTodoOwnership(k)}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              {todoChatOptions.length > 1 && (
                <select aria-label="按来源群筛选待办" value={activeTodoChat} onChange={e => setTodoChat(e.target.value)}>
                  <option value="all">全部来源群 / 私聊</option>
                  {todoChatOptions.map(([k, lbl]) => (
                    <option key={k} value={k}>
                      {lbl}
                    </option>
                  ))}
                </select>
              )}
            </div>
            {openTodos.length ? (
              <div className="vz-ws-stack">
                {openTodos.map(t => (
                  <TodoCard
                    key={t.todo_id}
                    item={t}
                    now={now}
                    matterTitle={t.matter_id ? titleMap.get(t.matter_id) : ''}
                    save={save}
                    busy={busy}
                    uncertain={uncertainTodos.has(t.todo_id)}
                    onChatPrompt={onChatPrompt}
                    devMode={devMode}
                  />
                ))}
              </div>
            ) : (
              <p className="vz-ws-empty">当前筛选下暂无待处理待办。</p>
            )}
            {doneTodos.length > 0 && (
              <details className="vz-ws-fold vz-ws-subtle-fold">
                <summary>已完成 {doneTodos.length} 项 · 展开可重开</summary>
                <div className="vz-ws-fold-body">
                  {doneTodos.map(t => (
                    <TodoCard
                      key={t.todo_id}
                      item={t}
                      now={now}
                      matterTitle={t.matter_id ? titleMap.get(t.matter_id) : ''}
                      save={save}
                      busy={busy}
                      uncertain={uncertainTodos.has(t.todo_id)}
                      onChatPrompt={onChatPrompt}
                      devMode={devMode}
                    />
                  ))}
                </div>
              </details>
            )}
            {dismissedTodos.length > 0 && (
              <details className="vz-ws-fold vz-ws-subtle-fold" data-inbox-dismissed-group="1">
                <summary>与我无关 / 已忽略 {dismissedTodos.length} 项 · 展开可恢复</summary>
                <div className="vz-ws-fold-body">
                  {dismissedTodos.map(t => (
                    <TodoCard
                      key={t.todo_id}
                      item={t}
                      now={now}
                      matterTitle={t.matter_id ? titleMap.get(t.matter_id) : ''}
                      save={save}
                      busy={busy}
                      uncertain={uncertainTodos.has(t.todo_id)}
                      onChatPrompt={onChatPrompt}
                      devMode={devMode}
                    />
                  ))}
                </div>
              </details>
            )}
          </div>
        ) : tab === 'matters' ? (
          <div className="vz-ws-stack" data-inbox-panel="matters">
            {(board?.groups || []).length > 0 && (
              <div className="vz-ws-pills" role="group" aria-label="按主题域筛选日程">
                <button
                  type="button"
                  aria-pressed={matterGroup === 'all'}
                  className={matterGroup === 'all' ? 'active' : ''}
                  onClick={() => setMatterGroup('all')}
                >
                  全部主题
                </button>
                {board.groups.map(g => (
                  <button
                    key={g.group_id}
                    type="button"
                    aria-pressed={matterGroup === g.group_id}
                    className={matterGroup === g.group_id ? 'active' : ''}
                    onClick={() => setMatterGroup(g.group_id)}
                  >
                    {g.name}
                  </button>
                ))}
              </div>
            )}
            {filteredMatters.length ? (
              <div className="vz-ws-stack">
                {filteredMatters.map(m => (
                  <MatterCard
                    key={m.matter_id}
                    item={m}
                    evidence={evidenceMap.get(m.matter_id)}
                    groupName={m.group_id ? groupMap.get(m.group_id) : ''}
                    save={save}
                    busy={busy}
                    paused={paused}
                    onChatPrompt={onChatPrompt}
                  />
                ))}
              </div>
            ) : (
              <p className="vz-ws-empty">当前筛选下暂无日程或活动事项。</p>
            )}
          </div>
        ) : (
          <div className="vz-ws-stack" data-inbox-panel="notices">
            <div className="vz-ws-toolbar">
              <div className="vz-ws-pills" role="group" aria-label="通知状态筛选">
                {[
                  ['all', `全部 (${(board?.desktop_items || []).length})`],
                  ['unread', `仅未读 (${unreadNotices.length})`],
                ].map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={noticeFilter === k}
                    className={noticeFilter === k ? 'active' : ''}
                    onClick={() => setNoticeFilter(k)}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              {markableUnread.length > 0 && (
                <button
                  type="button"
                  disabled={busy}
                  data-inbox-read-all="1"
                  onClick={() => void markAllNoticesRead(markableUnread)}
                >
                  全部标为已读（{markableUnread.length}）
                </button>
              )}
            </div>
            {visibleNotices.length ? (
              <div className="vz-ws-stack">
                {visibleNotices.map((item, i) => (
                  <article
                    key={item.item_id ?? item.event_id ?? i}
                    className={`vz-ws-card vz-notice-card ${item.read_at ? 'vz-ws-card-muted' : 'vz-notice-unread'}`}
                    data-inbox-notice={item.event_id ?? String(i)}
                    data-read={item.read_at ? 'true' : 'false'}
                  >
                    <div className="vz-ws-card-head">
                      <strong>{item.title || '桌面提醒'}</strong>
                      <div className="vz-ws-head-tools">
                        {item.created_at && <small>{formatBj(item.created_at, true)}</small>}
                        {item.read_at ? (
                          <span className="vz-badge vz-badge-ok">已读</span>
                        ) : item.event_id && item.version != null ? (
                          <button
                            type="button"
                            disabled={busy}
                            data-inbox-notice-read={item.event_id}
                            onClick={() => void save('desktop/read', { event_id: item.event_id, version: item.version })}
                          >
                            标为已读
                          </button>
                        ) : (
                          <span className="vz-badge vz-badge-warn">未读</span>
                        )}
                      </div>
                    </div>
                    <p>{item.body}</p>
                  </article>
                ))}
                {orderedNotices.length > 20 && (
                  <button type="button" onClick={() => setShowAllNotices(v => !v)}>
                    {showAllNotices ? '收起较早通知' : `展开全部 ${orderedNotices.length} 条通知`}
                  </button>
                )}
              </div>
            ) : (
              <p className="vz-ws-empty">{noticeFilter === 'unread' ? '没有未读桌面通知。' : '暂无桌面通知记录。'}</p>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
