import { isWorkSession } from './sessions';
import { isComposingKey } from '../../room-assets/keyboard.js';
import React, { useState, useMemo, useEffect, useCallback, useRef, useLayoutEffect } from 'react';
import { Home } from './Home';
import { useDevMode, InlineAlert, ALLOW_DEV_MODE } from './devMode';
import { useSpacePrefs } from './spacePrefs';
import { fillComposer } from './composer';
import { CommandPalette } from './CommandPalette';
import { DevDrawer } from './DevDrawer';
import { SpaceTools, PromptEditor, Diary } from './SpaceTools';
import { RoomStage } from './RoomStage';
import { ChatTray } from './ChatTray';
import { InboxWorkspace } from './InboxWorkspace';
import { ChannelsWorkspace } from './ChannelsWorkspace';
import { PersonaWorkspace } from './PersonaWorkspace';
import { SettingsWorkspace } from './SettingsWorkspace';
import { SystemWorkspace } from './SystemWorkspace';
import { DevicesWorkspace } from './DevicesWorkspace';
import { formatBj } from './agendaHelpers';
import { MODULES } from './graph';
import { AgentView } from './AgentView';
import { useLiveAgentFeed } from './agentLive';
import { apiUrl, CONFIG, requestDafeiyu } from './config';

function triggerTextSig(raw) {
  const norm = String(raw || '').replace(/\s+/g, ' ').trim();
  let h = 0x811c9dc5;
  for (let i = 0; i < norm.length; i++) {
    h ^= norm.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0') + ':' + norm.length;
}

const BUILTIN_SCOPE = /^@(deepseek-ai)\//;
const shortcut = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl+K';
// Keep only unresolved requests when the host temporarily unmounts a Soul frame.
const pendingRooms = new Map();
const HUB_FOCUS = { mod: null, sel: null };
export const WORKSPACE = { viewMode: 'workspace', focus: HUB_FOCUS, overlay: null };
export const CHAT = { ...WORKSPACE, viewMode: 'chat' };
export const ROOM = { ...WORKSPACE, viewMode: 'room' };

const skillCopy = (s) => [
  s.displayNameZh || s.name || '扩展技能',
  s.descriptionZh || s.description || '本地已安装技能，可展开查看说明。',
];

const skillGroup = (s) => (/system|bundled/i.test(s.groupTitle || s.level || '') ? '系统内置技能' : '用户技能');

// Crisp inline SVG brand mark (adapted from vizor-community-ui, GPL-3.0-only)
function VizorMark() {
  return (
    <svg className="vizor-mark vizor-logo-image" viewBox="0 0 64 56" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="vzMarkA" x1="6" y1="6" x2="58" y2="50" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#d8e9f2" />
          <stop offset="52%" stopColor="#9bcbdc" />
          <stop offset="100%" stopColor="#d6bf96" />
        </linearGradient>
        <linearGradient id="vzMarkB" x1="32" y1="8" x2="32" y2="48" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ff8a7e" stopOpacity="0.95" />
          <stop offset="100%" stopColor="#d6bf96" stopOpacity="0.85" />
        </linearGradient>
      </defs>
      <path d="M8 10L28.5 48H35.5L56 10H45.8L32 36.2L18.2 10H8Z" fill="url(#vzMarkA)" />
      <path d="M24 10L32 25.5L40 10H33.8L32 13.8L30.2 10H24Z" fill="url(#vzMarkB)" />
      <circle cx="32" cy="49.5" r="2.2" fill="#d6bf96" />
    </svg>
  );
}

export function VizorShell({
  sessionId,
  agentService,
  sessions,
  navigate,
  navigation,
  loadPlugins,
  soulMeta,
  view,
  setView,
  onExit,
  boot,
  onDisableSkin,
}) {
  const [muted, setMuted] = useState(boot.muted);
  useEffect(() => {
    const sync = () => setMuted(boot.muted());
    window.addEventListener('dafeiyu:boot-volume', sync);
    return () => window.removeEventListener('dafeiyu:boot-volume', sync);
  }, [boot]);
  const { focus, viewMode, overlay } = view;
  const chat = viewMode === 'chat';
  const agentsOverlay = overlay === 'agents';
  const root = useRef(null);
  const room = viewMode === 'room';
  const [devMode, setDevMode] = useDevMode();
  const [chatRaw, setChatRaw] = useState(false);
  const effectiveChatRaw = devMode && chatRaw;
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [navSeq, setNavSeq] = useState(0);
  const [spacePrefs, updatePrefs] = useSpacePrefs();
  const agentFeed = useLiveAgentFeed(sessionId, agentService);
  const activeNav = room ? 2 : chat ? 1 : 0;
  const paletteOpen = !!view.paletteOpen;
  const suspended = !!overlay || paletteOpen;
  const roomLayer = useRef(null);
  const [companion, updateCompanion] = useState(() => pendingRooms.get(sessionId) || null);
  useEffect(() => {
    if (sessionId) {
      for (const id of [...pendingRooms.keys()]) {
        if (id !== sessionId) pendingRooms.delete(id);
      }
    }
    updateCompanion(pendingRooms.get(sessionId) || null);
  }, [sessionId]);
  const setCompanion = useCallback(next => {
    if (next?.request && !next.reply) pendingRooms.set(sessionId, next);
    else pendingRooms.delete(sessionId);
    updateCompanion(next);
  }, [sessionId]);
  const showOverlay = useCallback(next => setView(old => ({ ...old, overlay: next, ...(next && old.panel && old.panel !== 'tray' ? { panel: null } : {}) })), [setView]);
  const closeOverlay = useCallback(() => showOverlay(null), [showOverlay]);
  const togglePalette = () => setView(old => ({ ...old, paletteOpen: !old.paletteOpen }));
  useLayoutEffect(() => {
    if (!paletteOpen) return;
    const background = [...root.current.children].filter(el => !el.matches('.vz-palette') && !el.inert);
    background.forEach(el => { el.inert = true; });
    return () => background.forEach(el => { el.inert = false; });
  }, [paletteOpen, overlay]);
  const panel = view.panel;
  const onExpand = useCallback(open => setView(old => ({ ...old, panel: open ? 'tray' : null })), [setView]);
  const setPanel = panel => setView(old => ({ ...old, panel }));
  const selectGraphFocus = useCallback(focus => setView({ ...WORKSPACE, focus }), [setView]);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');
  useEffect(() => { setError(null); setNotice(''); }, [viewMode, focus.mod]);
  const preferences = useMemo(() => [
    ['left', (spacePrefs.showLeftRail ? '隐藏' : '显示') + '左翼本机状态', 'zuoyi benjizhuangtai left'],
    ['right', (spacePrefs.showRightRail ? '隐藏' : '显示') + '右翼今日速览', 'youyi jinrisulan right'],
    ['sound', '切换启动动画为' + (muted ? '有声' : '静音'), 'qidongdonghua jingyin yousheng sound mute'],
    ['prompts', '编辑快捷提问', 'kuaijietiwen prompts'],
  ], [spacePrefs, muted]);
  const [catalog, setCatalog] = useState({ skills: null, plugins: null });

  // Fetch installed skills & plugins from host/client APIs with graceful fallbacks
  useEffect(() => {
    if (focus.mod !== 'concepts') return;
    let active = true;
    let busy = false;
    let lastRefresh = 0;

    const loadSkills = async () => {
      try {
        const r = await fetch(apiUrl('api/dsh-skill-explorer/list'), { signal: AbortSignal.timeout(8000) });
        if (r.ok) {
          const data = await r.json();
          if (Array.isArray(data.groups)) {
            return data.groups.flatMap((g) => (g.skills || []).map((s) => ({ ...s, groupTitle: g.title })));
          }
        }
      } catch {}
      const r2 = await fetch(apiUrl('api/dsh-skin-vizor/skills'), { signal: AbortSignal.timeout(8000) });
      if (!r2.ok) throw new Error('技能清单读取失败');
      const d2 = await r2.json();
      if (!Array.isArray(d2.groups)) return [];
      return d2.groups.flatMap((g) => (g.skills || []).map((s) => ({ ...s, groupTitle: g.title })));
    };

    const loadPluginCatalog = async () => {
      if (loadPlugins) {
        try {
          const list = await Promise.race([
            loadPlugins(),
            new Promise((_, reject) => setTimeout(() => reject(new Error('插件读取超时')), 12000)),
          ]);
          if (Array.isArray(list)) {
            return list
              .filter((b) => b && !BUILTIN_SCOPE.test(b.name || ''))
              .map((b) => ({
                name: b.name,
                displayName: (b.meta && typeof b.meta.title === 'string' && b.meta.title) || b.displayName || b.name,
                description: b.description || '',
                version: b.version || '',
                enabled: b.enabled !== false,
                publisher: b.publisher || '社区插件',
                status: b.enabled === false ? 'disabled' : 'normal',
                statusLabel: b.enabled === false ? '已停用' : '',
              }));
          }
        } catch {}
      }
      const r = await fetch(apiUrl('api/dsh-skin-vizor/plugins'), { signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw new Error('插件清单读取失败');
      const data = await r.json();
      return Array.isArray(data.plugins) ? data.plugins : [];
    };

    const refresh = async () => {
      if (busy || document.hidden || Date.now() - lastRefresh < 15000) return;
      busy = true;
      lastRefresh = Date.now();
      const results = await Promise.allSettled([loadSkills(), loadPluginCatalog()]);
      if (active) {
        setCatalog((prev) => {
          const next = {
            skills: results[0].status === 'fulfilled' ? results[0].value : prev.skills,
            plugins: results[1].status === 'fulfilled' ? results[1].value : prev.plugins,
          };
          return JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
        });
      }
      busy = false;
    };

    refresh();
    const timer = setInterval(refresh, 30000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [loadPlugins, focus.mod]);

  const rows = useMemo(() => {
    const internal = new Set(soulMeta?.internal_session_ids);
    const time = row => Number(row.updated) || Date.parse(row.updated) || 0;
    return Object.entries(sessions?.byId || {})
      .filter(([key, row]) => {
        const id = row?.id || row?.sessionId || key;
        return id === sessionId || isWorkSession(id, row, sessionId, internal, soulMeta?.preset_id);
      })
      .map(([id, row]) => ({
        id: row?.id || row?.sessionId || id,
        title: row?.title,
        displayTitle: row?.displayTitle,
        cwd: row?.cwd,
        updated: row?.updatedAt ?? row?.updated_at ?? row?.createdAt ?? 0,
      }))
      .sort((a, b) => time(b) - time(a));
  }, [sessions, sessionId, soulMeta?.internal_session_ids, soulMeta?.preset_id]);

  const pendingTotal =
    (soulMeta?.active_proactive_count ?? 0) +
    (soulMeta?.pending_draft_count ?? 0) +
    (soulMeta?.unread_urgent ?? 0);

  const graph = useMemo(() => {
    const nodes = [{ id: 'core', kind: 'core', title: CONFIG.workspace, deg: 0, in: 0, out: 0, mutual: 0 }];
    const links = [];
    const add = (id, kind, title, body, action, extra = {}) => {
      const n = { id, kind, title, short: title, body, text: body, action, deg: 1, in: 1, out: 0, mutual: 0, tags: [], ...extra };
      nodes.push(n);
      return n;
    };
    for (const m of MODULES) {
      add('f:' + m.id, 'folder', m.title, '', null);
      links.push({ a: 'core', b: 'f:' + m.id, kind: 'contain', w: 1, both: false });
    }

    const pluginItems =
      Array.isArray(catalog.plugins) && catalog.plugins.length
        ? catalog.plugins.map((p, i) => [
            'plugin-' + (p.name || 'item') + '#' + i,
            (!devMode && (!p.displayName || p.displayName === p.name) ? '本地插件 ' + (i + 1) : p.displayName || p.name) || '未命名插件',
            (devMode || /[一-龥]/.test(p.description) ? p.description : '') || '已安装插件。',
            'native:plugins',
            {
              tag: p.statusLabel || (p.enabled === false ? '已停用' : '插件'),
              actionLabel: '打开原生插件中心',
              details: [
                ['包名', p.name],
                ['版本', p.version],
                ['作者', p.publisher || '社区作者'],
                ['状态', p.enabled === false ? '已停用' : '已启用'],
              ],
            },
          ])
        : [['plugins-center', '原生插件中心', '管理 DSH 已安装插件与更新。', 'native:plugins', { tag: '插件', actionLabel: '打开原生插件中心' }]];

    const skillItems =
      Array.isArray(catalog.skills) && catalog.skills.length
        ? catalog.skills.map((s, i) => [
            'skill-' + (s.name || 'item') + '#' + i,
            devMode ? skillCopy(s)[0] : s.displayNameZh || '扩展技能 ' + (i + 1),
            devMode ? skillCopy(s)[1] : s.descriptionZh || '本地已安装技能。',
            'native:skills',
            {
              originalName: devMode ? s.name : undefined,
              originalDescription: s.description,
              originalWhen: s.whenToUse,
              tag: skillGroup(s),
              actionLabel: '打开技能面板',
              details: [
                ['技能标识', s.name],
                ['来源', s.provider === 'filesystem' ? '本地文件' : s.provider || '本地'],
                ['分组', skillGroup(s)],
              ],
            },
          ])
        : [['skills-dir', '本地技能库', '在 ~/.dsh/skills 添加技能后自动展示。', 'native:skills', { tag: '技能', actionLabel: '打开技能面板' }]];

    const groups = {
      works: [
        ['triage', '待你处理', '待确认冲突、主动提醒、受控拟稿与复盘记忆审批。', null, { tag: pendingTotal > 0 ? pendingTotal + ' 项待处理' : '核心' }],
        ['todos', '待办清单', '核对本人与团队待办、追溯来源并一键认领完成。', null, { tag: '待办' }],
        ['matters', '今日日程', '查看今日与近期活动、就地修正字段与变更历史。', null, { tag: '日程' }],
        ['notices', '桌面通知', '查看收到的通知与未读提醒回执。', null, { tag: (soulMeta?.unread_urgent ?? 0) > 0 ? soulMeta.unread_urgent + ' 条要紧' : '通知' }],
      ],
      concepts: [
        ['soul-preset', 'Soul 隔离预设', '为 Soul 单独配置插件与工具，保持普通工作会话的设置。', null, { tag: '会话隔离' }],
        ['senses', '五感与外部插件', '探测摄像头、麦克风、发声与社区记忆工具并管理授权。', null, { tag: '扩展探测' }],
        ...pluginItems,
        ...skillItems,
      ],
      methods: [
        ['qq', 'QQ 频道与策略', '管理 QQ 群聊与私聊的监控档位、预算与主题域关联。', null, { tag: 'QQ' }],
        ['wechat', '微信频道与策略', '管理微信群聊与私聊的监控策略、黑名单与采集状态。', null, { tag: '微信' }],
        ['policies', '全部会话与策略', '跨平台总览全部 QQ / 微信会话并支持批量精细修改。', null, { tag: '全平台' }],
        ['discoveries', '待处理新发现', '确认实时收到首条消息的新群与私聊（默认 0 Token 仅归档）。', null, { tag: '新发现' }],
        ['trash', '会话垃圾桶', '管理已忽略会话及微信自动黑名单同步。', null, { tag: '垃圾桶' }],
        ['health', '采集健康与主题域', '处理采集断档、高积压治理、主题域与微信窗诊断。', null, { tag: (soulMeta?.unread_gaps ?? 0) > 0 ? `未读断档 ${soulMeta.unread_gaps}` : '健康' }],
        ['roster', '人员名册', '查询多平台身份归并、确认群友与本人身份并导入通讯录。', null, { tag: '名册' }],
      ],
      agents: [
        ['notifications', '备用机系统通知', '查看备用机通知监听状态、分号统计与同号 PC 原文关联（只读）。', null, { tag: '系统通知' }],
        ['activities', '实时画面与活动任务', '查看备用机在线状态与实时画面、唤醒亮屏、手动派发手机任务与活动日记。', null, { tag: '手机与活动' }],
      ],
      ideas: [
        ['persona', '大肥鱼人格与节律', '了解与调整大肥鱼的称呼、关系边界、习惯与手账生活节律。', null, { tag: '人格' }],
        ['diary', '每日手账本', '翻阅她写下的生活片段，或现在记一页今天的手账。', null, { tag: '日记' }],
        ['memory', '活体记忆与引擎插槽', '切换本地活体记忆、混合模式或 Hindsight，审批待核对与健康巡检。', null, { tag: '记忆' }],
        ...rows.slice(0, 12).map((s) => {
          const sid = String(s.id || s.sessionId);
          const isCur = sid === sessionId;
          const updatedMs = Number(s.updated) || Date.parse(s.updated) || 0;
          return [
            sid,
            s.title || s.displayTitle || '未命名会话',
            (devMode && s.cwd) || '工作区会话',
            'session:' + sid,
            {
              tag: isCur ? '当前 Soul' : '会话',
              actionLabel: isCur ? '进入当前对话' : '打开该会话',
              details: [
                ['会话类型', isCur ? '大肥鱼 Soul 主会话' : 'DSH 独立工作会话'],
                ['最近活跃', updatedMs > 1e11 ? formatBj(new Date(updatedMs).toISOString(), true) : '暂无记录'],
                ['工作目录', s.cwd || ''],
                ['会话编号', sid],
              ],
            },
          ];
        }),
      ],
      drafts: [
        ['models', '模型与路由', '管理自定义 OpenAI 兼容供应商、模型热路由、推理参数与连通测速。', null, { tag: '模型路由' }],
        ['owner', '主人身份（我是谁）', '配置你的姓名、别称以及本机 QQ / 微信账号，自动同步人员名册。', null, { tag: '身份识别' }],
        ['urgent', '要紧信息提醒', '配置模型语义要紧判定、免打扰时段、三通道推送与一键联调自检。', null, { tag: '要紧提醒' }],
        ['capture', '采集与预算', '调整默认 Token 预算档位、统筹上下文上限、微信采集与备用机轮询参数。', null, { tag: '采集预算' }],
        ['soul', 'Soul 对话与工具', '差分保存 Soul 动手权限、壁纸联动、快捷提问与主动脉搏零副作用预览。', null, { tag: 'Soul 配置' }],
        ['space', '空间与外观偏好', '自定义总览左右翼、启动动画音量与频率、快捷提问、语音预留与开发者态。', null, { tag: '空间偏好' }],
        ['system', '后台服务与用量', '巡检与按需启停 6 项后台服务、查看今日 Token 缓存命中率、重置统筹上下文与投递回执。', null, { tag: '服务用量' }],
        ['native-settings', 'DSH 原生应用设置', '打开 DeepSeek Harness 原生设置面板（外观、快捷键、基础配置）。', 'settings', { tag: 'DSH 原生', actionLabel: '打开原生设置', instantAction: true, separator: true }],
        ['native-sidebar', '切换左侧导航栏', '展开或收起 DSH 左侧导航栏。', 'sidebar', { tag: '布局', actionLabel: '切换侧栏', instantAction: true }],
      ],
    };

    for (const m of MODULES) {
      for (const [id, title, body, action, ex] of groups[m.id]) {
        const n = add(m.id + ':' + id, m.kind, title, body, action, {
          ...(ex || {}),
          folder: 'f:' + m.id,
          post: { views: 0, saves: 0 },
          idea: { status: '人格与日记', priority: 'Soul' },
        });
        links.push({ a: 'f:' + m.id, b: n.id, kind: 'contain', w: 1, both: false });
      }
    }
    const index = new Map(nodes.map((n) => [n.id, n]));
    const pluginCount = (catalog.plugins?.length ?? 0) + (catalog.skills?.length ?? 0);
    return {
      nodes,
      links,
      index,
      moduleCounts: {
        works: { count: pendingTotal > 0 ? pendingTotal : groups.works.length, zh: pendingTotal > 0 ? '项待处理' : '个中枢入口', en: pendingTotal > 0 ? 'pending' : 'hubs' },
        concepts: { count: pluginCount || '—', zh: '插件与技能', en: 'ext' },
        methods: { count: soulMeta?.unread_gaps ?? 0, zh: '未读断档', en: 'gaps' },
        ideas: { count: rows.length || 1, zh: '历史会话', en: 'items' },
        drafts: { count: groups.drafts.length, zh: '配置入口', en: 'prefs' },
        agents: { count: groups.agents.length, zh: '设备与活动', en: 'devices' },
      },
    };
  }, [rows, catalog, soulMeta, pendingTotal, sessionId, devMode, preferences]);

  const home = () => setView(WORKSPACE);
  const openRoom = () => {
    if (room) { setView(ROOM); return; }
    navigation.openRoom(() => setView(ROOM));
  };
  const toModule = useCallback((mod, sub) => {
    setNavSeq(n => n + 1);
    if (!sub) {
      selectGraphFocus({ mod, sel: null });
      return;
    }
    const selMap = {
      works: { triage: 'works:triage', todos: 'works:todos', matters: 'works:matters', notices: 'works:notices' },
      methods: {
        qq: 'methods:qq',
        wechat: 'methods:wechat',
        policies: 'methods:policies',
        discoveries: 'methods:discoveries',
        trash: 'methods:trash',
        health: 'methods:health',
        gaps: 'methods:health',
        roster: 'methods:roster',
      },
      ideas: { persona: 'ideas:persona', diary: 'ideas:diary', memory: 'ideas:memory' },
      concepts: { 'soul-preset': 'concepts:soul-preset', senses: 'concepts:senses' },
      drafts: {
        models: 'drafts:models',
        owner: 'drafts:owner',
        urgent: 'drafts:urgent',
        capture: 'drafts:capture',
        soul: 'drafts:soul',
        space: 'drafts:space',
        system: 'drafts:system',
      },
      agents: {
        notifications: 'agents:notifications',
        activities: 'agents:activities',
      },
    };
    const sel = selMap[mod]?.[sub] || `${mod}:${sub}`;
    selectGraphFocus({ mod, sel });
  }, [selectGraphFocus]);
  const summary = dest => dest === 'chat'
    ? setView({ ...CHAT, panel: 'tray' })
    : dest === 'works'
      ? toModule('works', 'notices')
      : dest === 'triage'
        ? toModule('works', 'triage')
        : toModule(dest);
  const [reduced, setReduced] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false,
  );
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = e => setReduced(Boolean(e?.matches ?? mq.matches));
    setReduced(mq.matches);
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    mq.addListener?.(onChange);
    return () => mq.removeListener?.(onChange);
  }, []);
  const origin = chat ? '对话流' : room ? '小屋' : MODULES.find(m => m.id === focus.mod)?.title || '空间';
  const atRoot = !suspended && !panel && !focus.mod && !chat && !room;
  const backLabel = atRoot ? '← 返回 DSH' : '← 返回' +
    (paletteOpen ? ({ agents: '助手运行状态', dev: '开发者与诊断', prompts: '快捷提问' }[overlay] || origin)
      : overlay || (panel && panel !== 'tray') || focus.sel || inspectorOpen ? origin : '空间');
  function back() {
    if (paletteOpen) return togglePalette();
    if (!overlay && room && roomLayer.current?.()) return;
    if (agentsOverlay) {
      const cancel = root.current.querySelector('[data-agent-cancel]');
      if (cancel) { cancel.click(); return; }
    }
    if (overlay) closeOverlay();
    else if (panel && panel !== 'tray') setPanel(null);
    else if (root.current?.querySelector('[data-inspector-back]')) {
      root.current.querySelector('[data-inspector-back]').click();
    }
    else if (focus.sel) toModule(focus.mod);
    else if (atRoot) void onExit();
    else home();
  }
  const tabs = [['空间', home], ['对话', () => setView(CHAT)], ['小屋', openRoom]];

  useLayoutEffect(() => {
    if (!devMode) {
      setChatRaw(false);
      if (overlay === 'dev') showOverlay(null);
    }
  }, [devMode, overlay]);

  useEffect(() => {
    if (focus.mod !== 'methods' || !focus.sel || chat || room) setInspectorOpen(false);
  }, [focus.mod, focus.sel, chat, room]);

  // DF-052: Sync 02 对话 clean reading mode attribute on the main Soul frame, hide confirmed pure-context
  // step process groups ([data-step-process]), and classify turn-triggers strictly from authoritative
  // backend source kinds (soul-timeline.ts trigger_origins) so genuine user messages are never hidden.
  useLayoutEffect(() => {
    const frame = root.current?.closest('[data-conversation-content]');
    if (!frame || !chat) return;
    frame.setAttribute('data-vizor-chat-raw', effectiveChatRaw ? 'on' : 'off');
    return () => frame.removeAttribute('data-vizor-chat-raw');
  }, [chat, effectiveChatRaw]);

  useEffect(() => {
    if (!chat) return;
    const frame = root.current?.closest('[data-conversation-content]');
    if (!frame) return;
    const isOwn = el => el?.closest?.('[data-conversation-content]') === frame;
    const scroller = [...frame.querySelectorAll('[data-conversation-scroll]')].find(isOwn);
    if (!scroller) return;

    const lockedButtons = new Map();
    let programmatic = false;
    const lockHumanHeader = btn => {
      if (!btn || lockedButtons.has(btn)) return;
      const origTab = btn.getAttribute('tabindex');
      const guard = e => {
        if (programmatic) return;
        e.preventDefault();
        e.stopImmediatePropagation();
      };
      btn.setAttribute('tabindex', '-1');
      btn.addEventListener('click', guard, true);
      lockedButtons.set(btn, { origTab, guard });
    };
    const unlockHumanHeader = btn => {
      const rec = lockedButtons.get(btn);
      if (!rec) return;
      btn.removeEventListener('click', rec.guard, true);
      if (rec.origTab === null) btn.removeAttribute('tabindex');
      else btn.setAttribute('tabindex', rec.origTab);
      lockedButtons.delete(btn);
    };
    const toggleBtn = btn => {
      if (!btn) return;
      programmatic = true;
      try { btn.click(); } finally { programmatic = false; }
    };
    const restoreAll = () => {
      for (const btn of [...lockedButtons.keys()]) unlockHumanHeader(btn);
      for (const sec of scroller.querySelectorAll('section[data-turn-trigger]')) {
        if (!isOwn(sec)) continue;
        if (sec.dataset.vzAutoExpanded === '1') {
          const btn = sec.querySelector(':scope > button[aria-expanded="true"]');
          if (btn) toggleBtn(btn);
        }
        delete sec.dataset.vzAutoExpanded;
        delete sec.dataset.vzTriggerRole;
      }
      for (const el of scroller.querySelectorAll('[data-step-process][data-vz-context-only], [data-chat-flow-kind="turn-process"][data-vz-context-only]')) {
        if (isOwn(el)) delete el.dataset.vzContextOnly;
      }
    };

    if (effectiveChatRaw) {
      restoreAll();
      return;
    }

    let alive = true;
    let fetchCtrl = null;
    let lastFetchAt = 0;
    let trailingFetchTimer = 0;
    let lastUnmatchedSig = '';
    let unmatchedEpoch = 0;
    let pendingSyncSig = '';
    let pendingSyncEpoch = 0;
    let inFlightSyncSig = null;
    let inFlightEpoch = -1;
    let lastSyncedUnmatchedSig = '';
    const originsByTime = new Map();
    let disambigExpanded = new WeakSet();
    const pureContextLabelRe = /^(?:已注入上下文|Injected context)(?:\s*[×x]\s*\d+|\s*\(\d+\))?$/i;

    const visibleText = node => {
      if (!node) return '';
      if (node.nodeType === 3) return node.nodeValue || '';
      if (node.nodeType !== 1 || node.getAttribute('aria-hidden') === 'true' || node.hidden) return '';
      let out = '';
      for (const ch of node.childNodes) out += ' ' + visibleText(ch);
      return out;
    };

    const loadOrigins = async (force = false, syncSig = '', reqEpoch = unmatchedEpoch) => {
      if (!alive) return;
      if (
        !force &&
        syncSig &&
        (syncSig === lastSyncedUnmatchedSig || (syncSig === inFlightSyncSig && reqEpoch === inFlightEpoch))
      ) {
        return;
      }
      const now = Date.now();
      const elapsed = now - lastFetchAt;
      if (!force && elapsed < 800) {
        if (syncSig) {
          pendingSyncSig = syncSig;
          pendingSyncEpoch = reqEpoch;
        }
        if (!trailingFetchTimer && alive) {
          trailingFetchTimer = window.setTimeout(() => {
            trailingFetchTimer = 0;
            const nextSig = pendingSyncSig;
            const nextEpoch = pendingSyncEpoch;
            pendingSyncSig = '';
            if (alive) void loadOrigins(true, nextSig, nextEpoch);
          }, Math.max(20, 800 - elapsed));
        }
        return;
      }
      if (trailingFetchTimer) {
        clearTimeout(trailingFetchTimer);
        trailingFetchTimer = 0;
      }
      pendingSyncSig = '';
      lastFetchAt = now;
      fetchCtrl?.abort();
      const ctrl = (fetchCtrl = new AbortController());
      inFlightSyncSig = syncSig || null;
      inFlightEpoch = reqEpoch;
      try {
        const snap = await requestDafeiyu(
          'soul-chat',
          undefined,
          AbortSignal.any([ctrl.signal, AbortSignal.timeout(10000)]),
        );
        if (!alive || ctrl.signal.aborted) return;
        if (snap?.session_id && sessionId && snap.session_id !== sessionId) return;
        originsByTime.clear();
        disambigExpanded = new WeakSet();
        for (const item of snap?.trigger_origins || []) {
          if (!item?.at || !item?.role) continue;
          const list = originsByTime.get(item.at) || [];
          list.push(item);
          originsByTime.set(item.at, list);
        }
        if (syncSig && syncSig === lastUnmatchedSig && reqEpoch === unmatchedEpoch) {
          lastSyncedUnmatchedSig = syncSig;
        }
        scheduleClassify();
      } catch {
        if (alive && !ctrl.signal.aborted && syncSig && syncSig === lastUnmatchedSig && reqEpoch === unmatchedEpoch) {
          lastSyncedUnmatchedSig = syncSig;
        }
      } finally {
        if (fetchCtrl === ctrl) {
          inFlightSyncSig = null;
          inFlightEpoch = -1;
        }
      }
    };

    const classify = (skipFetch = false) => {
      if (!alive) return;
      const unmatchedEntries = new Set();

      // 1) Classify turn-triggers strictly by authoritative backend source kinds (never fuzzy text regex).
      //    Count owned DOM triggers per millisecond so same-ms staggered arrivals trigger a fresh sync
      //    and never misclassify an unrecorded or late-arriving trigger.
      const triggerItems = [];
      const domCountByTime = new Map();
      for (const row of scroller.querySelectorAll('[data-chat-flow-kind="turn-trigger"]')) {
        if (!isOwn(row)) continue;
        const sec = row.querySelector('section[data-turn-trigger]');
        if (!sec || !isOwn(sec)) continue;
        const btn = sec.querySelector(':scope > button[aria-expanded]');
        if (!btn) continue;
        const timeIso = btn.querySelector('time')?.getAttribute('dateTime') || '';
        triggerItems.push({ sec, btn, timeIso });
        if (timeIso) domCountByTime.set(timeIso, (domCountByTime.get(timeIso) || 0) + 1);
      }

      for (const { sec, btn, timeIso } of triggerItems) {
        const candidates = timeIso ? originsByTime.get(timeIso) : null;
        const domCount = timeIso ? domCountByTime.get(timeIso) || 0 : 0;
        if (!candidates || !candidates.length || domCount > candidates.length) {
          if (timeIso) unmatchedEntries.add(`${timeIso}#${domCount}/${candidates?.length || 0}`);
          unlockHumanHeader(btn);
          if (sec.dataset.vzAutoExpanded === '1') {
            if (btn.getAttribute('aria-expanded') === 'true') toggleBtn(btn);
            delete sec.dataset.vzAutoExpanded;
          }
          delete sec.dataset.vzTriggerRole;
          continue;
        }
        const distinctRoles = new Set(candidates.map(c => c.role));
        let role = distinctRoles.size === 1 ? candidates[0].role : null;

        if (!role) {
          const controlsId = btn.getAttribute('aria-controls');
          const body = (controlsId && document.getElementById(controlsId)) || sec.querySelector(':scope > div');
          if (!body) {
            if (btn.getAttribute('aria-expanded') === 'false' && !disambigExpanded.has(sec)) {
              disambigExpanded.add(sec);
              sec.dataset.vzAutoExpanded = '1';
              toggleBtn(btn);
            }
            continue;
          }
          const contentNode =
            body.querySelector('[data-context-text]') ||
            (body.children.length >= 2 ? body.children[1] : null);
          const sig = triggerTextSig(contentNode?.textContent || '');
          const matchedList = candidates.filter(c => c.text_sig && c.text_sig === sig);
          const matchedRoles = new Set(matchedList.map(c => c.role));
          // If signature still maps to multiple conflicting roles (e.g. system & human with identical text in same ms),
          // NEVER hide — preserve natively as 'event'!
          role = matchedRoles.size === 1 ? [...matchedRoles][0] : 'event';
          if (role !== 'human' && sec.dataset.vzAutoExpanded === '1' && btn.getAttribute('aria-expanded') === 'true') {
            toggleBtn(btn);
            delete sec.dataset.vzAutoExpanded;
          }
        }

        if (sec.dataset.vzTriggerRole !== role) sec.dataset.vzTriggerRole = role;
        if (role === 'human') {
          lockHumanHeader(btn);
          if (btn.getAttribute('aria-expanded') === 'false') {
            sec.dataset.vzAutoExpanded = '1';
            toggleBtn(btn);
          }
        } else {
          unlockHumanHeader(btn);
        }
      }

      // 2) Classify real DSH 0.3.0-rc.5 step process groups ([data-step-process] + [data-process-activity])
      //    so pure context-injection groups hide cleanly while tool/thinking/mixed/failed groups ALWAYS stay visible.
      for (const group of scroller.querySelectorAll('[data-step-process]')) {
        if (!isOwn(group)) continue;
        const headerBtn = [...group.querySelectorAll('button[data-process-activity]')].find(
          b => isOwn(b) && b.closest('[data-step-process]') === group,
        );
        const content = [...group.querySelectorAll('[data-step-process-content]')].find(
          c => isOwn(c) && c.closest('[data-step-process]') === group,
        );
        const members = content
          ? [...content.children].filter(el => isOwn(el) && !el.hidden)
          : [];
        const headerActivity = headerBtn?.getAttribute('data-process-activity') || '';
        const headerLabel = headerBtn ? visibleText(headerBtn).replace(/\s+/g, ' ').trim() : '';
        const headerIsPureContext = Boolean(headerBtn && headerActivity === 'context' && pureContextLabelRe.test(headerLabel));
        const membersArePureContext =
          members.length === 0 ||
          members.every(el => {
            const k = el.dataset?.chatFlowKind;
            return k === 'context' || k === 'system-prompt';
          });
        const contextOnly = headerBtn
          ? headerIsPureContext && membersArePureContext
          : members.length > 0 && membersArePureContext;
        if (contextOnly) {
          if (group.dataset.vzContextOnly !== '1') group.dataset.vzContextOnly = '1';
        } else if (group.dataset.vzContextOnly) {
          delete group.dataset.vzContextOnly;
        }
      }

      // 3) Only hide a top-level turn-process row if its entire visible text is strictly pure context-injection.
      for (const row of scroller.querySelectorAll('[data-chat-flow-kind="turn-process"]')) {
        if (!isOwn(row)) continue;
        const text = visibleText(row).replace(/\s+/g, ' ').trim();
        const contextOnly = Boolean(text && pureContextLabelRe.test(text));
        if (contextOnly) {
          if (row.dataset.vzContextOnly !== '1') row.dataset.vzContextOnly = '1';
        } else if (row.dataset.vzContextOnly) {
          delete row.dataset.vzContextOnly;
        }
      }

      const unmatchedSig = [...unmatchedEntries].sort().join('|');
      if (unmatchedSig !== lastUnmatchedSig) {
        lastUnmatchedSig = unmatchedSig;
        unmatchedEpoch += 1;
      }
      if (!unmatchedSig) {
        lastSyncedUnmatchedSig = '';
        pendingSyncSig = '';
        if (trailingFetchTimer) {
          clearTimeout(trailingFetchTimer);
          trailingFetchTimer = 0;
        }
      } else if (!skipFetch && unmatchedSig !== lastSyncedUnmatchedSig) {
        void loadOrigins(false, unmatchedSig, unmatchedEpoch);
      }
    };

    let queued = false;
    const scheduleClassify = () => {
      if (queued || !alive) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        classify();
      });
    };

    const onSync = () => {
      unmatchedEpoch += 1;
      lastSyncedUnmatchedSig = '';
      void loadOrigins(true, lastUnmatchedSig, unmatchedEpoch);
    };
    classify(true);
    void loadOrigins(true, lastUnmatchedSig, unmatchedEpoch);
    const mo = new MutationObserver(() => scheduleClassify());
    mo.observe(scroller, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['data-process-activity', 'aria-expanded', 'hidden'],
    });
    window.addEventListener('dafeiyu:soul-session-updated', onSync);
    return () => {
      alive = false;
      if (trailingFetchTimer) clearTimeout(trailingFetchTimer);
      fetchCtrl?.abort();
      mo.disconnect();
      window.removeEventListener('dafeiyu:soul-session-updated', onSync);
      restoreAll();
    };
  }, [chat, effectiveChatRaw, sessionId]);

  function handleKey(e, roomDocument) {
    const frame = root.current?.closest('[data-conversation-content]');
    if (isComposingKey(e) || e.defaultPrevented || !frame || !navigation.isMain(frame) ||
        frame.dataset.conversationSession !== sessionId || !frame.hasAttribute('data-dafeiyu-soul-frame') ||
        !frame.getClientRects().length || document.querySelector('.vizor-boot-layer,#dafeiyu-room-transition')) return;
    const target = e.target === window || e.target === document ? document.activeElement : e.target;
    if (target?.closest?.(':is(header, [data-slot="conversation.header"], [data-slot-factory="conversation.header"]):has(~ :is([data-conversation-content], [data-slot="conversation.content"], [data-slot-factory="conversation.content"]))')) return;
    const owner = target?.closest?.('[data-conversation-content]');
    if (roomDocument && room && roomDocument === root.current.querySelector('.vz-room iframe')?.contentDocument) {
      if (owner) return;
    } else if (owner ? owner !== frame : target !== document.body) return;
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
      if (!e.repeat) togglePalette();
    } else if (e.key === 'Escape' && !atRoot) {
      if (e.target?.closest?.('[data-composer-seat]')?.querySelector('[role="menu"],[role="listbox"],[aria-expanded=true]')) return;
      if (!e.repeat) !suspended && panel === 'tray' ? setPanel(null) : back();
    } else return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  useEffect(() => {
    window.addEventListener('keydown', handleKey, true);
    return () => window.removeEventListener('keydown', handleKey, true);
  });
  async function fill(text) {
    try { setNotice((await fillComposer(root.current, text)).message || ''); }
    catch (err) { setError(err); }
  }
  const fillRef = useRef(fill);
  fillRef.current = fill;
  const chatRef = useRef(chat);
  chatRef.current = chat;
  const promptRaf = useRef([]);
  const promptSeq = useRef(0);
  const cancelPendingPrompt = useCallback(() => {
    promptSeq.current += 1;
    for (const id of promptRaf.current) cancelAnimationFrame(id);
    promptRaf.current = [];
  }, []);
  useEffect(() => {
    if (!chat) cancelPendingPrompt();
  }, [chat, cancelPendingPrompt]);
  useEffect(() => cancelPendingPrompt, [cancelPendingPrompt]);
  const openChatWithPrompt = useCallback(text => {
    cancelPendingPrompt();
    const token = ++promptSeq.current;
    setView(CHAT);
    const id1 = requestAnimationFrame(() => {
      if (!chatRef.current || promptSeq.current !== token) return;
      const id2 = requestAnimationFrame(() => {
        if (!chatRef.current || promptSeq.current !== token) return;
        promptRaf.current = [];
        void fillRef.current(text);
      });
      promptRaf.current = [id2];
    });
    promptRaf.current = [id1];
  }, [setView, cancelPendingPrompt]);
  const goRef = useRef(null);
  const renderDetail = useCallback(node => {
    if (!node?.id) return null;
    const paused = suspended || chat || room;
    if (node.id.startsWith('works:')) {
      const sub = node.id.slice(6);
      return {
        key: 'pane:works',
        content: (
          <InboxWorkspace
            embedded
            sub={sub}
            onSubChange={next => toModule('works', next)}
            paused={paused}
            onChatPrompt={openChatWithPrompt}
          />
        ),
      };
    }
    if (node.id.startsWith('methods:')) {
      const key = node.id.slice(8);
      const platformLock = key === 'qq' ? 'qq' : key === 'wechat' ? 'wechat' : null;
      const sub = key === 'qq' || key === 'wechat' ? 'policies' : key;
      return {
        key: 'pane:methods',
        content: (
          <ChannelsWorkspace
            embedded
            sub={sub}
            platformLock={platformLock}
            onSubChange={next => toModule('methods', next)}
            paused={paused}
            navSeq={navSeq}
            onInspectorChange={setInspectorOpen}
          />
        ),
      };
    }
    if (node.id === 'ideas:persona' || node.id === 'ideas:diary' || node.id === 'ideas:memory') {
      return {
        key: 'pane:persona',
        content: <PersonaWorkspace section={node.id.slice(6)} paused={paused} soulMeta={soulMeta} />,
      };
    }
    if (node.id === 'concepts:senses' || node.id === 'concepts:soul-preset') {
      return {
        key: 'pane:' + node.id,
        content: (
          <PersonaWorkspace
            section={node.id.slice(9)}
            paused={paused}
            soulMeta={soulMeta}
            onOpenSoulSettings={() => toModule('drafts', 'soul')}
          />
        ),
      };
    }
    if (
      node.id === 'drafts:models' ||
      node.id === 'drafts:owner' ||
      node.id === 'drafts:urgent' ||
      node.id === 'drafts:capture' ||
      node.id === 'drafts:soul' ||
      node.id === 'drafts:space' ||
      node.id === 'drafts:system'
    ) {
      const sub = node.id.slice(7);
      const isSystem = sub === 'system';
      return {
        key: 'pane:drafts',
        content: (
          <>
            <SettingsWorkspace
              section={sub}
              hidden={isSystem}
              paused={paused || isSystem}
              spacePrefs={spacePrefs}
              updateSpacePrefs={updatePrefs}
              boot={boot}
              muted={muted}
              onOpenPersona={next => toModule('ideas', next)}
              onOpenDevDrawer={() => showOverlay('dev')}
            />
            {isSystem && <SystemWorkspace paused={paused} />}
          </>
        ),
      };
    }
    if (node.id === 'agents:notifications' || node.id === 'agents:activities') {
      return {
        key: 'pane:agents',
        content: (
          <DevicesWorkspace
            sub={node.id.slice(7)}
            paused={paused}
            onOpenSystem={() => toModule('drafts', 'system')}
          />
        ),
      };
    }
    return null;
  }, [suspended, chat, room, openChatWithPrompt, navSeq, soulMeta, toModule, spacePrefs, updatePrefs, boot, muted, showOverlay]);
  async function go(action) {
    setError(null);
    if (paletteOpen) togglePalette();
    if (action === 'workspace') return home();
    if (action === 'chat') return setView(CHAT);
    if (action === 'room') return openRoom();
    if (action.startsWith('module:')) {
      const [, mod, sub] = action.split(':');
      return toModule(mod, sub);
    }
    if (action === 'left') return updatePrefs({ showLeftRail: !spacePrefs.showLeftRail });
    if (action === 'right') return updatePrefs({ showRightRail: !spacePrefs.showRightRail });
    if (action === 'sound') return boot.setMuted(!muted);
    if (action === 'toggleDev') return setDevMode(!devMode);
    if (action === 'diary') return toModule('ideas', 'diary');
    if (action === 'prompts' || (devMode && action === 'dev')) return showOverlay(action);
    if (devMode && action === 'native') return onDisableSkin();
    if (devMode && action === 'replay') {
      showOverlay(null);
      root.current.querySelector('[data-vizor-dev-trigger]')?.focus();
      return boot.play(true);
    }
    try {
      await navigate(action);
      if (action === 'session:' + sessionId) setView(CHAT);
    } catch (err) { setError(err); }
  }
  goRef.current = go;
  return (
    <div ref={root} className="vizor-shell" data-dafeiyu-vizor-shell="1">
      <header className="vizor-header">
        <div className="vizor-entry">
          <button type="button" className="vizor-skin-toggle" onClick={back}>{backLabel}</button>
          <button type="button" className="vizor-brand" onClick={home}>
            <VizorMark /><span>大肥鱼 <small>/ SOUL</small></span>
          </button>
        </div>
        <nav aria-label="Soul 空间导航">
          {tabs.map(([name, goTo], i) =>
            <button key={name} type="button" className={i === activeNav ? 'active' : ''}
              aria-current={i === activeNav ? 'page' : undefined} onClick={goTo}>
              <span className="vz-nav-number">0{i + 1}</span>{name}
            </button>)}
        </nav>
        <div className="vizor-header-actions">
          <button className="vizor-skin-toggle" title={`搜索与指令 (${shortcut})`} data-vizor-search="1"
            onClick={togglePalette}>搜索　{shortcut}</button>
          {soulMeta?.mood_label && (
            <span className="vizor-soul-mood-chip" title="大肥鱼当前心情与精力">
              <i aria-hidden="true" />
              {soulMeta.mood_label}{soulMeta.energy != null ? ` · 精力 ${soulMeta.energy}` : ''}
            </span>
          )}
          <button type="button" className="vizor-skin-toggle vizor-agents-toggle"
            aria-expanded={agentsOverlay} onClick={() => showOverlay(agentsOverlay ? null : 'agents')} title="查看助理和派出的助手">
            <span aria-hidden="true">● </span>{agentFeed.inflight ? agentFeed.inflight + ' 个助手忙碌' : agentFeed.mainRunning ? '主助理处理中' : '助手空闲'}
          </button>
          {soulMeta?.unread_urgent > 0 && <button className="vizor-skin-toggle vz-urgent" onClick={() => toModule('works', 'notices')}>
            ● {soulMeta.unread_urgent} 条提醒</button>}
          {chat && !suspended && devMode && (
            <button
              type="button"
              className={`vizor-skin-toggle vz-chat-raw-toggle ${effectiveChatRaw ? 'active' : ''}`}
              data-vizor-chat-raw-toggle="1"
              aria-pressed={effectiveChatRaw}
              onClick={() => setChatRaw(v => !v)}
              title="切换是否显示底层上下文注入与系统提示"
            >
              {effectiveChatRaw ? '底层·开' : '底层'}
            </button>
          )}
          {devMode && <button className="vizor-skin-toggle" data-vizor-dev-trigger="1" onClick={() => showOverlay('dev')}>DEV</button>}
        </div>
      </header>

      <div className="vizor-scene">
        {room ? <RoomStage panel={panel} setPanel={setPanel} onKey={handleKey} devMode={devMode} roomLayer={roomLayer}
          sessionId={sessionId} companion={companion} setCompanion={setCompanion}
          onChat={() => {
            setView({ ...CHAT, roomReply: companion?.reply });
            window.dispatchEvent(new Event('dafeiyu:soul-session-updated'));
          }}/> :
          <Home suspended={suspended} chat={chat} activeState={agentFeed.mainRunning ? 'thinking' : 'idle'}
            onSummary={summary} spacePrefs={spacePrefs} soulMeta={soulMeta} graph={graph} renderDetail={renderDetail}
            focus={focus} setFocus={selectGraphFocus} onAction={n => go(n.action)} currentSessionId={sessionId} reduced={reduced}/>}
        {agentsOverlay && <AgentView feed={agentFeed} onClose={closeOverlay} devMode={devMode} reduced={reduced} origin={origin}/>}
      </div>
      {!room && !chat && !focus.mod && !suspended && <SpaceTools prompts={spacePrefs.quickPrompts} devMode={devMode}
        voice={panel === 'voice'} toggle={() => setPanel(panel ? null : 'voice')} fill={fill}/>}
      {chat && !suspended && view.roomReply && <div className="vz-glass vz-room-sync" role="status">
        <span>小屋回复 · {view.roomReply}</span><button aria-label="收起小屋回复" onClick={() => setView(CHAT)}>×</button>
      </div>}
      {chat && <ChatTray paused={suspended} initialExpanded={panel === 'tray'} onExpand={onExpand}
        onWorks={() => toModule('works', 'todos')} fill={fill}/>}
      {paletteOpen && <CommandPalette onClose={togglePalette} execute={go} devMode={devMode}
        rows={rows} preferences={preferences}/>}
      {overlay === 'prompts' && <PromptEditor prompts={spacePrefs.quickPrompts} onClose={closeOverlay}
        onSave={quickPrompts => { updatePrefs({ quickPrompts }); closeOverlay(); }}/>}
      {overlay === 'diary' && <Diary onClose={closeOverlay}/>}
      {overlay === 'dev' && devMode && <DevDrawer onClose={closeOverlay} onClean={() => go('toggleDev')}
        replay={() => go('replay')} native={() => go('native')} diagnostics={() => { closeOverlay(); toModule('drafts', 'system'); }}/>}
      {error && <div className="vizor-notice"><InlineAlert source="空间操作" rawError={error}
        message="暂时无法完成这项操作。" onDismiss={() => setError(null)}/></div>}
      {notice && <div className="vizor-notice" role="status">{notice}<button onClick={() => setNotice('')}>×</button></div>}
    </div>
  );
}
