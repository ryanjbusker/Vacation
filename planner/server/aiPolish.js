/**
 * AI polish layer: wording only.
 * Deterministic itinerary is source of truth — AI may rewrite titles, tips,
 * travel notes, and short blurbs keyed by stable day/block ids.
 * Never reorder, add, drop, or repeat stops.
 */

import { flattenBlocksToItems, formatBlockEntry } from '../src/lib/itineraryRefine.js';

const SLOTS = ['morning', 'afternoon', 'evening'];

function entryText(e) {
  if (typeof e === 'string') return e;
  return e?.text ? String(e.text) : '';
}

/**
 * Attach stable ids to each day and each block entry for polish round-trips.
 */
export function attachPolishIds(itinerary = []) {
  return (itinerary || []).map((day, di) => {
    const dayId = day.polishId || `day-${di + 1}`;
    const blocks = {};
    for (const slot of SLOTS) {
      const list = day.blocks?.[slot] || [];
      blocks[slot] = list.map((e, ei) => {
        const text = entryText(e);
        const base = typeof e === 'string' ? { text } : { ...e, text };
        return {
          ...base,
          polishId: base.polishId || `${dayId}-${slot[0]}${ei}`,
        };
      });
    }
    const hasBlocks = SLOTS.some((s) => (blocks[s] || []).length);
    return {
      ...day,
      polishId: dayId,
      blocks: hasBlocks || day.blocks ? blocks : day.blocks,
    };
  });
}

/**
 * Compact draft sent to the model — locked stop texts + ids.
 */
export function buildPolishSkeleton(itinerary = []) {
  const withIds = attachPolishIds(itinerary);
  return withIds.map((day) => {
    const blocks = {};
    for (const slot of SLOTS) {
      blocks[slot] = (day.blocks?.[slot] || []).map((e) => ({
        id: e.polishId,
        text: entryText(e),
        durationHours: e.durationHours ?? null,
        travelNote: e.travelNote || null,
      }));
    }
    return {
      id: day.polishId,
      day: day.day,
      title: day.title || '',
      focus: day.focus || null,
      resortDay: Boolean(day.resortDay),
      tips: (day.tips || []).slice(0, 4),
      blocks,
    };
  });
}

export function polishSystemPrompt(dayCount) {
  return `You polish vacation itinerary wording only. Return ONLY valid JSON (no markdown).
Rules:
- Keep every day id and every block entry id exactly as given — same count, same order.
- Do NOT add, drop, reorder, or repeat stops. Do NOT change stop "text" place names.
- You MAY rewrite: day title, tips[], and each entry's travelNote (short ASCII).
- Optional: entry "blurb" (one short clause) — ignore if unsure.
- Exactly ${dayCount} days. Preserve arrival/departure pacing and resortDay days.
Schema: {"days":[{"id":"day-1","title":"","tips":[""],"blocks":{"morning":[{"id":"day-1-m0","travelNote":""}],"afternoon":[{"id":"day-1-a0","travelNote":""}],"evening":[{"id":"day-1-e0","travelNote":""}]}}]}`;
}

/**
 * Validate AI polish payload against the locked skeleton.
 * @returns {{ ok: true } | { ok: false, error: string }}
 */
export function validateAiPolish(parsed, skeleton) {
  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, error: 'polish_not_object' };
  }
  if (!Array.isArray(parsed.days)) {
    return { ok: false, error: 'polish_missing_days' };
  }
  if (parsed.days.length !== skeleton.length) {
    return {
      ok: false,
      error: `polish_day_count (${parsed.days.length}≠${skeleton.length})`,
    };
  }

  const seenDayIds = new Set();
  const seenEntryIds = new Set();

  for (let i = 0; i < skeleton.length; i++) {
    const want = skeleton[i];
    const got = parsed.days[i];
    if (!got || typeof got !== 'object') {
      return { ok: false, error: `polish_day_missing (${i})` };
    }
    if (got.id !== want.id) {
      return { ok: false, error: `polish_day_id (${got.id}≠${want.id})` };
    }
    if (seenDayIds.has(got.id)) {
      return { ok: false, error: `polish_duplicate_day_id (${got.id})` };
    }
    seenDayIds.add(got.id);

    const gotBlocks = got.blocks && typeof got.blocks === 'object' ? got.blocks : {};
    for (const slot of SLOTS) {
      const wantList = want.blocks?.[slot] || [];
      const gotList = Array.isArray(gotBlocks[slot]) ? gotBlocks[slot] : [];
      if (gotList.length !== wantList.length) {
        return {
          ok: false,
          error: `polish_block_count (${want.id}.${slot} ${gotList.length}≠${wantList.length})`,
        };
      }
      for (let j = 0; j < wantList.length; j++) {
        const we = wantList[j];
        const ge = gotList[j];
        if (!ge || ge.id !== we.id) {
          return {
            ok: false,
            error: `polish_entry_id (${want.id}.${slot}[${j}])`,
          };
        }
        if (seenEntryIds.has(ge.id)) {
          return { ok: false, error: `polish_duplicate_entry_id (${ge.id})` };
        }
        seenEntryIds.add(ge.id);
        // If the model rewrites stop text, require it still matches the locked stop
        if (ge.text != null && String(ge.text).trim()) {
          const locked = String(we.text || '').trim().toLowerCase();
          const next = String(ge.text).trim().toLowerCase();
          // Allow only trivial whitespace / punctuation polish — place core must match
          if (locked && next && locked !== next) {
            // Reject reorder/replace attempts that change the stop
            const lockedCore = locked.replace(/[^a-z0-9]+/g, '');
            const nextCore = next.replace(/[^a-z0-9]+/g, '');
            if (lockedCore !== nextCore && !nextCore.includes(lockedCore) && !lockedCore.includes(nextCore)) {
              return {
                ok: false,
                error: `polish_stop_changed (${ge.id})`,
              };
            }
          }
        }
      }
    }
  }

  return { ok: true };
}

/**
 * Apply validated polish onto the deterministic itinerary (wording only).
 */
export function applyAiPolish(baseItinerary, parsed) {
  const withIds = attachPolishIds(baseItinerary);
  return withIds.map((day, i) => {
    const polish = parsed.days[i];
    const title =
      typeof polish.title === 'string' && polish.title.trim()
        ? polish.title.trim().slice(0, 120)
        : day.title;
    const tips = Array.isArray(polish.tips)
      ? polish.tips
          .map((t) => String(t || '').trim())
          .filter(Boolean)
          .slice(0, 4)
      : day.tips || [];

    const blocks = {};
    for (const slot of SLOTS) {
      const baseList = day.blocks?.[slot] || [];
      const polishList = Array.isArray(polish.blocks?.[slot]) ? polish.blocks[slot] : [];
      blocks[slot] = baseList.map((e, j) => {
        const p = polishList[j] || {};
        const text = entryText(e); // locked
        const travelNote =
          typeof p.travelNote === 'string' && p.travelNote.trim()
            ? p.travelNote.trim().slice(0, 80)
            : e.travelNote || null;
        const durationHours =
          e.durationHours != null
            ? e.durationHours
            : p.durationHours != null
              ? Number(p.durationHours)
              : null;
        const out = { text, polishId: e.polishId };
        if (durationHours != null && !Number.isNaN(durationHours)) out.durationHours = durationHours;
        if (travelNote) out.travelNote = travelNote;
        return out;
      });
    }

    const hasBlocks = SLOTS.some((s) => (blocks[s] || []).length);
    const items = hasBlocks
      ? flattenBlocksToItems(blocks).map((t) =>
          typeof t === 'string' ? t : formatBlockEntry(t),
        )
      : day.items;

    return {
      ...day,
      title,
      tips,
      blocks: hasBlocks ? blocks : day.blocks,
      items,
      // Never let polish flip focus / resort / route
      focus: day.focus,
      resortDay: Boolean(day.resortDay),
      segment: day.segment || null,
      route: day.route || null,
    };
  });
}
