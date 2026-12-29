import './styles.css';
import { ACTIVITY_KEYS, DESTINATIONS } from './data/destinations.js';
import {
  rankDestinations,
  buildItinerary,
  formatMoney,
  normalizeWeights,
  tripDayCount,
  suggestPrefsForDestination,
  scoreDestination,
  budgetComparison,
  HOME_AIRPORTS,
  estimateTripCost,
} from './lib/scoring.js';
import { assetUrl } from './lib/assets.js';
import { discoverDestinations, fetchAiItinerary, lookupPlace } from './lib/api.js';
import { mountTripMap, destroyTripMap } from './lib/map.js';
import {
  listTrips,
  saveTrip,
  deleteTrip,
  getTrip,
  decodeShareHash,
  shareUrlForTrip,
  encodeShareHash,
} from './lib/trips.js';

const state = {
  step: 'home', // home | prefs | results | itinerary | loading | lookup | trips
  planMode: 'discover', // discover = Find a place | place = I know where I'm going
  prefs: {
    budget: 2500,
    region: 'ANY',
    nights: 4,
    homeAirport: 'IAH',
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
  toast: null,
  aiUsed: false,
  routeNote: null,
  placeSearch: {
    query: '',
    suggestions: [],
    open: false,
    loading: false,
    error: null,
  },
  lookup: null, // { dest, suggested }
  nightsPrompt: false,
  trips: listTrips(),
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
  destroyTripMap();
  app.innerHTML = `
    <div class="app-shell">
      ${state.step !== 'home' ? renderBrandBar() : ''}
      ${state.toast ? `<div class="toast" role="status">${escapeHtml(state.toast)}</div>` : ''}
      ${state.step === 'home' ? renderHome() : ''}
      ${state.step === 'prefs' ? renderPrefs() : ''}
      ${state.step === 'lookup' ? renderLookup() : ''}
      ${state.step === 'loading' ? renderLoading() : ''}
      ${state.step === 'results' ? renderResults() : ''}
      ${state.step === 'itinerary' ? renderItinerary() : ''}
      ${state.step === 'trips' ? renderMyTrips() : ''}
      ${state.nightsPrompt ? renderNightsPrompt() : ''}
    </div>
  `;
  const hadSearchFocus = document.activeElement?.id === 'place-search';
  const caret = hadSearchFocus ? document.activeElement.selectionStart : null;
  bindEvents();
  app.querySelectorAll('img[data-fallback]').forEach((img) => {
    attachImageFallback(img, img.dataset.fallback);
  });
  if (state.step === 'itinerary' && state.selected?.dest) {
    requestAnimationFrame(() => {
      mountTripMap('#trip-map', {
        dest: state.selected.dest,
        itinerary: state.itinerary,
      });
    });
  }
  // Restore focus only when the search field was already focused (avoid focus→render loops)
  const searchInput = app.querySelector('#place-search');
  if (searchInput && hadSearchFocus) {
    searchInput.focus({ preventScroll: true });
    const pos = caret ?? searchInput.value.length;
    try {
      searchInput.setSelectionRange(pos, pos);
    } catch {
      /* ignore */
    }
  }
}

function renderModeToggle() {
  const mode = state.planMode;
  return `
    <div class="mode-tabs" role="tablist" aria-label="Planning mode">
      <button type="button" role="tab" class="mode-tab ${mode === 'discover' ? 'active' : ''}"
        data-action="mode-discover" aria-selected="${mode === 'discover'}">Find a place</button>
      <button type="button" role="tab" class="mode-tab ${mode === 'place' ? 'active' : ''}"
        data-action="mode-place" aria-selected="${mode === 'place'}">I know where I'm going</button>
    </div>
  `;
}

function renderAirportSelect(id = 'home-airport') {
  const current = state.prefs.homeAirport || 'IAH';
  const opts = Object.values(HOME_AIRPORTS)
    .map(
      (a) =>
        `<option value="${a.code}" ${a.code === current ? 'selected' : ''}>${a.code} — ${a.city}</option>`,
    )
    .join('');
  return `
    <div class="field">
      <label for="${id}">Home airport</label>
      <select id="${id}" name="homeAirport">${opts}</select>
      <p class="hint">Used for a rough round-trip flight estimate (demo only).</p>
    </div>
  `;
}

function renderWeightSliders(weights, { idPrefix = '' } = {}) {
  const normalized = normalizeWeights(weights);
  const total = Object.values(weights).reduce((a, b) => a + Number(b || 0), 0);
  return `
    <div class="field weight-field">
      <label>Interest weights</label>
      <div class="weights" id="${idPrefix}weights">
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
            <input type="range" min="0" max="100" step="5" data-weight="${a.id}"
              value="${weights[a.id] ?? 0}" aria-label="${a.label} weight" class="touch-slider" />
          </div>
        `,
        ).join('')}
      </div>
      <div class="weight-total">Normalized to 100% from raw sliders (sum ${total}). Shape the itinerary by what you care about.</div>
    </div>
  `;
}

function renderLoading() {
  return `
    <section class="panel active">
      <div class="loading-card" role="status" aria-live="polite">
        <div class="loading-orb" aria-hidden="true"></div>
        <h2>${state.planMode === 'place' ? 'Building your trip…' : 'Finding places…'}</h2>
        <p>${state.loadingMessage || 'Querying Wikidata and Wikipedia for real destinations that match your weights.'}</p>
        <p class="loading-sub">This usually takes a few seconds. Curated favorites stay available if live discovery is slow.</p>
        <div class="skeleton-stack" aria-hidden="true">
          <div class="skeleton-card"></div>
          <div class="skeleton-card"></div>
          <div class="skeleton-card"></div>
        </div>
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
  const order = { prefs: 0, lookup: 0, results: 1, itinerary: 2, trips: 2 };
  const current = order[state.step] ?? 0;

  return `
    <header class="brand-bar">
      <button class="btn btn-text" type="button" data-action="home" aria-label="Back to home">
        <h1 class="brand">Wander<em>Weight</em></h1>
      </button>
      <nav class="brand-nav" aria-label="Primary">
        <button class="btn btn-nav" type="button" data-action="my-trips">My trips</button>
        <button class="btn btn-nav" type="button" data-action="mode-place">Search a place</button>
        <div class="step-pills" aria-label="Progress">
          ${steps
            .map((s, i) => {
              const cls = i === current ? 'active' : i < current ? 'done' : '';
              return `<span class="step-pill ${cls}">${s.label}</span>`;
            })
            .join('')}
        </div>
      </nav>
    </header>
  `;
}

function renderPlaceSearch({ variant = 'hero' } = {}) {
  const ps = state.placeSearch;
  const listId = 'place-search-list';
  return `
    <div class="place-search place-search--${variant}" data-place-search>
      <label class="place-search-label" for="place-search">Search a place</label>
      <div class="place-search-row">
        <input
          id="place-search"
          type="search"
          name="place-search"
          autocomplete="off"
          placeholder="Yosemite, Kyoto, Amalfi Coast…"
          value="${escapeAttr(ps.query)}"
          aria-autocomplete="list"
          aria-controls="${listId}"
          aria-expanded="${ps.open && ps.suggestions.length ? 'true' : 'false'}"
        />
        <button class="btn btn-primary" type="button" data-action="lookup-submit">Search</button>
      </div>
      ${ps.loading ? `<p class="place-search-status" role="status">Looking up places…</p>` : ''}
      ${ps.error ? `<p class="error-line">${escapeHtml(ps.error)}</p>` : ''}
      ${
        ps.open && ps.suggestions.length
          ? `<ul class="place-suggest" id="${listId}" role="listbox">
              ${ps.suggestions
                .map(
                  (s, i) => `
                <li role="option">
                  <button type="button" class="place-suggest-item" data-action="lookup-pick" data-index="${i}">
                    <strong>${escapeHtml(s.title || s.wikiTitle)}</strong>
                    <span>${escapeHtml(s.description || s.kind || '')}</span>
                  </button>
                </li>`,
                )
                .join('')}
            </ul>`
          : ''
      }
    </div>
  `;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeAttr(str) {
  return escapeHtml(str).replace(/'/g, '&#39;');
}

function renderHome() {
  const featured = FEATURED.map((id) => DESTINATIONS.find((d) => d.id === id)).filter(Boolean);
  const heroBg = assetUrl('images/banff.jpg');
  const placeMode = state.planMode === 'place';

  return `
    <section class="panel active home-stack" aria-label="Welcome">
      <div class="hero-panel" style="--hero-image: url('${heroBg}')">
        <div class="hero-inner">
          <p class="hero-brand">Wander<em>Weight</em></p>
          <p class="hero-lead">${
            placeMode
              ? 'Pick a destination first, tune your interests, then generate a day-by-day plan shaped by your weights.'
              : 'Tell us your budget, nights, and what matters most — we’ll find places that fit.'
          }</p>
          ${renderModeToggle()}
          ${
            placeMode
              ? `<div class="hero-search-wrap">${renderPlaceSearch({ variant: 'hero' })}</div>
                 <p class="hero-mode-hint">Search or tap a featured place below, then set your own interest weights.</p>`
              : `<div class="hero-actions">
                   <button class="btn btn-primary" type="button" data-action="start">Set my weights</button>
                   <button class="btn btn-ghost" type="button" data-action="start-outdoors">Try outdoors-heavy demo</button>
                   <button class="btn btn-ghost" type="button" data-action="my-trips">My trips</button>
                 </div>`
          }
        </div>
      </div>

      <section class="home-section how-section" aria-label="How it works">
        <h2>How it works</h2>
        <p class="section-lead">Two ways in: discover from your weights, or choose a place you already know — then get a grounded day-by-day plan.</p>
        <ol class="how-grid">
          <li>
            <span class="how-num">1</span>
            <h3>${placeMode ? 'Pick a place' : 'Weight what matters'}</h3>
            <p>${
              placeMode
                ? 'Search a destination or tap a suggestion / featured place.'
                : 'Set budget, nights, home airport, and slide activity priorities.'
            }</p>
          </li>
          <li>
            <span class="how-num">2</span>
            <h3>${placeMode ? 'Tune your interests' : 'Discover real places'}</h3>
            <p>${
              placeMode
                ? 'Prefill sliders from the place profile, then change them freely — hiking vs city changes the days.'
                : 'We query open data for parks, heritage sites, and cities, then rank them to your weights.'
            }</p>
          </li>
          <li>
            <span class="how-num">3</span>
            <h3>Get an itinerary</h3>
            <p>Day-by-day plan with costs, a map, and save / share — trail segments when backpacking fits.</p>
          </li>
        </ol>
      </section>

      <section class="home-section featured-section" aria-label="Featured destinations">
        <h2>Featured places</h2>
        <p class="section-lead">${
          placeMode
            ? 'Tap a place to open it and set your weights.'
            : 'A taste of the curated set — open the planner to match them to your weights.'
        }</p>
        <div class="featured-grid">
          ${featured
            .map(
              (d) => `
            <button type="button" class="featured-card" data-action="${
              placeMode ? 'featured-place' : 'start'
            }" data-id="${d.id}" aria-label="Plan a trip including ${d.name}">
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
  const days = tripDayCount(nights);

  return `
    <section class="panel active">
      <div class="form-card mobile-sheet">
        <h2>Your trip preferences</h2>
        <p class="sub">Find places from your weights — or switch to place-first search.</p>
        ${renderModeToggle()}

        <div class="form-grid two" style="margin-top:1.35rem">
          <div class="field">
            <label for="budget">Total budget (USD)</label>
            <input id="budget" name="budget" type="number" min="200" step="50" value="${budget}" />
            <p class="hint">Lodging, food, activities, local transit, and estimated flights from home.</p>
          </div>
          <div class="field">
            <label for="nights">Number of nights</label>
            <input id="nights" name="nights" type="number" min="1" max="14" value="${nights}" />
            <p class="hint">Nights of lodging. We plan <strong>${days} days</strong> (nights + 1) for the itinerary.</p>
          </div>
        </div>

        ${renderAirportSelect('home-airport')}

        <div class="field" style="margin-top:1.15rem">
          <label>Location</label>
          <div class="segmented" role="radiogroup" aria-label="Location preference">
            <label><input type="radio" name="region" value="ANY" ${region === 'ANY' ? 'checked' : ''} /> Anywhere</label>
            <label><input type="radio" name="region" value="US" ${region === 'US' ? 'checked' : ''} /> In the US</label>
            <label><input type="radio" name="region" value="INTL" ${region === 'INTL' ? 'checked' : ''} /> Outside the US</label>
          </div>
        </div>

        ${renderWeightSliders(weights)}

        <div class="form-actions sticky-actions">
          <button class="btn btn-primary" type="button" data-action="search">Find places</button>
          <button class="btn btn-secondary" type="button" data-action="home">Back</button>
        </div>
      </div>
    </section>
  `;
}

function renderLookup() {
  const item = state.lookup;
  if (!item?.dest) {
    return `
      <section class="panel active">
        <div class="form-card mobile-sheet">
          <h2>I know where I'm going</h2>
          <p class="sub">Search a destination, then set your own interest weights.</p>
          ${renderModeToggle()}
          ${renderPlaceSearch({ variant: 'panel' })}
          <div class="form-actions">
            <button class="btn btn-secondary" type="button" data-action="home">Back</button>
          </div>
        </div>
      </section>
    `;
  }

  const { dest, suggested } = item;
  const weights = state.prefs.weights;
  const nights = state.prefs.nights;
  const budget = state.prefs.budget;
  const days = tripDayCount(nights);
  const liveCost = estimateTripCost(dest, nights, { homeAirport: state.prefs.homeAirport || 'IAH' });
  const cmp = budgetComparison(liveCost, budget);

  return `
    <section class="panel active">
      <article class="lookup-card place-first-card">
        <div class="lookup-media">
          <img
            src="${destImage(dest)}"
            data-fallback="${dest.imageFallback || ''}"
            alt="${escapeAttr(dest.name)}"
            width="900"
            height="600"
            decoding="async"
            referrerpolicy="no-referrer"
          />
        </div>
        <div class="lookup-body mobile-sheet">
          <p class="lookup-kicker">Place-first plan</p>
          <h2>${escapeHtml(dest.name)}</h2>
          <p class="dest-region">${escapeHtml(dest.region)}</p>
          <p class="dest-short">${escapeHtml(dest.short || dest.extract?.slice(0, 180) || '')}</p>
          ${renderModeToggle()}
          <div class="suggest-box place-tune">
            <h3>Shape this trip</h3>
            <p class="suggest-blurb">Sliders start from this place’s suggested profile — change them freely. Heavy hiking → trail days; heavy city/sightseeing → museums & neighborhoods.</p>
            <p class="suggest-match">Profile hint: ${escapeHtml(suggested.blurb || '')}</p>

            <div class="form-grid two">
              <div class="field">
                <label for="place-budget">Budget (USD)</label>
                <input id="place-budget" type="number" min="200" step="50" value="${budget}" />
              </div>
              <div class="field">
                <label for="place-nights">Nights</label>
                <input id="place-nights" type="number" min="1" max="14" value="${nights}" />
                <p class="hint"><strong data-nights-days>${days}</strong> days planned</p>
              </div>
            </div>
            ${renderAirportSelect('place-home-airport')}
            ${renderWeightSliders(weights)}
            <p class="cost-line">Est. ${formatMoney(liveCost.total)} incl. flights from ${liveCost.homeAirport}
              · <span class="budget-status budget-${cmp.status}">${escapeHtml(cmp.label)}</span></p>
            <div class="dest-actions lookup-actions sticky-actions">
              <button class="btn btn-primary" type="button" data-action="place-generate">Generate itinerary</button>
              <button class="btn btn-secondary" type="button" data-action="reset-place-weights">Reset to place profile</button>
            </div>
          </div>
          <div class="form-actions" style="margin-top:1rem">
            <button class="btn btn-secondary" type="button" data-action="focus-search">Search another</button>
            <button class="btn btn-secondary" type="button" data-action="mode-discover">Find a place instead</button>
          </div>
        </div>
      </article>
    </section>
  `;
}

function renderNightsPrompt() {
  // Kept for back-compat; place-first now edits nights inline.
  const nights = state.prefs.nights || 4;
  const days = tripDayCount(nights);
  return `
    <div class="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="nights-prompt-title">
      <div class="modal-card">
        <h2 id="nights-prompt-title">How many nights?</h2>
        <p class="nights-prompt-hint">We’ll plan <strong data-nights-days>${days}</strong> days from your lodging nights, then build a grounded itinerary.</p>
        <div class="field">
          <label for="lookup-nights">Number of nights</label>
          <input id="lookup-nights" type="number" min="1" max="14" value="${nights}" />
        </div>
        <div class="form-actions">
          <button class="btn btn-primary" type="button" data-action="confirm-nights">Continue</button>
          <button class="btn btn-secondary" type="button" data-action="cancel-nights">Cancel</button>
        </div>
      </div>
    </div>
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
        <p class="cost-line">Est. <strong>${formatMoney(cost.total)}</strong> incl. flights
          · ground ${formatMoney(cost.subtotalGround ?? (cost.lodging + cost.food + cost.activities + (cost.transport || 0)))}
          · ${formatMoney(cost.perNight)}/night · ${budgetNote}</p>
        <div class="dest-actions">
          <button class="btn btn-primary" type="button" data-action="select" data-id="${dest.id}">Build itinerary</button>
        </div>
      </div>
    </article>
  `;
}

function renderItinerary() {
  const { dest, match, cost: rawCost } = state.selected;
  const days = state.itinerary;
  const prefs = state.prefs;
  const dayCount = tripDayCount(prefs.nights);
  const cost =
    rawCost?.flights != null
      ? rawCost
      : estimateTripCost(dest, prefs.nights, { homeAirport: prefs.homeAirport || 'IAH' });
  const cmp = budgetComparison(cost, prefs.budget);
  // Keep selected.cost fresh for save/share
  if (state.selected) state.selected.cost = cost;

  return `
    <section class="panel active itinerary-panel">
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

      <div class="summary-strip cost-breakdown">
        <div class="summary-item"><div class="label">Est. total</div><div class="value">${formatMoney(cost.total)}</div></div>
        <div class="summary-item"><div class="label">Flights (${cost.homeAirport || 'IAH'})</div><div class="value">${formatMoney(cost.flights || 0)}</div></div>
        <div class="summary-item"><div class="label">Lodging (${prefs.nights}n)</div><div class="value">${formatMoney(cost.lodging)}</div></div>
        <div class="summary-item"><div class="label">Food (${dayCount}d)</div><div class="value">${formatMoney(cost.food)}</div></div>
        <div class="summary-item"><div class="label">Activities</div><div class="value">${formatMoney(cost.activities)}</div></div>
        <div class="summary-item"><div class="label">Local transit</div><div class="value">${formatMoney(cost.transport || cost.localTransport || 0)}</div></div>
      </div>
      <p class="budget-banner budget-${cmp.status}" role="status">${escapeHtml(cmp.label)} (budget ${formatMoney(prefs.budget)})</p>

      <div class="map-block print-hide">
        <h2 class="map-title">Trip map</h2>
        <div id="trip-map" class="trip-map" role="img" aria-label="Map of day stops"></div>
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
        <div class="itinerary-actions print-hide">
          <button class="btn btn-primary" type="button" data-action="save-trip">Save trip</button>
          <button class="btn btn-secondary" type="button" data-action="share-trip">Share link</button>
          <button class="btn btn-secondary" type="button" data-action="print-trip">Print</button>
          <button class="btn btn-secondary" type="button" data-action="results">Other places</button>
          <button class="btn btn-secondary" type="button" data-action="prefs">New search</button>
        </div>
      </div>

      ${state.routeNote ? `<p class="route-alert" role="status">${state.routeNote}</p>` : ''}
      ${state.error ? `<p class="error-banner" role="alert">${escapeHtml(state.error)}</p>` : ''}
      ${state.aiUsed ? `<p class="estimate-note">Day wording refined with optional AI using only retrieved trail and attraction names — shaped by your weights.</p>` : ''}

      <div class="day-list">
        ${days.map(renderDay).join('')}
      </div>
      <p class="estimate-note">All costs are demo estimates for planning — not live quotes. Flight estimate assumes round-trip from ${cost.homeAirport || 'IAH'}. Trail names come from OSM/Wikidata/Wikipedia when available. Verify permits, shuttles, and conditions before you go.</p>
    </section>
  `;
}

function renderMyTrips() {
  const trips = state.trips || listTrips();
  return `
    <section class="panel active">
      <div class="section-head">
        <div>
          <h2>My trips</h2>
          <p>Saved on this device. Share links encode the itinerary in the URL hash.</p>
        </div>
        <button class="btn btn-secondary" type="button" data-action="home">Home</button>
      </div>
      ${
        !trips.length
          ? `<div class="empty-state"><p>No saved trips yet. Build an itinerary and tap Save trip.</p></div>`
          : `<div class="trips-list">${trips
              .map(
                (t) => `
            <article class="trip-row">
              <div>
                <h3>${escapeHtml(t.name)}</h3>
                <p>${escapeHtml(t.dest?.region || '')} · ${t.prefs?.nights || '?'} nights
                  · saved ${escapeHtml((t.savedAt || '').slice(0, 10))}</p>
              </div>
              <div class="trip-row-actions">
                <button class="btn btn-primary" type="button" data-action="open-trip" data-id="${escapeAttr(t.id)}">Open</button>
                <button class="btn btn-secondary" type="button" data-action="delete-trip" data-id="${escapeAttr(t.id)}">Delete</button>
              </div>
            </article>`,
              )
              .join('')}</div>`
      }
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
  const budget = Number(
    document.querySelector('#budget')?.value ||
      document.querySelector('#place-budget')?.value ||
      state.prefs.budget,
  );
  const nights = Number(
    document.querySelector('#nights')?.value ||
      document.querySelector('#place-nights')?.value ||
      state.prefs.nights,
  );
  const region =
    document.querySelector('input[name="region"]:checked')?.value || state.prefs.region;
  const homeAirport =
    document.querySelector('#home-airport')?.value ||
    document.querySelector('#place-home-airport')?.value ||
    state.prefs.homeAirport ||
    'IAH';
  const weights = { ...state.prefs.weights };
  document.querySelectorAll('[data-weight]').forEach((el) => {
    weights[el.dataset.weight] = Number(el.value);
  });
  state.prefs = { budget, nights, region, homeAirport, weights };
}

function readPlaceFirstPrefs() {
  readPrefsFromDom();
}

function showToast(msg, ms = 2800) {
  state.toast = msg;
  render();
  setTimeout(() => {
    if (state.toast === msg) {
      state.toast = null;
      // Avoid full re-render flash if user moved on
      const t = document.querySelector('.toast');
      t?.remove();
    }
  }, ms);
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
  await buildItineraryForItem(item);
}

async function buildItineraryForItem(item) {
  if (!item?.dest) return;
  state.selected = item;
  state.aiUsed = false;
  state.routeNote = null;
  state.nightsPrompt = false;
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
      state.selected = {
        ...item,
        dest: { ...item.dest, ...grounded.destination },
      };
      const idx = state.results.findIndex((r) => r.dest.id === item.dest.id);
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

let suggestTimer = null;

function patchPlaceSuggestions(suggestions, { loading = false, error = null } = {}) {
  const wrap = document.querySelector('[data-place-search]');
  if (!wrap) return;

  let status = wrap.querySelector('.place-search-status');
  if (loading) {
    if (!status) {
      status = document.createElement('p');
      status.className = 'place-search-status';
      status.setAttribute('role', 'status');
      const row = wrap.querySelector('.place-search-row');
      row?.after(status);
    }
    status.textContent = 'Looking up places…';
  } else {
    status?.remove();
  }

  let errEl = wrap.querySelector('.error-line');
  if (error) {
    if (!errEl) {
      errEl = document.createElement('p');
      errEl.className = 'error-line';
      wrap.appendChild(errEl);
    }
    errEl.textContent = error;
  } else {
    errEl?.remove();
  }

  let list = wrap.querySelector('.place-suggest');
  if (!suggestions?.length) {
    list?.remove();
    const input = wrap.querySelector('#place-search');
    if (input) input.setAttribute('aria-expanded', 'false');
    return;
  }

  if (!list) {
    list = document.createElement('ul');
    list.className = 'place-suggest';
    list.id = 'place-search-list';
    list.setAttribute('role', 'listbox');
    wrap.appendChild(list);
  }

  list.innerHTML = suggestions
    .map(
      (s, i) => `
      <li role="option">
        <button type="button" class="place-suggest-item" data-action="lookup-pick" data-index="${i}">
          <strong>${escapeHtml(s.title || s.wikiTitle)}</strong>
          <span>${escapeHtml(s.description || s.kind || '')}</span>
        </button>
      </li>`,
    )
    .join('');

  const input = wrap.querySelector('#place-search');
  if (input) input.setAttribute('aria-expanded', 'true');

  list.querySelectorAll('[data-action="lookup-pick"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.index);
      const s = state.placeSearch.suggestions[idx];
      if (!s) return;
      state.placeSearch.query = s.title || s.wikiTitle;
      resolveLookup({
        wikiTitle: s.wikiTitle || s.title,
        kind: s.kind,
        qid: s.qid,
      });
    });
  });
}

async function fetchSuggestions(query) {
  const q = String(query || '').trim();
  // Never overwrite state.placeSearch.query here — the input handler owns it.
  // Do not full-render while typing; patch the suggestion list in place so the
  // input element (and focus/caret) stay intact.
  if (q.length < 2) {
    if (state.placeSearch.query.trim() !== q) return;
    state.placeSearch.suggestions = [];
    state.placeSearch.open = false;
    state.placeSearch.loading = false;
    patchPlaceSuggestions([]);
    return;
  }
  state.placeSearch.loading = true;
  state.placeSearch.open = true;
  state.placeSearch.error = null;
  patchPlaceSuggestions(state.placeSearch.suggestions, { loading: true });
  try {
    const data = await lookupPlace({ query: q, suggestOnly: true });
    if (state.placeSearch.query.trim() !== q) return;
    state.placeSearch.suggestions = data.suggestions || [];
    state.placeSearch.open = true;
    state.placeSearch.loading = false;
    patchPlaceSuggestions(state.placeSearch.suggestions);
  } catch (err) {
    if (state.placeSearch.query.trim() !== q) return;
    state.placeSearch.error = err.message || 'Search failed';
    state.placeSearch.suggestions = [];
    state.placeSearch.loading = false;
    patchPlaceSuggestions([], { error: state.placeSearch.error });
  }
}

async function resolveLookup({ query, wikiTitle, kind, qid } = {}) {
  const q = (wikiTitle || query || state.placeSearch.query || '').trim();
  if (!q) return;
  state.placeSearch.open = false;
  state.placeSearch.loading = false;
  state.loading = true;
  state.loadingMessage = `Looking up ${q} on Wikipedia & Wikidata…`;
  state.error = null;
  state.step = 'loading';
  render();

  try {
    const data = await lookupPlace({
      query: wikiTitle ? undefined : q,
      wikiTitle: wikiTitle || undefined,
      kind: kind || undefined,
      qid: qid || undefined,
      nights: state.prefs.nights,
      resolve: true,
    });
    if (!data.destination) {
      state.placeSearch.error = data.error || 'No matching place found';
      state.placeSearch.suggestions = data.suggestions || [];
      state.placeSearch.open = Boolean(data.suggestions?.length);
      state.placeSearch.query = q;
      state.loading = false;
      setStep(state.step === 'prefs' ? 'prefs' : 'home');
      return;
    }

    const suggested =
      data.suggested || suggestPrefsForDestination(data.destination, state.prefs.nights);
    state.planMode = 'place';
    // Prefill editable sliders from place profile; user can change freely
    state.prefs = {
      ...state.prefs,
      nights: suggested.prefs?.nights || state.prefs.nights,
      budget: suggested.prefs?.budget || state.prefs.budget,
      region: suggested.prefs?.region || state.prefs.region,
      homeAirport: state.prefs.homeAirport || 'IAH',
      weights: { ...(suggested.prefs?.weights || state.prefs.weights) },
    };
    state.lookup = { dest: data.destination, suggested, weightsApplied: true };
    state.placeSearch.query = data.destination.name;
    state.placeSearch.suggestions = [];
    state.loading = false;
    setStep('lookup');
  } catch (err) {
    state.loading = false;
    state.placeSearch.error = err.message || 'Lookup failed';
    setStep('home');
  }
}

function useSuggestedWeights() {
  const suggested = state.lookup?.suggested;
  if (!suggested?.prefs) return;
  state.prefs = {
    ...state.prefs,
    ...suggested.prefs,
    weights: { ...suggested.prefs.weights },
  };
  setStep('prefs');
}

function startLookupItinerary() {
  if (!state.lookup?.dest) return;
  // Ask for nights if user hasn't explicitly set them on prefs this session —
  // we always confirm when coming from place search so trip length is intentional.
  state.nightsPrompt = true;
  render();
}

async function confirmLookupNights() {
  const input = document.querySelector('#lookup-nights');
  const nights = Math.max(1, Math.min(14, Number(input?.value || state.prefs.nights) || 4));
  const dest = state.lookup?.dest;
  if (!dest) {
    state.nightsPrompt = false;
    render();
    return;
  }

  readPlaceFirstPrefs();
  const suggested = suggestPrefsForDestination(dest, nights);
  state.prefs = {
    ...state.prefs,
    nights,
    budget: Number(state.prefs.budget) || suggested.prefs.budget,
    region: state.prefs.region || suggested.prefs.region,
    homeAirport: state.prefs.homeAirport || 'IAH',
    weights: state.prefs.weights,
  };
  state.lookup = { ...state.lookup, suggested };
  state.nightsPrompt = false;

  const scored = scoreDestination(dest, state.prefs);
  const item = {
    dest,
    match: scored?.match ?? suggested.match,
    cost: scored?.cost ?? suggested.cost,
    why: scored?.why ?? suggested.why,
    budgetNote: scored?.budgetNote ?? suggested.budgetNote,
  };
  if (!state.results.find((r) => r.dest.id === dest.id)) {
    state.results = [item, ...state.results];
  }
  await buildItineraryForItem(item);
}

async function generatePlaceFirstItinerary() {
  const dest = state.lookup?.dest;
  if (!dest) return;
  readPlaceFirstPrefs();
  const nights = Math.max(1, Math.min(14, Number(state.prefs.nights) || 4));
  state.prefs.nights = nights;
  const suggested = state.lookup.suggested || suggestPrefsForDestination(dest, nights);
  const scored = scoreDestination(dest, state.prefs);
  const item = {
    dest,
    match: scored?.match ?? suggested.match,
    cost: scored?.cost ?? estimateTripCost(dest, nights, { homeAirport: state.prefs.homeAirport }),
    why: scored?.why ?? suggested.why,
    budgetNote: scored?.budgetNote ?? suggested.budgetNote,
  };
  if (!state.results.find((r) => r.dest.id === dest.id)) {
    state.results = [item, ...state.results];
  }
  await buildItineraryForItem(item);
}

function openFeaturedPlace(id) {
  const dest = DESTINATIONS.find((d) => d.id === id);
  if (!dest) return;
  state.planMode = 'place';
  const suggested = suggestPrefsForDestination(dest, state.prefs.nights);
  state.prefs = {
    ...state.prefs,
    ...suggested.prefs,
    homeAirport: state.prefs.homeAirport || 'IAH',
    weights: { ...suggested.prefs.weights },
  };
  state.lookup = { dest, suggested, weightsApplied: true };
  setStep('lookup');
}

function restoreShareIfPresent() {
  const shared = decodeShareHash(location.hash);
  if (!shared) return false;
  state.prefs = {
    ...state.prefs,
    ...(shared.prefs || {}),
    homeAirport: shared.prefs?.homeAirport || state.prefs.homeAirport || 'IAH',
  };
  const dest = shared.dest;
  const scored = scoreDestination(dest, state.prefs);
  state.selected = {
    dest,
    match: shared.match ?? scored?.match ?? 0,
    cost: shared.cost ?? scored?.cost,
    why: scored?.why || [],
    budgetNote: scored?.budgetNote || '',
  };
  state.itinerary = shared.itinerary || [];
  state.results = [state.selected];
  state.step = 'itinerary';
  return true;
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
      if (action === 'home') {
        state.nightsPrompt = false;
        setStep('home');
      }
      if (action === 'mode-discover') {
        state.planMode = 'discover';
        if (state.step === 'lookup' || state.step === 'home') setStep(state.step === 'home' ? 'home' : 'prefs');
        else render();
      }
      if (action === 'mode-place') {
        state.planMode = 'place';
        state.lookup = state.lookup?.dest ? state.lookup : null;
        if (state.step === 'home') render();
        else setStep(state.lookup?.dest ? 'lookup' : 'lookup');
      }
      if (action === 'start') {
        state.planMode = 'discover';
        setStep('prefs');
      }
      if (action === 'start-outdoors') {
        state.planMode = 'discover';
        state.prefs = {
          budget: 2200,
          region: 'US',
          nights: 4,
          homeAirport: state.prefs.homeAirport || 'IAH',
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
      if (action === 'prefs') {
        state.planMode = 'discover';
        setStep('prefs');
      }
      if (action === 'search') runSearch();
      if (action === 'results') setStep('results');
      if (action === 'select') selectDestination(el.dataset.id);
      if (action === 'featured-place') openFeaturedPlace(el.dataset.id);
      if (action === 'my-trips') {
        state.trips = listTrips();
        setStep('trips');
      }
      if (action === 'focus-search') {
        state.planMode = 'place';
        state.lookup = null;
        state.placeSearch.open = true;
        state.placeSearch.error = null;
        setStep('lookup');
      }
      if (action === 'lookup-submit') {
        resolveLookup({ query: state.placeSearch.query });
      }
      if (action === 'lookup-pick') {
        const idx = Number(el.dataset.index);
        const s = state.placeSearch.suggestions[idx];
        if (s) {
          state.placeSearch.query = s.title || s.wikiTitle;
          resolveLookup({
            wikiTitle: s.wikiTitle || s.title,
            kind: s.kind,
            qid: s.qid,
          });
        }
      }
      if (action === 'use-weights') {
        if (state.lookup) state.lookup.weightsApplied = true;
        useSuggestedWeights();
      }
      if (action === 'reset-place-weights') {
        const dest = state.lookup?.dest;
        if (!dest) return;
        const suggested = suggestPrefsForDestination(dest, state.prefs.nights);
        state.prefs.weights = { ...suggested.prefs.weights };
        state.lookup = { ...state.lookup, suggested };
        render();
      }
      if (action === 'lookup-itinerary' || action === 'place-generate') {
        generatePlaceFirstItinerary();
      }
      if (action === 'confirm-nights') confirmLookupNights();
      if (action === 'cancel-nights') {
        state.nightsPrompt = false;
        render();
      }
      if (action === 'save-trip') {
        if (!state.selected?.dest) return;
        const entry = saveTrip({
          dest: state.selected.dest,
          prefs: state.prefs,
          itinerary: state.itinerary,
          match: state.selected.match,
          cost: state.selected.cost,
          aiUsed: state.aiUsed,
          name: state.selected.dest.name,
        });
        state.trips = listTrips();
        showToast(`Saved “${entry.name}”`);
      }
      if (action === 'share-trip') {
        if (!state.selected?.dest) return;
        const url = shareUrlForTrip({
          dest: state.selected.dest,
          prefs: state.prefs,
          itinerary: state.itinerary,
          match: state.selected.match,
          cost: state.selected.cost,
        });
        history.replaceState(null, '', encodeShareHash({
          dest: state.selected.dest,
          prefs: state.prefs,
          itinerary: state.itinerary,
          match: state.selected.match,
          cost: state.selected.cost,
        }));
        if (navigator.clipboard?.writeText) {
          navigator.clipboard.writeText(url).then(
            () => showToast('Share link copied'),
            () => showToast('Share link ready in the address bar'),
          );
        } else {
          showToast('Share link ready in the address bar');
        }
      }
      if (action === 'print-trip') window.print();
      if (action === 'open-trip') {
        const trip = getTrip(el.dataset.id);
        if (!trip) return;
        state.prefs = { ...state.prefs, ...trip.prefs, homeAirport: trip.prefs?.homeAirport || 'IAH' };
        state.selected = {
          dest: trip.dest,
          match: trip.match,
          cost: trip.cost,
          why: [],
          budgetNote: '',
        };
        state.itinerary = trip.itinerary || [];
        state.results = [state.selected];
        setStep('itinerary');
      }
      if (action === 'delete-trip') {
        deleteTrip(el.dataset.id);
        state.trips = listTrips();
        render();
      }
    });
  });

  app.querySelectorAll('[data-weight]').forEach((el) => {
    el.addEventListener('input', updateWeightLabels);
  });

  const nightsEl = document.querySelector('#nights');
  if (nightsEl) {
    nightsEl.addEventListener('input', updateNightsHint);
  }

  const placeNights = document.querySelector('#place-nights');
  if (placeNights) {
    placeNights.addEventListener('input', () => {
      const n = Math.max(1, Math.min(14, Number(placeNights.value) || 1));
      const el = document.querySelector('[data-nights-days]');
      if (el) el.textContent = String(tripDayCount(n));
    });
  }

  const searchInput = document.querySelector('#place-search');
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      const value = e.target.value;
      state.placeSearch.query = value;
      clearTimeout(suggestTimer);
      suggestTimer = setTimeout(() => {
        fetchSuggestions(state.placeSearch.query);
      }, 280);
    });
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        clearTimeout(suggestTimer);
        resolveLookup({ query: e.target.value });
      }
      if (e.key === 'Escape') {
        state.placeSearch.open = false;
        render();
      }
    });
  }

  const lookupNights = document.querySelector('#lookup-nights');
  if (lookupNights) {
    lookupNights.addEventListener('input', () => {
      const n = Math.max(1, Math.min(14, Number(lookupNights.value) || 1));
      const el = document.querySelector('[data-nights-days]');
      if (el) el.textContent = String(tripDayCount(n));
    });
  }
}

if (!restoreShareIfPresent()) {
  render();
} else {
  render();
}
