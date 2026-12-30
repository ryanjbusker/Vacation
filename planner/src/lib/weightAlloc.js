/**
 * Weight normalization + largest-remainder interest slot allocation.
 * Kept separate so scoring ↔ stayAmenities do not circular-import.
 */

const ACTIVITY_IDS = ['sightseeing', 'hiking', 'outdoors', 'city', 'backpacking', 'beach'];

const EVEN_WEIGHTS = {
  sightseeing: 18,
  hiking: 18,
  outdoors: 18,
  city: 16,
  backpacking: 15,
  beach: 15,
};

export function normalizeWeightShares(weights) {
  const safe =
    weights && typeof weights === 'object' && !Array.isArray(weights)
      ? weights
      : { ...EVEN_WEIGHTS };
  const entries = ACTIVITY_IDS.map((id) => [id, Number(safe[id]) || 0]);
  for (const [k, v] of Object.entries(safe)) {
    if (!ACTIVITY_IDS.includes(k)) entries.push([k, Number(v) || 0]);
  }
  const sum = entries.reduce((acc, [, v]) => acc + v, 0);
  if (sum <= 0) return { ...EVEN_WEIGHTS };
  return Object.fromEntries(entries.map(([k, v]) => [k, (v / sum) * 100]));
}

/**
 * Largest-remainder slot allocation by weight share.
 * Any interest at `minPct`+ gets at least one slot when count allows.
 * @returns {string[]} length === count
 */
export function allocateInterestSlots(weights, count, { minPct = 15 } = {}) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  if (n <= 0) return [];
  const entries = Object.entries(normalizeWeightShares(weights)).filter(([, w]) => w > 0);
  if (!entries.length) return Array.from({ length: n }, () => 'sightseeing');

  const total = entries.reduce((a, [, w]) => a + w, 0) || 1;
  const quotas = entries.map(([key, w]) => {
    const exact = (w / total) * n;
    return { key, w, exact, n: Math.floor(exact) };
  });

  // Guarantee a slot for meaningful interests (≥ minPct) before remainder fill
  const guaranteed = quotas
    .filter((q) => q.w >= minPct && q.n < 1)
    .sort((a, b) => b.w - a.w);
  let used = quotas.reduce((a, q) => a + q.n, 0);
  for (const q of guaranteed) {
    if (used >= n) break;
    q.n = 1;
    used += 1;
  }

  let left = n - quotas.reduce((a, q) => a + q.n, 0);
  const byRemainder = [...quotas].sort(
    (a, b) => b.exact - b.n - (a.exact - a.n) || b.w - a.w,
  );
  for (const q of byRemainder) {
    if (left <= 0) break;
    q.n += 1;
    left -= 1;
  }

  // If we over-allocated via guarantees, trim lowest-weight extras first
  let over = quotas.reduce((a, q) => a + q.n, 0) - n;
  if (over > 0) {
    const trimOrder = [...quotas].sort((a, b) => a.w - b.w || a.n - b.n);
    for (const q of trimOrder) {
      while (over > 0 && q.n > (q.w >= minPct ? 1 : 0)) {
        q.n -= 1;
        over -= 1;
      }
      if (over <= 0) break;
    }
  }

  // Interleave so the same focus is spread across the trip.
  const placed = Object.fromEntries(quotas.map((q) => [q.key, 0]));
  const out = [];
  for (let i = 0; i < n; i++) {
    const candidates = quotas.filter((q) => placed[q.key] < q.n);
    candidates.sort((a, b) => {
      const da = ((i + 1) * a.n) / n - placed[a.key];
      const db = ((i + 1) * b.n) / n - placed[b.key];
      return db - da || b.w - a.w;
    });
    const pick = candidates[0]?.key || 'sightseeing';
    placed[pick] = (placed[pick] || 0) + 1;
    out.push(pick);
  }
  return out;
}
