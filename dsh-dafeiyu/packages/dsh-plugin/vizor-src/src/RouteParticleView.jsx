import React, { useEffect, useRef, useState } from 'react';

// Lightweight 3D particle route visualizer. Renders entirely on local 2D Canvas with 3D projection, zero model tokens.
export function RouteParticleView({ start, target, route, onClose }) {
  const canvasRef = useRef(null);
  const motion = useRef({
    rotX: 35, // Pitch
    rotY: -25, // Yaw
    zoom: 1.0,
    drag: null,
  });

  const pointerDown = e => {
    if (e.button !== 0) return;
    const m = motion.current;
    m.drag = { id: e.pointerId, x: e.clientX, y: e.clientY, rx: m.rotX, ry: m.rotY };
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.style.cursor = 'grabbing';
  };

  const pointerMove = e => {
    const m = motion.current, d = m.drag;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    m.rotY = d.ry + dx * 0.45;
    m.rotX = Math.max(10, Math.min(80, d.rx + dy * 0.45));
  };

  const pointerEnd = e => {
    const m = motion.current;
    if (!m.drag || m.drag.id !== e.pointerId) return;
    m.drag = null;
    e.currentTarget.style.cursor = 'grab';
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const onWheel = e => {
    e.preventDefault();
    const m = motion.current;
    m.zoom = Math.max(0.5, Math.min(2.5, m.zoom - e.deltaY * 0.0015));
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let frame = 0, last = 0;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = 480, h = 320;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.scale(dpr, dpr);

    // Normalize coordinates to a centered bounding box in range [-120, 120]
    const pts = (route?.points && route.points.length > 1) ? route.points : [
      [start?.lon || 120.155, start?.lat || 30.274],
      [(start?.lon || 120.155) + 0.02, (start?.lat || 30.274) + 0.015],
      [(start?.lon || 120.155) + 0.045, (start?.lat || 30.274) + 0.03]
    ];

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    pts.forEach(([lo, la]) => {
      if (lo < minX) minX = lo;
      if (lo > maxX) maxX = lo;
      if (la < minY) minY = la;
      if (la > maxY) maxY = la;
    });

    const spanX = Math.max(0.005, maxX - minX);
    const spanY = Math.max(0.005, maxY - minY);
    const midX = (minX + maxX) / 2;
    const midY = (minY + maxY) / 2;
    const maxSpan = Math.max(spanX, spanY);
    const scale = 190 / maxSpan;

    // Convert to local 3D world coordinates (X: East, Z: North, Y: Altitude)
    const worldPath = pts.map(([lo, la], idx) => {
      const wx = (lo - midX) * scale;
      const wz = -(la - midY) * scale;
      // Slight arch / terrain undulating wave for 3D trajectory feel
      const progress = idx / Math.max(1, pts.length - 1);
      const wy = Math.sin(progress * Math.PI) * 14;
      return [wx, wy, wz];
    });

    // Generate ground grid dots
    const grid = [];
    for (let gx = -110; gx <= 110; gx += 22) {
      for (let gz = -110; gz <= 110; gz += 22) {
        grid.push([gx, 0, gz]);
      }
    }

    const rad = Math.PI / 180;
    const cx = w / 2, cy = h / 2 + 15;

    function project(wx, wy, wz, rx, ry, zoom) {
      const cyaw = Math.cos(ry * rad), syaw = Math.sin(ry * rad);
      const cpitch = Math.cos(rx * rad), spitch = Math.sin(rx * rad);

      // Rotate Yaw (around Y axis)
      const x1 = wx * cyaw + wz * syaw;
      const z1 = -wx * syaw + wz * cyaw;
      const y1 = wy;

      // Rotate Pitch (around X axis)
      const y2 = y1 * cpitch - z1 * spitch;
      const z2 = y1 * spitch + z1 * cpitch;
      const x2 = x1;

      // Perspective projection with camera distance 360
      const camDist = 340 / zoom;
      const fov = 320;
      const pz = z2 + camDist;
      if (pz <= 10) return null;

      const px = cx + (x2 * fov) / pz;
      const py = cy - (y2 * fov) / pz;
      return [px, py, pz];
    }

    // Animation particles flowing along the route
    const particleCount = 70;
    const particles = Array.from({ length: particleCount }, (_, i) => ({
      offset: i / particleCount,
      speed: 0.12 + (i % 5) * 0.015,
      size: 1.5 + (i % 3) * 0.8,
    }));

    function draw(now) {
      frame = requestAnimationFrame(draw);
      if (document.hidden) { last = now; return; }
      const dt = last ? Math.min((now - last) / 1000, 0.1) : 0;
      last = now;

      const m = motion.current;
      ctx.clearRect(0, 0, w, h);

      // Background atmospheric vignette
      const bgGrad = ctx.createRadialGradient(cx, cy, 20, cx, cy, 180);
      bgGrad.addColorStop(0, '#09152066');
      bgGrad.addColorStop(0.8, '#03080e44');
      bgGrad.addColorStop(1, '#00000000');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, w, h);

      // 1. Draw 3D Ground Matrix Grid
      grid.forEach(([gx, gy, gz]) => {
        const p = project(gx, gy, gz, m.rotX, m.rotY, m.zoom);
        if (!p) return;
        const alpha = Math.max(0.05, Math.min(0.28, 1 - p[2] / 600));
        ctx.fillStyle = `rgba(110, 180, 220, ${alpha})`;
        ctx.fillRect(p[0] - 0.75, p[1] - 0.75, 1.5, 1.5);
      });

      // 2. Draw Polyline Trajectory Ribbon
      ctx.beginPath();
      let hasStart = false;
      worldPath.forEach(([wx, wy, wz]) => {
        const p = project(wx, wy, wz, m.rotX, m.rotY, m.zoom);
        if (!p) return;
        if (!hasStart) { ctx.moveTo(p[0], p[1]); hasStart = true; }
        else ctx.lineTo(p[0], p[1]);
      });
      ctx.strokeStyle = 'rgba(78, 168, 222, 0.35)';
      ctx.lineWidth = 1.2;
      ctx.stroke();

      // Shadow projection on ground (wy = 0)
      ctx.beginPath();
      let hasShadow = false;
      worldPath.forEach(([wx, , wz]) => {
        const p = project(wx, 0, wz, m.rotX, m.rotY, m.zoom);
        if (!p) return;
        if (!hasShadow) { ctx.moveTo(p[0], p[1]); hasShadow = true; }
        else ctx.lineTo(p[0], p[1]);
      });
      ctx.strokeStyle = 'rgba(30, 80, 110, 0.25)';
      ctx.lineWidth = 1.0;
      ctx.stroke();

      // 3. Render 3D Flowing Particles
      const t = now / 1000;
      particles.forEach(pt => {
        pt.offset = (pt.offset + dt * pt.speed) % 1;
        const totalSegs = worldPath.length - 1;
        const exactIdx = pt.offset * totalSegs;
        const i0 = Math.floor(exactIdx);
        const i1 = Math.min(totalSegs, i0 + 1);
        const frac = exactIdx - i0;

        const p0 = worldPath[i0], p1 = worldPath[i1];
        if (!p0 || !p1) return;

        const wx = p0[0] + (p1[0] - p0[0]) * frac;
        const wy = p0[1] + (p1[1] - p0[1]) * frac;
        const wz = p0[2] + (p1[2] - p0[2]) * frac;

        const proj = project(wx, wy, wz, m.rotX, m.rotY, m.zoom);
        if (!proj) return;

        const distFade = Math.max(0.2, Math.min(1, 1 - (proj[2] - 200) / 400));
        ctx.fillStyle = pt.offset > 0.85 ? '#ffd27d' : '#8ee5ff';
        ctx.shadowColor = pt.offset > 0.85 ? '#ffb040' : '#4dc4ff';
        ctx.shadowBlur = 6;
        ctx.beginPath();
        ctx.arc(proj[0], proj[1], pt.size * distFade, 0, Math.PI * 2);
        ctx.fill();
        ctx.shadowBlur = 0;
      });

      // 4. Start & End Beacons (Vertical 3D Beams & Radar Rings)
      function drawBeacon(ptWorld, label, color, isDest) {
        const base = project(ptWorld[0], 0, ptWorld[2], m.rotX, m.rotY, m.zoom);
        const top = project(ptWorld[0], ptWorld[1] + 28, ptWorld[2], m.rotX, m.rotY, m.zoom);
        if (!base || !top) return;

        // Vertical beam
        const grad = ctx.createLinearGradient(base[0], base[1], top[0], top[1]);
        grad.addColorStop(0, color + 'aa');
        grad.addColorStop(1, color + '00');
        ctx.strokeStyle = grad;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(base[0], base[1]);
        ctx.lineTo(top[0], top[1]);
        ctx.stroke();

        // Expanding radar rings at ground base
        const pulse = (t * 0.8 + (isDest ? 0.4 : 0)) % 1;
        ctx.strokeStyle = color + Math.floor((1 - pulse) * 200).toString(16).padStart(2, '0');
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.ellipse(base[0], base[1], 8 + pulse * 18, 4 + pulse * 9, 0, 0, Math.PI * 2);
        ctx.stroke();

        // Core dot
        ctx.fillStyle = color;
        ctx.shadowColor = color;
        ctx.shadowBlur = 8;
        ctx.beginPath();
        ctx.arc(top[0], top[1], 3, 0, Math.PI * 2);
        ctx.fill();
        ctx.shadowBlur = 0;

        // Tactical Label Flag
        ctx.fillStyle = '#c5e6ff';
        ctx.font = '9px monospace';
        ctx.fillText(label, top[0] + 7, top[1] - 4);
      }

      if (worldPath.length > 0) {
        drawBeacon(worldPath[0], `ORIGIN: ${start?.name || '当前起点'}`, '#8ee5ff', false);
        drawBeacon(worldPath[worldPath.length - 1], `TARGET: ${target?.name || '目的地'}`, '#ffd27d', true);
      }

      // HUD Compass & Overlay telemetry
      ctx.fillStyle = '#658d9e';
      ctx.font = '9px monospace';
      ctx.fillText(`CAM PITCH: ${Math.round(m.rotX)}°  YAW: ${Math.round(m.rotY)}°  ZOOM: ${m.zoom.toFixed(2)}x`, 12, 16);
      ctx.fillText(`WAYPOINTS: ${pts.length}  PARTICLES: ${particleCount}`, 12, 28);
      ctx.fillStyle = '#a6cde2';
      ctx.fillText('3D TACTICAL TRAJECTORY · LOCAL RENDER', 12, h - 12);
    }

    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [route, start, target]);

  return (
    <div className="vz-route-view">
      <div className="vz-route-header">
        <div>
          <span className="vz-route-tag">3D TACTICAL ROUTE</span>
          <strong>{target?.name || '目的地路线'}</strong>
        </div>
        <button type="button" className="vz-route-close" onClick={onClose} title="收起路线视图">✕</button>
      </div>

      <div className="vz-route-canvas-wrap">
        <canvas
          ref={canvasRef}
          onPointerDown={pointerDown}
          onPointerMove={pointerMove}
          onPointerUp={pointerEnd}
          onPointerCancel={pointerEnd}
          onWheel={onWheel}
          style={{ touchAction: 'none', cursor: 'grab', userSelect: 'none' }}
          title="按住鼠标拖拽旋转角度，滚轮缩放"
        />
      </div>

      <div className="vz-route-footer">
        <span>起点: <b>{start?.name || '参考位置'}</b></span>
        <span>终点: <b>{target?.name || '目的地'}</b></span>
        {route?.distance && <span>距: <b>{(route.distance / 1000).toFixed(1)} km</b></span>}
        {route?.duration && <span>约: <b>{Math.round(route.duration / 60)} 分钟</b></span>}
      </div>
      <div className="vz-route-hint">鼠标拖动旋转视角 · 滚轮缩放 · 本地粒子计算无持续消耗</div>
    </div>
  );
}
