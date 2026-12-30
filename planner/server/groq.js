/**
 * Resilient Groq model selection + chat helpers.
 * Never logs or returns the API key.
 */

import { USER_AGENT } from './wikidata.js';

/**
 * Preference order for chat models.
 * Fast / reliable models first — itinerary refine must finish inside Netlify budgets.
 */
export const GROQ_MODEL_PREFERENCE = [
  'llama-3.1-8b-instant',
  'openai/gpt-oss-20b',
  'llama-3.3-70b-versatile',
  'openai/gpt-oss-120b',
  'qwen/qwen3.8-27b',
  'qwen/qwen3-32b',
  'moonshotai/kimi-k2-instruct-0905',
  'meta-llama/llama-4-scout-17b-16e-instruct',
  'meta-llama/llama-4-maverick-17b-128e-instruct',
];

/** Models known to finish itinerary JSON inside a ~12–16s Netlify budget. */
export const GROQ_FAST_MODELS = ['llama-3.1-8b-instant', 'openai/gpt-oss-20b'];

/** Slow / large models must not lead — GROQ_MODEL=120b was burning the whole timeout. */
export function isSlowGroqModel(id) {
  const s = String(id || '').toLowerCase();
  if (!s) return false;
  if (GROQ_FAST_MODELS.some((f) => f.toLowerCase() === s)) return false;
  return /120b|70b|32b|27b|kimi|maverick|scout|405b|versatile/i.test(s);
}

const NON_CHAT_RE =
  /whisper|tts|guard|prompt-guard|orpheus|safeguard|compound/i;

/** In-memory cache of GET /v1/models (per warm function instance). */
let modelsCache = null; // { fetchedAt, ids: string[] }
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

/**
 * Fetch available model ids from Groq; cache in memory.
 * @returns {Promise<string[]>}
 */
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

/**
 * Ordered candidates for itinerary refine.
 * Fast models always lead so a slow GROQ_MODEL env (e.g. gpt-oss-120b) cannot
 * burn the whole Netlify timeout before we try an instant model.
 * GROQ_MODEL is a soft preference: first among fast models if it is fast,
 * otherwise appended after the fast tier.
 */
export async function resolveGroqModelCandidates() {
  const preferred = process.env.GROQ_MODEL?.trim() || null;
  let available = [];
  let listError = null;
  try {
    available = await listGroqModelIds();
  } catch (err) {
    listError = String(err.message || err).slice(0, 160);
  }

  const availableSet = new Set(available);
  const ordered = [];
  const seen = new Set();

  const push = (id) => {
    if (!id || seen.has(id)) return;
    if (available.length && !availableSet.has(id) && id !== preferred) return;
    seen.add(id);
    ordered.push(id);
  };

  // 1) Fast preferred env model, else all fast models
  if (preferred && !isSlowGroqModel(preferred)) push(preferred);
  for (const id of GROQ_FAST_MODELS) {
    if (!available.length || availableSet.has(id)) push(id);
  }

  // 2) Slow GROQ_MODEL after the fast tier (soft preference only)
  if (preferred && isSlowGroqModel(preferred)) push(preferred);

  // 3) Rest of preference list, then any other available chat ids
  if (available.length) {
    for (const id of GROQ_MODEL_PREFERENCE) {
      if (availableSet.has(id)) push(id);
    }
    for (const id of available) push(id);
  } else {
    for (const id of GROQ_MODEL_PREFERENCE) push(id);
  }

  return { candidates: ordered, available, preferred, listError };
}

export function pickBestGroqModel(candidates, available) {
  if (!candidates?.length) return null;
  if (!available?.length) return candidates[0];
  const set = new Set(available);
  return candidates.find((id) => set.has(id)) || candidates[0];
}

function isModelUnavailableError(status, detail = '') {
  if (status === 404) return true;
  const d = String(detail).toLowerCase();
  return (
    d.includes('does not exist') ||
    d.includes('do not have access') ||
    d.includes('decommissioned') ||
    d.includes('model_not_found') ||
    d.includes('was not found')
  );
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

/** Groq json_object mode rejected the model output (common with long/occasion prompts). */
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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Slim the user facts payload for a retry after JSON validation failure.
 * Keeps dayCount / draft / weights; drops bulky optional lists.
 */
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
    /** Weights first so models see them before the draft. */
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
    /** Top-N candidates only — not full catalogs. */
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
  };
}

/** Estimate JSON character size for telemetry / tests. */
export function factsPayloadChars(facts) {
  try {
    return JSON.stringify(facts || {}).length;
  } catch {
    return 0;
  }
}

/** Short system prompt for JSON-validation retries (avoids occasion prose breaking JSON). */
export function simplifiedItinerarySystemPrompt(dayCount) {
  return `Return ONLY valid JSON for a ${dayCount}-day itinerary. No markdown, no commentary.
Schema: {"days":[{"day":1,"title":"","focus":"","items":[""],"tips":[""]}]}
Rules: HONOR userWeights/orderedFocus first; use only place names from the user JSON; keep each draft day's focus and pacing; exactly ${dayCount} days; tips are short plain ASCII strings.`;
}

/** Extract first JSON object from model text (handles fences / prose). */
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

async function postChatCompletion({ key, model, messages, useJsonMode, signal, maxTokens = 2200 }) {
  const body = {
    model,
    temperature: 0.25,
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

/**
 * Chat completion with resilient retries:
 * - JSON-mode → plain prompt parse on unsupported / failed_generation
 * - 429 → brief backoff, then next available model
 * - 404/decommissioned → next model
 * - Optional simplified messages after a JSON validation failure
 *
 * @returns {{ ok: true, model: string, parsed: object, note?: string } | { ok: false, error: string, model: string|null }}
 */
export async function groqChatJson({
  messages,
  timeoutMs = 14000,
  /** Optional alternate messages used after a JSON-validation 400. */
  simplifiedMessages = null,
  maxTokens = 1600,
} = {}) {
  const key = groqKey();
  if (!key) return { ok: false, error: 'groq_key_missing', model: null };

  const { candidates, listError } = await resolveGroqModelCandidates();
  if (!candidates.length) {
    return {
      ok: false,
      error: listError || 'groq_no_model_candidates',
      model: null,
    };
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let lastError = null;
  let lastModel = candidates[0];
  const notes = [];

  try {
    // Try a few models: primary + fallbacks for 404 / 429 / JSON validation.
    const maxModels = Math.min(4, candidates.length);

    for (let m = 0; m < maxModels; m++) {
      const model = candidates[m];
      lastModel = model;

      // Passes: (1) json_object (2) no json_object (3) simplified messages, no json_object
      const passes = [
        { useJsonMode: true, msgs: messages, tag: null },
        { useJsonMode: false, msgs: messages, tag: 'json_mode_fallback' },
      ];
      if (simplifiedMessages) {
        passes.push({
          useJsonMode: false,
          msgs: simplifiedMessages,
          tag: 'simplified_prompt_retry',
        });
      }

      let skipModel = false;
      for (let p = 0; p < passes.length; p++) {
        if (skipModel) break;
        const { useJsonMode, msgs, tag } = passes[p];
        // Skip redundant pass 2 if pass 1 already ran without json mode
        if (p === 1 && passes[0].useJsonMode === false) continue;

        let res;
        let rawText;
        try {
          ({ res, rawText } = await postChatCompletion({
            key,
            model,
            messages: msgs,
            useJsonMode,
            signal: ctrl.signal,
            maxTokens,
          }));
        } catch (err) {
          if (err?.name === 'AbortError') {
            return { ok: false, error: `groq_timeout (${timeoutMs}ms)`, model };
          }
          lastError = `groq_exception: ${String(err.message || err).slice(0, 160)}`;
          break;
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

          if (useJsonMode && (isJsonModeUnsupported(res.status, detail) || isJsonValidationError(res.status, detail))) {
            lastError = `groq_request_failed (${model}): ${detail}`;
            notes.push(isJsonValidationError(res.status, detail) ? 'json_validation_retry' : 'json_mode_unsupported');
            continue; // next pass: no response_format / simplified
          }

          if (isRateLimitError(res.status, detail)) {
            lastError = `groq_request_failed (${model}): ${detail}`;
            notes.push('rate_limit_backoff');
            await sleep(600 + m * 200);
            skipModel = true; // try next model
            break;
          }

          if (isModelUnavailableError(res.status, detail)) {
            lastError = `groq_request_failed (${model}): ${detail}`;
            modelsCache = null;
            skipModel = true;
            break;
          }

          // Non-retryable for this model — still try next model on 5xx
          lastError = `groq_request_failed (${model}): ${detail}`;
          if (res.status >= 500 && m + 1 < maxModels) {
            skipModel = true;
            break;
          }
          return { ok: false, error: lastError, model };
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
          // Try next pass (plain / simplified) before giving up on this model
          continue;
        }

        const noteParts = [...notes, tag].filter(Boolean);
        return {
          ok: true,
          model,
          parsed,
          note: noteParts.length ? noteParts.join('; ') : null,
        };
      }
    }

    return {
      ok: false,
      error: lastError || listError || 'groq_all_models_failed',
      model: lastModel,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Lightweight status for GET /api/ai-status. Never includes the key.
 */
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
    const { candidates, available, preferred, listError } = await resolveGroqModelCandidates();
    const model = pickBestGroqModel(candidates, available);
    return {
      aiAvailable: true,
      provider: 'groq',
      model,
      models: available,
      preferred: preferred || null,
      error: listError,
    };
  } catch (err) {
    return {
      aiAvailable: true,
      provider: 'groq',
      model: process.env.GROQ_MODEL || GROQ_MODEL_PREFERENCE[0],
      models: [],
      preferred: process.env.GROQ_MODEL || null,
      error: String(err.message || err).slice(0, 160),
    };
  }
}
