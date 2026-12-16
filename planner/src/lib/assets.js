/** Resolve public asset paths so the app works from `/` or a subpath (e.g. `/planner/`). */
export function assetUrl(path) {
  if (!path) return '';
  if (/^https?:\/\//i.test(path) || path.startsWith('data:')) return path;
  const base = import.meta?.env?.BASE_URL || './';
  const cleaned = String(path).replace(/^\//, '');
  return `${base}${cleaned}`;
}
