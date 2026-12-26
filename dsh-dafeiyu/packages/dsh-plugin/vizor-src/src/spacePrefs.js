import { useCallback, useEffect, useState } from 'react';

const key = 'dafeiyu.soul.spacePrefs';
const changed = 'dafeiyu:space-prefs-changed';
const defaults = ['今日安排', '待我处理', '随便聊聊'];

function normalize(prefs) {
  return {
    showLeftRail: prefs?.showLeftRail !== false,
    showRightRail: prefs?.showRightRail !== false,
    quickPrompts: Array.isArray(prefs?.quickPrompts)
      ? prefs.quickPrompts.filter(x => typeof x === 'string').map(x => x.trim()).filter(Boolean).slice(0, 5)
      : defaults,
  };
}
function read() {
  try { return normalize(JSON.parse(localStorage.getItem(key))); } catch { return normalize(); }
}
export function useSpacePrefs() {
  const [prefs, set] = useState(read);
  useEffect(() => {
    const sync = e => set(normalize(e.detail));
    const storage = e => { if (e.key === key) set(read()); };
    window.addEventListener(changed, sync);
    window.addEventListener('storage', storage);
    return () => {
      window.removeEventListener(changed, sync);
      window.removeEventListener('storage', storage);
    };
  }, []);
  const update = useCallback(patch => {
    const detail = normalize({ ...prefs, ...patch });
    try { localStorage.setItem(key, JSON.stringify(detail)); } catch {}
    window.dispatchEvent(new CustomEvent(changed, { detail }));
  }, [prefs]);
  return [prefs, update];
}
