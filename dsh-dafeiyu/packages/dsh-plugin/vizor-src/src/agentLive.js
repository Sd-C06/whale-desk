import {useCallback, useEffect, useMemo, useRef, useState} from 'react';

const timeOf = v => typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' ? Date.parse(v) : NaN;
const short = value => typeof value === 'string' ? value.slice(0, 400) : '';
const contentText = blocks => Array.isArray(blocks) ? blocks.filter(b => b?.type === 'text').map(b => short(b.text)).join(' ').slice(0, 400) : short(blocks);
const endState = reason => {
  const kind = typeof reason === 'string' ? reason : reason?.kind;
  if (kind === 'completed') return ['done', '本轮完成'];
  if (['aborted', 'interrupted'].includes(kind)) return ['stopped', '本轮已中止'];
  if (['error', 'max-tokens'].includes(kind)) return ['failed', kind === 'max-tokens' ? '达到输出上限' : '本轮执行失败'];
  if (kind === 'blocked') return ['waiting', '等待进一步处理'];
  return ['idle', `本轮结束${kind ? ' · ' + kind : ''}`];
};

// Pure conversion: snapshots replace the loaded window, so replay/prepend never duplicates events.
export function convertSession(id, parent, title, entries, snapshot, observedAt) {
  const result = [], seen = new Set(), calls = new Map();
  const rows = entries.map(x => x.event).filter(Boolean).sort((a, b) => a.seq - b.seq);
  let lastActivity = null;
  for (const event of rows) {
    const ts = timeOf(event.time), d = event.data || {}, kind = event.type;
    if (!Number.isFinite(ts)) continue;
    const key = `${event.seq}:${kind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    let type, content, status, toolStart = false, aborted = false, toolError = false;
    if (kind === 'turn/start') {type = 'start'; content = '开始新一轮任务';}
    else if (kind === 'step/start') {type = 'action'; content = `执行步骤 ${d.step ?? ''}`;}
    else if (kind === 'assistant/attempt') {type = 'action'; content = '模型正在处理';}
    else if (kind === 'assistant/message') {type = 'action'; content = contentText(d.message?.content) || '模型返回响应';}
    else if (kind === 'tool/call' || kind === 'tool/ptc-dispatch-start') {
      type = 'tool'; toolStart = true; content = `调用工具 · ${d.name || '工具'}`;
      calls.set(d.callId || d.subCallId, {name: d.name, ts});
    } else if (kind === 'tool/result' || kind === 'tool/ptc-dispatch') {
      type = 'action'; const message = d.message || d;
      const call = calls.get(message.toolCallId || d.subCallId);
      toolError = message.isError === true;
      content = `${toolError ? '工具返回错误' : '工具完成'} · ${d.name || call?.name || '工具'}`;
      if (toolError) content += ' · ' + (contentText(message.content) || '详见原对话');
    } else if (kind === 'turn/end') {
      [status, content] = endState(d.reason); aborted = status === 'stopped';
      type = status === 'failed' || aborted ? 'error' : status === 'done' ? 'done' : 'action';
      if (status === 'failed') content += ' · ' + (short(d.reason?.message) || short(d.reason?.error?.message) || '详见原对话');
    } else if (kind === 'llm/retry') {type = 'action'; content = `模型请求重试 ${d.retry ?? ''}/${d.maxRetries ?? ''}`;}
    else if (kind === 'team/task') {type = 'action'; content = `团队任务 · ${short(d.task?.subject) || d.task?.id || ''} · ${d.task?.status || '更新'}`;}
    else continue;
    const item = {agent: id, parent, role: title, ts, seq: event.seq, type, content, status, aborted, toolStart, toolError, live: true, rawType: kind};
    result.push(item);
    if (kind !== 'team/task') lastActivity = item;
  }
  const last = result.at(-1);
  const currentTime = last?.ts ?? observedAt;
  const pending = Array.isArray(snapshot?.pendingSubmissions) && snapshot.pendingSubmissions.length > 0;
  let status, content;
  if (snapshot?.openState !== 'open') {
    status = 'unknown'; content = snapshot?.openError ? '会话连接失败' : '正在加载真实会话';
  } else if (snapshot.running) {
    status = 'running'; content = lastActivity?.content || '任务运行中，等待首条事件';
  } else if (pending) { status = 'queued'; content = '任务已提交，等待开始'; }
  else if (lastActivity?.rawType === 'turn/end') {status = lastActivity.status; content = lastActivity.content;}
  else {status = 'idle'; content = snapshot.blank ? '空闲，尚未开始任务' : '当前未运行';}
  // Status is authoritative, without inventing a completion or failure from elapsed time.
  result.push({agent: id, parent, role: title, ts: currentTime, type: 'state', status, content, live: true, stateOnly: true, activityAt: lastActivity?.ts ?? currentTime});
  return result;
}

function selectedFamily(byId, selected) {
  const ids = new Set(selected ? [String(selected)] : []);
  for (let pass = 0; pass < 64; pass++) {
    let changed = false;
    for (const row of Object.values(byId || {})) {
      if (row?.origin === 'subagent' && row.parentId && ids.has(String(row.parentId)) && !ids.has(String(row.id))) {ids.add(String(row.id)); changed = true;}
    }
    if (!changed) break;
  }
  return ids;
}

export function useLiveAgentFeed(sessionId, service) {
  const [feed, setFeed] = useState({session: null, events: [], connection: 'connecting', issue: '', loaded: 0});
  const recordsRef = useRef(new Map());
  const [, tick] = useState(0);
  useEffect(() => { const timer = setInterval(() => {if (!document.hidden) tick(n => n + 1);}, 2000); return () => clearInterval(timer); }, []);
  useEffect(() => {
    const records = new Map(); recordsRef.current = records;
    let disposed = false, scheduled = 0, reconciling = false;
    const aborter = new AbortController();
    const selected = sessionId == null ? null : String(sessionId);
    setFeed({session: selected, events: [], connection: selected ? 'connecting' : 'idle', issue: '', loaded: 0});
    if (!service || typeof service.binding !== 'function' || typeof service.retain !== 'function' || !selected) {
      if (selected) setFeed({session: selected, events: [], connection: 'idle', issue: '', loaded: 0});
      return;
    }
    const publish = () => {
      scheduled = 0;
      if (disposed) return;
      const byId = service.list.getSnapshot().byId || {};
      const events = [], errors = []; let loaded = 0, opening = 0;
      for (const [id, record] of records) {
        const binding = service.binding(id);
        if (record.error) errors.push(record.error);
        if (!binding) {opening++; continue;}
        const snapshot = binding.session.getSnapshot();
        const window = binding.eventSource.getSnapshot();
        if (snapshot.openState === 'open') loaded++; else opening++;
        const title = byId[id]?.displayTitle || (id === selected ? '主会话' : '子智能体');
        const parent = id === selected ? null : byId[id]?.parentId || record.parent || selected;
        events.push(...convertSession(id, parent, title, window.entries || [], snapshot, record.observedAt));
        if (snapshot.openError) errors.push('部分会话加载失败，详见原对话');
      }
      const issue = [...new Set(errors)].join('；');
      setFeed({session: selected, events, connection: issue ? 'error' : opening ? 'connecting' : 'live', issue, loaded});
    };
    const schedule = () => {if (!disposed && !scheduled) scheduled = setTimeout(publish, 100);};
    const attach = (id, record) => {
      if (disposed || records.get(id) !== record) return;
      const binding = service.binding(id);
      if (!binding || binding === record.binding) return;
      record.offs.forEach(off => off()); record.offs = [];
      record.binding = binding;
      record.offs.push(binding.eventSource.subscribe(schedule), binding.session.subscribe(schedule));
      schedule();
    };
    const drop = record => {record.offs.forEach(off => off()); record.reference?.release();};
    const reconcile = () => {
      if (disposed || reconciling) return;
      reconciling = true;
      try {
        const byId = service.list.getSnapshot().byId || {};
        const wanted = selectedFamily(byId, selected);
        for (const [id, record] of records) if (!wanted.has(id)) {records.delete(id); drop(record);}
        for (const id of wanted) {
          if (records.has(id)) {attach(id, records.get(id)); continue;}
          const record = {offs: [], observedAt: Date.now(), parent: byId[id]?.parentId}; records.set(id, record);
          try {
            // 只 retain 主会话。子代理会话若被 retain 会占住写锁，该会话后续 prompt 会被
            // dsh-api-session-controller 拒绝（origin=subagent 一律回 session/agent-busy）。
            if (String(id) === String(selected)) record.reference = service.retain(id, {source: 'vizor-agents', signal: aborter.signal});
            attach(id, record);
            if (record.reference) Promise.resolve(record.reference.ready).then(() => {attach(id, record); schedule();}, error => {if (!disposed) {record.error = '会话观察失败：' + short(error?.message); schedule();}});
            else attach(id, record);
          } catch (error) {record.error = '会话观察失败：' + short(error?.message);}
        }
        schedule();
      } finally {reconciling = false;}
    };
    const offList = service.list.subscribe(reconcile);
    reconcile();
    // Reattach after host reconnects; this never creates jobs or sends prompts.
    const timer = setInterval(reconcile, 3000);
    return () => {disposed = true; clearTimeout(scheduled); clearInterval(timer); offList(); aborter.abort(); for (const record of records.values()) drop(record); records.clear();};
  }, [sessionId, service]);
  const abort = useCallback(async ids => {
    const errors = [];
    for (const id of [...new Set(ids)].reverse()) {
      const record = recordsRef.current.get(String(id));
      const binding = record && service?.binding(String(id));
      if (!binding) {errors.push('会话未连接，无法中止'); continue;}
      if (!binding.session.getSnapshot().running) continue;
      try {const result = await binding.session.cancel(); if (!result.ok) throw Error(result.error?.message || '取消失败');}
      catch (error) {errors.push(short(error.message));}
    }
    if (errors.length) throw Error([...new Set(errors)].join('；'));
  }, [service]);
  const events = feed.session === (sessionId == null ? null : String(sessionId)) ? feed.events : [];
  const inflight = useMemo(() => {const states = new Map(); for (const e of events) if (e.stateOnly) states.set(e.agent, e.status); return [...states.values()].filter(s => ['running', 'waiting', 'queued'].includes(s)).length;}, [events]);
  return {...feed, events, source: 'live', abort, inflight};
}
