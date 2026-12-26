import { humanizeError, diagnostic } from './devMode';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {requestDafeiyu} from './config';

const timeOf = v => typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' ? Date.parse(v) : NaN;
const short = value => typeof value === 'string' ? value.slice(0, 400) : '';
const contentText = blocks => Array.isArray(blocks) ? blocks.filter(b => b?.type === 'text').map(b => short(b.text)).join(' ').slice(0, 400) : short(blocks);
const endState = reason => {
  const kind = typeof reason === 'string' ? reason : reason?.kind;
  if (kind === 'completed') return ['done', '本轮完成'];
  if (['aborted', 'interrupted'].includes(kind)) return ['stopped', '本轮已中止'];
  if (['error', 'max-tokens'].includes(kind)) return ['failed', kind === 'max-tokens' ? '达到输出上限' : '本轮执行失败'];
  if (kind === 'blocked') return ['waiting', '等待进一步处理'];
  return ['idle', '本轮结束'];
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
    let type, content, status, detail, toolStart = false, aborted = false, toolError = false;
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
      if (toolError) {
        const error = contentText(message.content);
        content = humanizeError(error, '工具暂时没有完成，请稍后再试。');
        detail = diagnostic(error);
      }
    } else if (kind === 'turn/end') {
      [status, content] = endState(d.reason); aborted = status === 'stopped';
      type = status === 'failed' || aborted ? 'error' : status === 'done' ? 'done' : 'action';
      if (status === 'failed') {
        const error = d.reason?.error || d.reason?.message;
        content = humanizeError(error, content);
        detail = diagnostic(error);
      }
    } else if (kind === 'llm/retry') {type = 'action'; content = `模型请求重试 ${d.retry ?? ''}/${d.maxRetries ?? ''}`;}
    else if (kind === 'team/task') {type = 'action'; content = `团队任务 · ${short(d.task?.subject) || '任务'} · ${d.task?.status || '更新'}`;}
    else continue;
    const item = {agent: id, parent, role: title, ts, seq: event.seq, type, content, detail, status, aborted, toolStart, toolError, live: true, rawType: kind};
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

// Reject internal summarizers before traversal, so their descendants are never observed either.
export function isExcludedSummarySession(row) {
  if (!row) return false;
  const excluded = /group[\s_-]*notes?|(?:^|[^a-z])coord(?:ination|inator)?(?:[^a-z]|$)|速记|精炼|群聊?总结|群聊?摘要|统筹/i;
  const values = [row.id, row.sessionId, row.session_id, row.title, row.displayTitle, row.name, row.role,
    row.slot, row.agent, row.origin, row.kind, row.type, row.presetId, row.agentPresetId, row.agentId, row.agentName,
    row.projectionValues?.agentPreset, row.preset, row.agentPreset, row.metadata?.role, row.metadata?.kind,
    row.metadata?.slot, row.metadata?.presetId, row.metadata?.agentPreset, row.tags, row.metadata?.tags, row.activity_type];
  return values.flat().some(value => [value, value?.id, value?.name, value?.role]
    .some(marker => typeof marker === 'string' && excluded.test(marker)));
}

export function phoneTasks(tasks, sessionId, now) {
  const eligible = tasks.filter(t => {
    if (t.activity_type !== 'phone') return false;
    const owner = t.soul_session_id || t.parent_session_id;
    return !owner || owner === sessionId;
  });
  const recent = eligible.filter(t => t.status !== 'running' && timeOf(t.finished_at) > now - 86400000);
  return [...eligible.filter(t => t.status === 'running'), ...recent.slice(0, 4)];
}

export function selectedFamily(byId, selected) {
  const ids = new Set(selected && !isExcludedSummarySession(byId?.[selected]) ? [String(selected)] : []);
  for (let pass = 0; pass < 64; pass++) {
    let changed = false;
    for (const [key, row] of Object.entries(byId || {})) {
      const id = String(row?.id || key);
      if (row?.origin !== 'subagent' || !row.parentId || !ids.has(String(row.parentId)) || ids.has(id)) continue;
      if (isExcludedSummarySession(row) || isExcludedSummarySession({id})) continue;
      ids.add(id);
      changed = true;
    }
    if (!changed) break;
  }
  return ids;
}

export function useLiveAgentFeed(sessionId, service) {
  const [feed, setFeed] = useState({session: null, events: [], connection: 'connecting', issue: '', loaded: 0});
  const recordsRef = useRef(new Map());
  const [phone, setPhone] = useState({ tasks: [], sessionId: null, issue: '' });
  const tasks = phone.sessionId === sessionId ? phone.tasks : [];
  const [revision, refresh] = useState(0);
  useEffect(() => {
    if (!sessionId) return;
    const aborter = new AbortController();
    let pending = false;
    const poll = async () => {
      if (pending || document.hidden) return;
      pending = true;
      try {
        const data = await requestDafeiyu('activities', undefined, AbortSignal.any([aborter.signal, AbortSignal.timeout(15000)]));
        if (aborter.signal.aborted) return;
        setPhone({ sessionId, tasks: phoneTasks(data.tasks, sessionId, Date.now()), issue: '' });
      } catch {
        if (!aborter.signal.aborted) setPhone(old => ({ sessionId, tasks: old.sessionId === sessionId ? old.tasks : [],
          issue: '手机活动状态已过期，暂时无法刷新' }));
      }
      finally { pending = false; }
    };
    void poll();
    const timer = setInterval(poll, 15000);
    document.addEventListener('visibilitychange', poll);
    return () => {
      aborter.abort();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [sessionId, revision]);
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
        const title = id === selected ? '大肥鱼 · 主助理' : byId[id]?.displayTitle || byId[id]?.title || '任务助手';
        const parent = id === selected ? null : byId[id]?.parentId || record.parent || selected;
        if (!binding) {
          opening++;
          events.push(...convertSession(id, parent, title, [], null, record.observedAt));
          continue;
        }
        const snapshot = binding.session.getSnapshot();
        const window = binding.eventSource.getSnapshot();
        if (snapshot.openState === 'open') loaded++; else opening++;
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
            if (record.reference) Promise.resolve(record.reference.ready).then(() => {attach(id, record); schedule();}, error => {if (!disposed) {record.error = humanizeError(error, '暂时无法查看会话。'); schedule();}});
            else attach(id, record);
          } catch (error) {record.error = humanizeError(error, '暂时无法查看会话。');}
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
    const receiptsById = {}, errorsById = {};
    for (const id of [...new Set(ids)].reverse()) {
      const key = String(id);
      if (key.startsWith('phone:')) {
        try {
          const task_id = key.slice(6);
          const task = await requestDafeiyu('activities/cancel', {task_id}, AbortSignal.timeout(15000));
          refresh(n => n + 1);
          if (task.task_id !== task_id) throw Error('手机任务回执与请求不一致');
          setPhone(old => ({ ...old, tasks: old.tasks.map(t => t.task_id === task_id ? { ...t, ...task } : t) }));
          if (task.status === 'cancelled') receiptsById[key] = '手机任务已取消，租约已释放，当前步骤可能正在收尾';
          else if (task.status === 'running') receiptsById[key] = '已提交停止请求，等待手机任务确认';
          else throw Error('手机任务已结束，未执行取消，请查看最新状态');
        } catch (error) { errorsById[key] = humanizeError(error, '未能取消，请核对任务状态。'); }
        continue;
      }
      const record = recordsRef.current.get(key);
      const binding = record && service?.binding(key);
      if (!binding) {errorsById[key] = '会话未连接，无法中止'; continue;}
      if (!binding.session.getSnapshot().running) { errorsById[key] = '助手当前未运行，无需中止'; continue; }
      try {const result = await binding.session.cancel(); if (!result.ok) throw Error(result.error?.message || '取消失败');}
      catch (error) {errorsById[key] = humanizeError(error, '中止失败，请在原对话重试。');}
    }
    return { receiptsById, errorsById };
  }, [service]);
  const events = useMemo(() => {
    if (!sessionId || feed.session !== String(sessionId)) return [];
    const result = [...feed.events];
    if (!result.some(e => e.agent === sessionId)) {
      result.push(...convertSession(sessionId, null, '大肥鱼 · 主助理', [], null, Date.now()));
    }
    for (const task of tasks) {
      const status = {completed: 'done', failed: 'failed', cancelled: 'stopped', running: 'running'}[task.status];
      if (!status) continue;
      const owner = task.soul_session_id || task.parent_session_id;
      const base = {agent: 'phone:' + task.task_id, parent: owner || null,
        role: (owner ? '手机助手 · ' : '独立手机任务 · ') + task.goal, live: true};
      result.push({...base, ts: timeOf(task.started_at || task.created_at), type: 'start', content: task.goal});
      result.push({...base, ts: timeOf(task.finished_at || task.started_at || task.created_at), type: 'state', status,
        stateOnly: true, content: status === 'stopped' ? '已取消，租约已释放，当前步骤可能正在收尾' : status === 'failed' ? humanizeError(task.error_message, '手机任务未能完成。') : task.result_summary || '已执行 ' + task.steps_used + ' 步'});
    }
    return result;
  }, [sessionId, feed.session, feed.events, tasks]);
  const running = events.filter(e => e.stateOnly && e.status === 'running');
  const inflight = running.filter(e => e.agent !== sessionId).length;
  const mainRunning = running.some(e => e.agent === sessionId);
  return {...feed, events, source: 'live', abort, inflight, mainRunning, phoneIssue: phone.sessionId === sessionId ? phone.issue : ''};
}
