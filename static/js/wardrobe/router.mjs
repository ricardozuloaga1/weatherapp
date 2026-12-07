/** Hash-based client router so browser Back and deep links work cleanly. */

export const VALID_PAGES = new Set([
  'welcome',
  'today',
  'forecast',
  'rain',
  'wardrobe',
  'detail',
  'change',
  'upload',
  'settings',
  'setup',
  'photo-preview',
]);

export const PARENT_PAGE = {
  rain: 'forecast',
  detail: 'wardrobe',
  change: 'detail',
  upload: 'wardrobe',
  settings: 'today',
  'photo-preview': 'today',
};

export function parseHash(hash) {
  const clean = (hash || '').replace(/^#\/?/, '').trim();
  if (!clean) return { page: 'today', param: null };
  const [page, param] = clean.split('/');
  if (!VALID_PAGES.has(page)) return { page: 'today', param: null };
  return { page, param: param ? decodeURIComponent(param) : null };
}

export function buildHash(page, param = null) {
  const safePage = VALID_PAGES.has(page) ? page : 'today';
  return param ? `#${safePage}/${encodeURIComponent(param)}` : `#${safePage}`;
}
