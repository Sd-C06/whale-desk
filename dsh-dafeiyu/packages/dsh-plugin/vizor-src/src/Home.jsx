import React, {useEffect, useLayoutEffect, useMemo, useRef, useState, useCallback} from 'react';
import {MODULES, moduleOf} from './graph';
import {Icon} from './icons';
import {Analysis} from './Analysis';
import {T} from './theme';
import {ownComposer} from './composer';
import {SilkBackground} from './SilkBackground';
import {CornerTelemetry} from './CornerTelemetry';


const FLIP = {works: 1, concepts: -1, methods: -1, ideas: -1, drafts: 1, agents: 1};
export const MOD_STYLE = Object.fromEntries(Object.entries(T.modules).map(([id, m]) => [id, {...m, flip: FLIP[id]}]));

export const split = n => ({out: n.out - n.mutual, back: n.in - n.mutual, both: n.mutual});
const fmt = v => Number.isFinite(Number(v)) && v !== '' && v != null ? Number(v).toLocaleString('zh-CN') : (typeof v === 'string' && v ? v : '—');

export function moduleItems(graph, modId) {
  const m = MODULES.find(x => x.id === modId);
  if (!m) return [];
  const list = graph.nodes.filter(n => n.kind === m.kind);
  if (m.kind === 'post') list.sort((a, b) => String(b.date).localeCompare(String(a.date)));
  if (m.kind === 'concept') list.sort((a, b) => b.in - a.in);
  return list;
}

function moduleSummary(graph, m) {
  const items = moduleItems(graph, m.id);
  const inventory = graph.moduleCounts;
  if (inventory && Object.prototype.hasOwnProperty.call(inventory, m.id) && inventory[m.id] != null) {
    const entry = inventory[m.id];
    if (entry && typeof entry === 'object') {
      return { count: entry.count ?? '—', sub: [entry.count ?? '', entry.zh ?? '', entry.en ?? ''] };
    }
    return { count: entry, sub: [entry, '项', 'items'] };
  }
  return {count:items.length,sub:[items.length,'个入口','entries']};
}

function itemMeta(n) {
  return n.tag ? [[n.tag, '', '']] : [];
}

// —— 布局目标 ——
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const NARROW_TOP = 104; // Two rows of compact module shortcuts (no redundant breadcrumbs).
// 垂直于屏幕平面的 3D 左轮弹巢（Y-Z 竖向滚筒）固定循环次序。
export const REVOLVER_ORDER = ['works', 'concepts', 'methods', 'ideas', 'drafts', 'agents'];
const REVOLVER_INDEX = Object.fromEntries(REVOLVER_ORDER.map((id, i) => [id, i]));
const wrapSlot = d => (((d + 2.5) % 6) + 6) % 6 - 2.5; // [-2.5, +3.5)

const lerp = (a, b, u) => a + (b - a) * u;
// 正面可见弧段（s ∈ [-2, +3]）姿态：s=0 在最前正中（最大、最清晰、0 虚化），上下向纵深靠后并柔和虚化。
function revolverFrontPose(s, rev) {
  const absS = Math.abs(s);
  const yNorm = Math.sign(s) * Math.pow(absS, 0.88) * 0.98;
  const z = Math.cos((s / 3) * Math.PI); // +1 front (s=0) .. -1 back (s=±3)
  const normD = (z + 1) * 0.5;
  const scale = 0.67 + 0.33 * Math.pow(normD, 0.85);
  const opacity = 0.58 + 0.42 * normD;
  const blur = Math.pow(1 - normD, 0.92) * 1.35;
  const xShift = -16 + 32 * Math.pow(normD, 1.15);
  const rotX = clamp(-s * 10, -28, 28);
  const zIndex = Math.round(8 + normD * 22);
  return {
    x: rev.colX + xShift,
    y: rev.cy + yNorm * rev.gap,
    s: rev.jsFront * scale,
    scale,
    o: opacity,
    blur,
    rotX,
    zIndex,
    depth: z,
    front: absS < 0.25,
  };
}

// 计算垂直于屏幕的 3D 竖向圆环上任意连续槽位 s ∈ [-2.5, +3.5) 的透视姿态：
// 背面绕行段（s < -2 或 s > 3）在真实两端点 (-2) 与 (+3) 间严格连续插值，经由卡片后方 (zIndex=2) 绕回另一端。
function revolverPose(s, rev) {
  if (s >= -2 && s <= 3) return revolverFrontPose(s, rev);
  const pTop = revolverFrontPose(-2, rev);
  const pBot = revolverFrontPose(3, rev);
  const w = clamp(s < -2 ? (-2 - s) : (1 - (s - 3)), 0, 1); // 0 at s=-2 -> 0.5 at rear pole (-2.5≡+3.5) -> 1 at s=+3
  const backArc = Math.sin(w * Math.PI);
  const scale = Math.max(0.42, lerp(pTop.scale, pBot.scale, w) - 0.14 * backArc);
  return {
    x: lerp(pTop.x, pBot.x, w) - 18 * backArc,
    y: lerp(pTop.y, pBot.y, w),
    s: rev.jsFront * scale,
    scale,
    o: lerp(pTop.o, pBot.o, w) * (1 - 0.68 * backArc),
    blur: lerp(pTop.blur, pBot.blur, w) + 1.2 * backArc,
    rotX: lerp(pTop.rotX, pBot.rotX, w),
    zIndex: backArc > 0.08 ? 2 : Math.round(lerp(pTop.zIndex, pBot.zIndex, w)),
    depth: Math.max(-1, lerp(pTop.depth, pBot.depth, w) - 0.4 * backArc),
    front: false,
  };
}

// 条目列：Level 2 放得下就均匀居中铺开（配丝线辐射），Level 3 左侧轻导航栏则紧贴目录搜索框顶对齐；放不下就固定行距滚轮滚动
function fanLayout(n, x, top, bottom, alignTop = false) {
  const GAP = alignTop ? 48 : n >= 9 ? 48 : 52, avail = Math.max(0, bottom - top), fit = Math.floor(avail / GAP) + 1;
  if (n <= fit) {
    if (alignTop) return {x, y0: top, gap: GAP, avail, maxScroll: 0};
    const span = Math.min(avail, Math.max(0, n - 1) * (n >= 9 ? 48 : 54));
    return {x, y0: top + (avail - span) / 2, gap: n > 1 ? span / (n - 1) : 0, avail: span, maxScroll: 0};
  }
  return {x, y0: top, gap: GAP, avail, maxScroll: (n - 1) * GAP - avail};
}
function targets(L, t) {
  const {w: W, h: H} = L.size, st = L.stage, narrow = W < 760;
  const res = {orb: {}, jelly: {}, fan: null, revolver: null};
  if (st === 'hub') {
    // Use the measured composer and the same side rails as the CSS. Each pair gets its own row.
    const panelEdge = W > 820 ? clamp(W * .215, 202, 310) + 26 : 0;
    const left = L.spacePrefs.showLeftRail ? panelEdge : 0;
    const right = L.spacePrefs.showRightRail ? panelEdge : 0;
    const innerW = W - left - right, center = left + innerW / 2;
    const compact = W < 1050 || H < 610;
    const label = compact ? 112 : 154;
    const top = W < 940 ? 96 : 74;
    const bottom = H - (L.size.seat || 136) - 66;
    const rowH = Math.max(36, (bottom - top) / 3);
    const js = clamp(Math.min(innerW * .16, (rowH - (compact ? 36 : 50)) / .8), 12, 128);
    const rx = Math.max(label / 2, (innerW - label) / 2 - 8);
    const ry = rowH;
    const cy = top + rowH * 1.5 - (compact ? 16 : 23);
    const s = Math.max(70, Math.min(2 * rx - label - 16, rowH * 2.1, 410));
    res.orb = {x: center, y: cy, s};
    res.ring = {rx, ry, hole: {x: center, y: cy, rx: s * .57, ry: s * .57}};
    for (const m of MODULES) {
      const side = ['works', 'concepts', 'drafts'].includes(m.id) ? -1 : 1;
      const row = ['concepts', 'agents'].includes(m.id) ? -1 : ['works', 'methods'].includes(m.id) ? 0 : 1;
      const x = center + side * (rx - Math.abs(row) * Math.min(52, Math.max(0, (rx - label / 2) * .25)));
      res.jelly[m.id] = {x, y: cy + row * ry, s: js, o: 1, tilt: 0};
    }
  } else if (narrow) {
    const cell = (W - 24) / 3;
    const labelWidth = Math.min(146, cell - 46);
    res.orb = {x: W / 2, y: 80, s: 70};
    MODULES.forEach((m, i) => {
      const x = 12 + (i % 3 + .5) * cell - (labelWidth + 4) / 2;
      res.jelly[m.id] = {x, y: 32 + Math.floor(i / 3) * 42, s: 36, o: 1, tilt: 0};
    });
    if (st === 'note') res.singleDetail = true;
    const first = NARROW_TOP + (L.size.browserHeight || 68) + 26;
    res.fan = {...fanLayout(L.items.length, 22, first, H - 32), width: W - 54, labelWidth};
  } else {
    // DF-053: Unified 3-Level Spatial Camera Pan across ALL 6 modules:
    // - Level 2 (stage === 'module'): Left 3D vertical Y-Z Revolver + Right unified silk-connected directory list.
    // - Level 3 (stage === 'note'): 3D orb & revolver glide off-screen left (o -> 0, inert), Level-2 directory
    //   slides cleanly to the far-left rail (~212..260px), and Right Focused Detail Stage expands to ~75% width!
    const detail = st === 'note';
    const rightMargin = W >= 960 ? 20 : 14;
    const paneW = Math.round(clamp(W * .54, Math.min(410, W * .54), 740));
    const paneLeft = W - paneW - rightMargin;
    const leftZoneW = Math.max(240, paneLeft - 14);
    const compact = leftZoneW < 450;
    const labelW = compact ? 132 : 168;
    const labelH = compact ? 40 : 46;
    const jsFront = compact ? 52 : 76;
    const maxColX = paneLeft - 18 - labelW - (jsFront * .48 + 8) - 16;
    const minColX = Math.max(82, jsFront * .4 + 46);
    const colX = Math.max(minColX, Math.min(maxColX, Math.max(compact ? 104 : 168, leftZoneW * .56)));
    const orbX = Math.max(48, colX * .44);
    const topBound = 64;
    const botBound = H - 22;
    const availH = Math.max(240, botBound - topBound);
    const gap = Math.max(38, Math.min(clamp((availH - 64) / 4.42, 48, 88), (availH - 52) / 4.42));
    const minCy = topBound + 1.82 * gap + 26;
    const maxCy = botBound - 2.58 * gap - 26;
    const cy = minCy <= maxCy
      ? clamp((topBound + botBound) / 2 - 0.34 * gap, minCy, maxCy)
      : (minCy + maxCy) / 2;
    const orbS = Math.round(clamp(Math.min((colX - 36) * 1.12, availH * .34), 80, 210));
    const selIdx = REVOLVER_INDEX[L.mod] ?? 0;

    const rev = {colX, cy, gap, labelW, labelH, jsFront, compact};
    res.paneLeft = paneLeft;
    res.paneRight = rightMargin;
    res.revolver = rev;

    if (detail) {
      res.focusedStage = true;
      res.orb = {x: -320, y: cy, s: orbS, o: 0};
      for (const m of MODULES) {
        const idx = REVOLVER_INDEX[m.id] ?? 0;
        const pose = revolverPose(wrapSlot(idx - selIdx), rev);
        res.jelly[m.id] = {x: -360, y: pose.y, s: pose.s * .72, o: 0, tilt: 0};
      }
      if (W < 920) {
        res.singleDetail = true;
        res.detailLeft = 16;
        res.detailRight = 16;
        res.analysisWidth = W - 32;
        res.fan = {...fanLayout(L.items.length, 16, 152, H - 24, true), width: 220, labelWidth: labelW};
      } else {
        const railX = 18;
        const railW = Math.round(clamp(W * .205, 212, 260));
        const detailLeft = railX + railW + 18;
        const detailRight = 18;
        const listTop = Math.max(146, 24 + (L.size.browserHeight || 86) + 34);
        res.detailLeft = detailLeft;
        res.detailRight = detailRight;
        res.analysisWidth = W - detailLeft - detailRight;
        res.fan = {...fanLayout(L.items.length, railX, listTop, H - 24, true), width: railW, labelWidth: labelW};
      }
    } else {
      res.orb = {x: orbX, y: cy, s: orbS};
      for (const m of MODULES) {
        const idx = REVOLVER_INDEX[m.id] ?? 0;
        const pose = revolverPose(wrapSlot(idx - selIdx), rev);
        res.jelly[m.id] = {x: pose.x, y: pose.y, s: pose.s, o: pose.o, tilt: 0};
      }
      const listWidth = Math.max(240, Math.min(560, paneW - 24));
      const listX = paneLeft + Math.round((paneW - listWidth) / 2);
      const listTop = L.size.browserHeight ? Math.max(196, 24 + L.size.browserHeight + 26) : 216;
      res.fan = {...fanLayout(L.items.length, listX, listTop, H - 62), width: listWidth, labelWidth: labelW};
    }
  }
  return res;
}

function spring(st, target, dt, k = 82, snap = false, eps = 0.25, vEps = 0.6) {
  if (snap) { st.x = target; st.v = 0; return target; }
  if (dt <= 0) return st.x;
  const c = 2 * Math.sqrt(k);
  st.v += (-k * (st.x - target) - c * st.v) * dt;
  st.x += st.v * dt;
  if (Math.abs(st.x - target) <= eps && Math.abs(st.v) <= vEps) {
    st.x = target; st.v = 0;
  }
  return st.x;
}
const springMoving = (st, target, eps = 0.25, vEps = 0.6) =>
  Math.abs(st.x - target) > eps || Math.abs(st.v) > vEps;
const sp = x => ({x, v: 0});
// 光球边缘向外飘散的光点（光球本地坐标，画布 1012×1012，中心 506）
const DUST = Array.from({length: 96}, (_, i) => ({a: i * 2.39996, v: .035 + (i * 37 % 100) / 100 * .06, o: (i * .618034) % 1, w: (i % 2 ? 1 : -1) * (.15 + (i % 7) * .05), s: .7 + (i % 5) * .32, b: .45 + (i % 3) * .25, c: T.dust[i % T.dust.length]}));
// 光球与水母的视频逐帧画到 <canvas> 上显示：部分内置 / 嵌入式浏览器不合成 <video> 画面（解码正常但页面上是空的），
// 画布在所有浏览器里都能显示。视频本身透明地留在原位负责播放；未加载好时先画封面图。
const EMPTY_SCENE_ITEMS = Object.freeze([]);
const bez = (p0, p1, p2, p3, u) => { const m = 1 - u; return m * m * m * p0 + 3 * m * m * u * p1 + 3 * m * u * u * p2 + u * u * u * p3; };

function Scene({graph, items, onModule, onItem, live, sel, onSummary, spacePrefs, soulMeta, silkRef, browserRef, hintRef, analysisRef, exitGhostRef}) {
  const sceneRef = useRef(null);
  const dustRef = useRef(null);
  const orbRef = useRef(null), jellyRefs = useRef({}), innerRefs = useRef({}), labelRefs = useRef({}), threadRefs = useRef({}), pulseRefs = useRef({});
  const itemRefs = useRef([]), fanRefs = useRef([]), fanPulseRefs = useRef([]);
  const fieldRef = useRef(null), apertureRef = useRef(null), orbitRef = useRef(null);
  const vids = useRef({});
  const vidRef = (id, part) => el => { (vids.current[id] ||= {})[part] = el; };
  const summaries = useMemo(() => Object.fromEntries(MODULES.map(m => [m.id, moduleSummary(graph, m)])), [graph]);

  // Metadata refreshes recreate graph objects but must not reset a list being scrolled.
  const itemIds = items.map(item => item.id).join('\n');
  useLayoutEffect(() => {
    const L = live.current;
    L.itemState = [];
    L.fanStart = performance.now();
    L.scrollT = L.scrollC = 0;
  }, [itemIds, live]);
  const trackRef = useRef(null);
  const kickRef = useRef(null);
  const { stage, mod, size, suspended, chat, reduced } = live.current;
  // Reposition immediately before paint on state transitions and wake the on-demand spring loop.
  useLayoutEffect(() => {
    if (!suspended) kickRef.current?.(true);
  }, [stage, mod, sel, size, items, suspended, spacePrefs, chat, reduced]);

  useEffect(() => {
    let raf = 0, last = performance.now();
    let visible = true;
    const visibility = new IntersectionObserver(entries => {
      visible = entries.some(e => e.isIntersecting);
      live.current.sceneVisible = visible;
      live.current.syncVideo?.();
      if (visible && !live.current.settled && !live.current.suspended) schedule();
    });
    if (orbRef.current?.parentElement) visibility.observe(orbRef.current.parentElement);
    const labelSizes = new WeakMap();
    const labelObserver = new ResizeObserver(entries => {
      let changed = false;
      for (const {target} of entries) {
        const prev = labelSizes.get(target);
        const w = target.offsetWidth, h = target.offsetHeight;
        if (!prev || prev.w !== w || prev.h !== h) {
          labelSizes.set(target, {w, h});
          changed = true;
        }
      }
      if (changed) kickRef.current?.(false);
    });
    for (const el of Object.values(labelRefs.current)) if (el) {
      labelSizes.set(el, {w: el.offsetWidth, h: el.offsetHeight});
      labelObserver.observe(el);
    }
    const S = live.current.springs;
    const step = (now, forceSnap = false) => {
      const L = live.current;
      const items = L.stage === 'hub' ? EMPTY_SCENE_ITEMS : L.items;
      const sel = L.sel;
      const dt = forceSnap ? 0 : Math.max(0, Math.min(1 / 24, (now - last) / 1000));
      last = Math.max(last, now);
      const liveBrowserH = browserRef?.current?.offsetHeight || 0;
      const T = targets(liveBrowserH && liveBrowserH !== L.size.browserHeight
        ? {...L, size: {...L.size, browserHeight: liveBrowserH}}
        : L, 0);

      // Detect stage/module/size transitions to choreograph Hub <-> Level 2 <-> Level 3 symmetrically across all 6 jellyfish.
      const prevStage = L.prevStage;
      const prevMod = L.prevMod;
      const sizeChanged = Boolean(L.prevSize && (L.prevSize.w !== L.size.w || L.prevSize.h !== L.size.h));
      const inRevolver = L.stage === 'module' && L.size.w >= 760 && Boolean(T.revolver);
      const desktopRevolverRig = (L.stage === 'module' || L.stage === 'note') && L.size.w >= 760 && Boolean(T.revolver);
      const wasDesktopRevolverRig = Boolean(L.wasDesktopRevolverRig);
      const firstInit = !L.initialized;
      const snapAll = forceSnap || firstInit || L.reduced;
      const snap = snapAll || (sizeChanged && prevStage === L.stage && prevMod === L.mod && L.settled);
      const revolverOffscreen = (modId, phase, revSpec) => {
        const idx = REVOLVER_INDEX[modId] ?? 0;
        const pose = revolverPose(wrapSlot(idx - phase), revSpec);
        return {x: -360, y: pose.y, s: pose.s * .72, o: 0};
      };
      const setOffscreenPark = (phase, revSpec) => {
        for (const m of MODULES) {
          const j = S.jelly[m.id];
          const off = revolverOffscreen(m.id, phase, revSpec);
          j.from = off;
          j.to = off;
          j.cur = {x: off.x, y: off.y, s: off.s};
          j.x.x = off.x; j.x.v = 0;
          j.y.x = off.y; j.y.v = 0;
          j.s.x = off.s; j.s.v = 0;
          j.o.x = 0; j.o.v = 0;
          j.lo.x = 0; j.lo.v = 0;
        }
      };
      const captureLiveFrom = () => {
        for (const m of MODULES) {
          const j = S.jelly[m.id];
          const curX = j.cur?.x ?? j.x.x;
          const curY = j.cur?.y ?? j.y.x;
          const curS = j.cur?.s ?? j.s.x;
          const curO = clamp(j.o.x, 0, 1);
          j.from = {x: curX, y: curY, s: curS, o: curO};
        }
      };

      if (firstInit) {
        L.initialized = true;
        S.orb.x = sp(T.orb.x); S.orb.y = sp(T.orb.y); S.orb.s = sp(T.orb.s); S.orb.o = sp(T.orb.o ?? 1);
        for (const m of MODULES) {
          const tg = T.jelly[m.id];
          S.jelly[m.id].x = sp(tg.x); S.jelly[m.id].y = sp(tg.y);
          S.jelly[m.id].s = sp(tg.s); S.jelly[m.id].o = sp(tg.o); S.jelly[m.id].lo = sp(tg.o);
          S.jelly[m.id].from = {x: tg.x, y: tg.y, s: tg.s, o: tg.o};
          S.jelly[m.id].to = {x: tg.x, y: tg.y, s: tg.s, o: tg.o};
          S.jelly[m.id].cur = {x: tg.x, y: tg.y, s: tg.s};
        }
        const initPhase = REVOLVER_INDEX[L.mod] ?? 0;
        L.wheelTarget = initPhase;
        L.pendingWheelAlign = null;
        S.wheel = sp(initPhase);
        S.blend = sp(desktopRevolverRig ? 1 : 0);
        S.detail = sp(1);
        L.depthFactorFrom = 1;
        L.curDepthFactor = 1;
        L.threadStartBlend = inRevolver ? 1 : 0;
        L.curThreadBlend = inRevolver ? 1 : 0;
        L.curDetailAlpha = 1;
        L.curExitAlpha = 0;
        L.exitGhost = null;
        if (T.revolver) {
          S.rev.colX = sp(T.revolver.colX); S.rev.cy = sp(T.revolver.cy); S.rev.gap = sp(T.revolver.gap);
          if (desktopRevolverRig && L.stage === 'note') setOffscreenPark(initPhase, T.revolver);
        }
      } else if (desktopRevolverRig && !wasDesktopRevolverRig) {
        // Entering desktop vertical Y-Z 3D Revolver rig from Hub or narrow grid.
        const desired = REVOLVER_INDEX[L.mod] ?? 0;
        L.wheelTarget = desired;
        L.pendingWheelAlign = null;
        S.wheel = sp(desired);
        S.rev.colX = sp(T.revolver.colX); S.rev.cy = sp(T.revolver.cy); S.rev.gap = sp(T.revolver.gap);
        if (L.stage === 'module') {
          L.depthFactorFrom = 0;
          L.curDepthFactor = snapAll ? 1 : 0;
          L.threadStartBlend = 0;
          S.blend = sp(snapAll ? 1 : 0);
          captureLiveFrom();
        } else {
          // Direct jump from Hub or narrow view to Level 3 (e.g. Ctrl+K): park off-screen left ready for smooth return pan.
          L.depthFactorFrom = 1;
          L.curDepthFactor = 1;
          L.threadStartBlend = 0;
          L.curThreadBlend = 0;
          S.blend = sp(1);
          setOffscreenPark(desired, T.revolver);
        }
      } else if (desktopRevolverRig && wasDesktopRevolverRig) {
        const desired = REVOLVER_INDEX[L.mod] ?? 0;
        const allHidden = MODULES.every(m => (S.jelly[m.id].o.x || 0) <= 0.015);
        if (L.stage === 'note' && prevStage === 'module') {
          // Level 2 -> Level 3: capture exact live jellyfish pose (even mid-entry from Hub or mid-return)
          // and glide symmetrically off-screen left with zero teleport; defer cross-module wheel alignment until hidden.
          for (const m of MODULES) {
            const j = S.jelly[m.id];
            const curX = j.cur?.x ?? j.x.x;
            const curY = j.cur?.y ?? j.y.x;
            const curS = j.cur?.s ?? j.s.x;
            const curO = clamp(j.o.x, 0, 1);
            j.from = {x: curX, y: curY, s: curS, o: curO};
            j.to = {x: -360, y: curY, s: curS * .72, o: 0};
          }
          L.depthFactorFrom = L.curDepthFactor ?? 1;
          L.threadStartBlend = clamp(L.curThreadBlend ?? 1, 0, 1);
          S.blend = sp(snapAll ? 1 : 0);
          L.wheelTarget = S.wheel.x;
          S.wheel.v = 0;
          if (prevMod !== L.mod || Math.abs(wrapSlot(S.wheel.x - desired)) > 0.01) {
            L.pendingWheelAlign = desired;
          }
        } else if (L.stage === 'module' && prevStage === 'note') {
          // Level 3 -> Level 2: exact symmetric mirror (0 -> 1 on same k=76 spring).
          // ALWAYS target current `desired` (never stale pendingWheelAlign from an interrupted cross-module hop!).
          L.pendingWheelAlign = null;
          if (allHidden) {
            S.wheel = sp(desired);
            L.wheelTarget = desired;
            for (const m of MODULES) {
              S.jelly[m.id].from = revolverOffscreen(m.id, desired, T.revolver);
            }
          } else {
            // Reversed mid-exit while jellyfish are still visible: pull smoothly from live on-screen pose along shortest arc!
            captureLiveFrom();
            const k = Math.round((S.wheel.x - desired) / 6);
            L.wheelTarget = desired + 6 * k;
          }
          L.depthFactorFrom = L.curDepthFactor ?? 1;
          L.threadStartBlend = clamp(L.curThreadBlend ?? 0, 0, 1);
          S.blend = sp(snapAll ? 1 : 0);
        } else if (prevMod !== L.mod) {
          if (L.stage === 'module') {
            // Switching modules inside vertical 3D Revolver: rotate along the shortest cyclic path from LIVE S.wheel.x!
            const k = Math.round((S.wheel.x - desired) / 6);
            L.wheelTarget = desired + 6 * k;
            L.pendingWheelAlign = null;
          } else if (allHidden) {
            // Switching modules while already parked off-screen in Level 3: align drum silently without waking motion.
            L.wheelTarget = desired;
            L.pendingWheelAlign = null;
            S.wheel = sp(desired);
            S.blend = sp(1);
            setOffscreenPark(desired, T.revolver);
          } else {
            // Still gliding out from a previous module: defer alignment until hidden so visible exit never snaps.
            L.pendingWheelAlign = desired;
          }
        }
      } else if (!desktopRevolverRig && wasDesktopRevolverRig) {
        // Returning from 3D Revolver rig to Hub or narrow grid: launch smoothly from live drum positions.
        S.blend = sp(0);
        L.pendingWheelAlign = null;
        L.depthFactorFrom = 1;
        L.curDepthFactor = 1;
        L.curThreadBlend = 0;
        for (const m of MODULES) {
          const j = S.jelly[m.id];
          if (j.cur) {
            j.x.x = j.cur.x; j.x.v = 0;
            j.y.x = j.cur.y; j.y.v = 0;
            j.s.x = j.cur.s; j.s.v = 0;
          }
        }
      }

      const useBrowserRail = Boolean(T.fan && !T.singleDetail && L.size.w >= 760);
      if (L.stage === 'note' && prevStage !== 'note') {
        const seedAlpha = L.exitGhost ? clamp(L.curExitAlpha || 0, 0, 1) : 0;
        S.detail = sp(snapAll ? 1 : seedAlpha);
        L.exitGhost = null;
        L.curExitAlpha = 0;
      } else if (L.stage !== 'note') {
        if (
          prevStage === 'note' &&
          L.stage === 'module' &&
          useBrowserRail &&
          !L.prevSingleDetail &&
          !snapAll &&
          !sizeChanged &&
          L.lastNoteGeom &&
          S.browser.ready
        ) {
          L.exitGhost = {
            ...L.lastNoteGeom,
            startRight: S.browser.x.x + S.browser.w.x,
            startAlpha: clamp(L.curDetailAlpha ?? 1, 0, 1),
          };
        } else if (L.stage !== 'module' || !useBrowserRail || snapAll || sizeChanged) {
          L.exitGhost = null;
          L.curExitAlpha = 0;
        }
        S.detail = sp(1);
        L.curDetailAlpha = 1;
      }

      L.prevStage = L.stage;
      L.prevMod = L.mod;
      L.prevSize = L.size;
      L.prevSingleDetail = Boolean(T.singleDetail);
      L.wasInRevolver = inRevolver;
      L.wasDesktopRevolverRig = desktopRevolverRig;

      let moving = false;

      // 光球（与 3D 左轮水母同频对称平推/平拉）
      const orbTargetO = T.orb.o ?? 1;
      const orbK = desktopRevolverRig ? 76 : 82;
      const ox = spring(S.orb.x, T.orb.x, dt, orbK, snap);
      const oy = spring(S.orb.y, T.orb.y, dt, orbK, snap);
      const os = spring(S.orb.s, T.orb.s, dt, 76, snap);
      const oo = spring(S.orb.o, orbTargetO, dt, 76, snap, 0.005, 0.02);
      if (springMoving(S.orb.x, T.orb.x) || springMoving(S.orb.y, T.orb.y) || springMoving(S.orb.s, T.orb.s) || springMoving(S.orb.o, orbTargetO, 0.005, 0.02)) moving = true;
      L.orb = {x: ox, y: oy, s: os};

      // GPU-composited SilkBackground glide (zero iframe reload, zero flash!).
      const silkEl = silkRef?.current;
      if (silkEl) {
        if (L.chat) {
          silkEl.style.removeProperty('transform');
          silkEl.style.removeProperty('opacity');
        } else {
          const base = 480;
          const scale = clamp((os * 1.33) / base, 0.14, 1.35);
          silkEl.style.transform = `translate3d(${ox - base / 2}px,${oy - base / 2}px,0) scale(${scale})`;
          silkEl.style.opacity = L.stage === 'hub' ? '1' : L.size.w < 760 ? '0.16' : (0.14 + 0.70 * clamp(oo, 0, 1)).toFixed(3);
        }
      }

      if (apertureRef.current && L.stage !== 'hub') {
        const narrow = L.size.w < 760;
        const diameter = narrow ? 140 : Math.min(L.size.w * .48, L.size.h * .72);
        apertureRef.current.style.cssText = `left:${narrow ? 52 : ox}px;top:${narrow ? 155 : oy}px;width:${diameter}px;height:${diameter}px`;
      }

      // Depth field background draws once per geometry change (zero continuous timer waste).
      const fieldKey = `${L.stage}|${L.size.w}|${L.size.h}|${ox | 0}|${oy | 0}`;
      if (fieldRef.current && L.stage !== 'hub' && L.fieldKey !== fieldKey) {
        L.fieldKey = fieldKey;
        const canvas = fieldRef.current, w = L.size.w, h = L.size.h;
        const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
        if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
          canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
        }
        const ctx = canvas.getContext('2d');
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
        const center = ox, cy = oy, radius = Math.min(w * .16, h * .25);
        for (let ring = 0; ring < 3; ring++) {
          ctx.save(); ctx.translate(center, cy); ctx.rotate(-.38 + ring * .52);
          ctx.strokeStyle = ring === 1 ? 'rgba(224,194,141,.22)' : 'rgba(142,205,229,.18)';
          ctx.lineWidth = .7; ctx.beginPath(); ctx.ellipse(0, 0, radius * (1 + ring * .12), radius * (.43 + ring * .08), 0, 0, Math.PI * 2); ctx.stroke();
          ctx.restore();
        }
        for (let k = 0; k < 90; k++) {
          const x = ((k * .6180339) % 1) * w, y = ((k * .381966) % 1) * h;
          const rightDim = x > (T.paneLeft || w * .6) ? .22 : 1;
          const dotA = (.16 + .22 * (.5 + .5 * Math.sin(k))) * rightDim;
          ctx.fillStyle = k % 7 === 0 ? `rgba(226,198,151,${dotA})` : `rgba(163,219,240,${dotA})`;
          ctx.fillRect(x, y, k % 9 === 0 ? 1.8 : 1, k % 9 === 0 ? 1.8 : 1);
        }
      }

      const orbit = orbitRef.current;
      if (orbit && T.ring) {
        const {rx, ry, hole} = T.ring, key = `${ox | 0},${oy | 0},${rx | 0},${ry | 0},${hole.rx | 0}`;
        if (orbit.dataset.key !== key) {
          orbit.dataset.key = key;
          orbit.querySelectorAll('ellipse[data-orbit]').forEach(e => {
            const pad = +e.dataset.orbit;
            e.setAttribute('cx', ox); e.setAttribute('cy', oy); e.setAttribute('rx', rx + pad); e.setAttribute('ry', ry + pad);
          });
          const h = orbit.querySelector('[data-hole]');
          if (h) { h.setAttribute('cx', hole.x); h.setAttribute('cy', hole.y); h.setAttribute('rx', hole.rx); h.setAttribute('ry', hole.ry); }
        }
      }
      if (orbRef.current) {
        orbRef.current.style.transform = `translate3d(${ox - os / 2}px,${oy - os / 2}px,0) scale(${os / 460})`;
        orbRef.current.style.opacity = clamp(oo, 0, 1);
        orbRef.current.style.visibility = oo > .015 ? 'visible' : 'hidden';
      }

      // Vertical 3D Y-Z Revolver Cylinder springs (symmetric 0 -> 1 on k=76 for BOTH Level 2 -> Level 3 & Level 3 -> Level 2)
      let revLive = null, revPhase = 0, blend = 1;
      if (desktopRevolverRig && T.revolver) {
        const colX = spring(S.rev.colX, T.revolver.colX, dt, 86, snap);
        const rcy = spring(S.rev.cy, T.revolver.cy, dt, 86, snap);
        const rgap = spring(S.rev.gap, T.revolver.gap, dt, 86, snap);
        revPhase = spring(S.wheel, L.wheelTarget, dt, 78, snapAll, 0.002, 0.01);
        blend = spring(S.blend, 1, dt, 76, snapAll, 0.002, 0.01);
        revLive = {...T.revolver, colX, cy: rcy, gap: rgap};
        if (
          springMoving(S.rev.colX, T.revolver.colX) ||
          springMoving(S.rev.cy, T.revolver.cy) ||
          springMoving(S.rev.gap, T.revolver.gap) ||
          springMoving(S.wheel, L.wheelTarget, 0.002, 0.01) ||
          springMoving(S.blend, 1, 0.002, 0.01)
        ) moving = true;

        if (sceneRef.current && inRevolver) {
          sceneRef.current.dataset.revolverPhase = revPhase.toFixed(4);
          sceneRef.current.dataset.revolverAxisX = Math.round(colX).toString();
        } else if (sceneRef.current) {
          delete sceneRef.current.dataset.revolverPhase;
          delete sceneRef.current.dataset.revolverAxisX;
        }
      } else if (sceneRef.current) {
        delete sceneRef.current.dataset.revolverPhase;
        delete sceneRef.current.dataset.revolverAxisX;
      }

      // 水母
      const exitingToDetail = L.stage === 'note' && L.size.w >= 760;
      const bNorm = clamp(blend, 0, 1);
      const depthFactor = desktopRevolverRig ? lerp(L.depthFactorFrom ?? 1, 1, bNorm) : 1;
      if (desktopRevolverRig) L.curDepthFactor = depthFactor;
      MODULES.forEach((m, i) => {
        const j = S.jelly[m.id], tg = T.jelly[m.id];
        let x, y, s, o, tilt = tg.tilt || 0, zIdx = 10, lScale = 1, depth = 1, blurPx = 0, rotX = 0, isFront = false;

        if (desktopRevolverRig && revLive) {
          const idx = REVOLVER_INDEX[m.id] ?? i;
          const pose = revolverPose(wrapSlot(idx - revPhase), revLive);
          const from = j.from || {x: -360, y: pose.y, s: pose.s * .72, o: 0};
          const to = L.stage === 'note' ? (j.to || {x: -360, y: pose.y, s: pose.s * .72, o: 0}) : pose;
          x = bNorm >= 0.999 ? to.x : bNorm <= 0.001 ? from.x : from.x + (to.x - from.x) * bNorm;
          y = bNorm >= 0.999 ? to.y : bNorm <= 0.001 ? from.y : from.y + (to.y - from.y) * bNorm;
          s = bNorm >= 0.999 ? to.s : bNorm <= 0.001 ? from.s : from.s + (to.s - from.s) * bNorm;
          o = bNorm >= 0.999 ? to.o : bNorm <= 0.001 ? from.o : from.o + (to.o - from.o) * bNorm;
          j.x.x = x; j.x.v = 0;
          j.y.x = y; j.y.v = 0;
          j.s.x = s; j.s.v = 0;
          j.o.x = o; j.o.v = 0;
          j.lo.x = o; j.lo.v = 0;
          depth = pose.depth;
          zIdx = pose.zIndex;
          lScale = 0.76 + 0.24 * ((depth + 1) * 0.5);
          blurPx = !exitingToDetail && L.hover === m.kind ? 0 : pose.blur * depthFactor;
          rotX = pose.rotX * depthFactor;
          isFront = pose.front;
        } else {
          x = spring(j.x, tg.x, dt, 86, snap);
          y = spring(j.y, tg.y, dt, 86, snap);
          s = spring(j.s, tg.s, dt, 82, snap);
          o = spring(j.o, tg.o, dt, 70, snap, 0.005, 0.02);
          spring(j.lo, tg.o, dt, 70, snap, 0.005, 0.02);
          if (springMoving(j.x, tg.x) || springMoving(j.y, tg.y) || springMoving(j.s, tg.s) || springMoving(j.o, tg.o, 0.005, 0.02)) {
            moving = true;
          }
        }

        j.cur = {x, y, s};
        const el = jellyRefs.current[m.id], inner = innerRefs.current[m.id], lab = labelRefs.current[m.id];
        if (el) {
          el.style.transform = `translate3d(${x - s / 2}px,${y - s * .375}px,0) scale(${s / 200})`;
          el.style.opacity = clamp(o, 0, 1);
          el.style.visibility = o > .015 ? 'visible' : 'hidden';
          el.style.zIndex = String(zIdx);
          const blurVal = blurPx > 0.05 ? `blur(${blurPx.toFixed(2)}px)` : 'none';
          el.style.setProperty('--vz-jelly-blur', blurVal);
          el.style.filter = blurPx > 0.05 ? blurVal : '';
          const jellyInView = x > 0 && x < L.size.w && y > 0 && y < L.size.h;
          const jellyInteractive = !exitingToDetail && o > .35 && jellyInView;
          el.style.pointerEvents = jellyInteractive ? 'auto' : 'none';
          el.inert = !jellyInteractive;
        }
        if (inner) inner.style.transform = `rotate(${tilt}deg) scaleX(${MOD_STYLE[m.id].flip})`;
        if (lab) {
          const measured = labelSizes.get(lab);
          const hub = L.stage === 'hub', compactNarrow = !hub && L.size.w < 760;
          const lw = desktopRevolverRig
            ? revLive.labelW
            : compactNarrow ? (T.fan?.labelWidth || 120) : measured?.w || 168;
          const lh = desktopRevolverRig
            ? revLive.labelH
            : compactNarrow ? 34 : measured?.h || 76;
          const lx = desktopRevolverRig
            ? x + s * .48 + 8
            : hub ? clamp(x - lw / 2, 8, Math.max(8, L.size.w - lw - 8)) : x + s * .5 + (compactNarrow ? 4 : 10);
          const ly = hub ? y + s * .36 : y - lh / 2;
          const labelAlpha = clamp(desktopRevolverRig ? o : j.lo.x, 0, 1);
          lab.style.transform = desktopRevolverRig
            ? `translate3d(${lx}px,${ly}px,0) perspective(760px) rotateX(${rotX.toFixed(2)}deg) scale(${lScale.toFixed(3)})`
            : `translate3d(${lx}px,${ly}px,0)`;
          lab.style.transformOrigin = desktopRevolverRig ? '0% 50%' : '50% 0%';
          lab.style.zIndex = String(zIdx + 1);
          lab.style.opacity = labelAlpha;
          lab.style.filter = blurPx > 0.05 ? `blur(${blurPx.toFixed(2)}px)` : '';
          lab.style.visibility = labelAlpha > .015 ? 'visible' : 'hidden';
          const lwScaled = lw * lScale;
          const lhScaled = lh * lScale;
          const labelInView = lx >= 0 && lx < L.size.w && ly + lhScaled > 0 && ly < L.size.h;
          const labelInteractive = !exitingToDetail && labelAlpha > .35 && labelInView;
          lab.style.pointerEvents = labelInteractive ? 'auto' : 'none';
          lab.inert = !labelInteractive;
          if (inRevolver) {
            lab.dataset.chamberDepth = depth.toFixed(3);
            lab.dataset.chamberFront = isFront ? '1' : '0';
          } else {
            delete lab.dataset.chamberDepth;
            delete lab.dataset.chamberFront;
          }
          j.label = {x: lx, y: ly, w: lwScaled, h: lhScaled};
        }
        // 光球 → 水母：神经丝
        const g = threadRefs.current[m.id];
        if (g?.glow && g?.core) {
          let x1, y1, x2, y2, c1x, c1y, c2x, c2y;
          if (L.stage === 'hub') {
            const dx = x - ox, dy = y - oy, dist = Math.hypot(dx, dy) || 1, ux = dx / dist, uy = dy / dist;
            x1 = ox + ux * os * .22; y1 = oy + uy * os * .22; x2 = x - ux * s * .24; y2 = y - uy * s * .18;
            c1x = x1 + (x2 - x1) * .4; c1y = y1 + (y2 - y1) * .4; c2x = x1 + (x2 - x1) * .7; c2y = y1 + (y2 - y1) * .7;
          } else {
            x1 = ox + os * .28; y1 = oy; x2 = x - s * .34; y2 = y;
            const dx = x2 - x1; c1x = x1 + dx * .54; c1y = y1; c2x = x2 - dx * .52; c2y = y2;
          }
          const d = `M${x1},${y1} C${c1x},${c1y} ${c2x},${c2y} ${x2},${y2}`;
          const active = m.id === L.mod || m.kind === L.hover;
          g.glow.setAttribute('d', d); g.core.setAttribute('d', d);
          const vis = clamp(o, 0, 1) * (L.stage === 'hub' ? 1 : active ? 1 : .36);
          if (!g.softLayers && g.glow.parentNode) {
            g.softLayers = [[14, .05], [8, .10], [4, .18]].map(([width, alpha]) => {
              const p = g.glow.cloneNode(false);
              p.removeAttribute('class'); p.setAttribute('fill', 'none');
              p.setAttribute('stroke', 'currentColor'); p.setAttribute('stroke-width', width);
              p.setAttribute('stroke-linecap', 'round'); p.style.pointerEvents = 'none';
              g.glow.parentNode.insertBefore(p, g.glow); return {p, alpha};
            });
          }
          g.softLayers?.forEach(({p, alpha}) => { p.setAttribute('d', d); p.style.opacity = vis * alpha; });
          g.glow.style.strokeWidth = active ? '2' : '1.3';
          g.glow.style.stroke = active ? '#e6c88c' : 'currentColor';
          g.glow.style.opacity = vis * (active ? .84 : .48);
          g.core.style.stroke = '#f4faff'; g.core.style.strokeWidth = '.8';
          g.core.style.opacity = vis * (active ? .78 : .38);
          const pulses = pulseRefs.current[m.id] || [];
          pulses.forEach(c => { if (c) c.style.opacity = 0; });
        }
      });

      // Silently align deferred cross-module revolver wheel once all jellyfish are completely off-screen in Level 3.
      if (desktopRevolverRig && L.stage === 'note' && L.pendingWheelAlign != null && bNorm >= 0.995 && revLive &&
          MODULES.every(m => (S.jelly[m.id].o.x || 0) <= 0.015)) {
        const alignTarget = L.pendingWheelAlign;
        L.pendingWheelAlign = null;
        S.wheel = sp(alignTarget);
        L.wheelTarget = alignTarget;
        setOffscreenPark(alignTarget, revLive);
      }

      // 选中模块 → 条目列（桌面标题、提示、滚动条、条目与详情平推共享同一组 S.browser.x/w 真源，0px 脱节）
      const browserEl = browserRef?.current;
      const hintEl = hintRef?.current;
      let browserX = T.fan ? T.fan.x : 0;
      let browserW = T.fan ? T.fan.width : 0;
      let browserMoving = false;
      if (useBrowserRail) {
        const snapBrowser = snap || !S.browser.ready || !prevStage || prevStage === 'hub';
        browserX = spring(S.browser.x, T.fan.x, dt, 86, snapBrowser);
        browserW = spring(S.browser.w, T.fan.width, dt, 86, snapBrowser);
        S.browser.ready = true;
        browserMoving = springMoving(S.browser.x, T.fan.x) || springMoving(S.browser.w, T.fan.width);
        if (browserMoving) moving = true;
        if (browserEl) {
          browserEl.style.setProperty('--browser-x', browserX + 'px');
          browserEl.style.setProperty('--browser-width', browserW + 'px');
        }
        if (hintEl) {
          hintEl.style.setProperty('--browser-x', browserX + 'px');
          hintEl.style.setProperty('--browser-width', browserW + 'px');
        }
      } else {
        S.browser.ready = false;
        if (browserEl) {
          browserEl.style.removeProperty('--browser-x');
          browserEl.style.removeProperty('--browser-width');
        }
        if (hintEl) {
          hintEl.style.removeProperty('--browser-x');
          hintEl.style.removeProperty('--browser-width');
        }
      }

      // 详情舞台与返程幽灵壳：与目录右缘保持精确刚性间隙同步平推/平退，全程 0 遮挡目录且纳入 settled 判定
      const analysisEl = analysisRef?.current;
      const exitGhostEl = exitGhostRef?.current;
      if (L.stage === 'note') {
        const detailAlpha = spring(S.detail, 1, dt, 86, snapAll, 0.005, 0.02);
        L.curDetailAlpha = detailAlpha;
        if (springMoving(S.detail, 1, 0.005, 0.02)) moving = true;
        if (useBrowserRail && T.detailLeft != null) {
          L.lastNoteGeom = {
            railRight: T.fan.x + T.fan.width,
            detailLeft: T.detailLeft,
            detailRight: T.detailRight ?? 18,
          };
        } else {
          L.lastNoteGeom = null;
        }
        if (analysisEl) {
          const shiftX = snapAll
            ? 0
            : useBrowserRail
              ? Math.max(0, (browserX + browserW) - (T.fan.x + T.fan.width))
              : (1 - clamp(detailAlpha, 0, 1)) * 28;
          analysisEl.style.transform = shiftX > 0.25 ? `translate3d(${shiftX.toFixed(2)}px,0,0)` : '';
          analysisEl.style.opacity = detailAlpha >= 0.995 ? '' : clamp(detailAlpha, 0, 1).toFixed(3);
        }
        if (exitGhostEl) exitGhostEl.style.display = 'none';
      } else if (exitGhostEl) {
        if (L.exitGhost && useBrowserRail && browserMoving) {
          const g = L.exitGhost;
          const curRight = browserX + browserW;
          const shiftX = Math.max(0, curRight - g.railRight);
          const remainSpan = Math.max(1, (T.fan.x + T.fan.width) - g.startRight);
          const progress = clamp((curRight - g.startRight) / remainSpan, 0, 1);
          const alpha = clamp(g.startAlpha * (1 - progress * 1.15), 0, 1);
          L.curExitAlpha = alpha;
          if (alpha > 0.015) {
            exitGhostEl.style.display = 'block';
            exitGhostEl.style.left = g.detailLeft + 'px';
            exitGhostEl.style.right = g.detailRight + 'px';
            exitGhostEl.style.transform = `translate3d(${shiftX.toFixed(2)}px,0,0)`;
            exitGhostEl.style.opacity = alpha.toFixed(3);
          } else {
            L.exitGhost = null;
            L.curExitAlpha = 0;
            exitGhostEl.style.display = 'none';
          }
        } else {
          L.exitGhost = null;
          L.curExitAlpha = 0;
          exitGhostEl.style.display = 'none';
        }
      }

      const sj = L.mod && S.jelly[L.mod];
      if (T.fan && sj?.label) {
        const narrow = L.size.w < 760;
        const ox2 = narrow ? sj.label.x + sj.label.w / 2 : sj.label.x + sj.label.w + 8, oy2 = narrow ? sj.label.y + sj.label.h + 4 : sj.cur.y;
        const maxS = T.fan.maxScroll || 0;
        L.fanMax = maxS;
        L.scrollT = clamp(L.scrollT || 0, 0, maxS);
        const scrollSnap = narrow || L.reduced || forceSnap;
        L.scrollC = scrollSnap ? L.scrollT : (L.scrollC || 0) + (L.scrollT - (L.scrollC || 0)) * Math.min(1, dt * 16);
        if (Math.abs((L.scrollT || 0) - (L.scrollC || 0)) <= 0.25) L.scrollC = L.scrollT;
        else moving = true;
        const tr = trackRef.current;
        if (tr) {
          tr.style.display = maxS > 0 && !T.singleDetail ? 'block' : 'none';
          if (maxS > 0 && !T.singleDetail) {
            const th = Math.max(36, T.fan.avail * T.fan.avail / (T.fan.avail + maxS));
            const trackX = (useBrowserRail ? browserX + browserW : T.fan.x + T.fan.width) + 4;
            tr.style.left = Math.min(L.size.w - 10, trackX) + 'px'; tr.style.top = (T.fan.y0 - 15) + 'px'; tr.style.height = (T.fan.avail + 30) + 'px';
            tr.firstChild.style.height = th + 'px'; tr.firstChild.style.transform = `translateY(${(T.fan.avail + 30 - th) * (L.scrollC / maxS)}px)`;
          }
        }
        const threadBlend = desktopRevolverRig
          ? (L.stage === 'module'
              ? lerp(L.threadStartBlend ?? 0, 1, bNorm)
              : lerp(L.threadStartBlend ?? 1, 0, bNorm))
          : (L.stage === 'note' ? 0 : 1);
        L.curThreadBlend = threadBlend;
        const x = useBrowserRail ? browserX : T.fan.x;
        const w = useBrowserRail ? browserW : T.fan.width;
        const browserBottom = useBrowserRail && browserEl ? browserEl.offsetTop + browserEl.offsetHeight : 0;
        const safeTopY = browserBottom ? Math.max(browserBottom + 24, 196) : 0;
        // Returning from Level 3 -> Level 2: shift visible list down below the restored Level-2 header height immediately
        // so frame 1 never places a focused short-list item underneath .module-browser (z-index 5).
        if (L.stage === 'module' && prevStage === 'note' && useBrowserRail && L.itemState.length) {
          let minVisY = Infinity;
          items.forEach((_, i) => {
            const st = L.itemState[i];
            if (!st?.y) return;
            const ty = T.fan.y0 + i * T.fan.gap - L.scrollC;
            const topClip = browserBottom ? Math.max(T.fan.y0 - 4, browserBottom + 22) : T.fan.y0 - 4;
            const outside = ty < topClip ? topClip - ty : ty > T.fan.y0 + T.fan.avail + 4 ? ty - T.fan.y0 - T.fan.avail - 4 : 0;
            const vis = maxS ? clamp(1 - outside / 28, 0, 1) : 1;
            if (vis > .55 && st.y.x < minVisY) minVisY = st.y.x;
          });
          if (minVisY < safeTopY) {
            const shiftY = safeTopY - minVisY;
            L.itemState.forEach(st => { if (st?.y) { st.y.x += shiftY; st.y.v = 0; } });
          }
        }
        const topClip = browserBottom ? Math.max(T.fan.y0 - 4, browserBottom + 22) : T.fan.y0 - 4;
        items.forEach((n, i) => {
          const ty = T.fan.y0 + i * T.fan.gap - L.scrollC;
          if (!L.itemState[i]) {
            L.itemState[i] = {y: sp(ty), o: sp(snap ? 1 : 0.72)};
          }
          const st = L.itemState[i];
          const outside = ty < topClip ? topClip - ty : ty > T.fan.y0 + T.fan.avail + 4 ? ty - T.fan.y0 - T.fan.avail - 4 : 0;
          const underBrowserTarget = Boolean(browserBottom && ty - 21 < browserBottom);
          const vis = underBrowserTarget ? 0 : (maxS ? clamp(1 - outside / 28, 0, 1) : 1);
          const y = spring(st.y, ty, dt, 86, snap);
          const o = spring(st.o, vis, dt, 82, snap, 0.005, 0.02);
          if (springMoving(st.y, ty) || springMoving(st.o, vis, 0.005, 0.02)) moving = true;
          const el = itemRefs.current[i];
          if (el) {
            const clearOfBrowser = !browserBottom || (y - 21 >= browserBottom);
            const itemActive = !T.singleDetail && clearOfBrowser && vis > .55 && o > .65;
            el.style.transform = `translate3d(${x}px,${y - 21}px,0)`;
            el.style.width = w + 'px';
            el.style.opacity = T.singleDetail ? 0 : clamp(o, 0, 1);
            el.style.pointerEvents = itemActive ? 'auto' : 'none';
            el.inert = !itemActive;
          }
          const p = fanRefs.current[i];
          if (p) {
            if (threadBlend <= 0.01) {
              p.style.opacity = 0;
            } else {
              const dx = x - ox2;
              const c1x = ox2 + dx * .5, c1y = oy2, c2x = x - dx * .45, c2y = y;
              p.setAttribute('d', `M${ox2},${oy2} C${c1x},${c1y} ${c2x},${c2y} ${x},${y}`);
              const on = sel === n.id || L.hoverItem === n.id;
              const focused = !!sel || !!L.hoverItem;
              p.style.opacity = threadBlend * clamp(o, 0, 1) * (focused ? (on ? .70 : .035) : .13);
              p.style.strokeWidth = on ? 1.4 : .7;
              p.style.stroke = on ? '#e0c79e' : '#9dcfe3';
            }
            (fanPulseRefs.current[i] || []).forEach(c => { if (c) c.style.opacity = 0; });
          }
        });
      } else {
        if (trackRef.current) trackRef.current.style.display = 'none';
        L.fanMax = 0;
        L.scrollT = 0;
        L.scrollC = 0;
      }

      L.settled = !moving;
      if (sceneRef.current) sceneRef.current.dataset.motionSettled = moving ? '0' : '1';
      return !moving;
    };

    // On-demand rAF driver: runs smoothly at 60fps ONLY while transitioning and sleeps completely (0% CPU) once settled!
    let warned = false;
    const tick = now => {
      raf = 0;
      const L = live.current;
      if (document.hidden || !visible || L.suspended) { last = now; return; }
      let settled = true;
      try { settled = step(now, false); } catch (err) { if (!warned) { warned = true; console.error(err); } }
      if (!settled) raf = requestAnimationFrame(tick);
    };
    const schedule = () => {
      if (raf || document.hidden || !visible || live.current.suspended) return;
      last = performance.now();
      raf = requestAnimationFrame(tick);
    };
    const kick = (immediate = false) => {
      const L = live.current;
      if (L.suspended) return;
      if (immediate) {
        const now = performance.now();
        last = now;
        try {
          const settled = step(now, false);
          if (!settled && !document.hidden && visible) schedule();
        } catch (err) { if (!warned) { warned = true; console.error(err); } }
      } else {
        schedule();
      }
    };
    kickRef.current = kick;
    live.current.kick = () => kick(false);
    live.current.focusItem = idx => {
      const L = live.current;
      const liveBrowserH = browserRef?.current?.offsetHeight || 0;
      const T = targets(liveBrowserH && liveBrowserH !== L.size.browserHeight
        ? {...L, size: {...L.size, browserHeight: liveBrowserH}}
        : L, 0);
      if (T.fan && T.fan.maxScroll > 0 && idx >= 0) {
        const prevScroll = L.scrollC || 0;
        const itemPos = idx * T.fan.gap;
        let desired = clamp(L.scrollT || 0, 0, T.fan.maxScroll);
        if (itemPos < desired) desired = clamp(itemPos, 0, T.fan.maxScroll);
        else if (itemPos > desired + T.fan.avail) desired = clamp(itemPos - T.fan.avail, 0, T.fan.maxScroll);
        L.scrollT = desired;
        L.scrollC = desired;
        const snapY = Math.abs(desired - prevScroll) > 0.5 || L.size.w < 920 || L.reduced;
        const bEl = browserRef?.current;
        const bBottom = !T.singleDetail && L.size.w >= 760 && bEl ? bEl.offsetTop + bEl.offsetHeight : 0;
        const topClip = bBottom ? Math.max(T.fan.y0 - 4, bBottom + 22) : T.fan.y0 - 4;
        L.items.forEach((_, i) => {
          const ty = T.fan.y0 + i * T.fan.gap - desired;
          const outside = ty < topClip ? topClip - ty : ty > T.fan.y0 + T.fan.avail + 4 ? ty - T.fan.y0 - T.fan.avail - 4 : 0;
          const vis = bBottom && ty - 21 < bBottom ? 0 : clamp(1 - outside / 28, 0, 1);
          const prev = L.itemState[i];
          L.itemState[i] = {
            y: snapY || !prev?.y ? sp(ty) : prev.y,
            o: sp(vis),
          };
        });
        kick(true);
      }
    };
    const onVisibility = () => {
      if (!document.hidden && visible && !live.current.settled && !live.current.suspended) schedule();
    };
    document.addEventListener('visibilitychange', onVisibility);
    kick(true);
    return () => {
      kickRef.current = null;
      if (live.current.kick) live.current.kick = null;
      if (live.current.focusItem) live.current.focusItem = null;
      if (raf) cancelAnimationFrame(raf);
      document.removeEventListener('visibilitychange', onVisibility);
      labelObserver.disconnect();
      visibility.disconnect();
    };
  }, [live, silkRef, browserRef, hintRef, analysisRef, exitGhostRef]);

  // 暂停时一并暂停视频
  useEffect(() => {
    const sync = () => Object.values(vids.current).map(pair => pair.video).filter(Boolean).forEach(v => {
      v.playbackRate = .65;
      if (document.hidden || !document.hasFocus() || live.current.paused || live.current.suspended || live.current.sceneVisible === false) v.pause();
      else v.play().catch(() => {});
    });
    live.current.syncVideo = sync; sync();
    document.addEventListener('visibilitychange', sync); window.addEventListener('focus', sync); window.addEventListener('blur', sync);
    return () => { window.removeEventListener('focus', sync); window.removeEventListener('blur', sync); document.removeEventListener('visibilitychange', sync); Object.values(vids.current).forEach(pair => pair.video?.pause()); if (live.current.syncVideo === sync) live.current.syncVideo = null; };
  }, [live]);

  const hub = live.current.stage === 'hub';
  const revolverActive = live.current.stage === 'module' && size.w >= 760;
  const revolverVisual = (live.current.stage === 'module' || live.current.stage === 'note') && size.w >= 760;
  return <div ref={sceneRef} className={`scene stage-${live.current.stage} ${revolverVisual ? 'vz-revolver' : ''}`} data-revolver-active={revolverActive ? '1' : '0'} data-focused-stage={live.current.stage === 'note' ? '1' : '0'}>
    {hub && size.w > 820 && <CornerTelemetry paused={suspended} onSummary={onSummary} spacePrefs={spacePrefs} soulMeta={soulMeta}/>}
    {!hub && <>
      <canvas ref={fieldRef} className="subspace-field" aria-hidden="true"/>
      <div ref={apertureRef} className="subspace-aperture" aria-hidden="true"><i/><b/><span/><em/></div>
      <div className="subspace-readout" aria-hidden="true"><span>大肥鱼空间</span><strong>空间索引</strong><small>当前分区 <i/> {MODULES.find(m => m.id === live.current.mod)?.title}</small></div>
    </>}
    {hub && <svg className="vz-orbit" ref={orbitRef} aria-hidden="true">
      <defs>
        <radialGradient id="vz-orbit-hole"><stop offset=".6" stopColor="#000"/><stop offset="1" stopColor="#000" stopOpacity="0"/></radialGradient>
        <mask id="vz-orbit-mask" maskUnits="userSpaceOnUse" x="-20%" y="-20%" width="140%" height="140%"><rect x="-20%" y="-20%" width="140%" height="140%" fill="#fff"/><ellipse data-hole="" fill="url(#vz-orbit-hole)"/></mask>
      </defs>
      <g mask="url(#vz-orbit-mask)">
        <ellipse data-orbit="0" className="o-line"/>
        <ellipse data-orbit="7" className="o-ticks" pathLength="360"/>
        <ellipse data-orbit="7" className="o-ticks major" pathLength="360"/>




      </g>
    </svg>}


    <div className="orb" ref={orbRef} aria-hidden="true">
      <div className="orb-halo"/>
      <img className="vid orb-native" src={T.media.orbPoster} alt=""/>
      <canvas className="orb-dust" ref={dustRef} width="506" height="506"/>
    </div>
    <svg className="threads" aria-hidden="true">
      <defs>
        <radialGradient id="pulse-plugin"><stop offset="0" stopColor="#d7eeff"/><stop offset=".4" stopColor="#59abff"/><stop offset="1" stopColor="#59abff" stopOpacity="0"/></radialGradient>
        <radialGradient id="pulse-out"><stop offset="0" stopColor={hub ? T.pulse.out[0] : '#edf8ff'}/><stop offset=".4" stopColor={hub ? T.pulse.out[1] : '#a7d4e7'}/><stop offset="1" stopColor={hub ? T.pulse.out[1] : '#a7d4e7'} stopOpacity="0"/></radialGradient>
        <radialGradient id="pulse-in"><stop offset="0" stopColor={hub ? T.pulse.in[0] : '#fff4df'}/><stop offset=".4" stopColor={hub ? T.pulse.in[1] : '#d6bf96'}/><stop offset="1" stopColor={hub ? T.pulse.in[1] : '#d6bf96'} stopOpacity="0"/></radialGradient>
      </defs>
      {MODULES.map(m => <g key={m.id} style={{color: hub ? MOD_STYLE[m.id].color : '#a7cfe0', display: hub ? 'none' : undefined}}>
        <path ref={el => { threadRefs.current[m.id] = {...threadRefs.current[m.id], glow: el}; }} className="thread-glow"/>
        <path ref={el => { threadRefs.current[m.id] = {...threadRefs.current[m.id], core: el}; }} className="thread-core"/>
        {[0, 1, 2].map(k => <circle key={k} r={k === 2 ? 4.5 : 5.5} fill={`url(#${k === 2 ? 'pulse-in' : 'pulse-out'})`} ref={el => { (pulseRefs.current[m.id] ||= [])[k] = el; }}/>)}
      </g>)}
      {items.map((n, i) => <g key={n.id} style={{color: '#a7ccdc'}}>
        <path className="fan-thread" ref={el => { fanRefs.current[i] = el; }}/>
        {[0, 1].map(k => <circle key={k} r={k ? 3.5 : 4.5} fill={`url(#${k ? 'pulse-in' : 'pulse-out'})`} ref={el => { (fanPulseRefs.current[i] ||= [])[k] = el; }}/>)}
      </g>)}
    </svg>
    {MODULES.map(m => {
      const sum = summaries[m.id], active = live.current.mod === m.id;
      return <React.Fragment key={m.id}>
        {MODULES.indexOf(m) === 0 && <svg width="0" height="0" aria-hidden="true" style={{position:'absolute',pointerEvents:'none'}}><defs><filter id="vz-jelly-key" colorInterpolationFilters="sRGB" x="0" y="0" width="100%" height="100%"><feColorMatrix type="matrix" values="1.3 0 0 0 0  0 1.3 0 0 0  0 0 1.3 0 0  2.4 2.4 2.4 0 -0.06"/></filter></defs></svg>}
        <button className={`jelly ${active ? 'active' : ''}`} style={{'--mod': MOD_STYLE[m.id].color}} ref={el => { jellyRefs.current[m.id] = el; }} onClick={() => onModule(m.id)}
          onPointerEnter={() => { live.current.hover = m.kind; live.current.kick?.(); }} onPointerLeave={() => { if (live.current.hover === m.kind) live.current.hover = null; live.current.kick?.(); }}
          onFocus={() => { live.current.hover = m.kind; live.current.kick?.(); }} onBlur={() => { if (live.current.hover === m.kind) live.current.hover = null; live.current.kick?.(); }}
          aria-label={`${m.title} ${m.en}，${sum.count} 条`}>
          <div className="jelly-inner" ref={el => { innerRefs.current[m.id] = el; }} style={{filter: MOD_STYLE[m.id].filter + ' url(#vz-jelly-key)'}}>
            <video className="vid jelly-native" ref={vidRef(m.id, 'video')} src={T.media.jelly} poster={T.media.jellyPoster} muted loop playsInline preload="metadata" onLoadedMetadata={e => {e.currentTarget.playbackRate = .65; e.currentTarget.currentTime = (MODULES.indexOf(m) * 1.37) % 6; live.current.syncVideo?.();}}/>
          </div>
        </button>
        <button data-module={m.id} className={`jelly-label ${active ? 'active' : ''} ${hub ? 'below' : revolverVisual ? 'revolver' : 'side'}`} ref={el => { labelRefs.current[m.id] = el; }} onClick={() => onModule(m.id)}
          aria-expanded={active}
          aria-label={`${m.title}，${sum.count} 项，点击展开`}
          title={`${m.title} · ${sum.count} 项`}
          onPointerEnter={() => { live.current.hover = m.kind; live.current.kick?.(); }} onPointerLeave={() => { if (live.current.hover === m.kind) live.current.hover = null; live.current.kick?.(); }}
          onFocus={() => { live.current.hover = m.kind; live.current.kick?.(); }} onBlur={() => { if (live.current.hover === m.kind) live.current.hover = null; live.current.kick?.(); }}
          style={{'--mod': MOD_STYLE[m.id].color, opacity: 0}}>
          <span className="jl-icon"><Icon name={m.icon} size={14}/></span>
          <span className="jl-count">{fmt(sum.count)}</span>
          <span className="jl-name">{m.title}<em>{m.en}</em></span>
          <span className="jl-arrow" aria-hidden="true">↗</span>
        </button>
      </React.Fragment>;
    })}
    {!hub && <div className="fan-track" ref={trackRef} aria-hidden="true"><i/></div>}
    {items.map((n, i) => {
      const meta = itemMeta(n);
      return <button key={n.id} data-item-id={n.id} data-separator={n.separator || undefined} className={`fan-item ${sel === n.id ? 'active' : ''} kind-${n.kind}`} ref={el => { itemRefs.current[i] = el; }} onClick={() => onItem(n.id)} onPointerEnter={() => {live.current.hoverItem = n.id; live.current.kick?.();}} onPointerLeave={() => {live.current.hoverItem = null; live.current.kick?.();}} onFocus={() => {live.current.hoverItem = n.id; live.current.kick?.();}} onBlur={() => {live.current.hoverItem = null; live.current.kick?.();}} style={{'--kc': '#a7ccdc'}} title={n.originalName ? `${n.title} · ${n.originalName}` : n.title} aria-label={`查看 ${n.title}`}>
        <span className="fi-dot"/><span className="fi-index" aria-hidden="true">{String(i + 1).padStart(2, '0')}</span>
        <span className="fi-body">
          <span className="fi-title">{n.originalName || n.short || n.title}</span>
          <span className="fi-meta">{meta.map(([k, en, v], j) => <span key={j} className={k === '↔' ? 'mutual' : ''}>{k}{en && <em>{en}</em>} {v !== '' && <b>{v}</b>}</span>)}</span>
        </span>
        <span className="fi-open" aria-hidden="true">↗</span>
      </button>;
    })}
  </div>;
}

function HomeView({graph, focus, setFocus, onAction, onDelete, currentSessionId, reduced, onSummary, spacePrefs, soulMeta, suspended = false, chat, activeState, renderDetail}) {
  const stageRef = useRef(null);
  const silkRef = useRef(null);
  const analysisRef = useRef(null);
  const exitGhostRef = useRef(null);
  const browserRef = useRef(null);
  const hintRef = useRef(null);
  const prevStageFocusRef = useRef({stage: 'hub', sel: null});
  const [size, setSize] = useState({w: 1280, h: 760});
  const [query, setQuery] = useState('');
  useEffect(() => {setQuery(''); if (live.current) live.current.hoverItem = null;}, [focus.mod]);
  const {mod, sel} = focus;
  const stage = sel ? 'note' : mod ? 'module' : 'hub';
  const allItems = useMemo(() => moduleItems(graph, mod), [graph, mod]);
  const items = useMemo(() => {
    const text = query.trim().toLocaleLowerCase();
    return text ? allItems.filter(n => [n.title, n.short, n.originalName, n.tag].filter(Boolean).join(' ').toLocaleLowerCase().includes(text)) : allItems;
  }, [allItems, query]);
  const live = useRef(null);
  if (!live.current) {
    const now = performance.now();
    live.current = {t0: now, time: 0, stage, mod, items, size, reduced, paused: false, hover: null, itemState: [], fanStart: now, orb: {x: 640, y: 380, s: 400},
      initialized: false, settled: true, wheelTarget: 0,
      springs: {
        dust: sp(.30),
        orb: {x: sp(size.w / 2), y: sp(size.h / 2), s: sp(120), o: sp(1)},
        rev: {colX: sp(280), cy: sp(380), gap: sp(78)},
        browser: {x: sp(0), w: sp(0), ready: false},
        detail: sp(1),
        wheel: sp(0),
        blend: sp(0),
        jelly: Object.fromEntries(MODULES.map(m => [m.id, {x: sp(size.w / 2), y: sp(size.h / 2), s: sp(20), o: sp(1), lo: sp(1)}])),
      }};
    let seen = false;
    try { seen = !!sessionStorage.getItem('neural-intro-seen'); } catch {}
    live.current.introSeen = reduced || seen;
    if (live.current.introSeen) live.current.t0 = now - 6000;
  }
  const pauseScene = suspended || chat;
  Object.assign(live.current, {stage, mod, sel, chat, items, size, spacePrefs, reduced, paused: pauseScene, suspended: pauseScene});
  useLayoutEffect(() => {
    const el = stageRef.current;
    const measure = () => {
      const w = el.clientWidth, h = el.clientHeight, L = live.current, S = L.springs;
      // 开场刚开始时把光球和水母的起点放到真实中心（默认尺寸的中心在大屏上偏左上，开场会像从旁边飞进来）
      if (L.stage === 'hub' && performance.now() - L.t0 < 300) {
        const o = targets({...L, size: {w, h}}, 0).orb;
        Object.assign(S.orb, {x: sp(o.x), y: sp(o.y)});
        for (const m of MODULES) Object.assign(S.jelly[m.id], {x: sp(o.x), y: sp(o.y)});
        L.orb = {...L.orb, x: o.x, y: o.y};
      }
      const seat = composer?.offsetHeight || L.size.seat || 136;
      const browserHeight = browser?.offsetHeight || 0;
      el.closest('.vizor-shell')?.style.setProperty('--vz-seat', seat + 'px');
      if (w > 0 && h > 0) setSize(prev => prev.w === w && prev.h === h && prev.seat === seat &&
        prev.browserHeight === browserHeight ? prev : {w, h, seat, browserHeight});
    };
    const browser = el.querySelector('.module-browser');
    const composer = ownComposer(el);
    measure();
    const ro = new ResizeObserver(measure); ro.observe(el);
    if (composer) ro.observe(composer);
    if (browser) ro.observe(browser);
    return () => ro.disconnect();
  }, [stage, pauseScene]);
  useEffect(() => { try { sessionStorage.setItem('neural-intro-seen', '1'); } catch {} }, []);
  useEffect(() => {
    const el = stageRef.current;
    // Wheel ONLY scrolls overflowed fan lists (never rotates or switches the 3D revolver cylinder).
    const wheel = e => {
      const L = live.current;
      if (L.stage === 'hub' || !(L.fanMax > 0) || e.target.closest?.('.analysis-wrap, .vz-focused-pane, .module-browser, input, textarea')) return;
      e.preventDefault();
      L.scrollT = clamp((L.scrollT || 0) + e.deltaY, 0, L.fanMax);
      L.kick?.();
    };
    el.addEventListener('wheel', wheel, {passive: false});
    return () => el.removeEventListener('wheel', wheel);
  }, []);
  useEffect(() => { live.current.syncVideo?.(); }, [pauseScene]);
  const go = useCallback(id => {
    const n = graph.index.get(id), m = moduleOf(n);
    if (m) setFocus({mod: m.id, sel: id});
  }, [graph, setFocus]);
  const node = sel ? graph.index.get(sel) : null;
  const detail = node && renderDetail ? renderDetail(node) : null;
  const m = MODULES.find(x => x.id === mod);
  const {fan, orb, paneLeft, paneRight, detailLeft, detailRight, revolver, analysisWidth, singleDetail} = targets({size, stage, mod, items, reduced, spacePrefs}, 0);

  // P2-3: Move focus into the Level-3 detail pane when entering single-detail (or if focused trigger became hidden/inert),
  // and restore focus to the previously selected Level-2 directory item when returning to Level 2 (scrolling it into view if needed).
  const itemsRef = useRef(items);
  itemsRef.current = items;
  useEffect(() => {
    const prev = prevStageFocusRef.current;
    prevStageFocusRef.current = {stage, sel};
    if (pauseScene) return;
    const active = document.activeElement;
    if (stage === 'note') {
      const hiddenOrInert = !active || active === document.body || active.closest?.('[inert]') || getComputedStyle(active).display === 'none';
      if ((singleDetail || hiddenOrInert) && analysisRef.current && !analysisRef.current.contains(active)) {
        analysisRef.current.focus({preventScroll: true});
      }
    } else if (prev.stage === 'note' && stage === 'module' && prev.sel) {
      const idx = itemsRef.current.findIndex(n => n.id === prev.sel);
      if (idx >= 0) live.current?.focusItem?.(idx);
      const el = stageRef.current?.querySelector(`.fan-item[data-item-id="${CSS.escape(prev.sel)}"]`);
      if (el && !el.inert && (!active || active === document.body || active.closest?.('.analysis-wrap, .vizor-entry'))) {
        el.focus({preventScroll: true});
      }
    }
  }, [stage, sel, singleDetail, pauseScene]);

  return <section ref={stageRef} className={`home-stage stage-${stage} ${singleDetail ? 'single-detail' : ''} ${live.current.introSeen ? 'intro-done' : ''}`} data-motion={suspended ? 'paused' : 'running'} style={fan ? {
    ...(paneLeft ? {'--pane-left': paneLeft + 'px'} : {}),
    ...(paneRight ? {'--pane-right': paneRight + 'px'} : {}),
    ...(detailLeft ? {'--detail-left': detailLeft + 'px'} : {}),
    ...(detailRight ? {'--detail-right': detailRight + 'px'} : {}),
    ...(analysisWidth ? {'--analysis-width': analysisWidth + 'px'} : {}),
    ...(revolver ? {'--rev-lw': revolver.labelW + 'px', '--rev-lh': revolver.labelH + 'px'} : {}),
    '--browser-x': fan.x + 'px', '--browser-width': fan.width + 'px',
    '--browser-top': NARROW_TOP + 'px', '--shortcut-width': fan.labelWidth && fan.labelWidth + 'px',
  } : {
    '--hub-x': orb.x + 'px', '--hub-y': orb.y + 'px', '--hub-orb': orb.s + 'px',
  }} aria-label="创作神经图谱">
    <SilkBackground frameRef={silkRef} suspended={suspended} activeState={activeState}/>
    <Scene silkRef={silkRef} browserRef={browserRef} hintRef={hintRef} analysisRef={analysisRef} exitGhostRef={exitGhostRef} onSummary={onSummary} spacePrefs={spacePrefs} soulMeta={soulMeta} graph={graph} items={stage === 'hub' ? EMPTY_SCENE_ITEMS : items} sel={sel} live={live}
      onModule={id => { setQuery(''); setFocus({mod: id, sel: null}); }}
      onItem={id => { const n = graph.index.get(id); if (n && n.instantAction && n.action) { onAction(n); return; } if (n && (n.action === 'skills' || n.action === 'plugins')) { onAction(n); return; } setFocus({mod, sel: id}); }}/>

    {stage !== 'hub' && <header ref={browserRef} className="module-browser">
      <div className="module-browser-heading"><div><span className="module-eyebrow">{m.en.toUpperCase()} / DAFEIYU</span><h1>{m.title}</h1></div><span className="module-total">{allItems.length}<small>项入口</small></span></div>
      <label className="module-search"><Icon name="search" size={15}/><input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder={mod === 'ideas' ? '搜索人格、手账或会话…' : '搜索当前分类…'} aria-label="搜索当前分类"/>{query && <button type="button" aria-label="清空搜索" onClick={() => setQuery('')}>×</button>}</label>
      <div className="module-list-caption"><span>{query.trim() ? `找到 ${items.length} 项` : '全部记录'}</span><span>点击打开 ↗</span></div>
      {items.length === 0 && <div className="module-empty" role="status">{query.trim() ? '没有找到匹配的记录' : '这里暂时没有记录'}{query.trim() && <button onClick={() => setQuery('')}>清空搜索</button>}</div>}
    </header>}

    {stage === 'module' && <p ref={hintRef} className="module-hint">{items.length > 9 ? `共 ${items.length} 项 · 滚轮浏览，点击查看` : '点击查看'}</p>}

    <div ref={el => { exitGhostRef.current = el; if (el) el.inert = true; }} className="vz-detail-exit" aria-hidden="true" style={{display: 'none'}}/>

    {node && <aside ref={analysisRef} tabIndex={-1} className="analysis-wrap" key={detail ? detail.key : sel}>
      {detail ? detail.content : (
        <Analysis graph={graph} node={node} module={m} onGo={go} onAction={onAction} onDelete={onDelete} currentSessionId={currentSessionId} onClose={() => setFocus({mod, sel: null})}/>
      )}
    </aside>}
  </section>;
}

export const Home = React.memo(HomeView);
