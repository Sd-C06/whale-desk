import { isWorkSession } from './sessions';
import { isComposingKey } from '../../room-assets/keyboard.js';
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

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { VizorShell, WORKSPACE, CHAT } from './Shell';
import { apiUrl } from './config';
import { createRoomTransition, createSoulBoot } from './soulBoot';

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

  if (target === 'sidebar') {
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
    },
    'dafeiyu-soul-vizor: cleanup styles',
  );
}

// One owner across panel and conversation mounts. A manual sidebar change always wins.
export function createSoulNavigation(ctx, getService, mainSession) {
  const boot = createSoulBoot(ctx);
  const room = createRoomTransition(ctx);
  const key = 'dafeiyu.soul.lastWorkSessionId';
  let lastWorkSessionId, soulId, hubRequest, entering, navSeq = 0;
  let collapsedByDafeiyu = false, inside = false, exitedSoul = false, frameInstalled = false;
  let soulPreset, internalIds = new Set(), stopSidebarWatch;
  try { lastWorkSessionId = sessionStorage.getItem(key); } catch {}
  const layout = ctx.layout;
  const workspace = () => getService('uiWorkspace');
  const byId = () => getService('sessions')?.list?.getSnapshot?.()?.byId || {};
  const mainElement = () => document.querySelector('[data-conversation-content][data-conversation-variant="main"]')
    || document.querySelector('[data-conversation-content]:not([data-conversation-variant="embedded"])');
  const selected = () => workspace()?.selection?.getSnapshot?.()?.sessionId
    || mainElement()?.getAttribute('data-conversation-session');
  function sidebarCollapsed() {
    if (document.querySelector('[data-sidebar-collapsed]')) return true;
    const column = document.querySelector('[class*="_sidebarCol"], [data-sidebar-column], .dsh-better-sidebar');
    return column ? column.getBoundingClientRect().width <= 4 : false;
  }
  function clearSidebarWatch() {
    stopSidebarWatch?.();
    stopSidebarWatch = undefined;
  }
  function watchManualSidebarChange() {
    clearSidebarWatch();
    let sawCollapsed = sidebarCollapsed();
    const check = () => {
      const collapsedNow = sidebarCollapsed();
      if (collapsedNow) { sawCollapsed = true; return; }
      if (sawCollapsed && !collapsedNow) {
        // User manually expanded the sidebar while inside Soul: relinquish auto-restore ownership.
        collapsedByDafeiyu = false;
        clearSidebarWatch();
      }
    };
    const mo = typeof MutationObserver === 'function' ? new MutationObserver(check) : null;
    mo?.observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ['data-sidebar-collapsed', 'style', 'class'] });
    const unsub = layout?.layoutInfo?.subscribe?.(check);
    stopSidebarWatch = () => { mo?.disconnect(); unsub?.(); };
  }
  function begin() {
    if (inside) return;
    inside = true;
    if (layout?.toggleSidebar && !sidebarCollapsed()) {
      layout.toggleSidebar();
      collapsedByDafeiyu = true;
      watchManualSidebarChange();
    }
  }
  function leave() {
    ++navSeq;
    entering?.controller.abort();
    entering = undefined;
    inside = false;
    hubRequest = undefined;
    boot.stop();
    room.stop();
    clearSidebarWatch();
    if (collapsedByDafeiyu && sidebarCollapsed()) layout?.toggleSidebar?.();
    collapsedByDafeiyu = false;
  }
  const isWork = (id, row) => isWorkSession(id, row, soulId, internalIds, soulPreset);
  function remember(id) {
    if (!isWork(id, byId()[id])) return;
    lastWorkSessionId = id;
    try { sessionStorage.setItem(key, id); } catch {}
  }
  function observe(id, meta) {
    soulId = meta.session_id;
    soulPreset = meta.preset_id;
    if (meta.internal_session_ids) internalIds = new Set(meta.internal_session_ids);
    if (id && id === soulId) {
      if (exitedSoul) return;
      begin();
      if (hubRequest === id) {
        hubRequest = undefined;
        return true;
      }
    } else if (id) {
      if (entering && id === entering.previous) return;
      if (inside) leave();
      remember(id);
    }
  }
  function cancelEntry() {
    if (entering && !entering.opening) leave();
  }
  async function enter(external) {
    if (entering) return entering.promise;
    const ws = workspace();
    const previous = selected();
    room.cancelPending();
    const seq = ++navSeq;
    const controller = new AbortController();
    const operation = entering = { previous, controller, opening: false };
    exitedSoul = false;
    const changed = () => {
      const current = ws?.selection?.getSnapshot?.()?.sessionId;
      if (seq === navSeq && current !== previous && !(operation.opening && current === soulId)) leave();
    };
    const unsubscribe = ws?.selection?.subscribe?.(changed);
    if (unsubscribe) controller.signal.addEventListener('abort', unsubscribe, { once: true });
    if (external && !inside) boot.play();
    begin();
    operation.promise = (async () => {
      try {
        const id = await mainSession(controller.signal);
        if (seq !== navSeq) return;
        if (!id) throw new Error('未能打开 Soul 主会话');
        const current = selected();
        if (current && current !== previous && current !== id) { leave(); return; }
        soulId = id;
        remember(previous);
        hubRequest = id;
        operation.opening = true;
        await ws.openSession(id);
        if (seq === navSeq) window.dispatchEvent(new CustomEvent('dafeiyu:open-hub', { detail: id }));
      } catch (error) {
        if (seq !== navSeq) return;
        leave();
        throw error;
      } finally {
        if (!controller.signal.aborted) unsubscribe?.();
        if (entering === operation) entering = undefined;
      }
    })();
    return operation.promise;
  }
  function openRoom(open) {
    const source = soulId, seq = navSeq;
    const selection = workspace()?.selection;
    const current = () => selection?.getSnapshot ? selection.getSnapshot()?.sessionId : selected();
    const valid = () => inside && !exitedSoul && navSeq === seq && source === soulId && current() === source;
    room.play(open, valid, check => selection?.subscribe?.(check));
  }
  async function exit() {
    const ws = workspace();
    const rows = byId();
    const work = isWork(lastWorkSessionId, rows[lastWorkSessionId]) ? lastWorkSessionId : undefined;
    exitedSoul = true;
    leave();
    const seq = navSeq;
    const startSelected = selected();
    let superseded = false;
    const unsub = ws?.selection?.subscribe?.(() => {
      const current = ws?.selection?.getSnapshot?.()?.sessionId;
      if (current && current !== startSelected && current !== work) superseded = true;
    });
    window.dispatchEvent(new Event('dafeiyu:exit-soul'));
    try {
      if (work && ws?.openSession) {
        try {
          await ws.openSession(work);
          return;
        } catch {
          const current = selected();
          if (superseded || seq !== navSeq || (current && current !== startSelected && current !== soulId)) return;
        }
      }
      if (superseded || seq !== navSeq) return;
      // No proven work session. Keep the native conversation when this host lacks a blank view.
      if (typeof ws?.clearMain === 'function') ws.clearMain();
      else layout?.selectPanel?.(null);
    } finally {
      unsub?.();
    }
  }
  ctx.effect?.(() => () => { exitedSoul = true; leave(); });
  return { boot, room, openRoom, observe, enter, exit, cancelEntry, inside: () => inside, exited: () => exitedSoul,
    isMain: el => !!el && el === mainElement(),
    frameReady() { frameInstalled = true; window.dispatchEvent(new Event('dafeiyu:vizor-services-ready')); },
    canEnter: () => !!(layout?.panelInfo || frameInstalled || mainElement()) && typeof workspace()?.openSession === 'function' };
}

export function createVizorHeroFrame(ctx, helpers) {
  const navigation = helpers.navigation;
  return function DafeiyuSoulVizorFrame({ hero, children }) {
    const tokenRef = useRef({});
    const anchorRef = useRef(null);
    const [sessionId, setSessionId] = useState(undefined);
    const [visible, setVisible] = useState(false);
    const [soulMeta, setSoulMeta] = useState(null);
    const [skinEnabled, setSkinEnabled] = useState(() => {
      try {
        return localStorage.getItem('dafeiyu.soul.vizor.disabled') !== '1';
      } catch {
        return true;
      }
    });
    const [view, setView] = useState(WORKSPACE);
    const [exited, setExited] = useState(navigation.exited);
    const wasSoulRef = useRef(false);
    const prevHeroRef = useRef(hero);
    const composerIntentRef = useRef(0);

    // Poll lightweight Soul metadata (session_id + live badges)
    useEffect(() => {
      let alive = true;
      const loadMeta = async () => {
        if (document.hidden || !navigation.isMain(anchorRef.current?.closest('[data-conversation-content]'))) return;
        try {
          const res = await fetch(apiUrl('api/dafeiyu/soul-meta'), { cache: 'no-store' });
          if (res.ok && alive) {
            const data = await res.json();
            if (alive) setSoulMeta(data);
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
        const vis = navigation.isMain(el) && isElementVisible(el);
        setVisible((old) => (old === vis ? old : vis));
      };
      sync();
      const mo = new MutationObserver(sync);
      mo.observe(el, { attributes: true, attributeFilter: ['data-conversation-session', 'data-conversation-variant', 'style', 'class', 'hidden'] });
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
    const isSoulActive = isSoulSession && visible && !exited;
    useLayoutEffect(() => {
      if (visible && sessionId && soulMeta) setExited(navigation.exited());
      if (visible && sessionId && soulMeta && navigation.observe(sessionId, soulMeta)) {
        setSkinEnabled(true);
        setView(WORKSPACE);
      }
    }, [visible, sessionId, soulMeta, exited]);

    useEffect(() => {
      const open = event => {
        const id = event.detail;
        const el = anchorRef.current?.closest('[data-conversation-content]');
        if (!navigation.isMain(el) || el.getAttribute('data-conversation-session') !== id) return;
        setExited(false);
        setSoulMeta(old => ({ ...old, session_id: id }));
        setSkinEnabled(true);
        setView(WORKSPACE);
      };
      const exit = () => setExited(true);
      window.addEventListener('dafeiyu:open-hub', open);
      window.addEventListener('dafeiyu:exit-soul', exit);
      return () => {
        window.removeEventListener('dafeiyu:open-hub', open);
        window.removeEventListener('dafeiyu:exit-soul', exit);
      };
    }, []);

    const showShell = isSoulActive && skinEnabled;
    const mode = view.viewMode === 'room' ? 'room' : view.focus.mod || view.overlay || view.paletteOpen ? 'branch' : view.viewMode;

    useLayoutEffect(() => {
      if (showShell && !wasSoulRef.current) setView(WORKSPACE);
      else if (showShell && mode === 'workspace' && prevHeroRef.current && !hero && Date.now() - composerIntentRef.current <= 2000) {
        setView(CHAT);
      }
      wasSoulRef.current = showShell;
      prevHeroRef.current = hero;
    }, [showShell, hero, mode]);

    useLayoutEffect(() => {
      if (showShell) return navigation.room.cancelPending;
    }, [showShell]);

    // Strictly gate html[data-dafeiyu-soul-vizor="on"] and [data-vizor-mode] ONLY to visible Soul session!
    useLayoutEffect(() => {
      const token = tokenRef.current;
      const el = anchorRef.current?.closest?.('[data-conversation-content]');
      if (el && showShell) {
        setTokenActive(token, true);
        el.setAttribute('data-dafeiyu-soul-frame', 'on');
        return () => {
          setTokenActive(token, false);
          el.removeAttribute('data-vizor-mode');
          el.removeAttribute('data-dafeiyu-soul-frame');
        };
      }
    }, [showShell]);

    useLayoutEffect(() => {
      if (showShell) anchorRef.current?.closest('[data-conversation-content]')?.setAttribute('data-vizor-mode', mode);
    }, [showShell, mode]);

    // DSH can intercept Enter for command completion, or hydrate history messages asynchronously.
    // Only switch from workspace to chat on genuine sending state or user-initiated composer submission.
    useEffect(() => {
      if (!showShell || mode !== 'workspace') return;
      const el = anchorRef.current?.closest('[data-conversation-content]');
      if (!el) return;
      composerIntentRef.current = 0;
      const own = node => node?.closest?.('[data-conversation-content]') === el;
      const sending = value => value !== null && value !== 'false' && value !== '0';
      const userMessage = '[data-message-bubble], [data-chat-flow-kind="user"], [data-chat-flow-kind="input-message"]';
      const isMessage = node => own(node) && !node.closest('[data-composer-seat]') && node.closest('[data-conversation-scroll]');
      const stampIntent = () => { composerIntentRef.current = Date.now(); };
      const observer = new MutationObserver(records => {
        for (const {type, target, oldValue, addedNodes} of records) {
          if (!own(target)) continue;
          if (type === 'attributes') {
            if (target.closest('[data-composer-seat]') && !sending(oldValue) && sending(target.getAttribute('data-sending'))) {
              stampIntent();
              return setView(CHAT);
            }
          } else if (isMessage(target) && Date.now() - composerIntentRef.current <= 1500) {
            for (const node of addedNodes) {
              if (node.nodeType !== 1 || !isMessage(node)) continue;
              if (node.matches(userMessage) || [...node.querySelectorAll(userMessage)].some(isMessage)) return setView(CHAT);
            }
          }
        }
      });
      observer.observe(el, { subtree: true, childList: true, attributeFilter: ['data-sending'], attributeOldValue: true });

      const text = input => (input.value ?? input.textContent ?? '').trim();
      const popup = '[aria-expanded="true"], [aria-activedescendant]:not([aria-activedescendant=""])';
      const hasOpenPopup = (seat, input) => Boolean(
        input?.closest(popup) || seat.querySelector(popup) ||
        [...document.querySelectorAll('[role="listbox"], [role="menu"]')].some(menu =>
          (!menu.closest('[data-conversation-content]') || own(menu)) && isElementVisible(menu)),
      );
      const isSendButton = btn => {
        if (!btn || btn.disabled || btn.getAttribute('aria-disabled') === 'true') return false;
        if (btn.closest('[data-dfy-soul-dock], [role="menu"], [role="listbox"]')) return false;
        if (btn.hasAttribute('aria-haspopup')) return false;
        if (btn.type === 'submit' || btn.hasAttribute('data-composer-send') || btn.hasAttribute('data-sending')) return true;
        const labels = [btn.getAttribute('aria-label'), btn.getAttribute('title'), btn.textContent]
          .filter(Boolean).map(v => v.trim());
        return labels.some(v => /^(?:发送|发送消息|提交|send|send\s+message|submit)$/i.test(v));
      };
      let timer;
      function onClickCapture(e) {
        if (!own(e.target)) return;
        const seat = e.target.closest('[data-composer-seat]');
        if (!seat) return;
        const btn = e.target.closest('button, [role="button"]');
        if (btn && seat.contains(btn) && isSendButton(btn)) stampIntent();
      }
      function confirmClear(e) {
        if (!own(e.target) || e.defaultPrevented) return;
        const seat = e.target.closest('[data-composer-seat]');
        if (!seat) return;
        const input = e.type === 'submit' ? seat.querySelector('textarea, [contenteditable="true"]') : e.target;
        if (hasOpenPopup(seat, input)) return;
        const hasText = Boolean(input && (input.tagName === 'TEXTAREA' || input.isContentEditable) && text(input));
        const hasChip = Boolean(seat.querySelector('[data-composer-chip]'));
        if (!hasText && !hasChip) return;
        stampIntent();
        if (!hasText) return;
        clearTimeout(timer);
        timer = setTimeout(() => {
          if (!e.defaultPrevented && own(input) && !text(input)) setView(CHAT);
        }, 60);
      }
      const onKeyDown = e => {
        if (e.key === 'Enter' && !e.shiftKey && !isComposingKey(e)) confirmClear(e);
      };
      el.addEventListener('click', onClickCapture, true);
      window.addEventListener('submit', confirmClear);
      window.addEventListener('keydown', onKeyDown);
      return () => {
        clearTimeout(timer);
        observer.disconnect();
        el.removeEventListener('click', onClickCapture, true);
        window.removeEventListener('submit', confirmClear);
        window.removeEventListener('keydown', onKeyDown);
      };
    }, [showShell, mode]);

    const showReturn = isSoulSession && visible && !showShell;
    useLayoutEffect(() => {
      if (!showReturn) return;
      const el = anchorRef.current.closest('[data-conversation-content]');
      el.setAttribute('data-dafeiyu-native-return', '');
      return () => el.removeAttribute('data-dafeiyu-native-return');
    }, [showReturn]);

    const { snap: sessions, sessionsSvc } = useSessionsSnapshot(ctx, helpers);
    const handleLoadPlugins = useCallback(() => loadInstalledBundles(ctx, helpers), [ctx, helpers]);
    const handleNavigate = useCallback((action) => navigateAction(ctx, action, helpers), [ctx, helpers]);

    const handleToggleSkin = useCallback((enabled) => {
      setSkinEnabled(enabled);
      setView(WORKSPACE);
      try {
        localStorage.setItem('dafeiyu.soul.vizor.disabled', enabled ? '0' : '1');
      } catch {}
    }, []);

    // STRICT WORK ISOLATION: on any non-Soul session, render ZERO overlay and ZERO return pill!
    return (
      <div ref={anchorRef} className="vizor-frame-layer">
        {showShell && (
          <div className="vizor-overlay-root" data-vizor-hidden="false">
            <VizorShell key={sessionId}
              sessionId={sessionId}
              agentService={sessionsSvc}
              sessions={sessions}
              navigation={navigation}
              loadPlugins={handleLoadPlugins}
              navigate={handleNavigate}
              soulMeta={soulMeta}
              view={view}
              setView={setView}
              onExit={navigation.exit}
              boot={navigation.boot}
              onDisableSkin={() => handleToggleSkin(false)}
            />
          </div>
        )}

        {showReturn && (
          <div className="vizor-return-actions">
            <button
              type="button"
              className="vizor-return-pill"
              data-dafeiyu-vizor-pill="1"
              onClick={() => {
                if (exited) void navigation.enter(false);
                else handleToggleSkin(true);
              }}
              title="回到大肥鱼 Soul 3D 空间与遥测总览"
            >
              {exited ? '✦ 开启 Soul 空间' : '← 返回空间'}
            </button>
          </div>
        )}

        {children}
      </div>
    );
  };
}

if (typeof window !== 'undefined') {
  window.__DFY_VIZOR__ = {
    mountVizorCss,
    createSoulNavigation,
    createVizorHeroFrame,
  };
}
