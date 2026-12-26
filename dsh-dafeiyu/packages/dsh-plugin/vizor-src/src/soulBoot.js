import { isComposingKey } from '../../room-assets/keyboard.js';
import { asset } from './config';

const prefix = 'dafeiyu.soul.boot.';
const modes = { always: '每次进入播放', once: '本次打开仅播一次', off: '关闭动画' };

function preference(key) {
  try { return localStorage.getItem(prefix + key); } catch { return null; }
}

function save(key, value) {
  try { localStorage.setItem(prefix + key, value); } catch {}
}

// The host places a child session’s tabs beside its content, outside the child frame.
function foreignKey(event) {
  const target = event.target === window || event.target === document ? document.activeElement : event.target;
  return target?.closest?.('[data-conversation-content]:not([data-dafeiyu-soul-frame]), :is(header, [data-slot="conversation.header"], [data-slot-factory="conversation.header"]):has(~ :is([data-conversation-content], [data-slot="conversation.content"], [data-slot-factory="conversation.content"]))');
}

// The room opens at the peak. Keep the fade independent from the stage render.
export function createRoomTransition(ctx) {
  let busy;
  function play(open, guard = () => true, subscribe) {
    if (busy || !guard()) return;
    const previous = document.activeElement;
    let layer, peak, fade, deadline, unsubscribe;
    const run = busy = { switched: false, cleanup };
    function cleanup() {
      if (busy !== run) return;
      busy = undefined;
      clearTimeout(peak);
      clearTimeout(fade);
      clearTimeout(deadline);
      unsubscribe?.();
      window.removeEventListener('keydown', keydown, true);
      const restore = layer && document.activeElement === layer;
      layer?.remove();
      if (restore && previous?.isConnected) previous.focus({ preventScroll: true });
    }
    function keydown(e) {
      if (isComposingKey(e) || foreignKey(e)) return;
      if (e.key !== 'Escape' && e.key !== 'Tab') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === 'Escape' && !run.switched) cleanup();
    }
    function switchRoom() {
      if (!guard()) return cleanup();
      run.switched = true;
      unsubscribe?.();
      unsubscribe = undefined;
      try {
        const result = open();
        if (result === false) return cleanup();
        if (result && typeof result.then === 'function') {
          return Promise.resolve(result).then(ok => { if (ok === false) cleanup(); }, cleanup);
        }
        return result;
      } catch {
        cleanup();
      }
    }
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      let result;
      try {
        if (!guard()) { cleanup(); return; }
        run.switched = true;
        result = open();
      } catch {
        cleanup();
        return;
      }
      if (result && typeof result.then === 'function') {
        Promise.resolve(result).then(cleanup, cleanup);
      } else {
        queueMicrotask(cleanup);
      }
      return;
    }
    layer = document.createElement('div');
    layer.id = 'dafeiyu-room-transition';
    layer.setAttribute('role', 'status');
    layer.tabIndex = -1;
    const label = document.createElement('span');
    label.textContent = '2K 卧室 · BEDROOM';
    layer.append(label);
    layer.onanimationend = e => {
      if (e.animationName === 'vzRoomOut') cleanup();
    };
    peak = setTimeout(switchRoom, 170);
    fade = setTimeout(() => layer.classList.add('is-leaving'), 200);
    deadline = setTimeout(cleanup, 750);
    unsubscribe = subscribe?.(() => { if (!guard()) cleanup(); });
    window.addEventListener('keydown', keydown, true);
    document.body.append(layer);
    layer.focus({ preventScroll: true });
  }
  const stop = () => busy?.cleanup();
  ctx.effect?.(() => stop);
  return { play, stop, cancelPending: () => { if (!busy?.switched) stop(); } };
}

export function createSoulBoot(ctx) {
  const host = document.createElement('div');
  host.id = 'dafeiyu-soul-boot';
  let played = false;
  let disposeVideo;
  let muted = preference('muted') === '1';
  let mode = preference('mode');
  if (!Object.hasOwn(modes, mode)) mode = 'always';

  function setMuted(value) {
    muted = value;
    save('muted', muted ? '1' : '0');
    window.dispatchEvent(new Event('dafeiyu:boot-volume'));
  }

  function setMode(value) {
    if (!Object.hasOwn(modes, value)) return;
    mode = value;
    save('mode', mode);
    window.dispatchEvent(new Event('dafeiyu:boot-volume'));
  }

  function play(replay = false) {
    if (!replay && (mode === 'off' || (mode === 'once' && played))) return;
    disposeVideo?.();
    played = true;
    const previousFocus = document.activeElement;
    document.body.append(host);
    const layer = document.createElement('div');
    layer.className = 'vizor-boot-layer';
    layer.setAttribute('role', 'dialog');
    layer.setAttribute('aria-label', '大肥鱼启动动画');
    const video = document.createElement('video');
    video.src = asset('soul-boot.mp4');
    video.playsInline = true;
    video.muted = muted;
    const controls = document.createElement('div');
    controls.className = 'vizor-boot-controls';
    controls.onclick = e => e.stopPropagation();
    const sound = document.createElement('button');
    sound.type = 'button';
    const frequency = document.createElement('select');
    frequency.setAttribute('aria-label', '启动动画播放频率');
    for (const [key, label] of Object.entries(modes)) frequency.add(new Option(label, key));
    frequency.value = mode;
    frequency.onchange = () => { setMode(frequency.value); };
    const skip = document.createElement('button');
    skip.type = 'button';
    skip.textContent = '跳过';
    controls.append(sound, frequency, skip);
    layer.append(video, controls);
    host.replaceChildren(layer);
    layer.tabIndex = -1;
    layer.focus({ preventScroll: true });

    let fading = false;
    let fadeTimer;
    function close() {
      if (fading) return;
      fading = true;
      layer.classList.add('is-leaving');
      video.pause();
      fadeTimer = setTimeout(cleanup, 260);
    }
    function keydown(e) {
      if (isComposingKey(e) || foreignKey(e)) return;
      const space = e.code === 'Space' || e.key === ' ';
      if (space && controls.contains(e.target) && e.target.closest?.('button,select')) return;
      if (e.key === 'Escape' || space) {
        e.preventDefault();
        e.stopImmediatePropagation();
        close();
      }
    }
    const deadline = setTimeout(close, 9500);
    function cleanup() {
      fading = true;
      clearTimeout(deadline);
      clearTimeout(fadeTimer);
      window.removeEventListener('keydown', keydown, true);
      video.onended = video.onerror = null;
      video.pause();
      video.removeAttribute('src');
      video.load();
      const restore = layer.contains(document.activeElement) || document.activeElement === document.body;
      layer.remove();
      if (restore && previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
      disposeVideo = undefined;
    }
    disposeVideo = cleanup;
    layer.onclick = skip.onclick = video.onended = video.onerror = close;
    window.addEventListener('keydown', keydown, true);
    function label() {
      sound.textContent = video.muted ? '开启声音' : '静音';
      sound.setAttribute('aria-label', video.muted ? '开启声音' : '静音');
    }
    sound.onclick = () => {
      video.muted = !video.muted;
      setMuted(video.muted);
      label();
      if (video.paused && !fading) void video.play().catch(close);
    };
    label();
    void video.play().catch(async () => {
      if (fading) return;
      if (video.muted) return close();
      // A browser policy fallback must never overwrite the owner's sound preference.
      video.muted = true;
      label();
      try { await video.play(); } catch { close(); }
    });
  }
  ctx.effect?.(() => () => { disposeVideo?.(); host.remove(); });
  return { play, stop: () => disposeVideo?.(), muted: () => muted, setMuted, mode: () => mode, setMode };
}
