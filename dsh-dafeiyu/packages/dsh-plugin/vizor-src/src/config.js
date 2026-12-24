// Asset resolver & branding config for WhaleDesk Soul VIZOR space (adapted from vizor-community-ui, GPL-3.0-only)
export function apiUrl(relPath) {
  const clean = '/' + String(relPath || '').replace(/^\/+/, '');
  try {
    if (typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null') {
      return window.location.origin + clean;
    }
  } catch {}
  return clean;
}

export const MEDIA_BASE = 'api/dsh-skin-vizor/media/';

export const asset = (p) => {
  const name = String(p || '').replace(/^media\//, '');
  return apiUrl(MEDIA_BASE + name);
};

export const CONFIG = {
  brand: {
    name: 'DAFEIYU',
    sub: 'SOUL',
    tagline: '大肥鱼伴侣与台账中枢',
  },
  workspace: 'DAFEIYU SOUL',
};
