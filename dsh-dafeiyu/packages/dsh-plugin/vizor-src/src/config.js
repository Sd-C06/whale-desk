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

export async function requestDafeiyu(path, body, signal) {
  const method = body ? 'POST' : 'GET';
  const endpoint = path.split('?')[0];
  try {
    const response = await fetch(apiUrl('api/dafeiyu/' + path), {
      cache: 'no-store', signal, method,
      ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => null);
      throw Object.assign(new Error(data?.error?.message || data?.error || 'HTTP ' + response.status),
        { status: response.status });
    }
    return await response.json();
  } catch (error) {
    throw Object.assign(error, { method, endpoint });
  }
}
