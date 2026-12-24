import React, {useEffect, useLayoutEffect, useMemo, useRef, useState, useCallback} from 'react';
import {MODULES, KINDS, stats, askGraph, moduleOf} from './graph';
import {Icon} from './icons';
import {NetworkCanvas} from './NetworkCanvas';
import {Analysis} from './Analysis';
import {T} from './theme';
import {CONFIG} from './config';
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
// 条目列：放得下就均匀铺开；放不下就固定行距，用滚轮滚动，绝不叠在一起
function fanLayout(n, x, top, bottom) {
  const GAP = 52, avail = Math.max(110, bottom - top), fit = Math.floor(avail / GAP) + 1;
  if (n <= fit) {
    const span = Math.min(avail, Math.max(0, n - 1) * 54);
    return {x, y0: top + (avail - span) / 2, gap: n > 1 ? span / (n - 1) : 0, avail: span, maxScroll: 0};
  }
  return {x, y0: top, gap: GAP, avail, maxScroll: (n - 1) * GAP - avail};
}
function targets(L, t) {
  const {w: W, h: H} = L.size, st = L.stage, narrow = W < 760;
  const swim = 0; // Static entry anchors: no continuous drift.
  const res = {orb: {}, jelly: {}, fan: null};
  if (st === 'hub') {
    const panelEdge = W > 1080 ? 276 : W > 820 ? 274 : 0;
    const innerW = Math.max(320, W - panelEdge * 2);
    const s = narrow
      ? clamp(W * .60, 192, 296)
      : clamp(Math.min(innerW * .56, H * .46), 210, 410);
    const cy = narrow ? H * .39 : H * .39;
    res.orb = {x: W / 2, y: cy, s};
    const jsBase = narrow ? 88 : clamp(innerW * .125, 82, 134);
    const safeRx = narrow ? W * .39 : Math.max(115, innerW / 2 - 92);
    const rx = narrow ? W * .39 : Math.min(W * .41, 720, safeRx);
    const ry = narrow ? H * .21 : Math.min(H * .26, 224);
    // 星轨：模块静止锚点所在的椭圆，中心让位给丝带光环，两侧为遥测与天气面板留白，底部为悬浮输入框留白
    res.ring = {rx, ry, hole: {x: W / 2, y: cy, rx: Math.min(H * .44, rx * .74), ry: Math.min(H * .42, ry * 1.12)}};
    const minX = panelEdge + (W > 820 ? 94 : jsBase * .56 + 12);
    const maxX = Math.max(minX, W - panelEdge - (W > 820 ? 94 : jsBase * .56 + 12));
    const minY = 82;
    const maxY = Math.max(minY + 40, H - 285);
    MODULES.forEach((m, i) => {
      // Resolve a stable rest position first. Animated angles must not switch avoidance sides.
      const a = m.angle * Math.PI / 180;
      const js = jsBase;
      let jx = W / 2 + Math.cos(a) * rx;
      let jy = clamp(cy + Math.sin(a) * ry, minY, maxY);
      const minD = Math.min(rx * .95, s * .46 + js * .58 + 18);
      const dx = jx - W / 2, dy = jy - cy;
      const d = Math.hypot(dx, dy) || 1;
      if (d < minD) {
        jx = W / 2 + dx / d * minD;
        jy = clamp(cy + dy / d * minD, minY, maxY);
        const needX = Math.sqrt(Math.max(0, minD * minD - (jy - cy) ** 2));
        if (Math.abs(jx - W / 2) < needX) {
          jx = W / 2 + (Math.cos(a) < -.3 ? -needX : needX);
        }
      }
      // 上方两个入口也使用刻度环的椭圆方程；窄屏保留紧凑避让。
      if (m.id === 'concepts' || m.id === 'agents') {
        const side = m.id === 'concepts' ? -1 : 1;
        if (narrow) {
          jx = W * (side < 0 ? .23 : .77);
          jy = clamp(H * .20, minY, maxY);
        } else {
          const availableX = Math.max(0, W / 2 - panelEdge - js * .65 - 18);
          const topRatio = clamp((cy - minY) / ry, 0, 1);
          const minRatio = Math.sqrt(Math.max(0, 1 - topRatio * topRatio));
          const ratio = clamp(Math.min(.78, availableX / Math.max(1, rx)), minRatio, 1);
          jx = W / 2 + side * rx * ratio;
          jy = clamp(cy - ry * Math.sqrt(Math.max(0, 1 - ratio * ratio)), minY, maxY);
        }
      }
      jx = clamp(jx, minX, maxX);
      jy = clamp(jy, minY, maxY);
      // Small continuous drift around the fixed anchor, including at the top boundary.
      jx += swim * 5 * Math.sin(t * .27 + i * 1.7);
      const driftY = Math.min(4, Math.max(0, jy - minY), Math.max(0, maxY - jy));
      jy += swim * driftY * Math.sin(t * .32 + i * 2.1);
      res.jelly[m.id] = {x: jx, y: jy, s: js, o: 1, tilt: swim * 6 * Math.sin(t * .6 + i)};
    });
  } else if (narrow) {
    res.orb = {x: 40, y: 156, s: 86};
    MODULES.forEach((m, i) => {
      const sel = m.id === L.mod, k = slotOf(L.mod, m.id);
      res.jelly[m.id] = {x: 104 + k * (W - 136) / (MODULES.length - 1), y: 152 + swim * 4 * Math.sin(t * .9 + i * 2), s: sel ? 76 : 54, o: sel ? 1 : .55, tilt: swim * 3 * Math.sin(t * .6 + i)};
    });
    res.fan = {...fanLayout(L.items.length, 28, 354, H - 104), width: W - 62};
  } else {
    const detail = st === 'note';
    const panelWidth = clamp(W * .33, 380, 470);
    const right = detail ? W - panelWidth - 64 : W - 64;
    const rowWidth = detail ? clamp(W * .19, 220, 310) : clamp(W * .34, 300, 500);
    const listX = Math.max(326, right - rowWidth);
    const colX = Math.min(W * .36, listX - 270);
    const cy = H * .51;
    const ox = Math.max(82, colX * .42);
    res.orb = {x: ox, y: cy, s: 158};
    const gap = clamp((H - 300) / 5, 80, 122);
    MODULES.forEach((m, i) => {
      const selected = m.id === L.mod, k = slotOf(L.mod, m.id);
      res.jelly[m.id] = {x: Math.max(78, colX), y: cy + (k - 2) * gap + swim * 2 * Math.sin(t * .55 + i * 2), s: selected ? 116 : 90, o: selected ? 1 : .66, tilt: swim * 2 * Math.sin(t * .4 + i)};
    });
    res.fan = {...fanLayout(L.items.length, listX, 220, H - 96), width: Math.max(180, right - listX)};
  }
  return res;
}

// 选中的模块排在列的正中间（第 2 格），其余模块按原顺序分列上下，触须从中间向上下对称展开。
function slotOf(selId, id) {
  const others = MODULES.filter(m => m.id !== selId).map(m => m.id);
  const order = [others[0], others[1], selId, ...others.slice(2)];
  const k = order.indexOf(id);
  return k < 0 ? MODULES.findIndex(m => m.id === id) : k;
}

function spring(st, target, dt, k = 62) {
  st.x = target; st.v = 0; return target;
  const c = 2 * Math.sqrt(k);
  st.v += (-k * (st.x - target) - c * st.v) * dt;
  st.x += st.v * dt;
  return st.x;
}
const sp = x => ({x, v: 0});
// 光球边缘向外飘散的光点（光球本地坐标，画布 1012×1012，中心 506）
const DUST = Array.from({length: 96}, (_, i) => ({a: i * 2.39996, v: .035 + (i * 37 % 100) / 100 * .06, o: (i * .618034) % 1, w: (i % 2 ? 1 : -1) * (.15 + (i % 7) * .05), s: .7 + (i % 5) * .32, b: .45 + (i % 3) * .25, c: T.dust[i % T.dust.length]}));
// 光球与水母的视频逐帧画到 <canvas> 上显示：部分内置 / 嵌入式浏览器不合成 <video> 画面（解码正常但页面上是空的），
// 画布在所有浏览器里都能显示。视频本身透明地留在原位负责播放；未加载好时先画封面图。
const EMPTY_SCENE_ITEMS = Object.freeze([]);
const bez = (p0, p1, p2, p3, u) => { const m = 1 - u; return m * m * m * p0 + 3 * m * m * u * p1 + 3 * m * u * u * p2 + u * u * u * p3; };

function Scene({graph, items, onModule, onItem, live, sel}) {
  const dustRef = useRef(null);
  const orbRef = useRef(null), jellyRefs = useRef({}), innerRefs = useRef({}), labelRefs = useRef({}), threadRefs = useRef({}), pulseRefs = useRef({});
  const itemRefs = useRef([]), fanRefs = useRef([]), fanPulseRefs = useRef([]);
  const fieldRef = useRef(null), apertureRef = useRef(null), orbitRef = useRef(null);
  const vids = useRef({});
  const vidRef = (id, part) => el => { (vids.current[id] ||= {})[part] = el; };
  const summaries = useMemo(() => Object.fromEntries(MODULES.map(m => [m.id, moduleSummary(graph, m)])), [graph]);

  useLayoutEffect(() => { live.current.itemState = items.map(() => null); live.current.fanStart = performance.now(); live.current.scrollT = 0; live.current.scrollC = 0; }, [items, live]);
  const trackRef = useRef(null);

  useEffect(() => {
    let raf, last = performance.now(), lastDraw = -Infinity, lastDust = -Infinity;
    let visible = true;
    const visibility = new IntersectionObserver(entries => { visible = entries.some(e => e.isIntersecting); live.current.sceneVisible = visible; live.current.syncVideo?.(); });
    if (orbRef.current?.parentElement) visibility.observe(orbRef.current.parentElement);
    const dustSprites = new Map(T.dust.map(color => {
      const c = document.createElement('canvas'); c.width = c.height = 64;
      const ctx = c.getContext('2d'), g = ctx.createRadialGradient(32,32,0,32,32,32);
      g.addColorStop(0, `rgba(${color},1)`); g.addColorStop(1, `rgba(${color},0)`);
      ctx.fillStyle = g; ctx.fillRect(0,0,64,64); return [color,c];
    }));
    const labelSizes = new WeakMap();
    const labelObserver = new ResizeObserver(entries => {
      for (const {target} of entries) labelSizes.set(target, {w:target.offsetWidth,h:target.offsetHeight});
    });
    for (const el of Object.values(labelRefs.current)) if (el) {
      labelSizes.set(el, {w:el.offsetWidth,h:el.offsetHeight}); labelObserver.observe(el);
    }
    const S = live.current.springs;
    const step = now => {
      const L = live.current;
      const items = L.stage === 'hub' ? EMPTY_SCENE_ITEMS : L.items;
      const sel = L.sel;
      // rAF 给的是帧开始时间，可能早于上面记录的 last；负的 dt 会让后续计算出现 NaN，所以限制为 ≥ 0
      const dt = Math.max(0, Math.min(1 / 30, (now - last) / 1000)); last = Math.max(last, now);
      if (!L.paused) L.time += dt;
      const t = 0, since = (now - L.t0) / 1000;
      const T = targets(L, t);
      const intro = false;
      // 光球
      const orbS = intro && since < .15 ? T.orb.s * .35 : T.orb.s;
      const ox = spring(S.orb.x, T.orb.x, dt), oy = spring(S.orb.y, T.orb.y, dt), os = spring(S.orb.s, orbS, dt, 40), oo = spring(S.orb.o, intro && since < .1 ? 0 : 1, dt, 30);
      L.orb = {x: ox, y: oy, s: os};
      if (apertureRef.current && L.stage !== 'hub') {
        const narrow = L.size.w < 760;
        const diameter = narrow ? 140 : Math.min(L.size.w * .52, L.size.h * .78);
        apertureRef.current.style.cssText = `left:${narrow ? 52 : L.size.w * .19}px;top:${narrow ? 155 : L.size.h * .51}px;width:${diameter}px;height:${diameter}px`;
      }
      // Depth field shares the scene clock and stops with the existing visibility/pause controls.
      if (fieldRef.current && L.stage !== 'hub' && now - (L.lastField || 0) >= 1000 / 24 - 1) {
        L.lastField = now;
        const canvas = fieldRef.current, w = L.size.w, h = L.size.h;
        const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
        if (canvas.width !== Math.round(w*dpr) || canvas.height !== Math.round(h*dpr)) {
          canvas.width = Math.round(w*dpr); canvas.height = Math.round(h*dpr);
        }
        const ctx = canvas.getContext('2d');
        ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,w,h);
        const center = w * .18, cy = h * .51, radius = Math.min(w * .16, h * .25);
        const time = L.reduced ? 0 : t;
        // Few wide orbital arcs, thin enough to leave the content unobstructed.
        for(let ring=0;ring<3;ring++) {
          ctx.save();ctx.translate(center,cy);ctx.rotate(-.38+ring*.52);
          ctx.strokeStyle = ring===1?'rgba(224,194,141,.23)':'rgba(142,205,229,.20)';
          ctx.lineWidth=.7;ctx.beginPath();ctx.ellipse(0,0,radius*(1+ring*.12),radius*(.43+ring*.08),0,0,Math.PI*2);ctx.stroke();
          for(let k=0;k<2;k++) {
            const a=time*(ring===1?-.10:.08)+ring*2+k*Math.PI;
            ctx.strokeStyle=ring===1?'rgba(228,198,151,.34)':'rgba(193,234,255,.34)';
            ctx.lineWidth=.9;ctx.beginPath();ctx.ellipse(0,0,radius*(1+ring*.12),radius*(.43+ring*.08),0,a-.16,a);ctx.stroke();
            const x=Math.cos(a)*radius*(1+ring*.12), y=Math.sin(a)*radius*(.43+ring*.08);
            ctx.fillStyle=ring===1?'#e4c697':'#c1eaff';ctx.beginPath();ctx.arc(x,y,3.4,0,Math.PI*2);ctx.fill();
          }
          ctx.restore();
        }
        for(let k=0;k<100;k++) {
          const x=((k*.6180339)%1)*w, y=((k*.381966+time*(.002+(k%5)*.0008))%1)*h;
          const rightDim=x>w*.66?.24:1, alpha=(.092+.125*(.5+.5*Math.sin(time*.5+k)))*rightDim, dotA=(.18+.25*(.5+.5*Math.sin(time*.5+k)))*rightDim;
          ctx.fillStyle=k%7===0?`rgba(226,198,151,${dotA})`:`rgba(163,219,240,${dotA})`;
          ctx.fillRect(x,y,k%9===0?1.8:1,k%9===0?1.8:1);
          if(k%9===0 && x<w*.40) {
            const len=18+k%48;
            const g=ctx.createLinearGradient(x,y-len,x,y);g.addColorStop(0,'rgba(116,190,219,0)');g.addColorStop(1,`rgba(137,210,238,${alpha*.3})`);
            ctx.fillStyle=g;ctx.fillRect(x,y-len,.6,len);
          }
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
          h.setAttribute('cx', hole.x); h.setAttribute('cy', hole.y); h.setAttribute('rx', hole.rx); h.setAttribute('ry', hole.ry);
        }
      }
      if (orbRef.current) { orbRef.current.style.transform = `translate3d(${ox - os / 2}px,${oy - os / 2}px,0) scale(${os / 460})`; orbRef.current.style.opacity = clamp(oo, 0, 1); }
      const dust = dustRef.current;
      if (false && dust && now - lastDust >= 1000 / 24 - 1) {
        lastDust = now;
        const di = clamp(spring(S.dust, L.stage === 'hub' ? .30 : .55, dt, 18), 0, 1);
        const ctx = dust.getContext('2d');
        ctx.setTransform(.5, 0, 0, .5, 0, 0);
        ctx.clearRect(0, 0, 1012, 1012);
        if (!L.reduced && di > .02) {
          const sc = Math.max(os / 460, .2);
          ctx.globalCompositeOperation = 'lighter';
          for (const p of DUST) {
            const age = t - p.o * 3.2;
            if (age < 0) continue;
            const ph = (age * p.v) % 1, r = 135 + ph * 355, a = p.a + ph * p.w;
            const x = 506 + Math.cos(a) * r, y = 506 + Math.sin(a) * r * .96;
            const envelope = Math.min(1, ph / .06) * Math.pow(1 - ph, .75);
            const al = Math.min(.92, di * 1.35 * envelope * p.b), rad = p.s / sc * 2.2;
            ctx.globalAlpha = al;
            ctx.drawImage(dustSprites.get(p.c), x-rad, y-rad, rad*2, rad*2);

          }
        }
      }
      if (dust) dust.getContext('2d').globalAlpha = 1;
      // 水母
      MODULES.forEach((m, i) => {
        const j = S.jelly[m.id], tg = T.jelly[m.id];
        const gated = intro && since < 1 + i * .17;
        const x = spring(j.x, gated ? ox : tg.x, dt), y = spring(j.y, gated ? oy : tg.y, dt), s = spring(j.s, gated ? 24 : tg.s, dt), o = spring(j.o, gated ? 0 : tg.o, dt, 40);
        const settled = Math.hypot(x - tg.x, y - tg.y) < 16 && Math.abs(s - tg.s) < 10;
        const labelReady = true;
        const lo = spring(j.lo, labelReady ? tg.o : 0, dt, 40);
        j.cur = {x, y, s};
        const el = jellyRefs.current[m.id], inner = innerRefs.current[m.id], lab = labelRefs.current[m.id];
        if (el) { el.style.transform = `translate3d(${x - s / 2}px,${y - s * .375}px,0) scale(${s / 200})`; el.style.opacity = clamp(o, 0, 1); }
        if (inner) inner.style.transform = `rotate(${tg.tilt}deg) scaleX(${MOD_STYLE[m.id].flip})`;
        if (lab) {
          const measured = labelSizes.get(lab);
          const lw = measured?.w || 168, lh = measured?.h || 76;
          const hub = L.stage === 'hub', narrow = L.size.w < 760;
          // 侧列时标签放在水母右边缘之外再空 10px，触须不压标签
          const rightCard = false;
          const hubPad = L.size.w > 820 ? 286 : narrow ? 12 : 24;
          const lx = rightCard ? Math.min(x + s * .32 + 8, L.size.w - lw - 16) : hub ? clamp(x - lw / 2, hubPad, Math.max(hubPad, L.size.w - lw - hubPad)) : narrow ? x - lw / 2 : x + s * .5 + 10;
          const ly = rightCard ? y - lh / 2 : hub ? y + s * .36 : narrow ? y + s * .36 : y - lh / 2;
          const labelAlpha = clamp(narrow && !hub && m.id !== L.mod ? 0 : lo, 0, 1);
          lab.style.transform = `translate3d(${lx}px,${ly + (L.reduced ? 0 : (1 - labelAlpha) * 6)}px,0)`;
          lab.style.opacity = labelAlpha;
          lab.style.visibility = labelAlpha > .015 ? 'visible' : 'hidden';
          lab.style.pointerEvents = labelAlpha > .85 ? 'auto' : 'none';
          lab.inert = labelAlpha <= .85;
          j.label = {x: lx, y: ly, w: lw, h: lh};
        }
        // 光球 → 水母：神经丝与往返脉冲
        const g = threadRefs.current[m.id];
        if (g) {
          let x1, y1, x2, y2, c1x, c1y, c2x, c2y;
          if (L.stage === 'hub') {
            const dx = x - ox, dy = y - oy, d = Math.hypot(dx, dy) || 1, ux = dx / d, uy = dy / d;
            x1 = ox + ux * os * .2; y1 = oy + uy * os * .2; x2 = x - ux * s * .22; y2 = y - uy * s * .1;
            const bend = 26 * Math.sin(t * .5 + i);
            c1x = x1 + dx * .35 - uy * bend; c1y = y1 + dy * .35 + ux * bend; c2x = x1 + dx * .7 + uy * bend; c2y = y1 + dy * .7 - ux * bend;
          } else {
            x1 = ox + os * .3; y1 = oy; x2 = x - s * .34; y2 = y;
            const dx = x2 - x1; c1x = x1 + dx * .55; c1y = y1; c2x = x2 - dx * .55; c2y = y2;
          }
          const d = `M${x1},${y1} C${c1x},${c1y} ${c2x},${c2y} ${x2},${y2}`;
          const active = m.id === L.mod || m.kind === L.hover;
          g.glow.setAttribute('d', d); g.core.setAttribute('d', d);
          const vis = clamp(o, 0, 1) * (L.stage === 'hub' ? 1 : active ? 1 : .45);
          g.glow.style.opacity = vis * (active ? .22 : .10); if (!g.softLayers) {
  g.softLayers = [ [16,.05], [10,.10], [5,.18] ].map(([width,alpha]) => {
    const p = g.glow.cloneNode(false);
    p.removeAttribute('class'); p.setAttribute('fill','none');
    p.setAttribute('stroke','currentColor'); p.setAttribute('stroke-width',width);
    p.setAttribute('stroke-linecap','round'); p.style.pointerEvents='none';
    g.glow.parentNode.insertBefore(p,g.glow); return {p,alpha};
  });
}
g.softLayers.forEach(({p,alpha}) => {p.setAttribute('d',d);p.style.opacity=vis*alpha;});
g.glow.style.strokeWidth='1.8'; g.glow.style.stroke='currentColor';
g.glow.style.opacity=vis*.75;
g.core.style.stroke='#f4faff'; g.core.style.strokeWidth='.8';
g.core.style.opacity=vis*.7;
          const pulses = pulseRefs.current[m.id] || [];
          pulses.forEach((c, k) => {
            if (!c) return;
            const inbound = k === 2;
            let u = ((t * (inbound ? .23 : .31) + k * .5 + i * .17) % 1);
            if (inbound) u = 1 - u;
            c.setAttribute('cx', bez(x1, c1x, c2x, x2, u)); c.setAttribute('cy', bez(y1, c1y, c2y, y2, u));
            c.style.opacity = 0;
          });
        }
      });
      // 选中模块 → 多篇笔记（触须式扇形展开）
      const sj = L.mod && S.jelly[L.mod];
      if (T.fan && sj?.label) {
        const narrow = L.size.w < 760;
        const ox2 = narrow ? sj.label.x + sj.label.w / 2 : sj.label.x + sj.label.w + 6, oy2 = narrow ? sj.label.y + sj.label.h + 4 : sj.cur.y;
        const maxS = T.fan.maxScroll || 0;
        L.fanMax = maxS;
        L.scrollT = clamp(L.scrollT || 0, 0, maxS);
        L.scrollC = (L.scrollC || 0) + (L.scrollT - (L.scrollC || 0)) * Math.min(1, dt * 12);
        const tr = trackRef.current;
        if (tr) {
          tr.style.display = maxS > 0 ? 'block' : 'none';
          if (maxS > 0) {
            const th = Math.max(36, T.fan.avail * T.fan.avail / (T.fan.avail + maxS));
            tr.style.left = (L.size.w - 24) + 'px'; tr.style.top = (T.fan.y0 - 15) + 'px'; tr.style.height = (T.fan.avail + 30) + 'px';
            tr.firstChild.style.height = th + 'px'; tr.firstChild.style.transform = `translateY(${(T.fan.avail + 30 - th) * (L.scrollC / maxS)}px)`;
          }
        }
        items.forEach((n, i) => {
          if (!L.itemState[i]) L.itemState[i] = {x: sp(ox2), y: sp(oy2), o: sp(0)};
          const st = L.itemState[i];
          // 触须一根一根依次长出（20 条约 1.8 秒），形成伞状开花的节奏
          const ready = true;
          const ty = T.fan.y0 + i * T.fan.gap - L.scrollC + (L.reduced || maxS ? 0 : Math.sin(t * .8 + i * .9) * 2);
          const tx = T.fan.x;
          const outside = ty < T.fan.y0 - 4 ? T.fan.y0 - 4 - ty : ty > T.fan.y0 + T.fan.avail + 4 ? ty - T.fan.y0 - T.fan.avail - 4 : 0;
          const vis = maxS ? clamp(1 - outside / 28, 0, 1) : 1;
          const x = spring(st.x, ready ? tx : ox2, dt, 70), y = spring(st.y, ready ? ty : oy2, dt, 70), o = spring(st.o, ready ? vis : 0, dt, 50);
          const el = itemRefs.current[i];
          if (el) { el.style.transform = `translate3d(${x}px,${y - 21}px,0)`; el.style.width = T.fan.width + 'px'; el.style.opacity = clamp(o, 0, 1); el.style.pointerEvents = vis > .55 && o > .65 ? 'auto' : 'none'; el.inert = vis <= .55 || o <= .65; }
          const p = fanRefs.current[i];
          if (p) {
            const dx = x - ox2, sway = L.reduced ? 0 : Math.sin(t * 1.1 + i * .7) * 7;
            const c1x = ox2 + dx * .5, c1y = oy2 + sway, c2x = x - dx * .45, c2y = y - sway * .5;
            p.setAttribute('d', `M${ox2},${oy2} C${c1x},${c1y} ${c2x},${c2y} ${x},${y}`);
            const on = sel === n.id || L.hoverItem === n.id;
            const focused = !!sel || !!L.hoverItem;
            p.style.opacity = clamp(o, 0, 1) * (focused ? (on ? .70 : .035) : .13);
            p.style.strokeWidth = on ? 1.4 : .7;
            p.style.stroke = on ? '#e0c79e' : '#9dcfe3';
            (fanPulseRefs.current[i] || []).forEach((c, k) => {
              if (!c) return;
              let u = (t * (k ? .27 : .36) + i * .13 + k * .5) % 1;
              if (k) u = 1 - u;
              c.setAttribute('cx', bez(ox2, c1x, c2x, x, u)); c.setAttribute('cy', bez(oy2, c1y, c2y, y, u));
              c.style.opacity = 0;
            });
          }
        });
      } else {
        if (trackRef.current) trackRef.current.style.display = 'none';
        L.fanMax = 0;
        L.scrollT = 0;
        L.scrollC = 0;
      }
      // 光球与水母的视频画面
    };
    // 每帧先排好下一帧再执行：某一帧出错也不会让光球和水母停住
    let warned = false, signature = '';
    const frame = () => {
      raf = setTimeout(frame, 120);
      const L = live.current;
      if (document.hidden || !visible || L.suspended) { last = performance.now(); return; }
      const key = [L.stage,L.mod,L.sel,L.size.w,L.size.h,L.hover,L.hoverItem,L.scrollT,items,L.fanStart].join('|');
      const scrolling = Math.abs((L.scrollT || 0) - (L.scrollC || 0)) > .15;
      if (key === signature && !scrolling) return;
      signature = key;
      try { step(performance.now()); } catch (err) { if (!warned) { warned = true; console.error(err); } }
    };
    frame();
    return () => { clearTimeout(raf); labelObserver.disconnect(); visibility.disconnect(); };
  }, [live]);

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
  return <div className={`scene stage-${live.current.stage}`}>
    {hub && <CornerTelemetry/>}
    {!hub && <>
      <canvas ref={fieldRef} className="subspace-field" aria-hidden="true"/>
      <div ref={apertureRef} className="subspace-aperture" aria-hidden="true"><i/><b/><span/><em/></div>
      <div className="subspace-readout" aria-hidden="true"><span>VIZOR / NEURAL FIELD</span><strong>空间索引</strong><small>CORE <i/> {MODULES.find(m => m.id === live.current.mod)?.en.toUpperCase()}</small></div>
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
          onPointerEnter={() => { live.current.hover = m.kind; }} onPointerLeave={() => { live.current.hover = null; }}
          aria-label={`${m.title} ${m.en}，${sum.count} 条`}>
          <div className="jelly-inner" ref={el => { innerRefs.current[m.id] = el; }} style={{filter: MOD_STYLE[m.id].filter + ' url(#vz-jelly-key)'}}>
            <video className="vid jelly-native" ref={vidRef(m.id, 'video')} src={T.media.jelly} poster={T.media.jellyPoster} muted loop playsInline preload="metadata" onLoadedMetadata={e => {e.currentTarget.playbackRate = .65; e.currentTarget.currentTime = (MODULES.indexOf(m) * 1.37) % 6; live.current.syncVideo?.();}}/>
          </div>
        </button>
        <button data-module={m.id} className={`jelly-label ${active ? 'active' : ''} ${hub ? 'below' : 'side'}`} ref={el => { labelRefs.current[m.id] = el; }} onClick={() => onModule(m.id)} aria-expanded={active} aria-label={`${m.title}，${sum.count} 项，点击展开`} title={`${m.title} · ${sum.count} 项`}
          onPointerEnter={() => { live.current.hover = m.kind; }} onPointerLeave={() => { live.current.hover = null; }} style={{'--mod': MOD_STYLE[m.id].color, opacity: 0}}>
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
      return <button key={n.id} className={`fan-item ${sel === n.id ? 'active' : ''} kind-${n.kind}`} ref={el => { itemRefs.current[i] = el; }} onClick={() => onItem(n.id)} onPointerEnter={() => {live.current.hoverItem = n.id;}} onPointerLeave={() => {live.current.hoverItem = null;}} onFocus={() => {live.current.hoverItem = n.id;}} onBlur={() => {live.current.hoverItem = null;}} style={{'--kc': '#a7ccdc'}} title={n.originalName ? `${n.title} · ${n.originalName}` : n.title} aria-label={`查看 ${n.title}`}>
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

function Dock({graph, onGo}) {
  const s = useMemo(() => stats(graph), [graph]);
  const [q, setQ] = useState('');
  const [cards, setCards] = useState(null);
  const typing = useRef(null);
  const ask = text => { if (text.trim()) setCards({q: text, list: askGraph(graph, text)}); };
  const typeAsk = text => {
    clearInterval(typing.current);
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { setQ(text); ask(text); return; }
    let i = 0; setQ('');
    typing.current = setInterval(() => { i++; setQ(text.slice(0, i)); if (i >= text.length) { clearInterval(typing.current); setTimeout(() => ask(text), 220); } }, 45);
  };
  useEffect(() => () => clearInterval(typing.current), []);
  const kpis = [['内容节点', 'Notes', s.content], ['连接', 'Links', s.links], ['双向共振', 'Mutual', s.mutual], ['未创建', 'Unresolved', s.ghosts]];
  return <div className="dock">
    {cards && <section className="ask-results glass" aria-live="polite">
      <header><span><Icon name="spark" size={14}/>图谱分析 <em>Graph analysis</em></span><small>本地规则检索 · Local rules, no AI</small><button className="icon-btn" aria-label="关闭分析" onClick={() => setCards(null)}><Icon name="close" size={14}/></button></header>
      <div className="ask-cards">{cards.list.map((c, i) => <article key={i} className={`ask-card tone-${c.tone}`} style={{animationDelay: i * 90 + 'ms'}}>
        <h4>{c.title} <em>{c.en}</em></h4>
        <p>{c.text}</p>
        {c.items?.length > 0 && <div className="chip-row">{c.items.slice(0, 8).map((id, k) => <button key={id} className="chip" style={{'--kc': KINDS[graph.index.get(id)?.kind]?.color}} onClick={() => onGo(id)}>{c.names[k]}{c.meta?.[k] && <small>{c.meta[k]}</small>}</button>)}</div>}
        {c.pairs && <div className="pair-list">{c.pairs.map(([a, b, why], k) => <button key={k} onClick={() => onGo(a)}><span>{graph.index.get(a)?.short}</span><i>⇄</i><span>{graph.index.get(b)?.short}</span><small>{why}</small></button>)}</div>}
      </article>)}</div>
    </section>}
    <div className="dock-panel glass">
      <div className="dock-kpis">{kpis.map(([k, en, v]) => <div key={k}><span>{k} <em>{en}</em></span><strong>{v}</strong></div>)}</div>
      <form className="ask" onSubmit={e => { e.preventDefault(); ask(q); }}>
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="问问你的创作图谱… Ask your graph" aria-label="向图谱提问"/>
        <button className="send" aria-label="提交问题"><Icon name="send" size={16}/></button>
      </form>
      <div className="dock-chips">
        <span className="me"><Icon name="agent" size={13}/>我的图谱 <em>My graph</em></span>
        {['双向连接有哪些？', '最核心的内容', '下一篇写什么', '未创建的笔记'].map(x => <button key={x} onClick={() => typeAsk(x)}>{x}</button>)}
      </div>
    </div>
  </div>;
}

function HomeView({graph, layout, focus, setFocus, onAction, onDelete, currentSessionId, onAbout, reduced, suspended = false}) {
  const stageRef = useRef(null);
  const [size, setSize] = useState({w: 1280, h: 760});
  const [paused, setPaused] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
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
      springs: {dust: sp(.30), orb: {x: sp(size.w / 2), y: sp(size.h / 2), s: sp(120), o: sp(0)}, jelly: Object.fromEntries(MODULES.map(m => [m.id, {x: sp(size.w / 2), y: sp(size.h / 2), s: sp(20), o: sp(0), lo: sp(0)}]))}};
    let seen = false;
    try { seen = !!sessionStorage.getItem('neural-intro-seen'); } catch {}
    live.current.introSeen = reduced || seen;
    if (live.current.introSeen) live.current.t0 = now - 6000;
  }
  Object.assign(live.current, {stage, mod, sel, items, size, reduced, paused: paused || suspended, suspended});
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
      if (w > 0 && h > 0) setSize(prev => prev.w === w && prev.h === h ? prev : {w, h});
    };
    measure();
    const ro = new ResizeObserver(measure); ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => { try { sessionStorage.setItem('neural-intro-seen', '1'); } catch {} }, []);
  useEffect(() => {
    const el = stageRef.current;
    const wheel = e => {
      const L = live.current;
      if (L.stage === 'hub' || !(L.fanMax > 0) || e.target.closest?.('.analysis-wrap, .module-browser, input, textarea')) return;
      e.preventDefault();
      L.scrollT = clamp((L.scrollT || 0) + e.deltaY, 0, L.fanMax);
    };
    el.addEventListener('wheel', wheel, {passive: false});
    return () => el.removeEventListener('wheel', wheel);
  }, []);
  useEffect(() => { live.current.syncVideo?.(); }, [paused, suspended]);
  useEffect(() => {
    const key = e => {
      if (e.key !== 'Escape' || e.isComposing || document.querySelector('.veil')) return;
      if (sel) setFocus({mod, sel: null}); else if (mod) setFocus({mod: null, sel: null});
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [mod, sel, setFocus]);

  const go = useCallback(id => {
    const n = graph.index.get(id), m = moduleOf(n);
    if (m) setFocus({mod: m.id, sel: id});
  }, [graph, setFocus]);
  const replay = () => {
    const L = live.current, now = performance.now();
    L.t0 = now; L.time = 0;
    stageRef.current?.querySelectorAll('.jelly-label').forEach(el => {
      el.style.opacity = '0'; el.style.visibility = 'hidden'; el.style.pointerEvents = 'none'; el.inert = true;
    });
    const S = L.springs;
    S.orb.s.x = 120; S.orb.o.x = 0;
    for (const m of MODULES) Object.assign(S.jelly[m.id], {x: sp(L.orb.x), y: sp(L.orb.y), s: sp(20), o: sp(0), lo: sp(0)});
    setFocus({mod: null, sel: null});
  };
  const node = sel ? graph.index.get(sel) : null;
  const m = MODULES.find(x => x.id === mod);
  const s = stats(graph);
  const fan = targets({size, stage, mod, items, reduced}, 0).fan;

  return <section ref={stageRef} className={`home-stage stage-${stage} ${live.current.introSeen ? 'intro-done' : ''}`} data-motion={paused || suspended ? 'paused' : 'running'} style={fan ? {'--browser-x': fan.x + 'px', '--browser-width': fan.width + 'px'} : undefined} aria-label="创作神经图谱">
    <SilkBackground suspended={paused || suspended}/>
    
    
    
    <Scene graph={graph} items={stage === 'hub' ? EMPTY_SCENE_ITEMS : items} sel={sel} live={live} onModule={id => setFocus({mod: id === mod && stage !== 'hub' ? mod : id, sel: null})} onItem={id => { const n = graph.index.get(id); if (n && n.instantAction && n.action) { onAction(n); return; } if (n && (n.action === 'skills' || n.action === 'plugins')) { onAction(n); return; } setFocus({mod, sel: id}); }}/>

    {stage !== 'hub' && <nav className="crumbs" aria-label="图谱路径">
      <button className="crumb-back" onClick={() => setFocus(sel ? {mod, sel: null} : {mod: null, sel: null})} aria-label="返回上一层"><Icon name="back" size={16}/></button>
      <button onClick={() => setFocus({mod: null, sel: null})}>工作空间 <em>Core</em></button>
      <span>/</span>
      <button onClick={() => setFocus({mod, sel: null})} style={{color: '#b9d8e4'}}>{m.title} <em>{m.en}</em></button>
      {node && <><span>/</span><b>{node.short || node.title}</b></>}
    </nav>}

    {stage !== 'hub' && <header className="module-browser">
      <div className="module-browser-heading"><div><span className="module-eyebrow">{m.en.toUpperCase()} / DAFEIYU</span><h1>{m.title}</h1></div><span className="module-total">{allItems.length}<small>项入口</small></span></div>
      <label className="module-search"><Icon name="search" size={15}/><input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder={mod === 'ideas' ? '搜索记忆或会话…' : '搜索当前分类…'} aria-label="搜索当前分类"/>{query && <button type="button" aria-label="清空搜索" onClick={() => setQuery('')}>×</button>}</label>
      <div className="module-list-caption"><span>{query.trim() ? `找到 ${items.length} 项` : '全部记录'}</span><span>点击打开 ↗</span></div>
      {items.length === 0 && <div className="module-empty" role="status">{query.trim() ? '没有找到匹配的记录' : '这里暂时没有记录'}{query.trim() && <button onClick={() => setQuery('')}>清空搜索</button>}</div>}
    </header>}

    <div className="stage-tools glass" role="toolbar" aria-label="动画控制">
      <button aria-expanded={toolsOpen} onClick={()=>setToolsOpen(v=>!v)} title="展开或收起工具与图例"><Icon name="info" size={15}/><span>{toolsOpen ? "收起工具 ‹" : "工具与图例 ›"}</span></button>
      {toolsOpen && <>
      <button onClick={replay} title="重播开场 Replay"><Icon name="replay" size={15}/><span>重播 <em>Replay</em></span></button>
      <button onClick={() => setPaused(!paused)} title={paused ? '继续 Resume' : '暂停 Pause'} aria-pressed={paused}><Icon name={paused ? 'play' : 'pause'} size={15}/><span>{paused ? '继续' : '暂停'} <em>{paused ? 'Resume' : 'Pause'}</em></span></button>
      <button onClick={onAbout} title="关于图谱 About"><Icon name="info" size={15}/><span>数据来源 <em>Sources</em></span></button>
      </>}
    </div>

    {stage === 'hub' && toolsOpen && <aside className="legend glass" aria-label="图例">
      <h3>图例 <em>Legend</em></h3>
      {['post', 'note', 'idea', 'draft', 'concept', 'tag', 'ghost'].map(k => <div key={k}><i style={{'--kc': KINDS[k].color}} className={k === 'ghost' ? 'ghost' : ''}/>{k==='note'?'技能':k==='concept'?'插件':KINDS[k].label} <em>{KINDS[k].en}</em><b>{k==='note'&&graph.moduleCounts?(graph.moduleCounts.methods??'—'):k==='concept'&&graph.moduleCounts?(graph.moduleCounts.concepts??'—'):graph.nodes.filter(n => n.kind === k).length}</b></div>)}
      <div className="legend-lines"><span><i className="ln mutual"/>双向 <em>Mutual</em></span><span><i className="ln one"/>单向 <em>One-way</em></span></div>
    </aside>}
    
    {stage === 'module' && <p className="module-hint">{items.length > 9 ? `共 ${items.length} 项 · 滚轮浏览，点击查看 · ` : '点击查看 · '}<em>{items.length > 9 ? 'Scroll to browse' : 'Select an item'}</em></p>}

    {node && <aside className="analysis-wrap" key={sel}>
      <Analysis graph={graph} node={node} module={m} onGo={go} onAction={onAction} onDelete={onDelete} currentSessionId={currentSessionId} onClose={() => setFocus({mod, sel: null})}/>
    </aside>}
  </section>;
}

export const Home = React.memo(HomeView);
