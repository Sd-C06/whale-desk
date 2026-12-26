import { humanizeError } from './devMode';
// 多智能体协作视图：切进来就能读出「几个在跑 / 哪个最慢 / 有没有出问题 / 谁在等谁」。
// 团队拓扑直接复用 NetworkCanvas（连线、往返脉冲、从核心弹出的出场），名字与状态用 DOM 徽章叠在节点上；
// 下方是按智能体分轨的时间线，右侧是成员列表 / 单个智能体详情与中止。
import React, {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {NetworkCanvas} from './NetworkCanvas';
import {MODULES} from './graph';
import {Icon} from './icons';
import {T} from './theme';

// 超过这么久没有任何新事件（且不是在等别人）就判为「卡住」。长时间的工具调用低于这个阈值只算「慢」。
const STALL_MS = 90000;
// 颜色全部取自 T：冰蓝 = 运行，香槟金 = 等待，珊瑚 = 异常，灰 = 排队，鼠尾草绿 = 完成。
const STATUS = {
  idle: {zh: '空闲', en: 'Idle', color: T.kinds.ghost},
  unknown: {zh: '未连接', en: 'Unknown', color: T.kinds.ghost},
  running: {zh: '运行', en: 'Running', color: T.pulse.out[1]},
  waiting: {zh: '等待', en: 'Waiting', color: T.kinds.core},
  stalled: {zh: '卡住', en: 'Stalled', color: T.ring[0]},
  failed: {zh: '失败', en: 'Failed', color: T.mini.core},
  queued: {zh: '排队', en: 'Queued', color: T.kinds.ghost},
  done: {zh: '完成', en: 'Done', color: T.kinds.note},
  stopped: {zh: '中止', en: 'Stopped', color: T.kinds.tag}
};
const STRIP = ['running', 'waiting', 'stalled', 'failed', 'queued', 'done', 'idle', 'unknown'];
const LIVE = new Set(['running', 'waiting', 'stalled', 'queued']);
const ALARM = new Set(['failed', 'stalled']);
const TYPE = {start: ['开始', 'play'], action: ['执行', 'pulse'], tool: ['工具', 'grid'], message: ['消息', 'send'], done: ['完成', 'check'], error: ['错误', 'close']};
// 「需要关注」排序：异常最先，其次等待、运行，已结束的沉底。
const ATTN = {unknown: 0, idle: 7, failed: 0, stalled: 1, waiting: 2, running: 3, queued: 4, stopped: 5, done: 6};

const pad = n => String(n).padStart(2, '0');
export const dur = ms => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? s + 's' : s < 3600 ? `${Math.floor(s / 60)}:${pad(s % 60)}` : `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
};
const offset = ms => { const s = Math.max(0, Math.floor(ms / 1000)); return `+${Math.floor(s / 60)}:${pad(s % 60)}`; };

// —— 模拟数据 ——
// 结构与 DSH 会话事件流一致：{ts, agent, role, type, content, parent, duration_ms?, to?}。
// to 可选：message 的对象，用来画「谁在等谁」；没有时按「等自己未结束的下属，否则等上级」推断。
const CAST = {
  lead: ['主控', null], researcher: ['研究员', 'lead'], architect: ['架构师', 'lead'], coder: ['工程师', 'architect'],
  designer: ['设计师', 'lead'], analyst: ['分析员', 'lead'], tester: ['测试员', 'lead'], reviewer: ['审阅员', 'lead']
};
const SCRIPT = [
  [0, 'lead', 'start', '接收任务：重构会话检索，补齐测试与界面'],
  [3, 'lead', 'action', '拆解为 6 个子任务，评估依赖关系'],
  [8, 'lead', 'message', '派发 研究员 / 架构师 / 设计师 / 分析员'],
  [9, 'researcher', 'start', '调研现有会话检索实现'],
  [10, 'architect', 'start', '梳理检索模块边界'],
  [10, 'designer', 'start', '整理搜索面板交互稿'],
  [11, 'analyst', 'start', '拉取近 30 天检索日志'],
  [12, 'researcher', 'tool', 'grep · src/sessions/**/*.ts'],
  [16, 'analyst', 'tool', 'query · search_logs (30d)'],
  [18, 'designer', 'tool', 'read · figma / 搜索面板 v3'],
  [21, 'researcher', 'tool', 'read · indexer.ts（412 行）'],
  [24, 'architect', 'action', '阅读存储层与全部调用方'],
  [31, 'designer', 'action', '标注 4 处交互问题'],
  [35, 'researcher', 'action', '对比 3 种检索方案'],
  [40, 'architect', 'action', '设计 SearchIndex 接口'],
  [48, 'analyst', 'action', '清洗日志，聚合高频查询'],
  [52, 'designer', 'tool', 'export · figma 切图（24 张）'],
  [55, 'architect', 'tool', 'write · docs/search-design.md'],
  [58, 'researcher', 'message', '向主控汇报：推荐倒排索引 + 前缀树', 'lead'],
  [62, 'architect', 'message', '派发 工程师 实现 SearchIndex'],
  [63, 'coder', 'start', '实现 SearchIndex'],
  [64, 'researcher', 'done', '调研完成'],
  [66, 'coder', 'tool', 'read · store.ts / types.ts'],
  [71, 'lead', 'action', '合并研究结论，更新计划'],
  [74, 'coder', 'action', '编写倒排索引构建逻辑'],
  [78, 'lead', 'message', '继续等待各子任务'],
  [86, 'designer', 'tool', 'export · figma 切图（重试）'],
  [90, 'coder', 'tool', 'write · src/search/index.ts（+286 行）'],
  [95, 'designer', 'error', 'Figma API 429：请求过于频繁，已重试 3 次'],
  [101, 'coder', 'action', '处理中文分词与增量更新'],
  [112, 'coder', 'tool', 'npm test -- search（首轮）'],
  [118, 'lead', 'message', '派发 测试员 / 审阅员'],
  [119, 'reviewer', 'message', '排队中：等待空闲执行槽位'],
  [120, 'tester', 'start', '准备检索回归用例'],
  [124, 'tester', 'tool', 'read · tests/search/*.spec.ts'],
  [131, 'tester', 'action', '编写 18 条回归用例'],
  [150, 'tester', 'message', '等待 工程师 交付 SearchIndex', 'coder'],
  [196, 'coder', 'action', '修复 2 个失败用例：增量删除'],
  [214, 'coder', 'tool', 'npm test -- search（复测）'],
  [232, 'coder', 'message', '交付架构师：SearchIndex 已完成', 'architect'],
  [234, 'coder', 'done', '实现完成 · 全部用例通过'],
  [236, 'architect', 'action', '核对实现与设计一致性'],
  [238, 'tester', 'action', '执行回归用例 18/18'],
  [244, 'reviewer', 'start', '代码审阅：src/search'],
  [250, 'tester', 'tool', 'npm test -- e2e/search'],
  [252, 'analyst', 'error', '日志查询超时：连接 120s 无响应'],
  [258, 'architect', 'done', '架构确认'],
  [266, 'reviewer', 'tool', 'read · diff（+412 −96）'],
  [278, 'tester', 'done', '回归通过 18/18 · e2e 通过'],
  [284, 'reviewer', 'action', '提出 2 条非阻塞建议'],
  [296, 'reviewer', 'message', '审阅通过，汇报主控', 'lead'],
  [298, 'reviewer', 'done', '审阅完成'],
  [302, 'lead', 'action', '汇总交付说明'],
  [312, 'lead', 'done', '任务完成（设计稿导出失败 1 项待人工处理）']
];
const mockEvents = t0 => SCRIPT.map(([s, agent, type, content, to]) => ({ts: t0 + s * 1000, agent, role: CAST[agent][0], parent: CAST[agent][1] || undefined, type, content, ...(to ? {to} : {})})).sort((a, b) => a.ts - b.ts);

// —— 数据源 ——
// 默认播放模拟数据（从任务进行到一半开始）。真实数据接入：
//   window.dispatchEvent(new CustomEvent('vizor:agent-event', {detail: 事件或事件数组}))，detail.reset 为 true 时清空；
//   中止按钮会发出 'vizor:agent-abort'，detail = {agents: [...], session}，由会话侧执行后回送 type:'error', aborted:true 的事件。
// 只在事件到达时更新，不按时钟刷新，避免带动 Shell 频繁重渲染。
export function useAgentFeed(sessionId) {
  const [feed, setFeed] = useState(() => ({source: 'mock', t0: Date.now() - 135000, extra: [], live: []}));
  const [, wake] = useState(0);
  const script = useMemo(() => feed.source === 'mock' ? mockEvents(feed.t0) : [], [feed.source, feed.t0]);
  const clock = Date.now();
  const due = script.filter(e => e.ts <= clock).length;
  const nextTs = script[due]?.ts;
  useEffect(() => {
    if (nextTs == null) return;
    const id = setTimeout(() => wake(x => x + 1), Math.max(0, nextTs - Date.now()) + 30);
    return () => clearTimeout(id);
  }, [nextTs]);
  useEffect(() => {
    const take = e => {
      const d = e.detail;
      if (d && d.reset) { setFeed(f => ({...f, source: 'live', live: []})); return; }
      const list = (Array.isArray(d) ? d : [d]).filter(x => x && x.agent != null && Number.isFinite(+x.ts)).map(x => ({...x, ts: +x.ts}));
      if (list.length) setFeed(f => ({...f, source: 'live', live: (f.source === 'live' ? f.live : []).concat(list)}));
    };
    window.addEventListener('vizor:agent-event', take);
    return () => window.removeEventListener('vizor:agent-event', take);
  }, []);
  useEffect(() => { setFeed(f => f.source === 'live' && f.live.length ? {...f, live: []} : f); }, [sessionId]);
  const events = useMemo(() => {
    if (feed.source === 'live') return feed.live.filter(e => e.session == null || String(e.session) === String(sessionId));
    const cut = new Map(feed.extra.map(e => [e.agent, e.ts]));
    return script.slice(0, due).filter(e => !(cut.has(e.agent) && e.ts >= cut.get(e.agent))).concat(feed.extra).sort((a, b) => a.ts - b.ts);
  }, [feed, script, due, sessionId]);
  const abort = useCallback(ids => {
    if (feed.source === 'live') { window.dispatchEvent(new CustomEvent('vizor:agent-abort', {detail: {agents: ids, session: sessionId}})); return 'sent'; }
    const ts = Date.now();
    setFeed(f => ({...f, extra: f.extra.concat(ids.map(id => ({ts, agent: id, role: CAST[id]?.[0], type: 'error', aborted: true, content: '已由用户中止'})))}));
    return 'done';
  }, [feed.source, sessionId]);
  const replay = useCallback(() => setFeed(f => ({...f, source: 'mock', t0: Date.now(), extra: []})), []);
  const inflight = useMemo(() => { const c = deriveTeam(events, Date.now()).counts; return c.running + c.waiting + c.stalled; }, [events]);
  return {events, source: feed.source, abort, replay, inflight};
}

// —— 从事件流推导团队状态 ——
// 每条事件标记一个步骤的开始；步骤持续到同一智能体的下一条事件（或现在）。duration_ms 若提供则优先用于显示。
export function deriveTeam(events, now) {
  const byId = new Map();
  for (const e of [...events].sort((a, b) => a.ts - b.ts)) {
    if (!e || e.agent == null) continue;
    const id = String(e.agent);
    let a = byId.get(id);
    if (!a) byId.set(id, a = {id, role: id, parent: null, events: [], children: [], waitsOn: [], waitedBy: []});
    if (e.role) a.role = String(e.role);
    if (e.parent != null && String(e.parent) !== id && !a.parent) a.parent = String(e.parent);
    a.events.push(e);
  }
  const all = [...byId.values()];
  for (const a of all) if (a.parent && !byId.has(a.parent)) a.parent = null;
  // 防环：父链绕回自己就断开
  for (const a of all) { let p = a.parent, n = 0; while (p && n++ < 64) { if (p === a.id) { a.parent = null; break; } p = byId.get(p)?.parent; } }
  for (const a of all) {
    const ev = a.events, last = ev[ev.length - 1];
    a.first = ev[0].ts;
    // 只发过消息、还没有任何动作的，视为排队
    a.start = ev.find(e => e.type !== 'message')?.ts ?? null;
    a.last = last;
    if (last.live && last.status && STATUS[last.status]) a.status = last.status;
    else if (last.type === 'error') a.status = last.aborted ? 'stopped' : 'failed';
    else if (last.type === 'done') a.status = 'done';
    else if (a.start == null) a.status = 'queued';
    else if (last.type === 'message') a.status = 'waiting';
    else a.status = now - last.ts > STALL_MS ? 'stalled' : 'running';
    a.end = LIVE.has(a.status) ? null : last.ts;
    a.step = a.end == null ? Math.max(0, now - (last.activityAt ?? last.ts)) : 0;
    a.total = (a.end ?? now) - (a.start ?? a.first);
    a.tools = ev.filter(e => e.toolStart || (!e.live && e.type === 'tool')).length;
  }
  for (const a of all) if (a.parent) byId.get(a.parent).children.push(a);
  for (const a of all) a.children.sort((x, y) => x.first - y.first);
  // 点名等待的对象已经失败或被中止：永远等不到，按「卡住」处理，进入异常
  for (const a of all) if (a.status === 'waiting' && a.last.to != null) {
    const to = byId.get(String(a.last.to));
    if (to && (to.status === 'failed' || to.status === 'stopped')) { a.status = 'stalled'; a.deadWait = to.id; }
  }
  for (const a of all) if (a.status === 'stalled') a.stallAt = a.deadWait ? Math.max(a.last.ts, byId.get(a.deadWait).end) : a.last.ts + STALL_MS;
  for (const a of all) if (a.status === 'waiting' && (!a.last.live || a.last.to != null)) {
    const to = a.last.to != null ? byId.get(String(a.last.to)) : null;
    if (to) a.waitsOn = LIVE.has(to.status) && to.id !== a.id ? [to.id] : [];
    else {
      a.waitsOn = a.children.filter(c => LIVE.has(c.status)).map(c => c.id);
      if (!a.waitsOn.length && a.parent && LIVE.has(byId.get(a.parent).status)) a.waitsOn = [a.parent];
    }
    for (const id of a.waitsOn) byId.get(id).waitedBy.push(a.id);
  }
  const order = [];
  const visit = (a, d) => { a.depth = d; order.push(a); a.children.forEach(c => visit(c, d + 1)); };
  all.filter(a => !a.parent).sort((x, y) => x.first - y.first).forEach(a => visit(a, 0));
  const counts = Object.fromEntries(Object.keys(STATUS).map(k => [k, 0]));
  for (const a of all) counts[a.status]++;
  const running = all.filter(a => a.status === 'running');
  const slowest = running.length ? running.reduce((m, a) => a.step > m.step ? a : m) : null;
  const alerts = all.filter(a => ALARM.has(a.status)).sort((x, y) => (x.status === 'failed' ? 0 : 1) - (y.status === 'failed' ? 0 : 1) || y.last.ts - x.last.ts);
  const bottleneck = all.filter(a => a.waitedBy.length).sort((x, y) => y.waitedBy.length - x.waitedBy.length)[0] || null;
  const start = all.length ? Math.min(...all.map(a => a.first)) : now;
  const end = all.length && all.every(a => a.end != null) ? Math.max(...all.map(a => a.end)) : null;
  return {byId, order, counts, slowest, alerts, bottleneck, start, end};
}

const descendants = a => a.children.flatMap(c => [c, ...descendants(c)]);
const nameList = (team, ids) => ids.map(id => team.byId.get(id)?.role).filter(Boolean).join('、');
// 卡住的原因：等待的对象已失败/中止，或长时间没有新事件
const stallWhy = (a, team) => a.deadWait ? `等待的 ${team.byId.get(a.deadWait)?.role} 已${STATUS[team.byId.get(a.deadWait)?.status]?.zh || '结束'}` : `${dur(a.step)} 无新事件`;
// 徽章与列表里的一句话状态
function lineOf(a, team) {
  if (a.status === 'waiting') return a.waitsOn.length ? `等待 ${nameList(team, a.waitsOn)}` : a.last.content;
  if (a.status === 'queued') return '排队，尚未开始执行';
  if (a.status === 'stalled') return `${stallWhy(a, team)} · ${a.last.content}`;
  return a.last.content;
}

function useNow(ms) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const id = setInterval(() => { if (!document.hidden) setNow(Date.now()); }, ms); return () => clearInterval(id); }, [ms]);
  return now;
}
function useSize(ref) {
  const [size, setSize] = useState({w: 0, h: 0});
  useLayoutEffect(() => {
    const el = ref.current; if (!el) return;
    const measure = () => setSize(s => s.w === el.clientWidth && s.h === el.clientHeight ? s : {w: el.clientWidth, h: el.clientHeight});
    measure();
    const ro = new ResizeObserver(measure); ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

// —— 团队拓扑布局 ——
// 主控在左侧（对应光球），下属按层级向右展开；叶子等距排行，越靠上下越向回弯，形成星轨般的弧。坐标相对主控。
function teamLayout(order, w, h) {
  const roots = order.filter(a => a.depth === 0);
  const D = Math.max(1, ...order.map(a => a.depth));
  const leaves = a => a.children.length ? a.children.reduce((s, c) => s + leaves(c), 0) : 1;
  const ox = Math.max(110, Math.min(150, w * .13)), oy = h / 2 + 6;
  const colGap = Math.max(150, (w - ox - 240) / D);
  const rows = Math.max(1, roots.reduce((s, r) => s + leaves(r), 0));
  const rowGap = Math.max(46, Math.min(88, (h - 70) / rows));
  const hh = Math.max(60, h / 2 - 30);
  const bend = colGap * .3;
  const pos = new Map();
  let row = 0;
  const place = a => {
    let y;
    if (!a.children.length) y = (row++ - (rows - 1) / 2) * rowGap;
    else { const ys = a.children.map(place); y = (ys[0] + ys[ys.length - 1]) / 2; }
    pos.set(a.id, [a.depth * colGap - (a.depth ? bend * Math.min(1, (y / hh) ** 2) : 0), y]);
    return y;
  };
  roots.forEach(place);
  if (roots.length === 1) { const ry = pos.get(roots[0].id)[1]; for (const [id, p] of pos) pos.set(id, [p[0], p[1] - ry]); }
  return {pos, ox, oy, colGap, rowGap, D, hh, bend};
}
// NetworkCanvas 的连线语义：运行中 = 主→从的脉冲；向上级汇报/提问 = 从→主的脉冲；其余静止。
function flowOf(a) {
  if (a.status === 'running') return ['wiki', false];
  if (a.status === 'waiting' && a.waitsOn.includes(a.parent)) return ['source', true];
  if (a.status === 'queued') return ['tag', false];
  return ['contain', false];
}

function Glyph({a, size = 28}) {
  const r = size / 2 - 2;
  const mark = a.status === 'failed' ? '✕' : a.status === 'done' ? '✓' : [...a.role][0];
  return <span className={`ag-glyph st-${a.status}`} style={{'--st': STATUS[a.status].color, width: size, height: size}} aria-hidden="true">
    <svg viewBox={`0 0 ${size} ${size}`}><circle className="ag-g-track" cx={size / 2} cy={size / 2} r={r}/><circle className="ag-g-arc" cx={size / 2} cy={size / 2} r={r} pathLength="100"/></svg>
    <b style={{fontSize: size > 30 ? 15 : 11.5}}>{mark}</b>
  </span>;
}

function TeamGraph({team, lit, sel, slowId, onSelect, onHover, reduced}) {
  const box = useRef(null);
  const size = useSize(box);
  const shape = team.order.map(a => a.id + '<' + (a.parent || '')).join('|');
  const geo = useMemo(() => size.w && team.order.length ? teamLayout(team.order, size.w, size.h) : null, [shape, size.w, size.h]);
  // NetworkCanvas 读取的实时状态：光球中心 = 主控位置；s 取值使画布缩放恰好为 1，布局坐标即像素。
  const live = useRef(null);
  if (!live.current) live.current = {t0: performance.now() - (reduced ? 6000 : 1650), stage: 'hub', hover: null, highlight: null, paused: false, orb: {x: 0, y: 0, s: 440}};
  // s 每帧按容器的实时尺寸计算（与画布读取自身尺寸同步），避免 React 尺寸状态滞后一帧时画布缩放被带偏。
  if (geo) live.current.orb = {x: geo.ox, y: geo.oy, get s() { const el = box.current; return el && el.clientWidth && el.clientHeight ? 440 / Math.min(el.clientWidth * .37 / 380, el.clientHeight * .36 / 300) : 440; }};
  live.current.highlight = lit;
  const netKey = team.order.map(a => [a.id, a.parent, a.status, flowOf(a)[0], flowOf(a)[1]].join(',')).join('|');
  const net = useMemo(() => ({
    nodes: team.order.map(a => ({id: a.id, kind: a.status === 'queued' ? 'ghost' : 'agent', title: a.role, short: a.role, color: STATUS[a.status].color, deg: a.depth ? 6 : 14})),
    links: team.order.filter(a => a.parent).map(a => { const [kind, up] = flowOf(a); return {a: a.parent, b: a.id, kind, both: false, w: 1, s: up ? a.id : a.parent, t: up ? a.parent : a.id}; })
  }), [netKey]);
  const layout = useMemo(() => geo ? Object.fromEntries(geo.pos) : {}, [geo]);
  // 徽章与画布节点同一节奏出场：复刻 NetworkCanvas 的弹出时刻（同一 seed 与水母线时序）。
  const delays = useRef(new Map());
  const modIdx = Math.max(0, MODULES.findIndex(m => m.id === 'agents'));
  const delayOf = (id, i) => {
    if (!delays.current.has(id)) {
      const seed = (i * 9301 + 49297) % 233280 / 233280, t = performance.now();
      const at = Math.max(t + seed * 220, live.current.t0 + (1 + modIdx * .17) * 1000 + 120 + seed * 260);
      delays.current.set(id, reduced ? 0 : Math.round(at - t));
    }
    return delays.current.get(id);
  };
  const at = id => { const p = geo.pos.get(id); return [geo.ox + p[0], geo.oy + p[1]]; };
  const on = id => !lit || lit.includes(id);
  const cross = geo ? team.order.flatMap(a => a.waitsOn.filter(t => !a.children.some(c => c.id === t)).map(t => [a, t])) : [];
  const root = size.h >= 248 && team.order.filter(a => !a.depth).length === 1 ? team.order[0] : null;
  return <div className="ag-graph" ref={box} onClick={e => { if (e.target === e.currentTarget) onSelect(null); }}>
    <header className="ag-eyebrow"><i/>团队拓扑</header>
    {!team.order.length && <div className="ag-empty"><strong>暂无助手任务</strong><span>你交代任务后，大肥鱼会在这里显示派出的助手。</span></div>}
    {geo && <NetworkCanvas graph={net} layout={layout} live={live} reduced={reduced}/>}
    {geo && <svg className="ag-links" width={size.w} height={size.h} aria-hidden="true">
      <defs>
        <radialGradient id="ag-core-glow"><stop offset="0" stopColor={STATUS[root?.status || 'running'].color} stopOpacity=".35"/><stop offset="1" stopColor={STATUS[root?.status || 'running'].color} stopOpacity="0"/></radialGradient>
        <marker id="ag-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0.5 L7.5,4 L0,7.5 Z" fill={STATUS.waiting.color}/></marker>
      </defs>
      {/* 每一层下属所在的星轨：细线 + 刻度 */}
      {Array.from({length: geo.D}, (_, k) => {
        const d = k + 1, pts = [];
        for (let y = -geo.hh; y <= geo.hh; y += 10) pts.push(`${geo.ox + d * geo.colGap - geo.bend * Math.min(1, (y / geo.hh) ** 2)},${geo.oy + y}`);
        const path = 'M' + pts.join(' L');
        return <g key={d}><path className="ag-guide" d={path}/><path className="ag-guide tk" d={path}/><text className="ag-guide-label" x={geo.ox + d * geo.colGap - geo.bend + 4} y={geo.oy - geo.hh - 2}>L{d}</text></g>;
      })}
      {/* 主控核心：两道轨道与彗星，与首页星轨一致 */}
      {root && <g className={`ag-core st-${root.status}`} transform={`translate(${geo.ox},${geo.oy})`}>
        <circle r="44" fill="url(#ag-core-glow)"/>
        <ellipse className="o" rx="46" ry="16" transform="rotate(-16)"/><ellipse className="c" rx="46" ry="16" transform="rotate(-16)" pathLength="1000"/>
        <ellipse className="o gold" rx="34" ry="27" transform="rotate(28)"/><ellipse className="c gold" rx="34" ry="27" transform="rotate(28)" pathLength="1000"/>
      </g>}
      {/* 异常连线：失败为实线，卡住为虚线 */}
      {team.order.filter(a => a.parent && ALARM.has(a.status)).map(a => { const [x1, y1] = at(a.parent), [x2, y2] = at(a.id); return <line key={'f' + a.id} className={`ag-fail-edge st-${a.status}${on(a.id) ? '' : ' dim'}`} x1={x1} y1={y1} x2={x2} y2={y2}/>; })}
      {/* 等待关系（非直属下属）：金色流动虚线，箭头指向被等待的一方 */}
      {cross.map(([a, t]) => {
        const [x1, y1] = at(a.id), [x2, y2] = at(t);
        const mx = (x1 + x2) / 2, my = (y1 + y2) / 2, dx = x2 - x1, dy = y2 - y1, d = Math.hypot(dx, dy) || 1;
        const k = Math.min(70, d * .28), cx = mx - dy / d * k, cy = my + dx / d * k;
        // 标签放在靠近被等待者的一段（u = .72），避开等待方自己的徽章
        const u = .72, lx = (1 - u) ** 2 * x1 + 2 * (1 - u) * u * cx + u * u * x2, ly = (1 - u) ** 2 * y1 + 2 * (1 - u) * u * cy + u * u * y2;
        return <g key={'w' + a.id + t} className={on(a.id) || on(t) ? '' : 'dim'}>
          <path className="ag-wait" d={`M${x1},${y1} Q${cx},${cy} ${x2},${y2}`} markerEnd="url(#ag-arrow)"/>
          <text className="ag-wait-label" x={lx} y={ly - 4} textAnchor="middle">{a.role} 等待中</text>
        </g>;
      })}
    </svg>}
    {geo && team.order.map((a, i) => {
      const [x, y] = at(a.id), p = geo.pos.get(a.id), isRoot = root?.id === a.id;
      return <AgentBadge key={a.id} a={a} team={team} x={x} y={y} root={isRoot} compact={geo.rowGap < 58 && !isRoot} slowest={slowId === a.id}
        dim={!on(a.id)} active={sel === a.id} delay={delayOf(a.id, i)} from={[-p[0], -p[1]]} onSelect={onSelect} onHover={onHover}/>;
    })}
    {geo && <footer className="ag-legend" aria-label="图例"><span><i className="flow"/>脉冲 = 正在派活 / 汇报</span><span><i className="wait"/>等待关系</span><span><i className="fail"/>异常</span></footer>}
  </div>;
}

function AgentBadge({a, team, x, y, root, compact, slowest, dim, active, delay, from, onSelect, onHover}) {
  const st = STATUS[a.status];
  const line = lineOf(a, team);
  const time = a.end != null ? dur(a.total) : dur(a.step);
  return <button type="button" className={`ag-badge st-${a.status}${root ? ' root' : ''}${compact ? ' compact' : ''}${dim ? ' dim' : ''}${active ? ' active' : ''}`}
    style={{'--st': st.color, '--fx': from[0] + 'px', '--fy': from[1] + 'px', animationDelay: delay + 'ms', transform: `translate3d(${root ? x - 106 : x + 13}px,${root ? y + 50 : y - (compact ? 17 : 23)}px,0)`}}
    onClick={() => onSelect(a.id)} onPointerEnter={() => onHover(a.id)} onPointerLeave={() => onHover(null)} onFocus={() => onHover(a.id)} onBlur={() => onHover(null)}
    aria-pressed={active} aria-label={`${a.role}${team.devMode ? '（' + a.id + '）' : ''}，${st.zh}，${line}，${time}`} title={line}>
    <Glyph a={a}/>
    <span className="ag-b-name">{a.role}{team.devMode && <em>{a.id}</em>}</span>
    <span className="ag-b-time">{time}</span>
    {!compact && <span className="ag-b-line">{line}</span>}
    {slowest && <i className="ag-flag">最慢</i>}
  </button>;
}

function Overview({team, now, filter, setFilter, onSelect}) {
  const c = team.counts, s = team.slowest, b = team.bottleneck;
  const trouble = [c.failed && `${c.failed} 个失败`, c.stalled && `${c.stalled} 个卡住`].filter(Boolean).join('、');
  const parts = !team.order.length ? [<span key="e">等你交代任务</span>]
    : team.end != null ? [<span key="d">全部结束 · 用时 <b className="n">{dur(team.end - team.start)}</b></span>, trouble ? <span key="t" className="bad">{trouble}</span> : <span key="t" className="ok">无异常</span>]
    : [
      <span key="r"><b className="n">{c.running}</b>个在跑{c.queued ? `，${c.queued} 个排队` : ''}</span>,
      s && <span key="s">最慢 <b>{s.role}</b> <b className="n sm">{dur(s.step)}</b></span>,
      trouble ? <span key="t" className="bad">{trouble}</span> : <span key="t" className="ok">无异常</span>,
      b && <span key="b"><b className="n sm">{b.waitedBy.length}</b>个在等 <b>{b.role}</b></span>
    ].filter(Boolean);
  return <section className="ag-overview" aria-label="全局态势">
    <p className="ag-headline" aria-live="polite">{parts}</p>
    <div className="ag-kpis" role="group" aria-label="按状态筛选">
      {STRIP.map(k => {
        const n = k === 'done' ? c.done + c.stopped : c[k];
        return <button key={k} type="button" className={`ag-kpi k-${k}${n ? '' : ' zero'}${filter === k ? ' on' : ''}${ALARM.has(k) && n ? ' alarm' : ''}`} style={{'--st': STATUS[k].color}}
          aria-pressed={filter === k} disabled={!n && filter !== k} onClick={() => setFilter(filter === k ? null : k)} title={n ? `只看「${STATUS[k].zh}」` : ''}>
          <strong>{n}</strong><span>{STATUS[k].zh}{k === 'done' && c.stopped ? <small>含 {c.stopped} 中止</small> : null}</span>
        </button>;
      })}
      <div className="ag-kpi-gap"/>
      <div className="ag-kpi-meta"><span>最慢</span>{s ? <button type="button" onClick={() => onSelect(s.id)}><b>{dur(s.step)}</b> {s.role}</button> : <b>—</b>}</div>
      <div className="ag-kpi-meta"><span>谁在等谁</span>{b ? <button type="button" onClick={() => onSelect(b.id)}><b>{b.role}</b> ← {nameList(team, b.waitedBy)}</button> : <b>—</b>}</div>
    </div>
    <div className="ag-alerts" role="list" aria-label="异常">
      {team.alerts.length ? team.alerts.map(a => <button key={a.id} role="listitem" type="button" className={`ag-alert st-${a.status}`} style={{'--st': STATUS[a.status].color}} onClick={() => onSelect(a.id)}>
        <i aria-hidden="true">{a.status === 'failed' ? '✕' : '◌'}</i><b>{a.role}</b>{STATUS[a.status].zh}
        <span>{a.status === 'failed' ? a.last.content : `${stallWhy(a, team)} · 最后：${a.last.content}`}</span>
        <time>{a.status === 'failed' ? dur(now - a.last.ts) + ' 前' : '定位 ↗'}</time>
      </button>) : <span className="ag-clear"><i/>全部正常</span>}
    </div>
  </section>;
}

function Timeline({team, now, lit, sel, slowId, onSelect, onHover}) {
  const box = useRef(null);
  const {w} = useSize(box);
  const [mode, setMode] = useState('all');
  const [tip, setTip] = useState(null);
  const LW = 196, RH = 26, TOP = 22, R = Math.max(LW + 120, w - 14);
  const start = team.start, tail = team.end ?? now;
  const [w0, w1] = mode === 'follow' ? [tail - 120000, tail + 5000] : [start, start + Math.max(30000, tail - start) * 1.035];
  const X = ts => LW + (ts - w0) / (w1 - w0) * (R - LW);
  const step = [5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600].find(s => s * 1000 / (w1 - w0) * (R - LW) >= 72) || 3600;
  const ticks = [];
  for (let k = Math.max(0, Math.ceil((w0 - start) / (step * 1000))); start + k * step * 1000 <= w1; k++) ticks.push(start + k * step * 1000);
  const H = TOP + team.order.length * RH + 6;
  const laneY = new Map(team.order.map((a, i) => [a.id, TOP + i * RH + RH / 2]));
  const on = id => !lit || lit.includes(id);
  const segs = a => {
    const out = [], ev = a.events;
    for (let i = 0; i < ev.length; i++) {
      const e = ev[i], n = ev[i + 1];
      if (e.type === 'done' || e.type === 'error') continue;
      const end = n ? n.ts : a.end ?? now;
      const kind = e.type === 'message' ? (a.start == null || e.ts < a.start ? 'queue' : 'wait') : e.type === 'tool' ? 'tool' : 'run';
      if (!n && a.status === 'stalled') { out.push({kind, s: e.ts, end: a.stallAt, e}); out.push({kind: 'stall', s: a.stallAt, end, e}); }
      else out.push({kind, s: e.ts, end, e, d: e.duration_ms});
    }
    return out;
  };
  const showTip = (ev, a, sg) => { const r = box.current.getBoundingClientRect(); setTip({x: ev.clientX - r.left + box.current.scrollLeft, y: ev.clientY - r.top + box.current.scrollTop, a, sg}); };
  return <section className="ag-timeline" aria-label="时间线">
    <header className="ag-tl-head">
      <span className="ag-eyebrow"><i/>时间线</span>
      <span className="ag-tl-key"><i className="run"/>执行<i className="tool"/>工具<i className="wait"/>等待<i className="stall"/>卡住<i className="queue"/>排队</span>
      <div className="ag-seg-toggle" role="group" aria-label="时间范围">
        <button type="button" className={mode === 'all' ? 'on' : ''} aria-pressed={mode === 'all'} onClick={() => setMode('all')}>全程</button>
        <button type="button" className={mode === 'follow' ? 'on' : ''} aria-pressed={mode === 'follow'} onClick={() => setMode('follow')}>近 2 分钟</button>
      </div>
    </header>
    <div className="ag-tl-body" ref={box} onPointerLeave={() => setTip(null)}>
      {w > 0 && <svg className="ag-tl-svg" width={w} height={H} aria-hidden="true">
        <defs>
          <pattern id="ag-hatch-wait" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="5" height="5" fill={STATUS.waiting.color} fillOpacity=".12"/><rect width="1.6" height="5" fill={STATUS.waiting.color} fillOpacity=".7"/></pattern>
          <pattern id="ag-hatch-stall" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)"><rect width="5" height="5" fill={STATUS.stalled.color} fillOpacity=".14"/><rect width="1.6" height="5" fill={STATUS.stalled.color} fillOpacity=".8"/></pattern>
          <clipPath id="ag-plot"><rect x={LW} y="0" width={Math.max(0, R - LW)} height={H}/></clipPath>
        </defs>
        {team.order.map((a, i) => <rect key={a.id} className={`ag-lane-bg${sel === a.id ? ' sel' : ''}${i % 2 ? ' odd' : ''}`} x="0" y={TOP + i * RH} width={w} height={RH}/>)}
        {ticks.map(t => <g key={t} className="ag-tick"><line x1={X(t)} x2={X(t)} y1={TOP - 4} y2={H}/>{(team.end != null || X(now) - X(t) > 64) && <text x={X(t) + 3} y="11">{offset(t - start)}</text>}</g>)}
        <g clipPath="url(#ag-plot)">
          {/* 派遣：子轨道开始时从上级轨道垂下一根细线 */}
          {team.order.filter(a => a.parent).map(a => <g key={'d' + a.id} className={`ag-dispatch${on(a.id) ? '' : ' dim'}`}><line x1={X(a.first)} x2={X(a.first)} y1={laneY.get(a.parent)} y2={laneY.get(a.id)}/><circle cx={X(a.first)} cy={laneY.get(a.id)} r="2.2"/></g>)}
          {team.order.map(a => {
            const y = laneY.get(a.id);
            return <g key={a.id} className={on(a.id) ? '' : 'dim'}>
              {segs(a).map((sg, k) => {
                const x1 = X(sg.s), x2 = X(sg.end), wd = Math.max(1.5, x2 - x1);
                const enter = ev => showTip(ev, a, sg);
                if (sg.kind === 'queue') return <line key={k} className="ag-seg queue" x1={x1} x2={x1 + wd} y1={y} y2={y} onPointerEnter={enter} onPointerMove={enter} onClick={() => onSelect(a.id)}/>;
                const waitFor = sg.kind === 'wait' && sg.e.to ? team.byId.get(String(sg.e.to))?.role : null;
                return <g key={k}>
                  <rect className={`ag-seg ${sg.kind}`} x={x1} y={y - 5} width={wd} height="10" rx="2" onPointerEnter={enter} onPointerMove={enter} onClick={() => onSelect(a.id)}/>
                  {waitFor && wd > 64 && <text className="ag-seg-label" x={x1 + 6} y={y + 3.5}>等 {waitFor}</text>}
                </g>;
              })}
              {a.status === 'done' && <g className="ag-mark done" transform={`translate(${X(a.end)},${y})`}><circle r="5"/><path d="M-2.4,0 L-.6,1.9 L2.6,-1.8"/></g>}
              {a.status === 'failed' && <g className="ag-mark failed" transform={`translate(${X(a.end)},${y})`}><line y1="-11" y2="11"/><path d="M-3.5,-3.5 L3.5,3.5 M3.5,-3.5 L-3.5,3.5"/></g>}
              {a.status === 'stopped' && <rect className="ag-mark stopped" x={X(a.end) - 3.5} y={y - 3.5} width="7" height="7"/>}
              {LIVE.has(a.status) && <circle className={`ag-head st-${a.status}`} cx={X(now)} cy={y} r="3.4" style={{'--st': STATUS[a.status].color}}/>}
            </g>;
          })}
          {team.end == null && <g className="ag-now"><line x1={X(now)} x2={X(now)} y1={TOP - 6} y2={H}/></g>}
        </g>
        {team.end == null && <text className="ag-now-label" x={Math.min(X(now), R) - 3} y="11" textAnchor="end">现在</text>}
      </svg>}
      <div className="ag-lanes" style={{top: TOP}}>
        {team.order.map(a => <button key={a.id} type="button" className={`ag-lane st-${a.status}${on(a.id) ? '' : ' dim'}${sel === a.id ? ' sel' : ''}${slowId === a.id ? ' slow' : ''}`} style={{'--st': STATUS[a.status].color, height: RH, paddingLeft: 6 + a.depth * 14}}
          onClick={() => onSelect(a.id)} onPointerEnter={() => onHover(a.id)} onPointerLeave={() => onHover(null)} aria-label={`${a.role}，${STATUS[a.status].zh}`}>
          {a.depth > 0 && <span className="ag-tree" aria-hidden="true">└</span>}<i aria-hidden="true"/><span className="ag-lane-name">{a.role}{team.devMode && <em>{a.id}</em>}</span>
          {slowId === a.id && <span className="ag-lane-flag">最慢</span>}
          <time>{a.end != null ? dur(a.total) : dur(a.step)}</time>
        </button>)}
      </div>
      {tip && <div className="ag-tip" style={{left: Math.min(tip.x + 14, w - 280), top: tip.y + 14, '--st': STATUS[tip.a.status].color}}>
        <header><b>{tip.a.role}</b> · {tip.sg.kind === 'stall' ? '无新事件' : tip.sg.kind === 'queue' ? '排队' : TYPE[tip.sg.e.type]?.[0] || tip.sg.e.type}</header>
        <p>{tip.sg.e.content}</p>
        <small>{offset(tip.sg.s - start)} 起 · 持续 {dur(tip.sg.d ?? tip.sg.end - tip.sg.s)}{tip.sg.end >= now && LIVE.has(tip.a.status) ? '（进行中）' : ''}</small>
      </div>}
    </div>
  </section>;
}

function Roster({team, onSelect, onHover}) {
  const list = [...team.order].sort((x, y) => ATTN[x.status] - ATTN[y.status] || y.step - x.step);
  return <div className="ag-roster">
    <header className="ag-eyebrow"><i/>助理与助手<span>{team.order.length}</span></header>
    <p className="ag-side-hint">点选助手，查看进度或中止任务</p>
    <ol>{list.map(a => <li key={a.id}><button type="button" className={`ag-r-row st-${a.status}`} style={{'--st': STATUS[a.status].color}} onClick={() => onSelect(a.id)} onPointerEnter={() => onHover(a.id)} onPointerLeave={() => onHover(null)}>
      <Glyph a={a} size={26}/>
      <span className="ag-r-name">{a.role}{team.devMode && <em>{a.id}</em>}</span>
      <span className="ag-r-st">{STATUS[a.status].zh}</span>
      <time>{a.end != null ? dur(a.total) : dur(a.step)}</time>
      <span className="ag-r-line">{lineOf(a, team)}</span>
    </button></li>)}</ol>
  </div>;
}

const canStop = a => a.last.live ? a.status === 'running' : LIVE.has(a.status);
function AgentDetail({a, team, now, onSelect, onBack, confirm, setConfirm, onAbort, pending, receipt}) {
  const st = STATUS[a.status], live = LIVE.has(a.status);
  const stoppable = canStop(a);
  const victims = stoppable ? descendants(a).filter(canStop) : [];
  const logRef = useRef(null);
  useEffect(() => { const el = logRef.current; if (el) el.scrollTop = el.scrollHeight; }, [a.id, a.events.length]);
  const who = id => <button key={id} type="button" onClick={() => onSelect(id)}>{team.byId.get(id)?.role}</button>;
  return <div className={`ag-detail st-${a.status}`} style={{'--st': st.color}}>
    <header className="ag-d-head">
      <button type="button" className="ag-back" onClick={onBack} aria-label="返回成员列表"><Icon name="back" size={14}/></button>
      <Glyph a={a} size={42}/>
      <div><h2>{a.role}{team.devMode && <em>{a.id}</em>}</h2><span className="ag-pill">{st.zh}</span></div>
    </header>
    <div className="ag-rel">
      {a.parent ? <span><small>上级</small>{who(a.parent)}</span> : <span><small>来源</small>{a.id.startsWith('phone:') ? '独立手机任务' : '团队核心'}</span>}
      {a.children.length > 0 && <span><small>派出</small>{a.children.map(c => who(c.id))}</span>}
      {a.waitsOn.length > 0 && <span className="wait"><small>在等</small>{a.waitsOn.map(who)}</span>}
      {a.waitedBy.length > 0 && <span className="wait"><small>被等待</small>{a.waitedBy.map(who)}</span>}
    </div>
    <section className="ag-current">
      <small>{live ? '当前步骤' : '最后事件'}</small>
      <p>{a.last.content}</p>
      <strong>{dur(live ? a.step : a.total)}<span>{a.deadWait ? '已等待' : a.status === 'stalled' ? '无新事件' : live ? '本步用时' : '总用时'}</span></strong>
    </section>
    <dl className="ag-stats">
      <div><dt>开始</dt><dd>{a.start != null ? offset(a.start - team.start) : '—'}</dd></div>
      <div><dt>总用时</dt><dd>{dur(a.total)}</dd></div>
      <div><dt>事件</dt><dd>{a.events.length}</dd></div>
      <div><dt>工具调用</dt><dd>{a.tools}</dd></div>
    </dl>
    <ol className="ag-log" ref={logRef} aria-label="事件记录">{a.events.map((e, i) => {
      const nx = a.events[i + 1], terminal = e.type === 'done' || e.type === 'error';
      const d = terminal ? null : e.duration_ms ?? (nx ? nx.ts - e.ts : now - e.ts);
      return <li key={i} className={`t-${e.type}${e.aborted ? ' aborted' : ''}`}><time>{offset(e.ts - team.start)}</time><Icon name={TYPE[e.type]?.[1] || 'file'} size={12}/><span>{e.content}{team.devMode && e.detail && ' · ' + e.detail}</span><b>{d != null ? dur(d) : ''}</b></li>;
    })}</ol>
    <footer className="ag-actions">
      {receipt && <p role="status" className="ag-pending">{receipt}</p>}
      {pending ? <p className="ag-pending">已发送中止请求，等待会话确认…</p>
        : confirm && stoppable ? <div className="ag-confirm" role="alertdialog" aria-label="确认中止">
          <p>中止「{a.role}」？{victims.length ? `它派出的 ${victims.length} 个助手（${victims.map(v => v.role).join('、')}）也会一并中止。` : ''}{a.id.startsWith('phone:') ? '取消将释放租约，当前步骤可能正在收尾。' : '正在进行的步骤会被打断。'}</p>
          <div><button type="button" autoFocus data-agent-cancel="" onClick={() => setConfirm(false)}>取消</button><button type="button" className="danger" onClick={() => onAbort([a.id, ...victims.map(v => v.id)])}>确认中止</button></div>
        </div>
        : <button type="button" className="ag-stop" disabled={!stoppable} onClick={() => setConfirm(true)}><Icon name="close" size={13}/>{stoppable ? '中止此助手' : live ? '尚未运行，无法中止' : '已结束，无需中止'}</button>}
    </footer>
  </div>;
}

export function AgentView({feed, onClose, reduced, devMode, origin = '空间'}) {
  // 首次渲染时就注入样式：子组件在挂载时测量尺寸，必须先有布局样式。
  useState(injectStyles);
  const now = useNow(reduced ? 1000 : 250);
  const team = useMemo(() => ({ ...deriveTeam(feed.events, now), devMode }), [feed.events, now, devMode]);
  const [sel, setSel] = useState(null);
  const [hover, setHover] = useState(null);
  const [filter, setFilter] = useState(null);
  const [confirm, setConfirm] = useState(false);
  const [pending, setPending] = useState(() => new Set());
  const [abortErrors, setAbortErrors] = useState({});
  const [receipts, setReceipts] = useState({});
  const [rosterOpen, setRosterOpen] = useState(false);
  useEffect(() => {setSel(null); setFilter(null); setConfirm(false); setPending(new Set()); setAbortErrors({}); setReceipts({});}, [feed.session]);
  useEffect(() => {setConfirm(false);}, [sel]);
  // 会话确认中止（智能体已结束）后清掉等待提示
  useEffect(() => { if ([...pending].some(id => !LIVE.has(team.byId.get(id)?.status))) setPending(p => new Set([...p].filter(id => LIVE.has(team.byId.get(id)?.status)))); }, [team, pending]);
  // Shell owns Escape. A confirmation consumes one level before the assistant view.
  const focusOf = id => { const a = team.byId.get(id); return a ? [a.id, a.parent, ...a.children.map(c => c.id), ...a.waitsOn, ...a.waitedBy].filter(Boolean) : null; };
  const lit = hover ? focusOf(hover) : sel ? focusOf(sel) : filter ? team.order.filter(a => a.status === filter || (filter === 'done' && a.status === 'stopped')).map(a => a.id) : null;
  const select = useCallback(id => { setSel(id); setHover(null); }, []);
  const abort = async ids => {
    const targets = [...new Set(ids)].map(String);
    setConfirm(false);
    setAbortErrors(old => { const next = {...old}; targets.forEach(id => { delete next[id]; }); return next; });
    setReceipts(old => { const next = {...old}; targets.forEach(id => { delete next[id]; }); return next; });
    setPending(p => new Set([...p, ...targets]));
    try {
      const outcome = await feed.abort(targets);
      if (outcome && typeof outcome === 'object') {
        if (outcome.receiptsById && Object.keys(outcome.receiptsById).length) {
          setReceipts(old => ({ ...old, ...outcome.receiptsById }));
        }
        if (outcome.errorsById && Object.keys(outcome.errorsById).length) {
          setAbortErrors(old => ({ ...old, ...outcome.errorsById }));
        }
      } else if (typeof outcome === 'string' && outcome) {
        const primary = targets[0];
        if (primary) setReceipts(old => ({ ...old, [primary]: outcome }));
      }
    } catch (error) {
      const errMsg = humanizeError(error, '中止失败，请在原对话重试');
      const primary = targets[0];
      if (primary) setAbortErrors(old => ({ ...old, [primary]: errMsg }));
    } finally {
      setPending(p => new Set([...p].filter(id => !targets.includes(id))));
    }
  };
  const picked = sel ? team.byId.get(sel) : null;
  const activeError = picked ? (abortErrors[picked.id] || '') : Object.values(abortErrors).find(Boolean) || '';
  const activeReceipt = picked ? (abortErrors[picked.id] || receipts[picked.id] || '') : '';
  const slowId = team.slowest?.id;
  const dispatched = team.order.filter(a => a.parent).length;
  const colors = Object.fromEntries(Object.entries({run: 'running', wait: 'waiting', stall: 'stalled', fail: 'failed', queue: 'queued', done: 'done'}).map(([k, s]) => ['--ag-' + k, STATUS[s].color]));
  return <section className="ag-view" style={colors} aria-label="助手运行状态">
    <header className="ag-top">
      <nav className="crumbs ag-crumbs" aria-label="路径">
        <button type="button" className="crumb-back" onClick={onClose} aria-label={'返回' + origin}><Icon name="back" size={16}/></button>
        <button type="button" onClick={onClose}>{origin}</button><span>/</span><b>助手运行状态</b>
      </nav>
      <div className="ag-source">
        <button type="button" className="ag-show-roster" onClick={() => { setSel(null); setRosterOpen(true); }}>成员列表</button>
        {feed.source === 'live' ? <span><i className={feed.connection === 'live' ? 'live' : ''}/>{feed.connection === 'live' ? '真实事件已连接' : feed.connection === 'error' ? '连接异常' : feed.connection === 'idle' ? '暂未连接' : '正在连接真实事件'}</span>
          : <><span><i/>模拟数据</span><button type="button" onClick={() => { feed.replay(); setSel(null); setFilter(null); }} title="从头重放模拟任务"><Icon name="replay" size={13}/>重放</button></>}
        <span className="ag-clock" title="任务已运行">T{offset((team.end ?? now) - team.start)}</span>
      </div>
    </header>
    <div className="ag-live-overview">
      <p className="ag-live-note" role="status">{[activeError, feed.phoneIssue, feed.issue].filter(Boolean).join(' · ') || (dispatched ? '你交代给大肥鱼的任务 · 已派出 ' + dispatched + ' 个助手' : '大肥鱼是你的主助理，暂时没有派出助手。')}</p>
      <Overview team={team} now={now} filter={filter} setFilter={setFilter} onSelect={select}/>
    </div>
    <TeamGraph team={team} lit={lit} sel={sel} slowId={slowId} onSelect={select} onHover={setHover} reduced={reduced}/>
    <Timeline team={team} now={now} lit={lit} sel={sel} slowId={slowId} onSelect={select} onHover={setHover}/>
    <aside className={`ag-side${picked || rosterOpen ? ' open' : ''}`} aria-label={picked ? `${picked.role} 详情` : '成员列表'}>
      {!picked && <button type="button" className="ag-hide-roster" onClick={() => setRosterOpen(false)}>关闭列表</button>}
      {picked ? <AgentDetail receipt={activeReceipt} key={picked.id} a={picked} team={team} now={now} onSelect={select} onBack={() => setSel(null)} confirm={confirm} setConfirm={setConfirm} onAbort={abort} pending={pending.has(picked.id)}/>
        : <Roster team={team} onSelect={select} onHover={setHover}/>}
    </aside>
  </section>;
}

// 样式随组件注入（构建只打包 shell.css / neural.css）；全部限定在 .vizor-shell .ag-view 下，缓动与面板形状沿用现有令牌。
const CSS = `
&{position:absolute;inset:0;z-index:30;display:grid;grid-template-columns:minmax(0,1fr) 348px;grid-template-rows:auto auto minmax(240px,1fr) auto;gap:12px 22px;padding:16px 28px 18px;box-sizing:border-box;color:var(--vz-text,#dce8ee);font:13px/1.5 var(--vz-font,system-ui,"Microsoft YaHei",sans-serif);background:radial-gradient(ellipse 46% 50% at 12% 56%,rgba(166,200,216,.075),transparent 72%),radial-gradient(ellipse 38% 46% at 96% 0,rgba(214,191,150,.045),transparent 70%),#000104;animation:agViewIn .55s var(--vz-ease,cubic-bezier(.22,1,.36,1)) both;overflow:hidden}
@keyframes agViewIn{from{opacity:0;transform:scale(.985)}to{opacity:1;transform:none}}
& *{box-sizing:border-box}
& button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;text-align:left}
& button:focus-visible{outline:2px solid var(--vz-accent,#b4d8e8);outline-offset:3px}
& em{font-style:normal;font-size:.7em;font-weight:500;letter-spacing:.14em;text-transform:uppercase;opacity:.55;margin-left:.5em}
& time,& .n{font-family:var(--vz-mono,"Cascadia Mono",Consolas,monospace);font-variant-numeric:tabular-nums}
& .ag-eyebrow{display:flex;align-items:center;gap:8px;margin:0;font:500 10px var(--vz-mono,Consolas,monospace);letter-spacing:.2em;text-transform:uppercase;color:#9fc3d3}
& .ag-eyebrow>i{width:4px;height:4px;border-radius:50%;background:#9fc3d3;box-shadow:0 0 6px #9fc3d3}
& .ag-eyebrow>span{margin-left:auto;color:#dce8ee;letter-spacing:.06em}
& .ag-top{grid-column:1/-1;display:flex;align-items:center;justify-content:space-between;gap:16px;min-height:40px}
& .ag-crumbs{position:relative!important;left:auto!important;top:auto!important;right:auto!important;animation:none!important}
& .ag-crumbs b{font-weight:500;color:#dce8ee}
& .ag-source{display:flex;align-items:center;gap:14px;font-size:12px;color:#9fb8c4}
& .ag-source>span{display:inline-flex;align-items:center;gap:7px}
& .ag-source i{width:6px;height:6px;border-radius:50%;background:var(--ag-wait);box-shadow:0 0 8px var(--ag-wait)}
& .ag-source i.live{background:var(--ag-run);box-shadow:0 0 8px var(--ag-run);animation:agBreath 2.4s ease-in-out infinite}
& .ag-source button{display:inline-flex;align-items:center;gap:6px;padding:5px 11px;border:1px solid #abd9eb2a;border-radius:2px 9px;color:#bcd6e2;transition:border-color .2s,color .2s}
& .ag-source button:hover{border-color:#abd9eb66;color:#fff}
& .ag-clock{font:13px var(--vz-mono,Consolas,monospace)!important;color:#dce8ee;letter-spacing:.06em}
& .ag-live-overview{grid-column:1/-1;min-width:0}
& .ag-live-note{font-size:11px;color:#9fb8c4;margin:0 0 7px}
& .ag-overview{grid-column:1/-1;display:grid;gap:10px}
& .ag-headline{display:flex;flex-wrap:wrap;align-items:baseline;row-gap:4px;margin:0;font-size:19px;font-weight:300;letter-spacing:.04em;color:#dfe9ee}
& .ag-headline>span{white-space:nowrap}
& .ag-headline>span+span::before{content:"";display:inline-block;width:1px;height:15px;margin:0 18px;background:#abd9eb38;vertical-align:-1px}
& .ag-headline b{font-weight:500;color:#fff}
& .ag-headline .n{font-size:25px;font-weight:300;margin-right:.18em;color:var(--ag-run)}
& .ag-headline .n.sm{font-size:19px;color:#fff;margin:0 .1em}
& .ag-headline .bad{color:#ff9c90;font-weight:400}
& .ag-headline .bad::after{content:"";display:inline-block;width:7px;height:7px;margin-left:9px;border-radius:50%;background:var(--ag-fail);box-shadow:0 0 10px var(--ag-fail);vertical-align:2px;animation:agBreath 1.6s ease-in-out infinite}
& .ag-headline .ok{color:var(--ag-done)}
& .ag-kpis{display:flex;align-items:stretch;min-width:0;border-top:1px solid #abd9eb55;border-bottom:1px solid #abd9eb1a;border-radius:3px 18px 3px 18px;background:linear-gradient(120deg,#08131d80,#050b1030);overflow:hidden}
& .ag-kpi{position:relative;display:flex;align-items:center;gap:10px;padding:10px 18px 11px;min-width:96px;border-right:1px solid #abd9eb12;transition:background .25s}
& .ag-kpi strong{font:300 30px/1 var(--vz-mono,Consolas,monospace);color:var(--st);font-variant-numeric:tabular-nums;min-width:.62em}
& .ag-kpi span{display:flex;flex-direction:column;font-size:12px;line-height:1.25;color:#c4d6de}
& .ag-kpi span em{margin:2px 0 0;font-size:8px}
& .ag-kpi small{margin-top:1px;font-size:9px;color:#7c8a91;white-space:nowrap}
& .ag-kpi::after{content:"";position:absolute;left:18px;right:18px;bottom:0;height:2px;border-radius:2px;background:var(--st);opacity:0;transition:opacity .25s}
& .ag-kpi:not(:disabled):hover{background:#ffffff09}
& .ag-kpi.on{background:#ffffff0c}
& .ag-kpi.on::after{opacity:1}
& .ag-kpi.zero{cursor:default}
& .ag-kpi.zero strong{color:#3f484e}
& .ag-kpi.zero span{color:#5f6a70}
& .ag-kpi.alarm{background:linear-gradient(180deg,color-mix(in srgb,var(--st) 14%,transparent),transparent 80%)}
& .ag-kpi.alarm::after{opacity:.8;box-shadow:0 0 12px var(--st)}
& .ag-kpi.alarm span{color:#ffd2cc}
& .ag-kpi-gap{flex:1;min-width:8px}
& .ag-kpi-meta{display:flex;flex-direction:column;justify-content:center;gap:2px;min-width:0;max-width:280px;padding:8px 18px;border-left:1px solid #abd9eb12;font-size:11px;color:#8ea4ae}
& .ag-kpi-meta em{font-size:8px}
& .ag-kpi-meta button,& .ag-kpi-meta>b{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;color:#c9d8df}
& .ag-kpi-meta b{font-weight:500;color:#fff}
& .ag-kpi-meta button:hover{color:#fff}
& .ag-kpi-meta button b{font-family:var(--vz-mono,Consolas,monospace);font-weight:400}
& .ag-alerts{display:flex;flex-wrap:wrap;align-items:center;gap:8px;min-height:30px}
& .ag-alert{display:inline-flex;align-items:center;gap:8px;max-width:min(560px,100%);padding:5px 12px 5px 6px;border:1px solid color-mix(in srgb,var(--st) 50%,transparent);border-radius:2px 10px;background:color-mix(in srgb,var(--st) 10%,#060b10);color:#ffd6d0;font-size:12px;box-shadow:0 0 18px color-mix(in srgb,var(--st) 14%,transparent);animation:agAlertIn .5s var(--vz-ease,cubic-bezier(.22,1,.36,1)) both;transition:background .2s}
& .ag-alert:hover{background:color-mix(in srgb,var(--st) 18%,#060b10)}
& .ag-alert.st-stalled{border-style:dashed}
& .ag-alert>i{display:grid;place-items:center;width:20px;height:20px;border-radius:50%;background:var(--st);color:#120806;font-style:normal;font-size:11px;font-weight:700}
& .ag-alert.st-stalled>i{background:transparent;color:var(--st);border:1px dashed var(--st)}
& .ag-alert b{font-weight:600;color:#fff}
& .ag-alert span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#d9b5af}
& .ag-alert time{flex:none;font-size:10.5px;color:var(--st)}
@keyframes agAlertIn{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}
& .ag-clear{display:inline-flex;align-items:center;gap:8px;font-size:12px;color:#93aab0}
& .ag-clear i{width:6px;height:6px;border-radius:50%;background:var(--ag-done);box-shadow:0 0 8px var(--ag-done)}
& .ag-graph{grid-column:1;grid-row:3;position:relative;min-height:0;min-width:0}
& .ag-graph>.ag-eyebrow{position:absolute;left:0;top:0;z-index:4;pointer-events:none}
& .ag-graph .network-canvas{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
& .ag-empty{position:absolute;inset:0;display:grid;place-content:center;gap:6px;text-align:center;color:#8ea4ae}
& .ag-empty strong{font-weight:400;font-size:16px;color:#dce8ee}
& .ag-links{position:absolute;inset:0;pointer-events:none;overflow:visible}
& .ag-links .dim{opacity:.15}
& .ag-guide{fill:none;stroke:#abd9eb;stroke-opacity:.07;stroke-width:1}
& .ag-guide.tk{stroke-opacity:.26;stroke-dasharray:1 9}
& .ag-guide-label{font:9px var(--vz-mono,Consolas,monospace);fill:#5e7781;letter-spacing:.2em}
& .ag-core .o{fill:none;stroke:#abd9eb;stroke-opacity:.2;stroke-width:.8}
& .ag-core .o.gold{stroke:#d6bf96;stroke-opacity:.18}
& .ag-core .c{fill:none;stroke:#cfe4ee;stroke-width:1.5;stroke-linecap:round;stroke-dasharray:110 890;animation:agComet 9s linear infinite}
& .ag-core .c.gold{stroke:#ecdcbc;animation-duration:13s;animation-direction:reverse}
@keyframes agComet{to{stroke-dashoffset:-1000}}
& .ag-fail-edge{stroke:var(--ag-fail);stroke-width:1.3;stroke-opacity:.6;filter:drop-shadow(0 0 3px var(--ag-fail))}
& .ag-fail-edge.st-stalled{stroke:var(--ag-stall);stroke-dasharray:3 4}
& .ag-wait{fill:none;stroke:var(--ag-wait);stroke-width:1.2;stroke-opacity:.9;stroke-dasharray:4 5;animation:agDash 1.1s linear infinite}
@keyframes agDash{to{stroke-dashoffset:-9}}
& .ag-wait-label{font:10.5px var(--vz-font,system-ui,sans-serif);fill:var(--ag-wait);paint-order:stroke;stroke:#000104;stroke-width:4px;stroke-linejoin:round}
& .ag-legend{position:absolute;left:0;bottom:0;z-index:4;display:flex;flex-wrap:wrap;gap:16px;font-size:10.5px;color:#738891;pointer-events:none}
& .ag-legend span{display:inline-flex;align-items:center;gap:6px}
& .ag-legend i{display:inline-block;width:18px;height:0;border-top:1.5px solid}
& .ag-legend i.flow{border-color:rgba(172,224,206,.6)}
& .ag-legend i.wait{border-color:var(--ag-wait);border-top-style:dashed}
& .ag-legend i.fail{border-color:var(--ag-fail)}
& .ag-badge{position:absolute;left:0;top:0;z-index:3;display:grid;grid-template-columns:28px minmax(0,1fr) auto;grid-template-areas:"g n t" "g l l";column-gap:9px;row-gap:1px;align-items:center;width:214px;padding:6px 12px 6px 7px;border:1px solid #cbdde31f;border-radius:2px 14px 2px 14px;background:linear-gradient(125deg,rgba(30,36,40,.86),rgba(11,15,18,.92));box-shadow:inset 0 1px 0 #ffffff08,0 8px 24px #0005;transition:transform .9s var(--vz-ease,cubic-bezier(.22,1,.36,1)),opacity .35s,border-color .25s,background .25s,box-shadow .25s;animation:agPop .95s cubic-bezier(.2,.9,.25,1.08) both}
@keyframes agPop{from{translate:var(--fx) var(--fy);scale:.35;opacity:0}}
& .ag-badge::before{content:"";position:absolute;left:-1px;top:10px;bottom:10px;width:2px;border-radius:2px;background:var(--st);opacity:.8}
& .ag-badge.compact{grid-template-areas:"g n t";padding-block:3px}
& .ag-badge:hover,& .ag-badge.active,& .ag-badge:focus-visible{border-color:color-mix(in srgb,var(--st) 55%,transparent);background:linear-gradient(125deg,rgba(46,55,61,.95),rgba(17,23,27,.95));outline:none}
& .ag-badge.active{box-shadow:0 0 0 1px color-mix(in srgb,var(--st) 35%,transparent),0 0 22px color-mix(in srgb,var(--st) 18%,transparent),0 8px 24px #0005}
& .ag-badge.st-failed{border-color:color-mix(in srgb,var(--st) 60%,transparent);background:linear-gradient(125deg,color-mix(in srgb,var(--st) 16%,#151a1d),rgba(11,15,18,.94));box-shadow:0 0 0 1px color-mix(in srgb,var(--st) 18%,transparent),0 0 26px color-mix(in srgb,var(--st) 24%,transparent),0 8px 24px #0005}
& .ag-badge.st-stalled{border-color:color-mix(in srgb,var(--st) 55%,transparent);border-style:dashed}
& .ag-badge.st-done:not(.active):not(:hover),& .ag-badge.st-stopped:not(.active):not(:hover){opacity:.6}
& .ag-badge.dim{opacity:.22!important}
& .ag-b-name{grid-area:n;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12.5px;font-weight:600;color:#eef3f5}
& .ag-b-name em{font:500 8.5px var(--vz-mono,Consolas,monospace)}
& .ag-b-time{grid-area:t;font:12px var(--vz-mono,Consolas,monospace);font-variant-numeric:tabular-nums;color:var(--st)}
& .ag-b-line{grid-area:l;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;color:#93a7b1}
& .ag-badge.st-waiting .ag-b-line{color:var(--ag-wait)}
& .ag-badge.st-failed .ag-b-line,& .ag-badge.st-stalled .ag-b-line{color:#f4aaa1}
& .ag-flag{position:absolute;right:10px;top:-9px;padding:1px 7px;border-radius:2px 7px;background:#e6e4d9;color:#171a17;font:600 9.5px/1.5 var(--vz-font,system-ui,sans-serif);font-style:normal;letter-spacing:.12em;box-shadow:0 0 12px #e6e4d955}
& .ag-glyph{grid-area:g;position:relative;display:grid;place-items:center;flex:none}
& .ag-glyph svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
& .ag-glyph b{position:relative;font-weight:600;color:#eef3f5;line-height:1}
& .ag-g-track{fill:#ffffff06;stroke:#ffffff16;stroke-width:1}
& .ag-g-arc{fill:none;stroke:var(--st);stroke-width:1.6;stroke-linecap:round;transform-box:fill-box;transform-origin:center}
& .ag-glyph.st-running .ag-g-arc{stroke-dasharray:28 72;animation:agSpin 1.8s linear infinite}
& .ag-glyph.st-waiting .ag-g-arc{stroke-dasharray:4 5;animation:agBreath 2.6s ease-in-out infinite}
& .ag-glyph.st-stalled .ag-g-arc{stroke-dasharray:2 5;animation:agBlink 1.2s steps(2,jump-none) infinite}
& .ag-glyph.st-failed .ag-g-arc{stroke-width:2;filter:drop-shadow(0 0 4px var(--st))}
& .ag-glyph.st-queued .ag-g-arc{stroke-dasharray:3 4}
& .ag-glyph.st-failed b,& .ag-glyph.st-done b{color:var(--st)}
@keyframes agSpin{to{transform:rotate(360deg)}}
@keyframes agBreath{50%{opacity:.35}}
@keyframes agBlink{50%{opacity:.15}}
& .ag-timeline{grid-column:1;grid-row:4;display:flex;flex-direction:column;min-height:0;max-height:36vh;padding:9px 0 8px;border-top:1px solid #abd9eb55;border-bottom:1px solid #abd9eb1a;border-radius:3px 18px 3px 18px;background:linear-gradient(120deg,#08131d80,#050b1030)}
& .ag-tl-head{display:flex;align-items:center;gap:18px;padding:0 14px 4px}
& .ag-tl-key{display:flex;align-items:center;gap:6px;margin-left:auto;font-size:10.5px;color:#7f939c}
& .ag-tl-key i{display:inline-block;width:14px;height:7px;margin-left:8px;border-radius:1.5px}
& .ag-tl-key .run{background:color-mix(in srgb,var(--ag-run) 45%,transparent)}
& .ag-tl-key .tool{background:color-mix(in srgb,var(--ag-run) 85%,transparent)}
& .ag-tl-key .wait{background:repeating-linear-gradient(45deg,var(--ag-wait) 0 1.5px,transparent 1.5px 4px)}
& .ag-tl-key .stall{background:repeating-linear-gradient(-45deg,var(--ag-stall) 0 1.5px,transparent 1.5px 4px)}
& .ag-tl-key .queue{height:0;border-top:1.5px dashed var(--ag-queue)}
& .ag-seg-toggle{display:flex;padding:2px;border:1px solid #abd9eb24;border-radius:2px 8px}
& .ag-seg-toggle button{padding:2px 10px;border-radius:1px 6px;font-size:11px;color:#8ea4ae;transition:background .2s,color .2s}
& .ag-seg-toggle button.on{background:#cfe4ee;color:#0b1216}
& .ag-tl-body{position:relative;min-height:0;overflow:auto;scrollbar-width:thin;scrollbar-color:#4b5a61 transparent}
& .ag-tl-svg{display:block}
& .ag-lane-bg{fill:transparent}
& .ag-lane-bg.odd{fill:#ffffff04}
& .ag-lane-bg.sel{fill:color-mix(in srgb,var(--ag-run) 8%,transparent)}
& .ag-tick line{stroke:#abd9eb;stroke-opacity:.08}
& .ag-tick text,& .ag-now-label{font:9.5px var(--vz-mono,Consolas,monospace);fill:#64808b}
& .ag-now-label{fill:#ecdcbc;letter-spacing:.16em}
& .ag-now line{stroke:#ecdcbc;stroke-opacity:.75;stroke-width:1}
& .ag-dispatch line{stroke:#a6c8d8;stroke-opacity:.32;stroke-width:1}
& .ag-dispatch circle{fill:#a6c8d8;fill-opacity:.7}
& .ag-tl-svg .dim{opacity:.18}
& .ag-seg{cursor:pointer;transition:opacity .2s}
& .ag-seg.run{fill:var(--ag-run);fill-opacity:.42}
& .ag-seg.tool{fill:var(--ag-run);fill-opacity:.82}
& .ag-seg.wait{fill:url(#ag-hatch-wait)}
& .ag-seg.stall{fill:url(#ag-hatch-stall);stroke:var(--ag-stall);stroke-opacity:.6;stroke-width:.8}
& .ag-seg.queue{stroke:var(--ag-queue);stroke-width:1.5;stroke-dasharray:3 3}
& rect.ag-seg:hover{stroke:#fff;stroke-opacity:.7;stroke-width:1}
& .ag-seg-label{font:9.5px var(--vz-font,system-ui,sans-serif);fill:#f3e6cc;pointer-events:none;paint-order:stroke;stroke:#000104;stroke-width:3px}
& .ag-mark.done circle{fill:#050b10;stroke:var(--ag-done);stroke-width:1.2}
& .ag-mark.done path{fill:none;stroke:var(--ag-done);stroke-width:1.4;stroke-linecap:round;stroke-linejoin:round}
& .ag-mark.failed line{stroke:var(--ag-fail);stroke-opacity:.5}
& .ag-mark.failed path{stroke:var(--ag-fail);stroke-width:2;stroke-linecap:round;filter:drop-shadow(0 0 3px var(--ag-fail))}
& .ag-mark.stopped{fill:var(--ag-queue)}
& .ag-head{fill:var(--st);filter:drop-shadow(0 0 4px var(--st));animation:agBreath 1.6s ease-in-out infinite}
& .ag-lanes{position:absolute;left:0;width:196px}
& .ag-lane{display:flex;align-items:center;gap:6px;width:100%;padding-right:10px;font-size:12px;color:#c9d8df;transition:opacity .25s,background .2s}
& .ag-lane:hover{background:#ffffff08}
& .ag-lane.dim{opacity:.3}
& .ag-lane.sel .ag-lane-name{color:#fff}
& .ag-lane>i{flex:none;width:6px;height:6px;border-radius:50%;background:var(--st)}
& .ag-lane.st-stalled>i{background:transparent;border:1px dashed var(--st)}
& .ag-lane.st-failed>i{box-shadow:0 0 8px var(--st)}
& .ag-tree{color:#4a5e66;font-size:11px;margin-right:-2px}
& .ag-lane-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
& .ag-lane-name em{font-size:8px}
& .ag-lane.slow .ag-lane-name em{display:none}
& .ag-lane-flag{flex:none;padding:0 5px;border-radius:2px 6px;background:#e6e4d9;color:#171a17;font-size:9px;font-weight:600;letter-spacing:.08em}
& .ag-lane time{margin-left:auto;font-size:10.5px;color:var(--st)}
& .ag-tip{position:absolute;z-index:6;width:270px;padding:9px 12px;border:1px solid color-mix(in srgb,var(--st) 40%,transparent);border-radius:2px 10px;background:#07111af4;box-shadow:0 12px 32px #000a;font-size:11.5px;color:#d5e3eb;pointer-events:none}
& .ag-tip header{color:#9fb3bd}
& .ag-tip header b{color:#fff;font-weight:600}
& .ag-tip p{margin:4px 0;color:#eef3f5;line-height:1.5}
& .ag-tip small{font:10.5px var(--vz-mono,Consolas,monospace);color:var(--st)}
& .ag-side{grid-column:2;grid-row:3/5;display:flex;flex-direction:column;min-height:0;padding:14px 16px 14px;border-top:1px solid #abd9eb55;border-bottom:1px solid #abd9eb1a;border-radius:3px 18px 3px 18px;background:linear-gradient(160deg,#0b1720cc,#060b10e6);box-shadow:0 16px 48px #0005}
& .ag-roster{display:flex;flex-direction:column;min-height:0}
& .ag-side-hint{margin:6px 0 10px;font-size:11px;color:#738891}
& .ag-roster ol{margin:0;padding:0;list-style:none;overflow:auto;min-height:0;scrollbar-width:thin;scrollbar-color:#4b5a61 transparent}
& .ag-r-row{display:grid;grid-template-columns:26px minmax(0,1fr) auto auto;grid-template-areas:"g n s t" "g l l l";column-gap:9px;align-items:center;width:100%;padding:8px 8px 8px 6px;border-bottom:1px solid #abd9eb0f;border-radius:2px 10px;transition:background .2s}
& .ag-r-row:hover{background:#ffffff08}
& .ag-r-row .ag-glyph{grid-area:g}
& .ag-r-name{grid-area:n;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12.5px;font-weight:600;color:#eef3f5}
& .ag-r-name em{font:500 8px var(--vz-mono,Consolas,monospace)}
& .ag-r-st{grid-area:s;font-size:11px;color:var(--st)}
& .ag-r-row time{grid-area:t;font-size:11px;color:#c9d8df}
& .ag-r-line{grid-area:l;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;color:#8399a3}
& .ag-r-row.st-failed,& .ag-r-row.st-stalled{background:color-mix(in srgb,var(--st) 7%,transparent)}
& .ag-r-row.st-failed .ag-r-line,& .ag-r-row.st-stalled .ag-r-line{color:#e9a59c}
& .ag-r-row.st-waiting .ag-r-line{color:color-mix(in srgb,var(--ag-wait) 85%,#fff)}
& .ag-r-row.st-done,& .ag-r-row.st-stopped{opacity:.6}
& .ag-detail{display:flex;flex-direction:column;min-height:0;gap:12px;animation:agAlertIn .4s var(--vz-ease,cubic-bezier(.22,1,.36,1)) both}
& .ag-d-head{display:flex;align-items:center;gap:12px}
& .ag-back{display:grid;place-items:center;flex:none;width:28px;height:28px;border-radius:50%;background:#ffffff0d;color:#dce8ee;transition:background .2s}
& .ag-back:hover{background:#ffffff1c}
& .ag-d-head h2{margin:0;font-size:18px;font-weight:500;letter-spacing:.06em;color:#eef3f5}
& .ag-d-head h2 em{font:500 9px var(--vz-mono,Consolas,monospace)}
& .ag-pill{display:inline-block;margin-top:3px;padding:1px 9px;border:1px solid color-mix(in srgb,var(--st) 55%,transparent);border-radius:2px 8px;color:var(--st);font-size:11px;background:color-mix(in srgb,var(--st) 10%,transparent)}
& .ag-pill em{font-size:8px}
& .ag-rel{display:flex;flex-direction:column;gap:5px;font-size:12px;color:#c9d8df}
& .ag-rel>span{display:flex;flex-wrap:wrap;align-items:center;gap:4px 6px}
& .ag-rel small{width:44px;color:#738891;font-size:11px}
& .ag-rel button{padding:1px 8px;border:1px solid #abd9eb26;border-radius:2px 7px;font-size:11.5px;color:#dce8ee;transition:border-color .2s}
& .ag-rel button:hover{border-color:#abd9eb77}
& .ag-rel .wait button{border-color:color-mix(in srgb,var(--ag-wait) 45%,transparent);color:#f0e2c6}
& .ag-current{position:relative;padding:11px 12px 12px;border-left:2px solid var(--st);border-radius:0 12px 0 12px;background:color-mix(in srgb,var(--st) 7%,#ffffff03)}
& .ag-current small{font:10px var(--vz-mono,Consolas,monospace);letter-spacing:.12em;color:#8ea4ae;text-transform:uppercase}
& .ag-current p{margin:4px 0 6px;font-size:13px;line-height:1.55;color:#eef3f5}
& .ag-current strong{display:flex;align-items:baseline;gap:8px;font:300 28px/1 var(--vz-mono,Consolas,monospace);color:var(--st)}
& .ag-current strong span{font:12px var(--vz-font,system-ui,sans-serif);color:#8ea4ae}
& .ag-stats{display:grid;grid-template-columns:repeat(4,1fr);margin:0;border-top:1px solid #abd9eb14;border-bottom:1px solid #abd9eb14}
& .ag-stats div{padding:7px 0 7px 2px}
& .ag-stats dt{font-size:10.5px;color:#738891}
& .ag-stats dd{margin:0;font:13px var(--vz-mono,Consolas,monospace);color:#dce8ee}
& .ag-log{flex:1;min-height:60px;margin:0;padding:0;list-style:none;overflow:auto;scrollbar-width:thin;scrollbar-color:#4b5a61 transparent}
& .ag-log li{display:grid;grid-template-columns:44px 14px minmax(0,1fr) auto;gap:7px;align-items:start;padding:5px 2px;border-bottom:1px solid #abd9eb0b;font-size:11.5px;color:#b9c9d1}
& .ag-log time{font-size:10px;color:#6a828c;padding-top:1px}
& .ag-log svg{margin-top:2px;color:#7f9aa6}
& .ag-log b{font:400 10.5px var(--vz-mono,Consolas,monospace);color:#8ea4ae}
& .ag-log .t-tool svg{color:var(--ag-run)}
& .ag-log .t-message svg{color:var(--ag-wait)}
& .ag-log .t-done svg,& .ag-log .t-done span{color:var(--ag-done)}
& .ag-log .t-error svg,& .ag-log .t-error span{color:#ff9c90}
& .ag-log .t-error.aborted svg,& .ag-log .t-error.aborted span{color:#9aa6a3}
& .ag-actions{padding-top:2px}
& .ag-stop{display:inline-flex;align-items:center;gap:7px;padding:7px 14px;border:1px solid #ff6b5f55!important;border-radius:2px 10px;background:#ff6b5f10!important;color:#ff9c90;font-size:12px;transition:background .2s,border-color .2s}
& .ag-stop:not(:disabled):hover{background:#ff6b5f22!important;border-color:#ff6b5f99!important}
& .ag-stop:disabled{opacity:.4;cursor:default;color:#8ea4ae;border-color:#abd9eb22!important;background:transparent!important}
& .ag-confirm{padding:10px 12px;border:1px solid #ff6b5f55;border-radius:2px 10px;background:#ff6b5f0d}
& .ag-confirm p{margin:0 0 9px;font-size:12px;line-height:1.6;color:#f0d0cb}
& .ag-confirm div{display:flex;justify-content:flex-end;gap:8px}
& .ag-confirm button{padding:5px 14px;border:1px solid #abd9eb2c;border-radius:2px 8px;font-size:12px;color:#dce8ee}
& .ag-confirm button.danger{border-color:#ff6b5f88;background:#ff6b5f2a;color:#ffd2cc}
& .ag-pending{margin:0;font-size:12px;color:var(--ag-wait)}
& .ag-source .ag-show-roster,& .ag-hide-roster{display:none}
& .ag-overview{grid-template-columns:minmax(0,1fr)}
& .ag-headline>span{max-width:100%;overflow:hidden;text-overflow:ellipsis}
& .ag-headline>span b:not(.n){display:inline-block;max-width:min(38vw,410px);overflow:hidden;white-space:nowrap;text-overflow:ellipsis;vertical-align:bottom}
& .ag-tip{overflow-wrap:anywhere}
& .ag-detail,& .ag-side,& .ag-roster,& .ag-timeline{min-width:0;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:#739ab577 transparent}
& .ag-detail,& .ag-roster{overflow-wrap:anywhere}
& .ag-detail>*:not(.ag-log),& .ag-tl-head{flex:none}
& .ag-d-head>div,& .ag-rel button{min-width:0;overflow-wrap:anywhere}
& .ag-r-name,& .ag-r-line{white-space:normal;overflow-wrap:anywhere}
& .ag-tl-body{min-height:62px}
& .ag-tl-head{flex-wrap:wrap;gap:6px}
& .ag-actions{padding-bottom:4px}
@media (max-width:1100px){& .ag-source .ag-show-roster,& .ag-hide-roster{display:inline-flex;color:#bcd6e2}& .ag-hide-roster{align-self:flex-end;margin-bottom:5px}&{grid-template-columns:minmax(0,1fr);grid-template-rows:auto auto minmax(124px,1fr) minmax(92px,28%);padding:14px 16px}& .ag-side{position:absolute;z-index:8;top:14px;right:14px;bottom:14px;grid-column:auto;grid-row:auto;width:min(360px,calc(100% - 28px));display:none;background:linear-gradient(160deg,#0b1720,#060b10);box-shadow:-12px 0 48px #000b}& .ag-side.open{display:flex}& .ag-kpi-meta{display:none}& .ag-kpi{min-width:0;padding:9px 12px}& .ag-headline{font-size:16px}}
@media (max-height:620px){&{gap:6px;padding-block:6px;overflow:auto;scrollbar-width:thin;scrollbar-color:#739ab577 transparent}& .ag-top{min-height:30px}& .ag-kpi{padding:3px 8px}& .ag-kpi strong{font-size:20px}& .ag-live-note{margin:0}& .ag-overview{gap:3px}& .ag-tl-key{display:none}& .ag-detail{gap:8px}& .ag-clear,& .ag-legend,& .ag-graph>.ag-eyebrow{display:none}
& .ag-alerts:has(.ag-clear){display:none}
& .ag-graph{overflow:auto;scrollbar-width:thin;scrollbar-color:#739ab577 transparent}
& .ag-links{overflow:hidden}
& .ag-kpis{overflow-x:auto;scrollbar-width:thin}
& .ag-headline{flex-wrap:nowrap;min-width:0}
& .ag-headline>span+span::before{margin:0 8px}
& .ag-headline>span b:not(.n){max-width:32vw}
& .ag-headline .n{font-size:17px}
& .ag-timeline{padding-block:4px}
}
@media (max-width:700px){& .ag-kpi strong{font-size:22px}& .ag-kpi span em{display:none}& .ag-headline>span+span::before{margin:0 10px}& .ag-tl-key{display:none}}
@media (prefers-reduced-motion:reduce){&,& *{animation:none!important;transition:none!important}}
`;
function injectStyles() {
  if (document.getElementById('vizor-agents-css')) return;
  const s = document.createElement('style');
  s.id = 'vizor-agents-css';
  s.textContent = CSS.replace(/&/g, '.vizor-shell .ag-view');
  document.head.appendChild(s);
}
