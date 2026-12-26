import { InlineAlert, useDevMode } from './devMode';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { requestDafeiyu } from './config';
import {
  FIELD_LABELS as labels,
  MATTER_STATUSES as statuses,
  TIME_FIELDS as timeFields,
  dueDateFmt as dueDate,
  clockFmt as clock,
  displayFieldValue as display,
  sameSource,
  cleanSourceName,
  formatCleanSummary,
  dueFlag,
  useDecision,
} from './agendaHelpers';

function Conflict({ item, title, evidence, save, busy }) {
  const [choice, setChoice] = useState(null);
  const [value, setValue] = useState('');
  const decision = useDecision(item.matter_id, save);
  const name = item.field_name;
  const field = labels[name] || name;
  const fields = [...(evidence?.fields || []), ...(evidence?.history || [])];
  return <details className="agenda-card agenda-conflict" data-conflict={item.conflict_id}>
    <summary><strong>{title} · {field}</strong><small>{item.description.replaceAll(name, field)}</small></summary>
    {item.source_refs.map((ref, i) => {
      const from = fields.filter(f => sameSource(f.source_ref, ref));
      const candidate = from.find(f => f.field_name === name);
      const shown = candidate || (timeFields.includes(name) && from.find(f => timeFields.includes(f.field_name)));
      return <div className="agenda-row" key={i}>
        <span>来源 {i + 1} · {shown ? labels[shown.field_name] || shown.field_name : '请核对原文'} {shown && display(shown.value)}</span>
        {candidate && <button type="button" disabled={busy} onClick={() => {
          decision.clear();
          setChoice(candidate);
          setValue(display(candidate.value));
        }}>选用</button>}
      </div>;
    })}
    <form onSubmit={e => { e.preventDefault(); void decision.submit(name, choice ? choice.value : value); }}>
      <input aria-label={'确认' + field} value={value} placeholder="选用候选值或手动输入"
        aria-invalid={!!decision.error} disabled={busy}
        onChange={e => { decision.clear(); setChoice(null); setValue(e.target.value); }} />
      {decision.error && <InlineAlert message={decision.error}/>}
      <button disabled={busy || !value.trim()}>确认决定</button>
    </form>
  </details>;
}

function Todo({ item, now, save, busy, uncertain }) {
  const [devMode] = useDevMode();
  const source = item.source_context;
  const name = (label, id) => cleanSourceName(label, id, source?.scope_key, devMode);
  const due = Date.parse(item.due_at);
  const flag = dueFlag(item.due_at, now);
  const disabled = busy || uncertain;
  const action = (key, text) => <button type="button" disabled={disabled} data-action={key}
    onClick={() => save('todo-action', { todo_id: item.todo_id, action: key })}>{text}</button>;
  return <article className="agenda-card" data-todo={item.todo_id} data-due={flag} data-uncertain={uncertain ? '1' : undefined}>
    <details>
      <summary><strong>{item.title}</strong>
        {Number.isFinite(due) && <small>{flag || '截止'} · {dueDate.format(due)}</small>}
      </summary>
      <p>{(!source?.conversation_is_id || devMode) && name(source?.conversation_name, source?.conversation_id) || (devMode && source?.scope_key) || (source?.conversation_type === 'group' ? '群聊来源' : '来源未标明')} · {(!source?.sender_is_id || devMode) && name(source?.sender_name, source?.sender_id) || '发言人未知'}</p>
      <p>{source?.evidence_expired ? '原话已过留存期' : source?.excerpt || '暂无原话摘录'}</p>
    </details>
    {uncertain && <p role="status">状态待核对，请先刷新看板</p>}
    <div className="agenda-actions">
      {action('complete', '完成')}
      {item.ownership !== 'mine' && action('claim', '认领')}
      {action('dismiss', '忽略')}
    </div>
  </article>;
}

function Matter({ item, evidence, save, busy }) {
  const fields = evidence?.fields || item.fields || [];
  const current = Object.fromEntries(fields.map(f => [f.field_name, f.value]));
  const schedule = ['date', 'time', 'entry_time', 'start_time', 'location'].filter(key => current[key] != null);
  const moved = item.schedule_status === 'rescheduled' || fields.some(f => schedule.includes(f.field_name) &&
    evidence?.history?.some(old => old.intent === 'reschedule' && old.field_name === f.field_name && sameSource(f.source_ref, old.source_ref)));
  const badge = item.status === 'active' && moved ? '最新改期' : statuses[item.status] || item.status;
  const editable = ['status', 'date', ...(['time', 'start_time', 'entry_time'].filter(key => key in current)), 'location'];
  if (editable.length === 3) editable.splice(2, 0, 'time');
  const [editing, setEditing] = useState(null);
  const decision = useDecision(item.matter_id, save);
  const edit = field => {
    decision.clear();
    setEditing({ field, value: field === 'status' ? item.status : String(current[field] ?? '') });
  };
  const submit = async e => {
    e.preventDefault();
    if (await decision.submit(editing.field, editing.value)) setEditing(null);
  };
  const tagLabel = item.status === 'cancelled'
    ? ((item.agenda_tag === 'today_cancelled' || item.agenda_tag === 'today_event') ? '原定今日 · 已取消' : '今日更新')
    : item.agenda_tag === 'today_event' ? '今日举行' : '今日更新';
  return <details className="agenda-card" data-matter={item.matter_id}>
    <summary><span className="agenda-badge" data-status={item.status}>{badge}</span><strong>{item.title}</strong>
      <small>{tagLabel} · {schedule.map(key => (key.endsWith('_time') ? labels[key] + ' ' : '') + display(current[key])).join(' · ') || '时间地点待定'}</small>
    </summary>
    {item.summary && <p>{formatCleanSummary(item.summary)}</p>}
    {!editing ? <button type="button" onClick={() => edit('location')}>修正</button> :
      <form onSubmit={submit}>
        <select disabled={busy} aria-label="修正字段" value={editing.field} onChange={e => edit(e.target.value)}>
          {editable.map(key => <option key={key} value={key}>{labels[key]}</option>)}
        </select>
        {editing.field === 'status' ?
          <select disabled={busy} aria-label="新状态" value={editing.value} onChange={e => setEditing({ ...editing, value: e.target.value })}>
            {Object.entries(statuses).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
          </select> :
          <input aria-label={'新' + labels[editing.field]} value={editing.value} disabled={busy} aria-invalid={!!decision.error}
            onChange={e => { decision.clear(); setEditing({ ...editing, value: e.target.value }); }} />}
        {decision.error && <InlineAlert message={decision.error}/>}
        <div className="agenda-actions">
          <button disabled={busy || !editing.value.trim()}>保存修正</button>
          <button type="button" onClick={() => setEditing(null)}>取消</button>
        </div>
      </form>}
  </details>;
}

export function AgendaPanel({ onSummary, soulMeta, paused }) {
  const [now, setNow] = useState(Date.now);
  const [data, setData] = useState(null);
  const [filter, setFilter] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [uncertainTodos, setUncertainTodos] = useState(() => new Set());
  const uncertainRef = useRef(0);
  const pending = useRef(null);
  const submitting = useRef(false);
  const refresh = useCallback(async (afterSave = false) => {
    if (afterSave !== true && (document.hidden || submitting.current)) return;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    try {
      const next = await requestDafeiyu('overview?scope=board', undefined, AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]));
      if (!controller.signal.aborted) {
        setData(next);
        setLoadError('');
        if (uncertainRef.current > 0) {
          uncertainRef.current = 0;
          setUncertainTodos(new Set());
          setError('');
        }
        return next;
      }
    } catch (err) {
      if (!controller.signal.aborted) setLoadError(err);
    }
  }, []);
  useEffect(() => {
    if (paused) return;
    const tick = () => setNow(Date.now());
    tick();
    const time = setInterval(tick, 1000);
    const timer = setInterval(refresh, 20000);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('dafeiyu:soul-session-updated', refresh);
    void refresh();
    return () => {
      clearInterval(timer);
      clearInterval(time);
      pending.current?.abort();
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('dafeiyu:soul-session-updated', refresh);
    };
  }, [refresh, paused]);
  async function save(path, body) {
    if (submitting.current) return false;
    submitting.current = true;
    pending.current?.abort();
    setBusy(true);
    setError('');
    try {
      const result = await requestDafeiyu(path, body, AbortSignal.timeout(15000));
      const matches = fields => fields?.some(f => f.field_name === body.field_name && sameSource(f.source_ref, body.source_ref)
        && JSON.stringify(f.value) === JSON.stringify(body.value));
      if (path === 'todo-action') {
        if (result.todo_id !== body.todo_id || (body.action === 'claim' ? result.ownership !== 'mine' :
            result.status !== (body.action === 'complete' ? 'done' : 'dismissed'))) throw new Error('待办回执不一致，请刷新核对');
        setData(old => ({ ...old, board_todos: old.board_todos.map(t => t.todo_id === result.todo_id ? result : t) }));
      } else if (result.status !== 'applied' || result.matter?.matter_id !== body.matter_id || !matches(result.matter.fields)) {
        await refresh(true);
        throw new Error('决定回执不一致，请核对最新事项');
      }
      window.dispatchEvent(new Event('dafeiyu:soul-session-updated'));
      const next = await refresh(true);
      if (!next) throw new Error('已收到回执，暂时无法刷新核对，请稍后重试刷新');
      if (path === 'decisions' && !matches(next.evidence.find(m => m.matter_id === body.matter_id)?.fields)) {
        throw new Error('最新事项与提交的决定不一致，请重新核对');
      }
      return true;
    } catch (err) {
      setError(err);
      if (path === 'todo-action' && body?.todo_id) {
        uncertainRef.current += 1;
        setUncertainTodos(old => new Set([...old, body.todo_id]));
        const synced = await refresh(true);
        if (!synced) setError('请求结果未知且暂时无法刷新，已锁定该待办以防误覆盖，请稍后点刷新核对');
      }
      return false;
    } finally { submitting.current = false; setBusy(false); }
  }
  const matters = data?.agenda_matters ?? data?.overview.matters ?? [];
  const evidence = new Map(data?.evidence.map(row => [row.matter_id, row]));
  const titles = new Map(matters.map(m => [m.matter_id, m.title]));
  const conflicts = [...new Map([...(data?.open_conflicts || []), ...(data?.overview.conflicts || [])]
    .filter(c => c.status === 'open').map(c => [c.conflict_id, c])).values()];
  const todos = (data?.board_todos || []).filter(t => t.status === 'open');
  const mine = todos.filter(t => t.ownership === 'mine');
  const personal = filter === null ? mine.length > 0 : filter;
  const shown = personal ? mine : todos;
  return <section className="vz-agenda-panel" aria-label="今日日程和待办">
    <header className="agenda-row">
      <strong>今日速览</strong><time>{clock.format(now)}</time>
      <button type="button" aria-label="刷新看板" title="刷新" onClick={refresh}>↻</button>
    </header>
    {(error || loadError) && <InlineAlert source="今日速览" rawError={error || loadError}
      message={typeof error === 'string' && error || (error ? '操作未完成，请刷新核对。' : '暂时无法刷新今日速览。')}
      onRetry={refresh} onDismiss={() => { setError(''); setLoadError(''); }}/>}
    <div className="agenda-body">
      {!data ? !loadError && <p>读取台账中…</p> : <>
        {conflicts.length > 0 && <section>
          <h3>待拍板冲突 · {conflicts.length}</h3>
          {conflicts.map(item => <Conflict key={JSON.stringify([item.conflict_id, item.field_name, item.source_refs])} item={item} busy={busy} save={save}
            title={titles.get(item.matter_id) || data.conflict_titles?.[item.matter_id] || '待确认事项'}
            evidence={evidence.get(item.matter_id)} />)}
        </section>}
        <section>
          <div className="agenda-row"><h3>待办事项 · {shown.length}</h3>
            <button type="button" aria-pressed={personal} onClick={() => setFilter(true)}>本人</button>
            <button type="button" aria-pressed={!personal} onClick={() => setFilter(false)}>全部</button>
          </div>
          {shown.length ? shown.map(item => <Todo key={item.todo_id} item={item} now={now} busy={busy} uncertain={uncertainTodos.has(item.todo_id)} save={save} />) : <p>暂无待办</p>}
        </section>
        <section>
          <h3>今日日程 / 活动 · {matters.length}</h3>
          {matters.length ? matters.map(item => <Matter key={item.matter_id} item={item} busy={busy} save={save}
            evidence={evidence.get(item.matter_id)} />) : <p>今天暂无安排</p>}
        </section>
      </>}
    </div>
    <footer>
      <button type="button" onClick={() => onSummary('triage')}>待审记忆 <b>{data?.pending_memories.length ?? '—'}</b></button>
      <button type="button" onClick={() => onSummary('chat')}>主动提醒 <b>{soulMeta?.active_proactive_count ?? '—'}</b></button>
      <button type="button" title="未读桌面通知" onClick={() => onSummary('works')}>未读通知 <b>{data?.desktop_items.filter(n => !n.read_at).length ?? '—'}</b></button>
    </footer>
  </section>;
}
