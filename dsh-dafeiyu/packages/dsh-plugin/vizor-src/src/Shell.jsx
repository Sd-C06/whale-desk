import React, { useState, useMemo, useEffect, useCallback } from 'react';
import { Home } from './Home';
import { Library } from './Library';
import { MODULES } from './graph';
import { useGraphLayout } from './useGraphLayout';
import { AgentView } from './AgentView';
import { useLiveAgentFeed } from './agentLive';
import { apiUrl, CONFIG } from './config';

const BUILTIN_SCOPE = /^@(deepseek-ai)\//;
const EMPTY_ENTRIES = [];
const HUB_FOCUS = { mod: null, sel: null };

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
  entries = EMPTY_ENTRIES,
  loadPlugins,
  soulMeta,
  onOpenWorkbenchTab,
  onOpenChat,
  onDisableSkin,
  onBranchChange,
}) {
  const [focus, setFocus] = useState(HUB_FOCUS);
  const [agentsOverlay, setAgentsOverlay] = useState(false);
  const agentFeed = useLiveAgentFeed(sessionId, agentService);
  const branchOpen = !!focus.mod || agentsOverlay;

  useEffect(() => {
    onBranchChange?.(branchOpen);
  }, [branchOpen, onBranchChange]);

  const activeNav = !branchOpen ? 'workspace' : null;
  const selectGraphFocus = useCallback((next) => {
    setAgentsOverlay(false);
    setFocus(next);
  }, []);
  const [error, setError] = useState('');
  const [dock, setDock] = useState(false);
  const [lib, setLib] = useState(null);
  const [catalog, setCatalog] = useState({ skills: null, plugins: null });

  // Fetch installed skills & plugins from host/client APIs with graceful fallbacks
  useEffect(() => {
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
  }, [loadPlugins]);

  useEffect(() => {
    if (!dock && !lib && !agentsOverlay) return;
    const close = (e) => {
      if (e.key === 'Escape') {
        setDock(false);
        setLib(null);
        setAgentsOverlay(false);
      }
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [dock, lib, agentsOverlay]);

  const rowCandidates = Object.entries(sessions?.byId || {}).map(([id, row]) => ({
    id: row?.id || row?.sessionId || id,
    title: row?.title,
    displayTitle: row?.displayTitle,
    cwd: row?.cwd,
  }));
  const rowKey = JSON.stringify(rowCandidates);
  const rows = useMemo(() => rowCandidates, [rowKey]);

  const panelEntries = useMemo(
    () => entries.map((e) => ({ ...e, id: e.id || e.key })).filter((e) => typeof e.id === 'string' && e.id.length > 0),
    [entries],
  );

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
            p.displayName || p.name || '未命名插件',
            p.description || '已安装插件。',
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
            skillCopy(s)[0],
            skillCopy(s)[1],
            'native:skills',
            {
              originalName: s.name,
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
      // 1. 活动大黑板
      works: [
        ['board-main', '打开活动大黑板', '查看今日事项、待确认冲突、我的待办与桌面提醒。', 'dfy-tab:1', { tag: pendingTotal > 0 ? `待处理 ${pendingTotal}` : '核心台账', actionLabel: '进入活动大黑板', instantAction: true }],
        ['board-chat', '工作台 Soul 对话', '进入大肥鱼工作台对话页查看主动卡片、受控拟稿与工具轨迹。', 'dfy-tab:0', { tag: '对话面板', actionLabel: '打开工作台对话', instantAction: true }],
        ['board-usage', '用量与投递账本', '查看今日 Token 账本、缓存命中率与 ClawBot 投递回执。', 'dfy-tab:4', { tag: '账本', actionLabel: '查看用量账本', instantAction: true }],
        ['board-dock', '拓展坞 (Dock)', '查看全部已注册 DSH 侧栏面板与快捷入口。', 'dock', { tag: '快捷坞', actionLabel: '打开拓展坞', instantAction: true }],
      ],
      // 2. 插件与技能（含 Soul 专属 Preset 说明）
      concepts: [
        ['soul-preset', `Soul 隔离预设 · ${soulMeta?.preset_id || 'dafeiyu-soul'}`, '支持在 soul-preset-plugins.json 挂载仅对 Soul 生效的插件，普通工作会话完全隔离。', 'dfy-tab:6:soul', { tag: '会话隔离', actionLabel: '前往 Soul 设置' }],
        ...pluginItems,
        ...skillItems,
      ],
      // 3. 消息采集
      methods: [
        ['capture-policies', '会话与采集管理', '配置 QQ / 微信群提取档位、新发现确认、垃圾桶与黑名单同步。', 'dfy-tab:2', { tag: (soulMeta?.unread_gaps ?? 0) > 0 ? `未读断档 ${soulMeta.unread_gaps}` : '采集策略', actionLabel: '打开会话与采集', instantAction: true }],
        ['capture-roster', '人员名册', '查询多平台身份归并、确认群友与主人身份。', 'dfy-tab:3', { tag: '名册', actionLabel: '打开人员名册', instantAction: true }],
        ['capture-phone', '手机与活动', '查看备用机通知监听、华为手机实时画面与专职活动任务。', 'dfy-tab:5', { tag: '手机活动', actionLabel: '打开手机与活动', instantAction: true }],
      ],
      // 4. 活体记忆（含历史会话直达）
      ideas: [
        ['memory-hub', '活体记忆与人格锚点', '检索活体记忆、审批 #待核对 候选、运行记忆健康巡检与合并。', 'dfy-tab:6:soul', { tag: '活体记忆', actionLabel: '打开活体记忆', instantAction: true }],
        ...rows.slice(0, 12).map((s) => [
          String(s.id || s.sessionId),
          s.title || s.displayTitle || '未命名会话',
          s.cwd || '工作区会话',
          'session:' + String(s.id || s.sessionId),
          { tag: String(s.id || s.sessionId) === sessionId ? '当前 Soul' : '会话', actionLabel: '打开该会话' },
        ]),
      ],
      // 5. 设置中心
      drafts: [
        ['dfy-settings-soul', '大肥鱼 Soul 与模型设置', '配置 Soul 人格锚点、活体记忆、主动脉搏、工具权限与自定义供应商。', 'dfy-tab:6:soul', { tag: '大肥鱼设置', actionLabel: '打开 Soul 设置', instantAction: true }],
        ['dfy-settings-models', '模型路由与采集预算', '切换速记/统筹模型热路由、测试连通与预算档位。', 'dfy-tab:6:models', { tag: '模型路由', actionLabel: '打开模型设置', instantAction: true }],
        ['native-settings', 'DSH 原生应用设置', '打开 DeepSeek Harness 原生设置面板（外观、快捷键、基础配置）。', 'settings', { tag: 'DSH 原生', actionLabel: '打开原生设置', instantAction: true }],
        ['native-sidebar', '切换左侧导航栏', '展开或收起 DSH 左侧导航栏。', 'sidebar', { tag: '布局', actionLabel: '切换侧栏', instantAction: true }],
      ],
      // 6. 2K 卧室（兼多智能体监控入口）
      agents: [
        ['bedroom-panel', '进入 2K 动态卧室', '在工作台打开大肥鱼 2K 32fps 动态卧室、手账本、自定义行为与壁纸导出。', 'dfy-tab:7', { tag: soulMeta?.mood_label || '2K 卧室', actionLabel: '打开 2K 卧室', instantAction: true }],
        ['bedroom-popup', '新窗口独立卧室', '独立窗口打开大肥鱼 2K 卧室实时画面。', 'dfy-room-popup', { tag: '独立窗', actionLabel: '新窗口打开', instantAction: true }],
        ['bedroom-wallpaper', '纯净壁纸预览窗', '打开无 UI 纯净 2K 动态壁纸视图。', 'dfy-room-wallpaper', { tag: '壁纸模式', actionLabel: '打开壁纸窗', instantAction: true }],
        ['vizor-agents', '智能体实时运行图谱', '查看当前会话活跃工具、子智能体与执行拓扑（VIZOR AGENTS）。', 'vizor-agents', { tag: agentFeed.inflight ? `运行中 ${agentFeed.inflight}` : '实时监控', actionLabel: '打开智能体监控', instantAction: true }],
      ],
    };

    for (const m of MODULES) {
      for (const [id, title, body, action, ex] of groups[m.id]) {
        const n = add(m.id + ':' + id, m.kind, title, body, action, {
          ...(ex || {}),
          folder: 'f:' + m.id,
          post: { views: 0, saves: 0 },
          idea: { status: '活体记忆', priority: 'Soul' },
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
        ideas: { count: rows.length || 1, zh: '记忆与会话', en: 'items' },
        drafts: { count: groups.drafts.length, zh: '配置入口', en: 'prefs' },
        agents: { count: soulMeta?.energy != null ? soulMeta.energy : '2K', zh: soulMeta?.mood_label || '动态卧室', en: 'room' },
      },
    };
  }, [rows, catalog, agentFeed.inflight, soulMeta, pendingTotal, sessionId]);

  const layout = useGraphLayout(graph);

  const go = useCallback(
    async (action) => {
      setError('');
      if (action === 'dock') {
        setLib(null);
        setDock(true);
        return;
      }
      if (action === 'vizor-agents') {
        setDock(false);
        setLib(null);
        setFocus(HUB_FOCUS);
        setAgentsOverlay(true);
        return;
      }
      if (action === 'dfy-room-popup') {
        window.open('/api/dafeiyu/feiyu-room/room/index.html', '_blank', 'noopener');
        return;
      }
      if (action === 'dfy-room-wallpaper') {
        window.open('/api/dafeiyu/feiyu-room/room/index.html?mode=wallpaper', '_blank', 'noopener');
        return;
      }
      if (typeof action === 'string' && action.startsWith('dfy-tab:')) {
        const [, idxStr, section] = action.split(':');
        const idx = Number(idxStr);
        setDock(false);
        setFocus(HUB_FOCUS);
        setAgentsOverlay(false);
        onOpenWorkbenchTab?.(Number.isFinite(idx) ? idx : 1, section === 'soul' ? 'soul' : 'models');
        return;
      }
      if (action === 'skills' || action === 'plugins') {
        setDock(false);
        setLib(null);
        setFocus({ mod: 'concepts', sel: null });
        return;
      }
      if (typeof action !== 'string' || !action) {
        setError('该入口尚未注册可用导航目标。');
        return;
      }
      try {
        await navigate(action);
        setDock(false);
        if (action.startsWith('session:')) {
          setFocus(HUB_FOCUS);
          onOpenChat?.();
        }
      } catch (e) {
        setError(e?.message || String(e));
      }
    },
    [navigate, onOpenChat, onOpenWorkbenchTab],
  );

  const graphAction = useCallback((n) => go(n.action), [go]);
  const graphAbout = useCallback(
    () => setError('大肥鱼 Soul 空间 · 基于 vizor-community-ui (GPL-3.0-only) 作用域化集成，仅对 Soul 会话生效，工作会话零改动。'),
    [],
  );

  const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const soulName = soulMeta?.persona_name || CONFIG.brand.name;

  return (
    <div className="vizor-shell" data-dafeiyu-vizor-shell="1">
      <header className="vizor-header">
        <button type="button" className="vizor-brand" onClick={() => { setAgentsOverlay(false); setFocus(HUB_FOCUS); }}>
          <VizorMark />
          <span className="vizor-brand-wordmark">
            {soulName}<span className="vizor-brand-sub">/ SOUL</span>
            <small>{CONFIG.brand.tagline}</small>
          </span>
        </button>

        <nav
          aria-label="Soul 空间导航"
          style={{ '--nav-index': activeNav === 'workspace' ? 0 : 1 }}
        >
          <button
            type="button"
            className={activeNav === 'workspace' ? 'active' : ''}
            aria-current={activeNav === 'workspace' ? 'page' : undefined}
            onClick={() => { setAgentsOverlay(false); setFocus(HUB_FOCUS); }}
          >
            <span className="vn-index" aria-hidden="true">01</span>
            <span className="vn-copy">
              <span>空间总览</span>
              <small>SOUL HUB</small>
            </span>
            <span className="vn-node" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() => {
              setAgentsOverlay(false);
              setFocus(HUB_FOCUS);
              onOpenChat?.();
            }}
          >
            <span className="vn-index" aria-hidden="true">02</span>
            <span className="vn-copy">
              <span>对话流</span>
              <small>CONVERSATION</small>
            </span>
            <span className="vn-node" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() => {
              setAgentsOverlay(false);
              setFocus(HUB_FOCUS);
              onOpenWorkbenchTab?.(1, 'models');
            }}
          >
            <span className="vn-index" aria-hidden="true">03</span>
            <span className="vn-copy">
              <span>大黑板</span>
              <small>WORKBENCH</small>
            </span>
            <span className="vn-node" aria-hidden="true" />
          </button>
        </nav>

        <div className="vizor-header-actions">
          {soulMeta?.mood_label && (
            <span className="vizor-soul-mood-chip" title="大肥鱼当前心情与精力">
              <i aria-hidden="true" />
              {soulMeta.mood_label}{soulMeta.energy != null ? ` · 精力 ${soulMeta.energy}` : ''}
            </span>
          )}
          <button
            type="button"
            className="vizor-skin-toggle"
            onClick={() => setAgentsOverlay((v) => !v)}
            title="打开多智能体实时运行图谱"
          >
            {agentsOverlay ? '返回光球' : '智能体'}
          </button>
          {onDisableSkin && (
            <button type="button" className="vizor-skin-toggle" onClick={onDisableSkin} title="临时切回 DSH 纯原生界面">
              原生视图
            </button>
          )}
        </div>
      </header>

      <div className="vizor-scene">
        <Home
          suspended={agentsOverlay}
          graph={graph}
          layout={layout}
          focus={agentsOverlay ? HUB_FOCUS : focus}
          setFocus={selectGraphFocus}
          onAction={graphAction}
          onDelete={undefined}
          currentSessionId={sessionId}
          onAbout={graphAbout}
          reduced={reduced}
        />
        {agentsOverlay && <AgentView feed={agentFeed} onClose={() => setAgentsOverlay(false)} reduced={reduced} />}
      </div>

      {dock && (
        <div className="vizor-dock-backdrop" onClick={() => setDock(false)}>
          <section className="vizor-dock-panel" role="dialog" aria-modal="true" aria-label="拓展坞" onClick={(e) => e.stopPropagation()}>
            <header>
              <div>
                <small>DAFEIYU / DOCK</small>
                <h2>拓展坞</h2>
              </div>
              <button type="button" autoFocus onClick={() => setDock(false)} aria-label="关闭拓展坞">
                ×
              </button>
            </header>
            <p>快速跳转大肥鱼中枢页签或 DSH 面板</p>
            <div className="vizor-dock-grid">
              <button type="button" onClick={() => go('dfy-tab:1')}><span>活动大黑板</span><span>↗</span></button>
              <button type="button" onClick={() => go('dfy-tab:7')}><span>2K 动态卧室</span><span>↗</span></button>
              <button type="button" onClick={() => go('dfy-tab:2')}><span>会话与采集</span><span>↗</span></button>
              <button type="button" onClick={() => go('dfy-tab:6:soul')}><span>活体记忆与 Soul 设置</span><span>↗</span></button>
              {panelEntries.map((e) => (
                <button type="button" key={e.id} onClick={() => go(e.id)}>
                  <span>{e.title || e.id}</span>
                  <span>↗</span>
                </button>
              ))}
              <button type="button" onClick={() => go('sidebar')}><span>切换侧边栏</span><span>↗</span></button>
              <button type="button" onClick={() => go('native:plugins')}><span>插件中心</span><span>↗</span></button>
              <button type="button" onClick={() => go('settings')}><span>应用设置</span><span>↗</span></button>
            </div>
          </section>
        </div>
      )}

      {lib && (
        <Library
          kind={lib}
          items={catalog[lib]}
          error={lib === 'skills' ? '技能清单暂时读取失败，请稍后重试' : '插件清单暂时读取失败，请稍后重试'}
          onClose={() => setLib(null)}
          onNative={async () => {
            try {
              await navigate('native:' + lib);
              setLib(null);
            } catch (e) {
              setError(e?.message || String(e));
            }
          }}
        />
      )}

      {error && (
        <div role="status" className="vizor-notice">
          <span>{error}</span>
          <button type="button" onClick={() => setError('')}>×</button>
        </div>
      )}
    </div>
  );
}
