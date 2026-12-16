import './styles.css';
import { ACTIVITY_KEYS, DESTINATIONS } from './data/destinations.js';
import {
  rankDestinations,
  buildItinerary,
  formatMoney,
  normalizeWeights,
  tripDayCount,
} from './lib/scoring.js';
import { assetUrl } from './lib/assets.js';
import { discoverDestinations, fetchAiItinerary } from './lib/api.js';

const state = {
  step: 'home', // home | prefs | results | itinerary | loading
  prefs: {
    budget: 2500,
    region: 'ANY',
    nights: 4,
    weights: {
      sightseeing: 20,
      hiking: 25,
      outdoors: 30,
      city: 15,
      backpacking: 10,
    },
  },
  results: [],
  selected: null,
  itinerary: [],
  discoverMeta: null,
  loading: false,
  loadingMessage: '',
  error: null,
  aiUsed: false,
  routeNote: null,
};

const FEATURED = ['banff', 'zion', 'barcelona', 'patagonia'];

const app = document.querySelector('#app');

function setStep(step) {
  state.step = step;
  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function attachImageFallback(img, fallbackUrl) {
  const applyPlaceholder = () => {
    img.style.display = 'none';
    const parent = img.parentElement;
    if (parent && !parent.querySelector('.img-placeholder')) {
      const ph = document.createElement('div');
      ph.className = 'img-placeholder';
      ph.textContent = img.alt || 'Photo unavailable';
      parent.appendChild(ph);
    }
  };

  const tryFallback = () => {
    if (fallbackUrl && img.dataset.failedFallback !== '1') {
      img.dataset.failedFallback = '1';
      img.classList.add('is-fallback');
      img.src = fallbackUrl;
      return;
    }
    applyPlaceholder();
  };

  img.addEventListener('error', tryFallback);

  // If the image already failed before the listener attached (common on re-render)
  if (img.complete && img.naturalWidth === 0) {
    tryFallback();
  }
}

function weightTotal() {
  return Object.values(state.prefs.weights).reduce((a, b) => a + Number(b || 0), 0);
}

function cleanRemoteImageUrl(url) {
  if (!url || !/^https?:\/\//i.test(url)) return url;
  try {
    const u = new URL(url);
    u.search = '';
    u.hash = '';
    return u.toString();
  } catch {
    return String(url).split('?')[0];
  }
}

function destImage(dest) {
  // Live Wikipedia/Commons URLs are absolute; curated assets are relative.
  if (/^https?:\/\//i.test(dest.image)) return cleanRemoteImageUrl(dest.image);
  return assetUrl(dest.image);
}

function render() {
  app.innerHTML = `
    <div class="app-shell">
      ${state.step !== 'home' ? renderBrandBar() : ''}
      ${state.step === 'home' ? renderHome() : ''}
      ${state.step === 'prefs' ? renderPrefs() : ''}
      ${state.step === 'loading' ? renderLoading() : ''}
      ${state.step === 'results' ? renderResults() : ''}
      ${state.step === 'itinerary' ? renderItinerary() : ''}
    </div>
  `;
  bindEvents();
  app.querySelectorAll('img[data-fallback]').forEach((img) => {
    attachImageFallback(img, img.dataset.fallback);
  });
}

function renderLoading() {
  return `
    <section class="panel active">
      <div class="loading-card" role="status" aria-live="polite">
        <div class="loading-orb" aria-hidden="true"></div>
        <h2>Finding places…</h2>
        <p>${state.loadingMessage || 'Querying Wikidata and Wikipedia for real destinations that match your weights.'}</p>
        <p class="loading-sub">This usually takes a few seconds. Curated favorites stay available if live discovery is slow.</p>
      </div>
    </section>
  `;
}

function renderBrandBar() {
  const steps = [
    { id: 'prefs', label: 'Preferences' },
    { id: 'results', label: 'Places' },
    { id: 'itinerary', label: 'Itinerary' },
  ];
  const order = { prefs: 0, results: 1, itinerary: 2 };
  const current = order[state.step] ?? 0;

  return `
    <header class="brand-bar">
      <button class="btn btn-text" type="button" data-action="home" aria-label="Back to home">
        <h1 class="brand">Wander<em>Weight</em></h1>
      </button>
      <nav class="step-pills" aria-label="Progress">
        ${steps
          .map((s, i) => {
            const cls = i === current ? 'active' : i < current ? 'done' : '';
            return `<span class="step-pill ${cls}">${s.label}</span>`;
          })
          .join('')}
      </nav>
    </header>
  `;
}

function renderHome() {
  const featured = FEATURED.map((id) => DESTINATIONS.find((d) => d.id === id)).filter(Boolean);
  const heroBg = assetUrl('images/banff.jpg');

  return `
    <section class="panel active home-stack" aria-label="Welcome">
      <div class="hero-panel" style="--hero-image: url('${heroBg}')">
        <div class="hero-inner">
          <p class="hero-brand">Wander<em>Weight</em></p>
          <p class="hero-lead">Tell us your budget, nights, and what matters most — we’ll rank real places and build a day-by-day plan.</p>
          <div class="hero-actions">
            <button class="btn btn-primary" type="button" data-action="start">Plan a trip</button>
            <button class="btn btn-ghost" type="button" data-action="start-outdoors">Try outdoors-heavy demo</button>
          </div>
        </div>
      </div>

      <section class="home-section how-section" aria-label="How it works">
        <h2>How it works</h2>
        <p class="section-lead">Three steps from preferences to a concrete plan. Destinations are pulled live from Wikidata & Wikipedia — no paid keys required.</p>
        <ol class="how-grid">
          <li>
            <span class="how-num">1</span>
            <h3>Weight what matters</h3>
            <p>Set budget, nights, US vs abroad, and slide activity priorities.</p>
          </li>
          <li>
            <span class="how-num">2</span>
            <h3>Discover real places</h3>
            <p>We query open data for parks, heritage sites, and cities, then rank them with photos and match scores.</p>
          </li>
          <li>
            <span class="how-num">3</span>
            <h3>Get an itinerary</h3>
            <p>Open a day-by-day plan — including trail segments and trailhead transport for backpacking trips.</p>
          </li>
        </ol>
      </section>

      <section class="home-section featured-section" aria-label="Featured destinations">
        <h2>Featured places</h2>
        <p class="section-lead">A taste of the curated set — open the planner to match them to your weights.</p>
        <div class="featured-grid">
          ${featured
            .map(
              (d) => `
            <button type="button" class="featured-card" data-action="start" aria-label="Plan a trip including ${d.name}">
              <img src="${destImage(d)}" data-fallback="${d.imageFallback}" alt="${d.name}" />
              <span class="featured-label">
                <strong>${d.name}</strong>
                <em>${d.region}</em>
              </span>
            </button>
          `,
            )
            .join('')}
        </div>
      </section>
    </section>
  `;
}

function renderPrefs() {
  const { budget, region, nights, weights } = state.prefs;
  const total = weightTotal();
  const normalized = normalizeWeights(weights);
  const days = tripDayCount(nights);

  return `
    <section class="panel active">
      <div class="form-card">
        <h2>Your trip preferences</h2>
        <p class="sub">Slide what matters most. We’ll use those weights to score destinations.</p>

        <div class="form-grid two">
          <div class="field">
            <label for="budget">Total budget (USD)</label>
            <input id="budget" name="budget" type="number" min="200" step="50" value="${budget}" />
            <p class="hint">Estimate for lodging, food, activities & local transport — not flights.</p>
          </div>
          <div class="field">
            <label for="nights">Number of nights</label>
            <input id="nights" name="nights" type="number" min="1" max="14" value="${nights}" />
            <p class="hint">Nights of lodging. We plan <strong>${days} days</strong> (nights + 1) for the itinerary, including backpacking route length.</p>
          </div>
        </div>

        <div class="field" style="margin-top:1.15rem">
          <label>Location</label>
          <div class="segmented" role="radiogroup" aria-label="Location preference">
            <label><input type="radio" name="region" value="ANY" ${region === 'ANY' ? 'checked' : ''} /> Anywhere</label>
            <label><input type="radio" name="region" value="US" ${region === 'US' ? 'checked' : ''} /> In the US</label>
            <label><input type="radio" name="region" value="INTL" ${region === 'INTL' ? 'checked' : ''} /> Outside the US</label>
          </div>
        </div>

        <div class="field" style="margin-top:1.35rem">
          <label>Activity weights</label>
          <div class="weights" id="weights">
            ${ACTIVITY_KEYS.map(
              (a) => `
              <div class="weight-row">
                <div class="meta">
                  <div>
                    <div class="name">${a.label}</div>
                    <div class="desc">${a.hint}</div>
                  </div>
                  <div class="pct" data-pct-for="${a.id}">${Math.round(normalized[a.id] || 0)}%</div>
                </div>
                <input type="range" min="0" max="100" step="5" data-weight="${a.id}" value="${weights[a.id]}" aria-label="${a.label} weight" />
              </div>
            `,
            ).join('')}
          </div>
          <div class="weight-total">Normalized to 100% from raw sliders (sum ${total}). Higher = more influence on match score.</div>
        </div>

        <div class="form-actions">
          <button class="btn btn-primary" type="button" data-action="search">Find places</button>
          <button class="btn btn-secondary" type="button" data-action="home">Back</button>
        </div>
      </div>
    </section>
  `;
}

function renderResults() {
  const results = state.results;
  const days = tripDayCount(state.prefs.nights);
  const meta = state.discoverMeta;
  const liveN = results.filter((r) => r.dest.live).length;
  return `
    <section class="panel active">
      <div class="section-head">
        <div>
          <h2>Recommended places</h2>
          <p>${results.length} matches for your weights, budget, and ${state.prefs.nights}-night / ${days}-day trip. Costs are estimates.
          ${
            meta
              ? ` <span class="meta-pill">${meta.liveCount || liveN} live · ${meta.curatedCount ?? '—'} curated seed</span>`
              : ''
          }
          </p>
          ${state.error ? `<p class="error-line">${state.error}</p>` : ''}
        </div>
        <button class="btn btn-secondary" type="button" data-action="prefs">Edit preferences</button>
      </div>
      ${
        results.length === 0
          ? `<div class="empty-state"><p>No places matched that filter. Try “Anywhere” or adjust weights.</p>
             <button class="btn btn-primary" type="button" data-action="prefs">Adjust preferences</button></div>`
          : `<div class="results-list">${results.map(renderDestCard).join('')}</div>`
      }
    </section>
  `;
}

function renderDestCard(item, index) {
  const { dest, match, cost, why, budgetNote } = item;
  const tags = dest.tags.slice(0, 4);
  const sourceLabel = dest.live ? 'Live discovery' : 'Curated seed';
  return `
    <article class="dest-card" style="animation-delay:${index * 0.04}s">
      <div class="dest-media">
        <span class="match-badge"><strong>${match}%</strong> match</span>
        <span class="source-badge">${sourceLabel}</span>
        <img
          src="${destImage(dest)}"
          data-fallback="${dest.imageFallback || ''}"
          alt="${dest.name}"
          width="800"
          height="600"
          decoding="async"
          referrerpolicy="no-referrer"
        />
      </div>
      <div class="dest-body">
        <h3>${dest.name}</h3>
        <p class="dest-region">${dest.region}</p>
        <p class="dest-short">${dest.short}</p>
        <div class="tag-row">${tags.map((t) => `<span class="tag">${t}</span>`).join('')}</div>
        <ul class="why-list">${why.map((w) => `<li>${w}</li>`).join('')}</ul>
        <p class="cost-line">Est. trip cost: <strong>${formatMoney(cost.total)}</strong> · ${formatMoney(cost.perNight)}/night · ${budgetNote}</p>
        <div class="dest-actions">
          <button class="btn btn-primary" type="button" data-action="select" data-id="${dest.id}">Build itinerary</button>
        </div>
      </div>
    </article>
  `;
}

function renderItinerary() {
  const { dest, match, cost } = state.selected;
  const days = state.itinerary;
  const prefs = state.prefs;
  const dayCount = tripDayCount(prefs.nights);

  return `
    <section class="panel active">
      <div class="itinerary-hero">
        <img
          src="${destImage(dest)}"
          data-fallback="${dest.imageFallback}"
          alt="${dest.name}"
          width="1200"
          height="700"
        />
        <div class="overlay">
          <h2>${dest.name}</h2>
          <p>${dest.region} · ${prefs.nights} nights · ${dayCount} days · ${match}% match</p>
        </div>
      </div>

      <div class="summary-strip">
        <div class="summary-item"><div class="label">Est. total</div><div class="value">${formatMoney(cost.total)}</div></div>
        <div class="summary-item"><div class="label">Lodging (${prefs.nights} nights)</div><div class="value">${formatMoney(cost.lodging)}</div></div>
        <div class="summary-item"><div class="label">Food (${dayCount} days)</div><div class="value">${formatMoney(cost.food)}</div></div>
        <div class="summary-item"><div class="label">Activities + local transit</div><div class="value">${formatMoney(cost.activities + cost.transport)}</div></div>
      </div>

      <div class="section-head">
        <div>
          <h2>Day-by-day plan</h2>
          <p>${prefs.nights} nights → ${dayCount} days${
            hasBackpackingRoutes(dest)
              ? ', with named trails and trailhead transport from open data'
              : hasOutdoorRoutes(dest)
                ? ', using named day hikes and attractions from open data'
                : ''
          }.</p>
        </div>
        <div style="display:flex;gap:0.5rem;flex-wrap:wrap">
          <button class="btn btn-secondary" type="button" data-action="results">Other places</button>
          <button class="btn btn-secondary" type="button" data-action="prefs">New search</button>
        </div>
      </div>

      ${state.routeNote ? `<p class="route-alert" role="status">${state.routeNote}</p>` : ''}
      ${state.aiUsed ? `<p class="estimate-note">Day wording refined with optional AI using only retrieved trail and attraction names.</p>` : ''}

      <div class="day-list">
        ${days.map(renderDay).join('')}
      </div>
      <p class="estimate-note">All costs are demo estimates for planning — not live quotes. Trail names come from OSM/Wikidata/Wikipedia when available. Verify permits, shuttles, and conditions before you go.</p>
    </section>
  `;
}

function hasOutdoorRoutes(dest) {
  return (dest.routes || []).length > 0;
}

function hasBackpackingRoutes(dest) {
  return (dest.routes || []).some((r) => r.activity === 'backpacking');
}

function renderDay(day) {
  return `
    <article class="day-card">
      <div class="day-top">
        <div>
          <div class="day-num">Day ${day.day}</div>
          <h3>${day.title}</h3>
        </div>
        <span class="focus-chip">${day.focus}</span>
      </div>
      <ul>${day.items.map((i) => `<li>${i}</li>`).join('')}</ul>
      ${renderRouteBox(day)}
      ${day.tips?.length ? `<p class="tips">${day.tips.join(' · ')}</p>` : ''}
    </article>
  `;
}

function renderRouteBox(day) {
  if (day.segment) {
    const s = day.segment;
    return `
      <div class="route-box">
        <h4>${day.routeMeta?.name || 'Route'} — today’s segment</h4>
        <div class="route-meta">
          <span><strong>Start:</strong> ${s.start}</span>
          <span><strong>End:</strong> ${s.end}</span>
        </div>
        <div class="route-meta">
          <span>${s.distanceMi} mi</span>
          <span>${s.elevationFt.toLocaleString()} ft gain</span>
          ${day.routeMeta?.difficulty ? `<span>${day.routeMeta.difficulty}</span>` : ''}
        </div>
        <div class="route-meta">
          <span><strong>Sleep:</strong> ${s.sleep}</span>
        </div>
        ${s.notes ? `<p class="route-note">${s.notes}</p>` : ''}
      </div>
    `;
  }

  if (day.route) {
    const r = day.route;
    return `
      <div class="route-box">
        <h4>Route: ${r.name}</h4>
        <div class="route-meta">
          <span>${r.distanceMi} mi</span>
          <span>${r.elevationFt.toLocaleString()} ft gain</span>
          <span>${r.difficulty}</span>
        </div>
        <div class="route-meta">
          <span><strong>To:</strong> ${r.transport.toTrailhead}</span>
        </div>
        <div class="route-meta">
          <span><strong>From:</strong> ${r.transport.fromTrailhead}</span>
        </div>
      </div>
    `;
  }

  if (day.routeMeta?.kind === 'staging' && day.routeMeta.transport) {
    return `
      <div class="route-box">
        <h4>${day.routeMeta.name} — staging</h4>
        <div class="route-meta">
          <span><strong>Trailhead plan:</strong> ${day.routeMeta.transport}</span>
        </div>
      </div>
    `;
  }

  return '';
}

function readPrefsFromDom() {
  const budget = Number(document.querySelector('#budget')?.value || state.prefs.budget);
  const nights = Number(document.querySelector('#nights')?.value || state.prefs.nights);
  const region =
    document.querySelector('input[name="region"]:checked')?.value || state.prefs.region;
  const weights = { ...state.prefs.weights };
  document.querySelectorAll('[data-weight]').forEach((el) => {
    weights[el.dataset.weight] = Number(el.value);
  });
  state.prefs = { budget, nights, region, weights };
}

async function runSearch() {
  readPrefsFromDom();
  state.loading = true;
  state.error = null;
  state.loadingMessage =
    'Searching Wikidata for parks & heritage sites, then pulling Wikipedia photos and summaries…';
  state.step = 'loading';
  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });

  try {
    const payload = await discoverDestinations(state.prefs);
    const pool = payload.destinations?.length ? payload.destinations : DESTINATIONS;
    state.discoverMeta = payload.meta || null;
    state.results = rankDestinations(pool, state.prefs);
    if (!state.results.length) {
      // Absolute fallback
      state.results = rankDestinations(DESTINATIONS, state.prefs);
      state.error = 'Live discovery returned no matches for that filter — showing curated seeds.';
    }
  } catch (err) {
    console.warn(err);
    state.discoverMeta = null;
    state.results = rankDestinations(DESTINATIONS, state.prefs);
    state.error = `Live discovery unavailable (${err.message}). Showing curated destinations.`;
  } finally {
    state.loading = false;
    setStep('results');
  }
}

async function selectDestination(id) {
  const item = state.results.find((r) => r.dest.id === id);
  if (!item) return;
  state.selected = item;
  state.aiUsed = false;
  state.routeNote = null;
  state.loading = true;
  state.loadingMessage = item.dest.live
    ? `Pulling real trails and attractions for ${item.dest.name} from OpenStreetMap, Wikipedia, and Wikivoyage…`
    : `Building your ${item.dest.name} itinerary…`;
  state.step = 'loading';
  render();

  let itinerary = buildItinerary(item.dest, state.prefs);

  try {
    const grounded = await fetchAiItinerary(item.dest, state.prefs);
    if (grounded?.destination) {
      // Keep match/cost from ranking; swap in trail-grounded destination fields
      state.selected = {
        ...item,
        dest: { ...item.dest, ...grounded.destination },
      };
      // Also refresh the card in results pool
      const idx = state.results.findIndex((r) => r.dest.id === id);
      if (idx >= 0) {
        state.results[idx] = { ...state.results[idx], dest: state.selected.dest };
      }
    }
    if (grounded?.itinerary?.length) {
      itinerary = grounded.itinerary;
      state.aiUsed = Boolean(grounded.aiUsed);
    }
    state.routeNote = grounded?.noVerifiedRouteNote || grounded?.destination?.noVerifiedRouteNote || null;
  } catch (err) {
    console.warn('Grounded itinerary failed, using local draft', err);
    state.routeNote = item.dest.live
      ? 'Live trail lookup failed — showing a draft plan. Try again in a moment.'
      : null;
  }

  state.itinerary = itinerary;
  state.loading = false;
  setStep('itinerary');
}

function updateWeightLabels() {
  const weights = {};
  document.querySelectorAll('[data-weight]').forEach((el) => {
    weights[el.dataset.weight] = Number(el.value);
  });
  const normalized = normalizeWeights(weights);
  Object.entries(normalized).forEach(([k, v]) => {
    const el = document.querySelector(`[data-pct-for="${k}"]`);
    if (el) el.textContent = `${Math.round(v)}%`;
  });
  const totalEl = document.querySelector('.weight-total');
  if (totalEl) {
    const sum = Object.values(weights).reduce((a, b) => a + b, 0);
    totalEl.textContent = `Normalized to 100% from raw sliders (sum ${sum}). Higher = more influence on match score.`;
  }
}

function updateNightsHint() {
  const nightsEl = document.querySelector('#nights');
  const hint = nightsEl?.parentElement?.querySelector('.hint');
  if (!nightsEl || !hint) return;
  const nights = Number(nightsEl.value) || 1;
  const days = tripDayCount(nights);
  hint.innerHTML = `Nights of lodging. We plan <strong>${days} days</strong> (nights + 1) for the itinerary, including backpacking route length.`;
}

function bindEvents() {
  app.querySelectorAll('[data-action]').forEach((el) => {
    el.addEventListener('click', () => {
      const action = el.dataset.action;
      if (action === 'home') setStep('home');
      if (action === 'start') setStep('prefs');
      if (action === 'start-outdoors') {
        state.prefs = {
          budget: 2200,
          region: 'US',
          nights: 4,
          weights: {
            sightseeing: 10,
            hiking: 25,
            outdoors: 35,
            city: 10,
            backpacking: 20,
          },
        };
        setStep('prefs');
      }
      if (action === 'prefs') setStep('prefs');
      if (action === 'search') runSearch();
      if (action === 'results') setStep('results');
      if (action === 'select') selectDestination(el.dataset.id);
    });
  });

  app.querySelectorAll('[data-weight]').forEach((el) => {
    el.addEventListener('input', updateWeightLabels);
  });

  const nightsEl = document.querySelector('#nights');
  if (nightsEl) {
    nightsEl.addEventListener('input', updateNightsHint);
  }
}

render();
