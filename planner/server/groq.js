/**
 * Resilient Groq chat helpers for itinerary polish.
 * Single reliable model, hard AbortController budget — no multi-model cascade.
 * Never logs or returns the API key.
 */

import { USER_AGENT } from './wikidata.js';

/** Preference list kept for status / docs; polish uses ONE model only. */
export const GROQ_MODEL_PREFERENCE = [
  'openai/gpt-oss-20b',
  'llama-3.1-8b-instant',
  'llama-3.3-70b-versatile',
  'openai/gpt-oss-120b',
];

/** Models that fit a ~10–12s polish budget. */
export const GROQ_FAST_MODELS = ['openai/gpt-oss-20b', 'llama-3.1-8b-instant'];

/** Default polish model — reliably available and fast enough for Netlify. */
export const GROQ_POLISH_MODEL = 'openai/gpt-oss-20b';

/**
 * Hard AI budget (ms). Keep short so warm Explore stays ~≤8s when polish runs.
 * Override with AI_TIMEOUT_MS only if smaller.
 */
export const GROQ_POLISH_TIMEOUT_MS = 7000;

export function isSlowGroqModel(id) {
  const s = String(id || '').toLowerCase();
  if (!s) return false;
  if (GROQ_FAST_MODELS.some((f) => f.toLowerCase() === s)) return false;
  return /120b|70b|32b|27b|kimi|maverick|scout|405b|versatile/i.test(s);
}

/**
 * Resolve the single model used for polish.
 * GROQ_MODEL may select a fast model; slow overrides are ignored.
 */
export function resolvePolishModel() {
  const preferred = process.env.GROQ_MODEL?.trim() || null;
  if (preferred && !isSlowGroqModel(preferred)) return preferred;
  return GROQ_POLISH_MODEL;
}

const NON_CHAT_RE = /whisper|tts|guard|prompt-guard|orpheus|safeguard|compound/i;

let modelsCache = null;
let modelsInflight = null;

export function resetGroqCaches() {
  modelsCache = null;
  modelsInflight = null;
}

function groqKey() {
  return process.env.GROQ_API_KEY || null;
}

function isChatModelId(id) {
  if (!id || typeof id !== 'string') return false;
  return !NON_CHAT_RE.test(id);
}

export async function listGroqModelIds({ force = false } = {}) {
  const key = groqKey();
  if (!key) return [];

  if (!force && modelsCache?.ids) return modelsCache.ids;
  if (!force && modelsInflight) return modelsInflight;

  const fetchList = (async () => {
    const res = await fetch('https://api.groq.com/openai/v1/models', {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        'User-Agent': USER_AGENT,
      },
    });
    const raw = await res.text();
    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      try {
        const j = JSON.parse(raw);
        const msg = j?.error?.message || j?.message;
        if (msg) detail = `HTTP ${res.status}: ${String(msg).slice(0, 160)}`;
      } catch {
        /* ignore */
      }
      throw new Error(`groq_models_list_failed: ${detail}`);
    }
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      throw new Error('groq_models_list_not_json');
    }
    const ids = (data.data || [])
      .map((m) => m?.id)
      .filter((id) => typeof id === 'string' && isChatModelId(id));
    modelsCache = { fetchedAt: Date.now(), ids };
    return ids;
  })();

  modelsInflight = fetchList.finally(() => {
    modelsInflight = null;
  });
  return modelsInflight;
}

/** Status / legacy helpers — polish path does not cascade these. */
export async function resolveGroqModelCandidates() {
  const preferred = process.env.GROQ_MODEL?.trim() || null;
  let available = [];
  let listError = null;
  try {
    available = await listGroqModelIds();
  } catch (err) {
    listError = String(err.message || err).slice(0, 160);
  }
  const model = resolvePolishModel();
  const ordered = [model];
  for (const id of GROQ_FAST_MODELS) {
    if (!ordered.includes(id)) ordered.push(id);
  }
  return { candidates: ordered, available, preferred, listError };
}

export function pickBestGroqModel(candidates, available) {
  if (!candidates?.length) return resolvePolishModel();
  if (!available?.length) return candidates[0];
  const set = new Set(available);
  return candidates.find((id) => set.has(id)) || candidates[0];
}

export function isJsonValidationError(status, detail = '') {
  if (status !== 400) return false;
  const d = String(detail).toLowerCase();
  return (
    d.includes('failed to validate json') ||
    d.includes('failed_generation') ||
    d.includes('invalid json') ||
    d.includes('json validate')
  );
}

export function isRateLimitError(status, detail = '') {
  if (status === 429) return true;
  const d = String(detail).toLowerCase();
  return d.includes('rate limit') || d.includes('too many requests') || d.includes('tpm') || d.includes('rpm');
}

function isJsonModeUnsupported(status, detail = '') {
  const d = String(detail).toLowerCase();
  return (
    d.includes('response_format') ||
    d.includes('json_object') ||
    d.includes('json mode') ||
    (status === 400 && d.includes('unsupported'))
  );
}

/** Kept for weight-aware prompt-size tests. */
export function slimFactsPayload(facts) {
  if (!facts || typeof facts !== 'object') return facts;
  const ideas = facts.ideasByFocus || {};
  const stay = facts.selectedStay
    ? {
        name: facts.selectedStay.name,
        area: facts.selectedStay.area || null,
        allInclusive: Boolean(facts.selectedStay.allInclusive),
        amenities: (facts.selectedStay.amenities || []).slice(0, 6),
        restaurants: (facts.selectedStay.restaurants || []).slice(0, 3),
      }
    : null;
  return {
    destination: facts.destination,
    region: facts.region,
    nights: facts.nights,
    dayCount: facts.dayCount,
    occasion: facts.occasion || null,
    resortBalance: facts.resortBalance || null,
    userWeights: facts.userWeights,
    orderedFocus: (facts.orderedFocus || []).slice(0, 4),
    selectedStay: stay,
    transport: typeof facts.transport === 'string' ? facts.transport.slice(0, 120) : null,
    arrivalAirport: facts.arrivalAirport
      ? {
          code: facts.arrivalAirport.code || null,
          label: facts.arrivalAirport.label || facts.arrivalAirport.name || null,
        }
      : null,
    allowedPlaces: (facts.allowedPlaces || []).slice(0, 12),
    dayHikes: (facts.dayHikes || []).slice(0, 4),
    ideasByFocus: Object.fromEntries(
      Object.entries(ideas)
        .slice(0, 4)
        .map(([k, v]) => [k, (Array.isArray(v) ? v : []).slice(0, 3)]),
    ),
    draft: (facts.draft || []).map((d) => ({
      day: d.day,
      title: d.title,
      focus: d.focus,
      pacing: d.pacing,
      resortDay: Boolean(d.resortDay),
      items: (d.items || []).slice(0, 2),
      segment: d.segment
        ? {
            start: d.segment.start,
            end: d.segment.end,
            distanceMi: d.segment.distanceMi,
            sleep: d.segment.sleep,
          }
        : null,
    })),
    skeleton: facts.skeleton || null,
  };
}

export function factsPayloadChars(facts) {
  try {
    return JSON.stringify(facts || {}).length;
  } catch {
    return 0;
  }
}

/** @deprecated polish uses polishSystemPrompt; kept for older tests. */
export function simplifiedItinerarySystemPrompt(dayCount) {
  return `Return ONLY valid JSON for a ${dayCount}-day itinerary polish. No markdown.
Schema: {"rewrites":[{"dayIndex":0,"slotId":"day-1","text":""}]}
Keep every slotId; do not change stop texts; tips use only source numbers.`;
}

export function extractFirstJsonObject(text) {
  if (!text) return null;
  let cleaned = String(text)
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    /* fall through */
  }
  const start = cleaned.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let escape = false;
  for (let i = start; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inStr) {
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(cleaned.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

async function postChatCompletion({ key, model, messages, useJsonMode, signal, maxTokens = 480 }) {
  const body = {
    model,
    temperature: 0.2,
    max_tokens: maxTokens,
    messages,
  };
  if (useJsonMode) body.response_format = { type: 'json_object' };

  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      'User-Agent': USER_AGENT,
    },
    body: JSON.stringify(body),
    signal,
  });
  const rawText = await res.text();
  return { res, rawText };
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const err = new Error('aborted');
      err.name = 'AbortError';
      reject(err);
      return;
    }
    const t = setTimeout(resolve, ms);
    const onAbort = () => {
      clearTimeout(t);
      const err = new Error('aborted');
      err.name = 'AbortError';
      reject(err);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Single-model JSON chat with a hard AbortController budget.
 * Uses response_format json_object when supported, then plain + tolerant parse.
 * One short 429 retry when remaining budget allows; no multi-model cascade.
 */
export async function groqChatJson({
  messages,
  timeoutMs = GROQ_POLISH_TIMEOUT_MS,
  maxTokens = 480,
  model: modelOverride = null,
} = {}) {
  const key = groqKey();
  if (!key) return { ok: false, error: 'groq_key_missing', model: null };

  const model = modelOverride || resolvePolishModel();
  const budget = Math.max(1000, Math.min(Number(timeoutMs) || GROQ_POLISH_TIMEOUT_MS, 8000));
  const started = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), budget);
  let lastError = null;
  let rateLimitRetried = false;

  try {
    // At most two passes on the SAME model: json_object, then plain parse
    const passes = [
      { useJsonMode: true, tag: null },
      { useJsonMode: false, tag: 'json_mode_fallback' },
    ];

    for (let pi = 0; pi < passes.length; pi++) {
      const pass = passes[pi];
      let res;
      let rawText;
      try {
        ({ res, rawText } = await postChatCompletion({
          key,
          model,
          messages,
          useJsonMode: pass.useJsonMode,
          signal: ctrl.signal,
          maxTokens,
        }));
      } catch (err) {
        if (err?.name === 'AbortError') {
          return { ok: false, error: `groq_timeout (${budget}ms)`, model };
        }
        return {
          ok: false,
          error: `groq_exception: ${String(err.message || err).slice(0, 160)}`,
          model,
        };
      }

      if (!res.ok) {
        let detail = `HTTP ${res.status}`;
        try {
          const errJson = JSON.parse(rawText);
          const msg = errJson?.error?.message || errJson?.message;
          if (msg) detail = `HTTP ${res.status}: ${String(msg).slice(0, 200)}`;
        } catch {
          if (rawText) detail = `HTTP ${res.status}: ${rawText.slice(0, 120)}`;
        }

        if (
          pass.useJsonMode &&
          (isJsonModeUnsupported(res.status, detail) || isJsonValidationError(res.status, detail))
        ) {
          lastError = `groq_request_failed (${model}): ${detail}`;
          continue; // same model, plain mode
        }

        if (isRateLimitError(res.status, detail)) {
          const remaining = budget - (Date.now() - started);
          if (!rateLimitRetried && remaining >= 700 && !ctrl.signal.aborted) {
            rateLimitRetried = true;
            const backoff = Math.min(280, Math.max(120, remaining - 450));
            try {
              await sleep(backoff, ctrl.signal);
            } catch (err) {
              if (err?.name === 'AbortError') {
                return { ok: false, error: `groq_timeout (${budget}ms)`, model };
              }
            }
            pi -= 1; // retry the same pass once
            continue;
          }
          return { ok: false, error: `groq_rate_limited (${model}): ${detail}`, model };
        }

        return { ok: false, error: `groq_request_failed (${model}): ${detail}`, model };
      }

      let data;
      try {
        data = JSON.parse(rawText);
      } catch {
        lastError = 'groq_response_not_json';
        continue;
      }

      const text = data.choices?.[0]?.message?.content || '';
      if (!text) {
        lastError = 'groq_empty_content';
        continue;
      }

      const parsed = extractFirstJsonObject(text);
      if (!parsed || typeof parsed !== 'object') {
        lastError = 'groq_content_json_parse_failed';
        continue;
      }

      return {
        ok: true,
        model,
        parsed,
        note: pass.tag || (rateLimitRetried ? 'rate_limit_retry' : null),
      };
    }

    return {
      ok: false,
      error: lastError || 'groq_all_passes_failed',
      model,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function getAiStatus() {
  const groq = Boolean(process.env.GROQ_API_KEY);
  const openai = Boolean(process.env.OPENAI_API_KEY);
  const aiAvailable = groq || openai;

  if (!groq) {
    return {
      aiAvailable,
      provider: openai ? 'openai' : null,
      model: openai ? process.env.OPENAI_MODEL || 'gpt-4o-mini' : null,
      models: [],
      preferred: process.env.GROQ_MODEL || null,
      error: null,
    };
  }

  try {
    const available = await listGroqModelIds();
    const model = resolvePolishModel();
    return {
      aiAvailable: true,
      provider: 'groq',
      model,
      models: available,
      preferred: process.env.GROQ_MODEL || null,
      error: null,
    };
  } catch (err) {
    return {
      aiAvailable: true,
      provider: 'groq',
      model: resolvePolishModel(),
      models: [],
      preferred: process.env.GROQ_MODEL || null,
      error: String(err.message || err).slice(0, 160),
    };
  }
}
