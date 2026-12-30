/**
 * AI polish layer: wording only.
 * Deterministic itinerary is source of truth — AI may rewrite titles, tips,
 * and travel notes keyed by stable day/slot ids.
 * Never reorder, add, drop, or repeat stops.
 *
 * Preferred model output: { rewrites: [{ dayIndex, slotId, text }] }
 * Legacy { days: [...] } is accepted and merged per-day with the same stop rules.
 */

import { flattenBlocksToItems, formatBlockEntry } from '../src/lib/itineraryRefine.js';

const SLOTS = ['morning', 'afternoon', 'evening'];

/** Bump when the polish prompt / merge contract changes (cache key). */
export const POLISH_PROMPT_VERSION = 'rewrite-v2';

function entryText(e) {
  if (typeof e === 'string') return e;
  return e?.text ? String(e.text) : '';
}

function tipSlotId(dayId, tipIndex) {
  return `${dayId}-tip${tipIndex}`;
}

function parseMiles(text) {
  const m = String(text || '').match(/(\d+(?:\.\d+)?)\s*mi\b/i);
  return m ? Number(m[1]) : null;
}

function numbersInText(text) {
  return [...String(text || '').matchAll(/\d+(?:\.\d+)?/g)].map((m) => m[0]);
}

function addNumberForms(set, raw) {
  if (raw == null || raw === '') return;
  const n = Number(raw);
  if (!Number.isFinite(n)) return;
  set.add(String(raw));
  set.add(String(n));
  if (Number.isInteger(n)) set.add(String(n));
  else set.add(n.toFixed(1).replace(/\.0$/, ''));
}

/** Numbers that already appear in this day's locked source data. */
export function daySourceNumbers(day = {}) {
  const allowed = new Set();
  addNumberForms(allowed, day.day);
  const blobs = [day.title, ...(day.tips || [])];
  for (const slot of SLOTS) {
    for (const e of day.blocks?.[slot] || []) {
      const text = entryText(e);
      blobs.push(text, e?.travelNote, e?.durationHours);
      addNumberForms(allowed, e?.durationHours);
      addNumberForms(allowed, parseMiles(text));
    }
  }
  if (day.segment?.distanceMi != null) addNumberForms(allowed, day.segment.distanceMi);
  for (const blob of blobs) {
    for (const n of numbersInText(blob)) addNumberForms(allowed, n);
  }
  return allowed;
}

export function tipNumbersGrounded(tip, allowed) {
  for (const n of numbersInText(tip)) {
    const forms = new Set();
    addNumberForms(forms, n);
    let ok = false;
    for (const f of forms) {
      if (allowed.has(f)) {
        ok = true;
        break;
      }
    }
    if (!ok) return false;
  }
  return true;
}

function reasonCode(error) {
  const s = String(error || '');
  if (/stop_changed/.test(s)) return 'stop_changed';
  if (/block_count/.test(s)) return 'block_count';
  if (/entry_id/.test(s)) return 'entry_id';
  if (/duplicate/.test(s)) return 'duplicate';
  if (/day_id/.test(s)) return 'day_id';
  if (/day_missing|missing/.test(s)) return 'missing';
  return s.replace(/^polish_/, '').slice(0, 40) || 'rejected';
}

function stopCore(text) {
  return String(text || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

function stopTextAllowed(locked, next) {
  const lockedCore = stopCore(locked);
  const nextCore = stopCore(next);
  if (!lockedCore || !nextCore) return true;
  if (lockedCore === nextCore) return true;
  return nextCore.includes(lockedCore) || lockedCore.includes(nextCore);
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
 * Compact draft sent to the model — locked stop texts + exact slot ids.
 */
export function buildPolishSkeleton(itinerary = []) {
  const withIds = attachPolishIds(itinerary);
  return withIds.map((day, dayIndex) => {
    const dayId = day.polishId;
    const tips = (day.tips || []).slice(0, 4);
    const blocks = {};
    const slotIds = [dayId]; // title slot
    for (let ti = 0; ti < tips.length; ti++) {
      slotIds.push(tipSlotId(dayId, ti));
    }
    for (const slot of SLOTS) {
      blocks[slot] = (day.blocks?.[slot] || []).map((e) => {
        slotIds.push(e.polishId);
        const text = entryText(e);
        return {
          id: e.polishId,
          text,
          durationHours: e.durationHours ?? null,
          distanceMi: parseMiles(text),
          travelNote: e.travelNote || null,
        };
      });
    }
    return {
      dayIndex,
      id: dayId,
      day: day.day,
      title: day.title || '',
      titleSlotId: dayId,
      focus: day.focus || null,
      resortDay: Boolean(day.resortDay),
      tips: tips.map((t, ti) => ({
        slotId: tipSlotId(dayId, ti),
        text: String(t || ''),
      })),
      blocks,
      slotIds,
    };
  });
}

export function polishSystemPrompt(dayCount) {
  return `Polish itinerary wording only. JSON only.
${dayCount} days. Return {"rewrites":[{"dayIndex":0,"slotId":"day-1","text":"..."}]}
slotId: day id = title; day-N-tipK = tip; entry id = travelNote.
Never change stops. Use only numbers that appear in that day's stops/tips.
Drop nothing required. Short ASCII.`;
}

/** Compact plan sent to the model — distances and durations included, no duplicate ids. */
export function compactPolishPlan(skeleton = []) {
  return (skeleton || []).map((d) => ({
    i: d.dayIndex,
    id: d.id,
    title: d.title,
    tips: (d.tips || []).map((t) => t.text),
    stops: SLOTS.flatMap((slot) =>
      (d.blocks?.[slot] || []).map((e) => {
        const row = { id: e.id, t: e.text };
        if (e.distanceMi != null) row.mi = e.distanceMi;
        if (e.durationHours != null) row.h = e.durationHours;
        return row;
      }),
    ),
  }));
}

/** Cap completion tokens to the plan size so TPM stays in budget. */
export function polishMaxTokens(skeleton = []) {
  let slots = 0;
  for (const d of skeleton || []) slots += (d.slotIds || []).length;
  const days = (skeleton || []).length;
  return Math.min(640, Math.max(180, 48 + days * 28 + slots * 6));
}

/**
 * #19 per-day stop lock: same entry ids/order/counts; stop cores unchanged.
 * @returns {{ ok: true } | { ok: false, error: string }}
 */
export function validateDayStops(wantDay, gotDay) {
  if (!gotDay || typeof gotDay !== 'object') {
    return { ok: false, error: 'polish_day_missing' };
  }
  if (gotDay.id != null && wantDay.id != null && gotDay.id !== wantDay.id) {
    return { ok: false, error: `polish_day_id (${gotDay.id}≠${wantDay.id})` };
  }

  const gotBlocks = gotDay.blocks && typeof gotDay.blocks === 'object' ? gotDay.blocks : {};
  const seenEntryIds = new Set();

  for (const slot of SLOTS) {
    const wantList = wantDay.blocks?.[slot] || [];
    const gotList = Array.isArray(gotBlocks[slot]) ? gotBlocks[slot] : [];
    if (gotList.length !== wantList.length) {
      return {
        ok: false,
        error: `polish_block_count (${wantDay.id}.${slot} ${gotList.length}≠${wantList.length})`,
      };
    }
    for (let j = 0; j < wantList.length; j++) {
      const we = wantList[j];
      const ge = gotList[j];
      if (!ge || ge.id !== we.id) {
        return {
          ok: false,
          error: `polish_entry_id (${wantDay.id}.${slot}[${j}])`,
        };
      }
      if (seenEntryIds.has(ge.id)) {
        return { ok: false, error: `polish_duplicate_entry_id (${ge.id})` };
      }
      seenEntryIds.add(ge.id);
      if (ge.text != null && String(ge.text).trim()) {
        if (!stopTextAllowed(we.text, ge.text)) {
          return { ok: false, error: `polish_stop_changed (${ge.id})` };
        }
      }
    }
  }

  return { ok: true };
}

/**
 * Soft top-level check. Day-count mismatches are OK — merge ignores extras/gaps.
 * Hard stop rules run per day in applyAiPolish / collectDayWording.
 */
export function validateAiPolish(parsed, skeleton) {
  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, error: 'polish_not_object' };
  }
  if (Array.isArray(parsed.rewrites)) {
    return { ok: true };
  }
  if (Array.isArray(parsed.days)) {
    // Legacy full-day payload: accept any length; per-day stops checked on apply.
    return { ok: true };
  }
  return { ok: false, error: 'polish_missing_rewrites' };
}

function indexSkeleton(skeleton) {
  const byIndex = new Map();
  const byId = new Map();
  const entryById = new Map();
  for (const day of skeleton || []) {
    byIndex.set(day.dayIndex, day);
    byId.set(day.id, day);
    for (const slot of SLOTS) {
      for (const e of day.blocks?.[slot] || []) {
        entryById.set(e.id, { day, slot, entry: e });
      }
    }
  }
  return { byIndex, byId, entryById };
}

/**
 * Build per-day wording patches from rewrites or legacy days.
 * Invalid days (stop change / add / drop) are omitted.
 * @returns {{ byDayIndex: Map<number, object>, applied: number, discarded: string[], rejected: {dayIndex:number, reason:string}[] }}
 */
export function collectDayWording(parsed, skeleton) {
  const { byIndex, byId, entryById } = indexSkeleton(skeleton);
  const byDayIndex = new Map();
  const discarded = [];
  const rejected = [];
  const rejectDay = (dayIndex, error) => {
    discarded.push(error);
    if (Number.isInteger(dayIndex) && dayIndex >= 0) {
      rejected.push({ dayIndex, reason: reasonCode(error) });
    }
  };

  const ensureDay = (dayIndex) => {
    if (!byDayIndex.has(dayIndex)) {
      byDayIndex.set(dayIndex, {
        title: null,
        tips: new Map(),
        travelNotes: new Map(),
      });
    }
    return byDayIndex.get(dayIndex);
  };

  if (Array.isArray(parsed?.rewrites)) {
    const dirtyDays = new Set();
    for (const row of parsed.rewrites) {
      if (!row || typeof row !== 'object') continue;
      const dayIndex = Number(row.dayIndex);
      const slotId = String(row.slotId || '').trim();
      const text = typeof row.text === 'string' ? row.text.trim() : '';
      if (!Number.isInteger(dayIndex) || dayIndex < 0 || !slotId || !text) continue;
      const want = byIndex.get(dayIndex);
      if (!want) continue; // extra day — ignore

      // Title
      if (slotId === want.id || slotId === want.titleSlotId) {
        ensureDay(dayIndex).title = text.slice(0, 120);
        continue;
      }

      // Tip
      const tipMatch = /^(.+)-tip(\d+)$/.exec(slotId);
      if (tipMatch && tipMatch[1] === want.id) {
        const tipIndex = Number(tipMatch[2]);
        if (Number.isInteger(tipIndex) && tipIndex >= 0 && tipIndex < 4) {
          ensureDay(dayIndex).tips.set(tipIndex, text.slice(0, 160));
        }
        continue;
      }

      // Entry travelNote — never treat rewrite text as a new stop
      const hit = entryById.get(slotId);
      if (hit && hit.day.dayIndex === dayIndex) {
        // If the model pasted a different place name as "text", treat as stop change for that day
        const locked = hit.entry.text;
        if (
          text.length > 48 &&
          stopCore(text) &&
          !stopTextAllowed(locked, text) &&
          !/^\d+\s*mi\b|from stay|drive|transfer|near /i.test(text)
        ) {
          dirtyDays.add(dayIndex);
          rejectDay(dayIndex, `polish_stop_changed (${slotId})`);
          continue;
        }
        ensureDay(dayIndex).travelNotes.set(slotId, text.slice(0, 80));
        continue;
      }
      // unknown slot — ignore
    }

    for (const di of dirtyDays) {
      byDayIndex.delete(di);
    }
    return { byDayIndex, applied: byDayIndex.size, discarded, rejected };
  }

  // Legacy days[] — validate stops per day; keep wording only when locks hold
  if (Array.isArray(parsed?.days)) {
    const seenDayIds = new Set();
    for (let i = 0; i < parsed.days.length; i++) {
      const got = parsed.days[i];
      if (!got || typeof got !== 'object') continue;

      let want = null;
      let dayIndex = -1;
      if (got.id && byId.has(got.id)) {
        want = byId.get(got.id);
        dayIndex = want.dayIndex;
      } else if (i < skeleton.length) {
        // Fall back to positional only when ids absent
        want = skeleton[i];
        dayIndex = want.dayIndex;
      } else {
        continue; // extra day — ignore
      }

      if (got.id && seenDayIds.has(got.id)) {
        rejectDay(dayIndex, `polish_duplicate_day_id (${got.id})`);
        byDayIndex.delete(dayIndex);
        continue;
      }
      if (got.id) seenDayIds.add(got.id);

      const check = validateDayStops(want, { ...got, id: want.id });
      if (!check.ok) {
        rejectDay(dayIndex, check.error);
        continue;
      }

      const patch = ensureDay(dayIndex);
      if (typeof got.title === 'string' && got.title.trim()) {
        patch.title = got.title.trim().slice(0, 120);
      }
      if (Array.isArray(got.tips)) {
        got.tips.forEach((t, ti) => {
          const s = String(t || '').trim();
          if (s && ti < 4) patch.tips.set(ti, s.slice(0, 160));
        });
      }
      const gotBlocks = got.blocks && typeof got.blocks === 'object' ? got.blocks : {};
      for (const slot of SLOTS) {
        const wantList = want.blocks?.[slot] || [];
        const gotList = Array.isArray(gotBlocks[slot]) ? gotBlocks[slot] : [];
        for (let j = 0; j < wantList.length; j++) {
          const ge = gotList[j];
          const note =
            typeof ge?.travelNote === 'string' && ge.travelNote.trim()
              ? ge.travelNote.trim().slice(0, 80)
              : null;
          if (note) patch.travelNotes.set(wantList[j].id, note);
        }
      }
    }
    return { byDayIndex, applied: byDayIndex.size, discarded, rejected };
  }

  return { byDayIndex, applied: 0, discarded: ['polish_missing_rewrites'], rejected };
}

/**
 * Apply polish onto the deterministic itinerary (wording only).
 * Days that fail the stop lock keep their plain deterministic wording.
 * @returns {{ itinerary: object[], appliedDays: number, discarded: string[], rejected: {dayIndex:number, reason:string}[], daysTotal: number }}
 */
export function applyAiPolish(baseItinerary, parsed) {
  const withIds = attachPolishIds(baseItinerary);
  const skeleton = buildPolishSkeleton(withIds);
  const { byDayIndex, applied, discarded, rejected } = collectDayWording(parsed, skeleton);

  const itinerary = withIds.map((day, i) => {
    const patch = byDayIndex.get(i);
    if (!patch) {
      return {
        ...day,
        focus: day.focus,
        resortDay: Boolean(day.resortDay),
        segment: day.segment || null,
        route: day.route || null,
      };
    }

    const title =
      typeof patch.title === 'string' && patch.title.trim()
        ? patch.title.trim().slice(0, 120)
        : day.title;

    const baseTips = Array.isArray(day.tips) ? [...day.tips] : [];
    if (patch.tips.size) {
      for (const [ti, text] of patch.tips) {
        while (baseTips.length <= ti) baseTips.push('');
        baseTips[ti] = text;
      }
    }
    const allowedNums = daySourceNumbers(day);
    const tips = baseTips
      .map((t) => String(t || '').trim())
      .filter(Boolean)
      .filter((t) => tipNumbersGrounded(t, allowedNums))
      .slice(0, 4);
    const groundedTips = tips.length ? tips : (day.tips || []).map((t) => String(t || '').trim()).filter(Boolean).slice(0, 4);

    const blocks = {};
    for (const slot of SLOTS) {
      const baseList = day.blocks?.[slot] || [];
      blocks[slot] = baseList.map((e) => {
        const text = entryText(e); // locked
        const travelNote = patch.travelNotes.has(e.polishId)
          ? patch.travelNotes.get(e.polishId)
          : e.travelNote || null;
        const durationHours = e.durationHours != null ? e.durationHours : null;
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
      tips: groundedTips,
      blocks: hasBlocks ? blocks : day.blocks,
      items,
      focus: day.focus,
      resortDay: Boolean(day.resortDay),
      segment: day.segment || null,
      route: day.route || null,
    };
  });

  return {
    itinerary,
    appliedDays: applied,
    discarded,
    rejected: rejected || [],
    daysTotal: withIds.length,
  };
}

/** Compact rewrites suitable for Blobs cache. */
export function extractCachedRewrites(parsed, skeleton) {
  const { byDayIndex } = collectDayWording(parsed, skeleton);
  const rewrites = [];
  for (const [dayIndex, patch] of byDayIndex) {
    const want = skeleton[dayIndex];
    if (!want) continue;
    if (patch.title) {
      rewrites.push({ dayIndex, slotId: want.id, text: patch.title });
    }
    for (const [ti, text] of patch.tips) {
      rewrites.push({ dayIndex, slotId: tipSlotId(want.id, ti), text });
    }
    for (const [slotId, text] of patch.travelNotes) {
      rewrites.push({ dayIndex, slotId, text });
    }
  }
  return rewrites;
}
