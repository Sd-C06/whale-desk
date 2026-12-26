import React, { useEffect, useRef, useState } from 'react';
import html from './silk-scene.html';

const SILK_SKIN =
  '<style>body>button{display:none!important}.vz-state{letter-spacing:.6em!important;text-shadow:none!important;color:#a6c8d880!important}html.vz-compact body>button,html.vz-compact .vz-state{opacity:0!important;pointer-events:none!important}</style>' +
  '<script>addEventListener("message",function(e){if(e.data&&e.data.type==="vizor-silk-layout")document.documentElement.classList.toggle("vz-compact",!!e.data.compact)})<\/script>';

const VALID_STATES = new Set(['idle', 'listening', 'thinking', 'speaking']);

export function SilkBackground({ suspended = false, activeState = 'idle', frameRef }) {
  const [foreground, setForeground] = useState(() => (typeof document === 'undefined' ? true : !document.hidden && document.hasFocus()));
  const [externalState, setExternalState] = useState(null);

  useEffect(() => {
    const update = () => setForeground(!document.hidden && document.hasFocus());
    window.addEventListener('focus', update);
    window.addEventListener('blur', update);
    document.addEventListener('visibilitychange', update);
    return () => {
      window.removeEventListener('focus', update);
      window.removeEventListener('blur', update);
      document.removeEventListener('visibilitychange', update);
    };
  }, []);

  // Optional custom event hook for third-party plugins to drive orb visual state
  useEffect(() => {
    const onState = (e) => {
      const next = e?.detail?.state;
      setExternalState(VALID_STATES.has(next) ? next : null);
    };
    window.addEventListener('vizor-silk-state', onState);
    return () => window.removeEventListener('vizor-silk-state', onState);
  }, []);

  const frame = useRef(null);
  const [profile, setProfile] = useState(null);
  const [loadSeq, setLoadSeq] = useState(0);
  const [compact, setCompact] = useState(false);

  const setFrameEl = (el) => {
    frame.current = el;
    if (frameRef) frameRef.current = el;
  };

  useEffect(() => {
    let timer;
    const measure = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const el = frame.current;
        if (!el || el.clientWidth < 1 || el.clientHeight < 1) return;
        // Key profile to viewport width rather than scaled orb box so Hub <-> Revolver transitions never reload the iframe.
        const next = (window.innerWidth < 900 ? 'small' : 'full') + ':' + Math.min(window.devicePixelRatio || 1, 2);
        setProfile((old) => (old === next ? old : next));
        setCompact(window.innerWidth < 1050);
      }, 220);
    };
    const observer = new ResizeObserver(measure);
    if (frame.current) observer.observe(frame.current);
    window.addEventListener('resize', measure);
    measure();
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);

  const silkState = externalState || (VALID_STATES.has(activeState) ? activeState : 'idle');

  useEffect(() => {
    const el = frame.current;
    if (!el || !loadSeq) return;
    const payload = {
      type: 'vizor-silk-layout',
      state: silkState,
      paused: suspended || !foreground,
      locked: false,
      compact,
    };
    const push = () => {
      try {
        el.contentWindow?.postMessage(payload, '*');
      } catch {}
    };
    push();
    const t1 = setTimeout(push, 120);
    const t2 = setTimeout(push, 600);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [silkState, loadSeq, profile, compact, suspended, foreground]);

  const src = profile
    ? html.replace('</head>', SILK_SKIN + '</head>') + '<!-- viewport ' + profile + ' -->'
    : '<!doctype html><html><body style="margin:0;background:#000104"></body></html>';

  return (
    <iframe
      ref={setFrameEl}
      className="vizor-silk-background"
      data-silk-state={silkState}
      srcDoc={src}
      aria-label="蓝金光带：点击中心切换视觉状态，拖动旋转"
      sandbox="allow-scripts"
      onLoad={() => setLoadSeq((n) => n + 1)}
    />
  );
}
