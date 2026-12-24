import React, {useEffect, useRef} from 'react';
import {KINDS, MODULES} from './graph';
import {T} from './theme';
import {isProvisionalLayout} from './useGraphLayout';

const P = T.canvas;
const ADD = P.additive ? 'lighter' : 'source-over';
const clamp01 = v => v < 0 ? 0 : v > 1 ? 1 : v;
const smooth = v => v * v * (3 - 2 * v);
// 轻微回弹的缓出：散点从球心弹出后略冲过一点再落位。
const backOut = v => { const c = 1.35; const u = v - 1; return 1 + (c + 1) * u * u * u + c * u * u; };
const POP_MS = 950;

// 背景神经网络：从光球蔓延出的全部笔记、话题与概念；双向连接以脉冲往返传递。
// 节点位置跨数据更新保持连续：布局变化时平滑滑向新位置，新节点从父节点处淡入长出，不再整片跳位。
export function NetworkCanvas({graph, layout, live, reduced}) {
  const ref = useRef(null);
  const memory = useRef({nodes: new Map(), scale: null, revealAt: null, mountedAt: performance.now(), t0: null});
  useEffect(() => {
    const canvas = ref.current, ctx = canvas.getContext('2d');
    const M = memory.current;
    let raf, W = 0, H = 0, dpr = 1, visible = true;
    const visibility = new IntersectionObserver(entries => { visible = entries.some(e => e.isIntersecting); });
    visibility.observe(canvas);
    const sprites = new Map();
    const sprite = (key, stops) => {
      if (!sprites.has(key)) {
        const c = document.createElement('canvas'); c.width = c.height = 64;
        const cx = c.getContext('2d'), g = cx.createRadialGradient(32,32,0,32,32,32);
        for (const [offset,color] of stops) g.addColorStop(offset,color);
        cx.fillStyle=g; cx.fillRect(0,0,64,64); sprites.set(key,c);
      }
      return sprites.get(key);
    };
    const resize = () => {
      const nextDpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const nextW = canvas.clientWidth, nextH = canvas.clientHeight;
      if (!nextW || !nextH) return;
      const pixelW = Math.round(nextW * nextDpr), pixelH = Math.round(nextH * nextDpr);
      W = nextW; H = nextH; dpr = nextDpr;
      if (canvas.width !== pixelW || canvas.height !== pixelH) {
        canvas.width = pixelW; canvas.height = pixelH;
      }
    };
    resize();
    const ro = new ResizeObserver(resize); ro.observe(canvas);

    // 后台布局还没返回时只画光球，散点等真实坐标就绪再统一长出（最多等 2.5 秒）。
    const provisional = isProvisionalLayout(layout);

    // 按与创作空间的链接层数决定蔓延顺序，并记下父节点：新节点从父节点位置长出。
    const depth = new Map([['core', 0]]), parent = new Map(), q = ['core'];
    while (q.length) {
      const id = q.shift();
      for (const l of graph.links) {
        const o = l.a === id ? l.b : l.b === id ? l.a : null;
        if (o && !depth.has(o)) { depth.set(o, depth.get(id) + 1); parent.set(o, id); q.push(o); }
      }
    }
    const nodes = graph.nodes.filter(n => n.kind !== 'core').map((n, i) => ({
      n, p: layout[n.id] || [0, 0], d: depth.get(n.id) ?? 4, seed: (i * 9301 + 49297) % 233280 / 233280,
      r: n.kind === 'folder' ? 3.2 : n.kind === 'tag' ? 1.6 : n.kind === 'concept' ? 2.4 : n.kind === 'ghost' ? 2 : 2.2 + Math.min(n.deg, 14) * .22
    })).sort((a, b) => a.d - b.d);
    const byId = new Map(nodes.map(x => [x.n.id, x]));
    const links = graph.links.filter(l => byId.has(l.a) && byId.has(l.b)).map((l, i) => ({l, A: byId.get(l.a), B: byId.get(l.b), seed: (i * 7919 % 997) / 997}));
    const sparks = Array.from({length: 90}, (_, i) => ({a: i / 90 * Math.PI * 2 + Math.sin(i * 12.9) * .3, v: .35 + (i * 37 % 100) / 100, s: 1 + (i * 13 % 7) / 3}));

    // 每个散点归属到五只水母之一：和那只水母的发光线同时出现（与 Home.jsx 的水母出场节奏一致：1 秒起，每只间隔 0.17 秒）。
    const modOf = new Map();
    for (const x of nodes) {
      const n = x.n;
      let i = MODULES.findIndex(m => m.kind === n.kind || n.id === 'f:' + m.id || m.folder === n.id || (n.folder && (m.folder === n.folder || n.folder === 'f:' + m.id)));
      if (i < 0) i = modOf.get(parent.get(n.id)) ?? MODULES.length - 1;
      modOf.set(n.id, i);
    }
    // 技能与会话直接使用完整图谱的原始自然扇形坐标，不再额外压扁或椭圆限幅。
    for (const x of nodes) {
      const moduleId = MODULES[modOf.get(x.n.id)]?.id;
      const anchor = layout['f:' + moduleId];
      if (moduleId === 'concepts' && anchor && x.n.id !== 'f:' + moduleId) {
        x.p = [anchor[0] + (x.p[0] - anchor[0]) * .65, anchor[1] + (x.p[1] - anchor[1]) * .65];
      }
    }
    const lineAt = x => (1 + modOf.get(x.n.id) * .17) * 1000 + 120 + x.seed * 260;
    // 插件中心（蓝色）散点：整组平移到蓝色水母发光线上，形状不变。
    const blueIdx = MODULES.findIndex(m => m.id === 'concepts');
    const blueIds = new Set(nodes.filter(x => modOf.get(x.n.id) === blueIdx).map(x => x.n.id));
    const blueC = [0, 0];
    if (blueIds.size) {
      for (const x of nodes) if (blueIds.has(x.n.id)) { blueC[0] += x.p[0]; blueC[1] += x.p[1]; }
      blueC[0] /= blueIds.size; blueC[1] /= blueIds.size;
    }

    // 已不在图里的节点直接移出记忆，避免越积越多。
    for (const id of M.nodes.keys()) if (!byId.has(id)) M.nodes.delete(id);

    // 出场统一：五组散点都先藏在球心，等各自那条水母发光线亮起，再从神经网络球里弹到自己的位置。
    // 启动、点「重播」、数据后到，走的都是这一种出场。
    const popAt = (x, now, L) => Math.max(now + x.seed * 220, L.t0 + lineAt(x));
    const ensure = (x, now, L) => {
      let st = M.nodes.get(x.n.id);
      if (!st) {
        // 开场早已结束（例如切回首页重新挂载）时，第一批节点直接就位，不再重复弹出。
        const settledView = M.nodes.size === 0 && now - L.t0 > 4500 && !M.popped;
        st = {x: x.p[0], y: x.p[1], a: 0, pop: 0, start: popAt(x, now, L)};
        if (reduced || settledView) { st.a = 1; st.pop = 1; st.start = now; }
        M.nodes.set(x.n.id, st);
      }
      return st;
    };

    let last = performance.now();
    const draw = now => {
      const L = live.current;
      const dt = Math.min(.1, Math.max(0, (now - last) / 1000)); last = now;
      const t = Math.max(0, (now - L.t0) / 1000);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      const cx = L.orb.x, cy = L.orb.y;
      const targetScale = (L.orb.s / 440) * Math.min(W * .37 / 380, H * .36 / 300) * (L.stage === 'hub' ? 1 : .55);
      // 切换工作台 / 分支时比例平滑过渡，不再瞬间缩放。
      M.scale = M.scale == null || reduced ? targetScale : M.scale + (targetScale - M.scale) * (1 - Math.exp(-dt * 5));
      // 分支页将首页散点收进球心并淡出；返回工作台再平滑散开。
      const hubTarget = L.stage === 'hub' ? 1 : 0;
      M.hubReveal = M.hubReveal == null || reduced ? hubTarget : M.hubReveal + (hubTarget - M.hubReveal) * (1 - Math.exp(-dt * 9));
      if (Math.abs(M.hubReveal - hubTarget) < .002) M.hubReveal = hubTarget;
      const hubReveal = smooth(clamp01(M.hubReveal));
      const sc = M.scale * hubReveal;
      const hover = L.hover;
      // L.highlight：外部直接指定要点亮的节点 id（智能体视图用），优先于按类别悬停。
      const hl = L.highlight ? new Set(L.highlight) : hover ? new Set(graph.nodes.filter(n => n.kind === hover).map(n => n.id)) : null;
      if (hl && !L.highlight) for (const l of graph.links) { if (hl.has(l.a) && l.kind !== 'contain') hl.add(l.b); }

      const waiting = provisional && now - M.mountedAt < 2500;
      if (!waiting && M.revealAt == null) M.revealAt = now;
      // 点「重播」会重置开场时间：所有散点收回球心，再跟着水母线重新弹出。
      if (M.t0 == null) M.t0 = L.t0;
      else if (M.t0 !== L.t0) {
        M.t0 = L.t0;
        if (!reduced) for (const x of nodes) { const st = M.nodes.get(x.n.id); if (st) { st.a = 0; st.pop = 0; st.start = popAt(x, now, L); } }
      }
      // 蓝色水母线中点（与 Home.jsx 的连线公式一致，B(0.5) 处弯曲量正好抵消）。
      const jc = L.springs?.jelly?.concepts?.cur;
      if (L.stage === 'hub' && jc && blueIds.size) {
        const os = L.orb.s, dx = jc.x - cx, dy = jc.y - cy, d = Math.hypot(dx, dy) || 1, ux = dx / d, uy = dy / d;
        const x1 = cx + ux * os * .2, y1 = cy + uy * os * .2, x2 = jc.x - ux * jc.s * .22, y2 = jc.y - uy * jc.s * .1;
        const tx = (7 * x1 + 3.15 * dx + x2) / 8, ty = (7 * y1 + 3.15 * dy + y2) / 8;
        M.blueOff = [tx - (cx + blueC[0] * M.scale), ty - (cy + blueC[1] * M.scale)];
      }
      const still = reduced || L.paused;
      const follow = 1 - Math.exp(-dt * 2.6);
      if (!waiting) for (const x of nodes) {
        const st = ensure(x, now, L);
        // 落位后布局如有变化才缓慢跟随（已出场的节点在布局里是固定的，一般不会动）。
        if (st.pop >= 1) { st.x += (x.p[0] - st.x) * follow; st.y += (x.p[1] - st.y) * follow; }
        else { st.x = x.p[0]; st.y = x.p[1]; }
        let k = 0, e = 0;
        if (st.pop >= 1) { k = 1; e = 1; }
        else if (now >= st.start) {
          M.popped = true;
          st.pop = Math.min(1, (now - st.start) / POP_MS);
          k = backOut(st.pop);
          e = smooth(clamp01(st.pop * 1.8));
        }
        st.a = e;
        // 从球心（布局原点）沿直线弹到最终位置。
        const px = st.x * k, py = st.y * k;
        const sway = still ? 0 : Math.sin(t * .5 + x.seed * 6.28) * 3 * e;
        const bob = still ? 0 : Math.cos(t * .4 + x.seed * 9) * 2.5 * e;
        const bo = M.blueOff && blueIds.has(x.n.id) ? M.blueOff : null;
        const ex = bo ? bo[0] * k * hubReveal : 0, ey = bo ? bo[1] * k * hubReveal : 0;
        x.s = [cx + px * sc + sway * hubReveal + ex, cy + py * sc + bob * hubReveal + ey, e * hubReveal * hubReveal];
      } else for (const x of nodes) x.s = [cx, cy, 0];

      // 光球点亮时的粒子迸发
      if (!reduced && L.stage === 'hub' && t < 2.2) {
        const k = t / 2.2;
        ctx.globalCompositeOperation = ADD;
        for (const s of sparks) {
          const d = (40 + s.v * 420) * (1 - Math.pow(1 - k, 2.4)) * (L.orb.s / 440);
          const a = Math.max(0, 1 - k) * .9;
          const x = cx + Math.cos(s.a) * d, y = cy + Math.sin(s.a) * d;
          const g = ctx.createLinearGradient(cx + Math.cos(s.a) * d * .6, cy + Math.sin(s.a) * d * .6, x, y);
          g.addColorStop(0, `rgba(${P.spark[0]},0)`); g.addColorStop(1, `rgba(${P.spark[1]},${a})`);
          ctx.strokeStyle = g; ctx.lineWidth = s.s;
          ctx.beginPath(); ctx.moveTo(cx + Math.cos(s.a) * d * .6, cy + Math.sin(s.a) * d * .6); ctx.lineTo(x, y); ctx.stroke();
          ctx.fillStyle = `rgba(${P.spark[2]},${a})`; ctx.beginPath(); ctx.arc(x, y, s.s * .9, 0, 7); ctx.fill();
        }
        ctx.globalCompositeOperation = 'source-over';
      }
      if (waiting) return;

      // 连线
      for (const k of links) {
        const [x1, y1, p1] = k.A.s, [x2, y2, p2] = k.B.s;
        const p = Math.min(p1, p2);
        if (p <= .02) continue;
        const on = !hl || (hl.has(k.l.a) && hl.has(k.l.b));
        const a = (k.l.both ? .32 : k.l.kind === 'wiki' ? .3 : k.l.kind === 'contain' ? .16 : .11) * p * (on ? 1 : .25) * (hl && on ? 2.2 : 1);
        ctx.strokeStyle = k.l.both ? `rgba(${P.mutual},${a})` : k.l.kind === 'wiki' ? `rgba(${P.wiki},${a})` : `rgba(${P.link},${a})`;
        ctx.lineWidth = k.l.both ? .6 + Math.min(k.l.w, 6) * .22 : .7;
        ctx.beginPath(); ctx.moveTo(x1, y1);
        if (k.l.both) { const mx = (x1 + x2) / 2 + (y2 - y1) * .12, my = (y1 + y2) / 2 - (x2 - x1) * .12; ctx.quadraticCurveTo(mx, my, x2, y2); }
        else ctx.lineTo(x2, y2);
        ctx.stroke();
      }

      // 神经脉冲：单向连接只朝出链方向，双向连接往返传递；随节点长出逐渐出现。
      if (!still) {
        ctx.globalCompositeOperation = ADD;
        for (const k of links) {
          if (k.l.kind === 'contain' || k.l.kind === 'tag') continue;
          const grown = Math.min(k.A.s[2], k.B.s[2]);
          if (grown < .6) continue;
          const on = !hl || (hl.has(k.l.a) && hl.has(k.l.b));
          const speed = k.l.both ? .16 : .12;
          const lanes = k.l.both ? [0, 1] : [0];
          for (const lane of lanes) {
            const u = ((t * speed + k.seed + lane * .5) % 1);
            const fwd = lane === 0 ? (k.l.s === k.l.a) : !(k.l.s === k.l.a);
            const [x1, y1] = fwd ? k.A.s : k.B.s, [x2, y2] = fwd ? k.B.s : k.A.s;
            let x = x1 + (x2 - x1) * u, y = y1 + (y2 - y1) * u;
            if (k.l.both) { const mx = (k.A.s[0] + k.B.s[0]) / 2 + (k.B.s[1] - k.A.s[1]) * .12, my = (k.A.s[1] + k.B.s[1]) / 2 - (k.B.s[0] - k.A.s[0]) * .12; const uu = fwd ? u : 1 - u; x = (1 - uu) ** 2 * k.A.s[0] + 2 * (1 - uu) * uu * mx + uu * uu * k.B.s[0]; y = (1 - uu) ** 2 * k.A.s[1] + 2 * (1 - uu) * uu * my + uu * uu * k.B.s[1]; }
            const a = Math.sin(u * Math.PI) * (on ? .95 : .2) * (grown - .6) / .4;
            const c = k.l.both ? (lane ? P.mutualIn : P.mutual) : P.pulseOne;
            ctx.globalAlpha = a;
            ctx.drawImage(sprite('pulse:'+c, [[0,`rgba(${c},1)`],[1,`rgba(${c},0)`]]),x-6,y-6,12,12);
            ctx.globalAlpha = 1;
          }
        }
        ctx.globalCompositeOperation = 'source-over';
      }

      // 节点：长出时半径同步由小变大，避免突然冒出整颗光点。
      for (const x of nodes) {
        const [px, py, p] = x.s;
        if (p <= 0) continue;
        const on = !hl || hl.has(x.n.id);
        const color = x.n.color || KINDS[x.n.kind].color;
        const a = p * (on ? 1 : .22);
        const r = x.r * (hl && on ? 1.35 : 1) * (.8 + .2 * p);
        ctx.globalAlpha = a;
        ctx.globalCompositeOperation = ADD;
        ctx.drawImage(sprite('glow:'+color, [[0,color+P.glow],[1,color+'00']]),px-r*5,py-r*5,r*10,r*10);
        ctx.globalCompositeOperation = 'source-over';
        if (x.n.kind === 'ghost') { ctx.setLineDash([2, 2]); ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(px, py, r + 1, 0, 7); ctx.stroke(); ctx.setLineDash([]); }
        else { const b = ctx.createRadialGradient(px - r * .35, py - r * .35, 0, px, py, r); b.addColorStop(0, P.light); b.addColorStop(.45, color); b.addColorStop(1, color + 'aa'); ctx.fillStyle = b; ctx.beginPath(); ctx.arc(px, py, r, 0, 7); ctx.fill(); }
        if (L.stage === 'hub' && p > .9 && (hover && on && x.n.kind !== 'tag')) {
          ctx.globalAlpha = a * (hl ? .9 : .42);
          ctx.fillStyle = P.label; ctx.font = `${hl ? 11 : 10}px -apple-system, "PingFang SC", sans-serif`;
          ctx.fillText((x.n.short || x.n.title).slice(0, 14), px + r + 5, py + 3.5);
        }
        ctx.globalAlpha = 1;
      }
    };
    // 每帧先排好下一帧再绘制：某一帧出错也不会让背景网络停住
    let warned = false, lastDraw = -Infinity;
    const frame = now => { raf = requestAnimationFrame(frame); if (document.hidden || !visible || now - lastDraw < 1000 / 30 - 1) return; lastDraw = now; try { draw(now); } catch (err) { if (!warned) { warned = true; console.error(err); } } };
    raf = requestAnimationFrame(frame);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); visibility.disconnect(); };
  }, [graph, layout, live, reduced]);
  return <canvas ref={ref} className="network-canvas" aria-hidden="true"/>;
}
