/**
 * Soul-scoped VIZOR entry for @dafeiyu/dsh-plugin (adapted from vizor-community-ui, GPL-3.0-only).
 *
 * Strict Work / Soul Isolation guarantees:
 *  - Activates ONLY when `[data-conversation-content]` is visible AND its
 *    `data-conversation-session` matches Dafeiyu Soul's active `session_id`.
 *  - On ALL Work sessions (and any other DSH panel), returns `children` untouched,
 *    renders ZERO pills/overlays, and removes `html[data-dafeiyu-soul-vizor]` so
 *    ZERO VIZOR CSS rules apply anywhere outside Soul.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { VizorShell } from './Shell';
import { apiUrl } from './config';

const STYLE_ID = 'dafeiyu-soul-vizor-css';
const HTML_ATTR = 'data-dafeiyu-soul-vizor';
const activeTokens = new Set();

function syncHtmlVizorAttr() {
  if (typeof document === 'undefined') return;
  if (activeTokens.size > 0) {
    document.documentElement.setAttribute(HTML_ATTR, 'on');
  } else {
    document.documentElement.removeAttribute(HTML_ATTR);
  }
}

function setTokenActive(token, on) {
  if (on) activeTokens.add(token);
  else activeTokens.delete(token);
  syncHtmlVizorAttr();
}

function readSlotEntries(ctx, slotName) {
  try {
    const list =
      typeof ctx?.slots?.entriesOfSlot === 'function'
        ? ctx.slots.entriesOfSlot(slotName)
        : typeof ctx?.slots?.entries === 'function'
          ? ctx.slots.entries(slotName)
          : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function readSidebarPanels(ctx) {
  return readSlotEntries(ctx, 'sidebar.panellist')
    .map((entry) => entry?.options)
    .filter((o) => o && typeof o.id === 'string')
    .map((o) => ({
      id: o.id,
      title: typeof o.label === 'function' ? o.label() : typeof o.label === 'string' ? o.label : String(o.id),
    }));
}

function safeGetService(ctx, name, helpers) {
  try {
    const viaHelper = helpers?.getService?.(name);
    if (viaHelper !== undefined) return viaHelper;
  } catch {}
  try {
    const viaGet = typeof ctx?.get === 'function' ? ctx.get(name) : undefined;
    if (viaGet !== undefined) return viaGet;
  } catch {}
  try {
    return ctx?.[name];
  } catch {
    return undefined;
  }
}

async function loadInstalledBundles(ctx, helpers) {
  const manager = safeGetService(ctx, 'remote.pluginManager', helpers);
  if (!manager || typeof manager.listBundles !== 'function') {
    throw new Error('当前 dsh 未提供插件管理接口');
  }
  let result;
  try {
    result = await manager.listBundles({});
  } catch {
    result = await manager.listBundles();
  }
  if (!result?.ok || !Array.isArray(result.value)) {
    throw new Error('插件清单读取失败');
  }
  return result.value.filter((b) => b && b.installed !== false);
}

async function navigateAction(ctx, action, helpers) {
  if (typeof action !== 'string' || !action) throw new Error('无效导航目标');
  const target = action.startsWith('native:') ? action.slice(7) : action;

  if (target.startsWith('session:')) {
    const sid = target.slice(8);
    const ws = safeGetService(ctx, 'uiWorkspace', helpers);
    if (ws && typeof ws.openSession === 'function') {
      await ws.openSession(sid);
      return;
    }
    throw new Error('当前 dsh 未提供会话导航服务');
  }

  if (target === 'sidebar' || target === 'dock') {
    const layout = safeGetService(ctx, 'layout', helpers);
    if (layout && typeof layout.toggleSidebar === 'function') {
      layout.toggleSidebar();
      return;
    }
    throw new Error('当前 dsh 未提供侧边栏服务');
  }

  if (target === 'plugins') {
    const pluginNav = safeGetService(ctx, 'pluginNavigation', helpers);
    if (pluginNav && typeof pluginNav.openList === 'function') {
      pluginNav.openList();
      return;
    }
    const layout = safeGetService(ctx, 'layout', helpers);
    if (layout && typeof layout.selectPanel === 'function') {
      const panelEntry = readSidebarPanels(ctx).find((p) => /plugin/i.test(p.id));
      try {
        layout.selectPanel(panelEntry?.id || 'plugins');
        return;
      } catch {}
    }
  }

  if (target === 'settings' || target === 'plugins') {
    const settingsEntries = readSlotEntries(ctx, 'sidebar.settings');
    const storeEntry = settingsEntries.find((e) => e?.options?.store?.create);
    const shell = storeEntry?.options?.store?.create?.();
    if (shell?.actions?.open) {
      shell.actions.open();
      if (target === 'plugins' && typeof shell.actions.select === 'function') {
        shell.actions.select('plugins');
      }
      return;
    }
    const btn = document.querySelector('[data-slot="sidebar.settings"] button');
    if (btn) {
      btn.click();
      return;
    }
    throw new Error('请从左侧原生侧栏打开设置');
  }

  const layout = safeGetService(ctx, 'layout', helpers);
  if (layout && typeof layout.selectPanel === 'function') {
    const resolved = target === 'skills' ? 'skill-explorer' : target;
    try {
      layout.selectPanel(resolved);
      return;
    } catch {
      if (target === 'skills') {
        throw new Error('当前未安装独立技能面板插件，可在本地 ~/.dsh/skills 添加技能');
      }
      throw new Error(`未找到面板：${resolved}`);
    }
  }
  throw new Error('当前 dsh 未提供布局导航服务');
}

function useSessionsSnapshot(ctx, helpers) {
  const [svcTick, setSvcTick] = useState(0);
  useEffect(() => {
    const onReady = () => setSvcTick((n) => n + 1);
    window.addEventListener('dafeiyu:vizor-services-ready', onReady);
    return () => window.removeEventListener('dafeiyu:vizor-services-ready', onReady);
  }, []);
  const sessionsSvc = safeGetService(ctx, 'sessions', helpers);
  const [snap, setSnap] = useState(() => {
    try {
      return sessionsSvc?.list?.getSnapshot?.() || { byId: {}, phase: 'ready' };
    } catch {
      return { byId: {}, phase: 'ready' };
    }
  });

  useEffect(() => {
    const list = sessionsSvc?.list;
    if (!list || typeof list.subscribe !== 'function') return;
    const sync = () => {
      try {
        setSnap(list.getSnapshot());
      } catch {}
    };
    sync();
    return list.subscribe(sync);
  }, [sessionsSvc, svcTick]);

  return { snap, sessionsSvc };
}

function useSidebarPanels(ctx) {
  const [entries, setEntries] = useState(() => readSidebarPanels(ctx));

  useEffect(() => {
    if (!ctx?.slots?.subscribe) return;
    const sync = () => setEntries(readSidebarPanels(ctx));
    sync();
    return ctx.slots.subscribe('sidebar.panellist', sync);
  }, [ctx]);

  return entries;
}

function isElementVisible(el) {
  if (!el || !el.isConnected) return false;
  if (el.closest('[hidden]')) return false;
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden') return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

export function mountVizorCss(ctx) {
  if (typeof document === 'undefined' || typeof __VIZOR_CSS__ !== 'string') return;
  let styleEl = document.getElementById(STYLE_ID);
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = STYLE_ID;
    styleEl.textContent = __VIZOR_CSS__;
    document.head.appendChild(styleEl);
  }
  ctx?.effect?.(
    () => () => {
      activeTokens.clear();
      syncHtmlVizorAttr();
      document.getElementById(STYLE_ID)?.remove();
      document.querySelectorAll('[data-vizor-mode]').forEach((el) => el.removeAttribute('data-vizor-mode'));
    },
    'dafeiyu-soul-vizor: cleanup styles',
  );
}

export function createVizorHeroFrame(ctx, helpers) {
  return function DafeiyuSoulVizorFrame({ hero, children }) {
    const tokenRef = useRef({});
    const anchorRef = useRef(null);
    const [sessionId, setSessionId] = useState(undefined);
    const [visible, setVisible] = useState(true);
    const [soulMeta, setSoulMeta] = useState(null);
    const [skinEnabled, setSkinEnabled] = useState(() => {
      try {
        return localStorage.getItem('dafeiyu.soul.vizor.disabled') !== '1';
      } catch {
        return true;
      }
    });
    const [hubOpen, setHubOpen] = useState(true);
    const [branchOpen, setBranchOpen] = useState(false);
    const wasSoulRef = useRef(false);
    const prevHeroRef = useRef(hero);

    // Poll lightweight Soul metadata (session_id + live badges)
    useEffect(() => {
      let alive = true;
      const loadMeta = async () => {
        if (document.hidden) return;
        try {
          const res = await fetch(apiUrl('api/dafeiyu/soul-meta'), { cache: 'no-store' });
          if (res.ok && alive) {
            const data = await res.json();
            setSoulMeta(data);
          }
        } catch {}
      };
      loadMeta();
      const timer = setInterval(loadMeta, 15000);
      const onRefresh = () => void loadMeta();
      window.addEventListener('dafeiyu:soul-session-updated', onRefresh);
      return () => {
        alive = false;
        clearInterval(timer);
        window.removeEventListener('dafeiyu:soul-session-updated', onRefresh);
      };
    }, [sessionId]);

    // Observe [data-conversation-content] session id and visibility
    useEffect(() => {
      const el = anchorRef.current?.closest?.('[data-conversation-content]');
      if (!el) return;
      const sync = () => {
        const sid = el.getAttribute('data-conversation-session') || undefined;
        setSessionId((old) => (old === sid ? old : sid));
        const vis = isElementVisible(el);
        setVisible((old) => (old === vis ? old : vis));
      };
      sync();
      const mo = new MutationObserver(sync);
      mo.observe(el, { attributes: true, attributeFilter: ['data-conversation-session', 'style', 'class', 'hidden'] });
      let io;
      if (typeof IntersectionObserver === 'function') {
        io = new IntersectionObserver(sync, { threshold: [0, 0.01] });
        io.observe(el);
      }
      const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(sync) : null;
      ro?.observe(el);
      return () => {
        mo.disconnect();
        io?.disconnect();
        ro?.disconnect();
      };
    }, []);

    const isSoulSession = Boolean(sessionId && soulMeta?.session_id && sessionId === soulMeta.session_id);
    const isSoulActive = isSoulSession && visible;

    // Entering Soul's session opens the 3D Hub by default (when skinEnabled)
    useEffect(() => {
      if (isSoulSession && !wasSoulRef.current) {
        setHubOpen(true);
        setBranchOpen(false);
      }
      wasSoulRef.current = isSoulSession;
    }, [isSoulSession]);

    // When blank hero becomes active chat, transition into chat stream automatically
    useEffect(() => {
      if (prevHeroRef.current && !hero && isSoulSession) {
        setHubOpen(false);
        setBranchOpen(false);
      }
      prevHeroRef.current = hero;
    }, [hero, isSoulSession]);

    const showWorkspace = isSoulActive && skinEnabled && hubOpen;
    const mode = !showWorkspace ? 'chat' : branchOpen ? 'branch' : 'workspace';

    // Strictly gate html[data-dafeiyu-soul-vizor="on"] and [data-vizor-mode] ONLY to visible Soul session!
    useEffect(() => {
      const token = tokenRef.current;
      const el = anchorRef.current?.closest?.('[data-conversation-content]');
      setTokenActive(token, isSoulActive && skinEnabled);
      if (el) {
        if (showWorkspace) {
          el.setAttribute('data-vizor-mode', mode);
        } else {
          el.removeAttribute('data-vizor-mode');
        }
      }
      return () => {
        setTokenActive(token, false);
        el?.removeAttribute('data-vizor-mode');
      };
    }, [isSoulActive, skinEnabled, showWorkspace, mode]);

    // Auto-switch from 3D Hub to native chat stream when the user submits a message in the floating composer
    useEffect(() => {
      if (!showWorkspace) return;
      const el = anchorRef.current?.closest?.('[data-conversation-content]');
      if (!el) return;
      const onSubmit = (e) => {
        if (e.target?.closest?.('[data-composer-seat]')) {
          setHubOpen(false);
          setBranchOpen(false);
        }
      };
      const onKeyDown = (e) => {
        if (
          e.key === 'Enter' &&
          !e.shiftKey &&
          !e.isComposing &&
          e.target?.closest?.('[data-composer-seat]') &&
          (e.target.tagName === 'TEXTAREA' || e.target.isContentEditable)
        ) {
          const val = (e.target.value ?? e.target.textContent ?? '').trim();
          if (val) {
            setTimeout(() => {
              setHubOpen(false);
              setBranchOpen(false);
            }, 60);
          }
        }
      };
      el.addEventListener('submit', onSubmit, true);
      el.addEventListener('keydown', onKeyDown, true);
      return () => {
        el.removeEventListener('submit', onSubmit, true);
        el.removeEventListener('keydown', onKeyDown, true);
      };
    }, [showWorkspace]);

    const { snap: sessions, sessionsSvc } = useSessionsSnapshot(ctx, helpers);
    const entries = useSidebarPanels(ctx);
    const handleLoadPlugins = useCallback(() => loadInstalledBundles(ctx, helpers), [ctx, helpers]);
    const handleNavigate = useCallback((action) => navigateAction(ctx, action, helpers), [ctx, helpers]);

    const handleOpenChat = useCallback(() => {
      setHubOpen(false);
      setBranchOpen(false);
    }, []);

    const handleToggleSkin = useCallback((enabled) => {
      setSkinEnabled(enabled);
      if (!enabled) {
        setHubOpen(false);
        setBranchOpen(false);
      } else {
        setHubOpen(true);
      }
      try {
        localStorage.setItem('dafeiyu.soul.vizor.disabled', enabled ? '0' : '1');
      } catch {}
    }, []);

    const handleOpenWorkbenchTab = useCallback(
      (idx, section) => {
        helpers?.openWorkbenchTab?.(idx, section);
      },
      [helpers],
    );

    // STRICT WORK ISOLATION: on any non-Soul session, render ZERO overlay and ZERO return pill!
    if (!isSoulSession) {
      return (
        <div ref={anchorRef} className="vizor-frame-layer">
          {children}
        </div>
      );
    }

    return (
      <div ref={anchorRef} className="vizor-frame-layer">
        {showWorkspace && (
          <div className="vizor-overlay-root" data-vizor-hidden="false">
            <VizorShell
              sessionId={sessionId}
              agentService={sessionsSvc}
              sessions={sessions}
              entries={entries}
              loadPlugins={handleLoadPlugins}
              navigate={handleNavigate}
              soulMeta={soulMeta}
              onOpenWorkbenchTab={handleOpenWorkbenchTab}
              onOpenChat={handleOpenChat}
              onDisableSkin={() => handleToggleSkin(false)}
              onBranchChange={setBranchOpen}
            />
          </div>
        )}

        {!showWorkspace && (
          <button
            type="button"
            className="vizor-return-pill"
            data-dafeiyu-vizor-pill="1"
            onClick={() => {
              if (!skinEnabled) handleToggleSkin(true);
              setHubOpen(true);
            }}
            title="回到大肥鱼 Soul 3D 空间与遥测总览"
          >
            <i aria-hidden="true" />
            {skinEnabled ? 'Soul 空间' : '开启 Soul 空间'}
          </button>
        )}

        {children}
      </div>
    );
  };
}

if (typeof window !== 'undefined') {
  window.__DFY_VIZOR__ = {
    mountVizorCss,
    createVizorHeroFrame,
  };
}
