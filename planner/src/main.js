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
  normalizeAirportCode,
  TRIP_OCCASIONS,
  applyBudgetTargetStays,
  attachMapStops,
} from './lib/scoring.js';
import { assetUrl } from './lib/assets.js';
import { discoverDestinations, fetchAiItinerary, lookupPlace, geocodeHome, fetchDriveStops } from './lib/api.js';
import { mountTripMap, destroyTripMap, hasMapData } from './lib/map.js';
import {
  listTrips,
  saveTrip,
  deleteTrip,
  getTrip,
  decodeShareHash,
  shareUrlForTrip,
  encodeShareHash,
} from './lib/trips.js';
import {
  DEFAULT_HOME,
  DEFAULT_MPG,
  DEFAULT_GAS_PRICE,
  isNotDrivable,
  fetchDriveRoute,
  wrapItineraryWithDriveDays,
  suggestRoadTripStops,
} from './lib/drive.js';
import {
  buildActivityCards,
  rerankByProximity,
  clusterPicksIntoDays,
  filterCardsByCategory,
  exploreChipModel,
} from './lib/explore.js';
import { pickDefaultHotel } from './lib/lodging.js';
import {
  buildResortActivityCards,
  isResortStay,
  countResortDays,
  applyStayAwareItinerary,
} from './lib/stayAmenities.js';

const state = {
  step: 'home', // home | prefs | results | itinerary | loading | lookup | trips
  planMode: 'discover', // discover = Find a place | place = I know where I'm going
  prefs: {
    budget: 2500,
    region: 'ANY',
    nights: 4,
    homeAirport: 'IAH',
    occasion: null,
    travelMode: 'fly', // fly | drive | either
    home: { ...DEFAULT_HOME },
    mpg: DEFAULT_MPG,
    gasPrice: DEFAULT_GAS_PRICE,
    maxDriveHours: 12,
    weights: {
      sightseeing: 15,
      hiking: 20,
      outdoors: 25,
      city: 15,
      backpacking: 10,
      beach: 15,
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
  placeSearch: {
    query: '',
    suggestions: [],
    open: false,
    loading: false,
    error: null,
  },
  lookup: null, // { dest, suggested }
  loadingKind: 'discover',
  savedTripId: null,
  trips: listTrips(),
  myPlan: [],
  exploreCategory: 'all',
  planTab: 'itinerary', // itinerary | explore
  driveRoute: null,
  driveWarning: null,
  selectedHotel: null,
  resortBalance: 'balanced', // more_resort | balanced | more_explore
};

const FEATURED = ['banff', 'zion', 'big-bend', 'barcelona', 'asheville'];

const app = document.querySelector('#app');

function setStep(step) {
  state.step = step;
  if (step !== 'itinerary' && location.hash.startsWith('#trip=')) {
    history.replaceState(null, '', location.pathname + location.search);
  }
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
  const hadSearchFocus = document.activeElement?.id === 'place-search';
  const caret = hadSearchFocus ? document.activeElement.selectionStart : null;
  app.innerHTML = `
    <div class="app-shell">
      ${state.step !== 'home' ? renderBrandBar() : ''}
      ${state.step === 'home' ? renderHome() : ''}
      ${state.step === 'prefs' ? renderPrefs() : ''}
      ${state.step === 'lookup' ? renderLookup() : ''}
      ${state.step === 'loading' ? renderLoading() : ''}
      ${state.step === 'results' ? renderResults() : ''}
      ${state.step === 'itinerary' ? renderItinerary() : ''}
      ${state.step === 'trips' ? renderMyTrips() : ''}
    </div>
  `;
  bindEvents();
  app.querySelectorAll('img[data-fallback]').forEach((img) => {
    attachImageFallback(img, img.dataset.fallback);
  });
  if (state.step === 'itinerary' && state.selected?.dest) {
    requestAnimationFrame(() => {
      mountTripMap('#trip-map', {
        dest: state.selected.dest,
        itinerary: state.itinerary,
        hotels: state.selected.dest.stayOptions || [],
        selectedHotelId: state.selectedHotel?.id || null,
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

function renderOccasionSelect(id = 'trip-occasion') {
  const current = state.prefs.occasion || '';
  const opts = TRIP_OCCASIONS.map(
    (o) => `<option value="${o.id}" ${o.id === current ? 'selected' : ''}>${o.label}</option>`,
  ).join('');
  return `
    <div class="field">
      <label for="${id}">Trip occasion <span class="optional">(optional)</span></label>
      <select id="${id}" name="occasion">${opts}</select>
      <p class="hint">Steers pacing — honeymoon favors beach time, sunsets, and romantic dinners.</p>
    </div>`;
}

function renderAirportSelect(id = 'home-airport') {
  const current = normalizeAirportCode(state.prefs.homeAirport);
  const opts = Object.values(HOME_AIRPORTS)
    .sort((a, b) => (a.code === 'IAH' ? -1 : b.code === 'IAH' ? 1 : a.city.localeCompare(b.city)))
    .map(
      (a) =>
        `<option value="${a.code}" ${a.code === current ? 'selected' : ''}>${a.code} — ${a.city}</option>`,
    )
    .join('');
  return `
    <div class="field airport-field">
      <label for="${id}">Home airport</label>
      <select id="${id}" name="homeAirport">${opts}</select>
      <p class="hint">Drives the estimated round-trip flight cost.</p>
    </div>
  `;
}

function renderWeightSliders(weights, { idPrefix = '' } = {}) {
  const normalized = normalizeWeights(weights);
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
      <div class="weight-total">Shares are normalized to 100%. Higher weights get more days in your itinerary.</div>
    </div>
  `;
}

function renderLoading() {
  const titles = { discover: 'Finding places…', lookup: 'Looking up that place…', itinerary: 'Building your itinerary…' };
  return `
    <section class="panel active">
      <div class="loading-card" role="status" aria-live="polite">
        <div class="loading-orb" aria-hidden="true"></div>
        <h2>${titles[state.loadingKind] || titles.discover}</h2>
        <p>${escapeHtml(state.loadingMessage || 'Querying Wikidata and Wikipedia for real destinations that match your weights.')}</p>
        <p class="loading-sub">This usually takes a few seconds.</p>
        <div class="skeleton-stack" aria-hidden="true">
          ${[0, 1, 2].map(() => '<div class="skeleton-card"><i></i><i></i><i></i></div>').join('')}
        </div>
      </div>
    </section>
  `;
}

function renderBrandBar() {
  const place = state.planMode === 'place';
  const steps = place
    ? [{ label: 'Place' }, { label: 'Interests' }, { label: 'Itinerary' }]
    : [{ label: 'Preferences' }, { label: 'Places' }, { label: 'Itinerary' }];
  const loadingStep = { discover: 1, lookup: 0, itinerary: 2 }[state.loadingKind] ?? 0;
  const order = place
    ? { lookup: state.lookup?.dest ? 1 : 0, itinerary: 2, loading: loadingStep }
    : { prefs: 0, results: 1, itinerary: 2, loading: loadingStep };
  const current = order[state.step] ?? 0;

  return `
    <header class="brand-bar">
      <button class="btn btn-text" type="button" data-action="home" aria-label="Back to home">
        <h1 class="brand">Wander<em>Weight</em></h1>
      </button>
      <nav class="brand-nav" aria-label="Primary">
        <button class="btn btn-nav" type="button" data-action="my-trips">My trips</button>
        <div class="step-pills" aria-label="Progress" ${state.step === 'trips' ? 'hidden' : ''}>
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
                 <p class="hero-mode-hint">Search or tap a featured place below, then set your own interest weights.</p>
                 <div class="hero-actions"><button class="btn btn-ghost" type="button" data-action="my-trips">My trips</button></div>`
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

function renderTravelModeFields(prefix = '') {
  const mode = state.prefs.travelMode || 'fly';
  const home = state.prefs.home || DEFAULT_HOME;
  const id = (name) => (prefix ? `${prefix}-${name}` : name);
  const showDrive = mode === 'drive' || mode === 'either';
  return `
    <div class="field travel-mode-field" style="margin-top:1.15rem">
      <label>How will you get there?</label>
      <div class="segmented" role="radiogroup" aria-label="Travel mode">
        <label><input type="radio" name="${id('travel-mode')}" value="fly" ${mode === 'fly' ? 'checked' : ''} data-travel-mode /> Fly</label>
        <label><input type="radio" name="${id('travel-mode')}" value="drive" ${mode === 'drive' ? 'checked' : ''} data-travel-mode /> Drive</label>
        <label><input type="radio" name="${id('travel-mode')}" value="either" ${mode === 'either' ? 'checked' : ''} data-travel-mode /> Either</label>
      </div>
      <p class="hint">Either lets the app recommend fly or drive based on distance and cost.</p>
    </div>
    <div class="field" style="margin-top:0.85rem">
      <label for="${id('home-location')}">Home location</label>
      <input id="${id('home-location')}" name="home-location" type="text" value="${escapeAttr(home.label || 'Katy, TX')}" placeholder="Katy, TX" />
      <p class="hint">Defaults to Katy, TX (near IAH). Used for drive distance and fuel estimates.</p>
    </div>
    ${
      showDrive
        ? `<div class="form-grid two drive-fuel-grid" style="margin-top:0.85rem">
            <div class="field">
              <label for="${id('mpg')}">Vehicle MPG</label>
              <input id="${id('mpg')}" type="number" min="8" max="80" step="1" value="${state.prefs.mpg || DEFAULT_MPG}" />
            </div>
            <div class="field">
              <label for="${id('gas-price')}">Gas price ($/gal)</label>
              <input id="${id('gas-price')}" type="number" min="1" max="10" step="0.05" value="${state.prefs.gasPrice || DEFAULT_GAS_PRICE}" />
            </div>
          </div>
          ${
            state.planMode === 'discover' || !prefix
              ? `<div class="field" style="margin-top:0.85rem">
                  <label for="${id('max-drive')}">Max drive hours <span data-max-drive-label>${state.prefs.maxDriveHours || 12}</span>h</label>
                  <input id="${id('max-drive')}" type="range" min="3" max="20" step="1" value="${state.prefs.maxDriveHours || 12}" data-max-drive />
                  <p class="hint">Discovery favors places within this one-way drive from home.</p>
                </div>`
              : ''
          }`
        : ''
    }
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
            <p class="hint">Lodging, food, activities, local transit, and travel from home.</p>
          </div>
          <div class="field">
            <label for="nights">Number of nights</label>
            <input id="nights" name="nights" type="number" min="1" max="14" value="${nights}" />
            <p class="hint">Nights of lodging. We plan <strong>${days} days</strong> (nights + 1) for the itinerary.</p>
          </div>
        </div>

        ${renderTravelModeFields('')}
        ${state.prefs.travelMode === 'drive' ? '' : renderAirportSelect('home-airport')}
        ${renderOccasionSelect('trip-occasion')}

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
          <div class="quick-picks" aria-label="Popular places">
            ${FEATURED.map((id) => DESTINATIONS.find((d) => d.id === id)).filter(Boolean)
              .map((d) => `<button type="button" class="chip-btn" data-action="featured-place" data-id="${d.id}">${escapeHtml(d.name)}</button>`).join('')}
          </div>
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
  const liveCost = estimateTripCost(dest, nights, costOptsFromPrefs());
  const cmp = budgetComparison(liveCost, budget);
  const driveBlock = driveWarningHtml(dest);

  return `
    <section class="panel active">
      <article class="lookup-card place-first-card">
        <div class="lookup-media">
          <img
            src="${escapeAttr(destImage(dest))}"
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
            <p class="suggest-blurb">Sliders start from this place’s suggested profile — change them freely. Heavy beach → beaches & sunsets; heavy hiking → trail days; heavy city/sightseeing → museums & neighborhoods.</p>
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
            ${renderTravelModeFields('place')}
            ${driveBlock}
            ${state.prefs.travelMode === 'drive' ? '' : renderAirportSelect('place-home-airport')}
            ${renderOccasionSelect('place-occasion')}
            ${renderWeightSliders(weights)}
            <button class="btn btn-secondary reset-weights" type="button" data-action="reset-place-weights">Reset to place profile</button>
            <p class="cost-line" data-live-cost>${liveCostHtml(liveCost, cmp)}</p>
            <div class="dest-actions lookup-actions sticky-actions">
              <button class="btn btn-primary" type="button" data-action="place-generate" ${liveCost.notDrivable ? 'disabled' : ''}>Generate itinerary</button>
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

function ensureStayOptions(dest, { force = false } = {}) {
  if (!dest) return dest;
  const needsRank =
    force ||
    !dest.stayOptions?.length ||
    !dest.stayOptions.some((h) => h.budgetFitLabel != null || h.bestFit);
  if (!needsRank && dest.stayOptions?.length) return dest;
  return applyBudgetTargetStays(dest, {
    budget: state.prefs.budget,
    nights: state.prefs.nights,
    homeAirport: state.prefs.homeAirport || 'IAH',
    travelMode: state.prefs.travelMode || 'fly',
    home: state.prefs.home,
    mpg: state.prefs.mpg,
    gasPrice: state.prefs.gasPrice,
    driveRoute: state.driveRoute,
    osmHotels: dest.osmHotels || [],
  });
}

function ensureSelectedHotel(dest = state.selected?.dest || state.lookup?.dest) {
  if (!dest) return null;
  const withStays = ensureStayOptions(dest);
  if (state.selected?.dest) state.selected.dest = withStays;
  if (
    state.lookup?.dest &&
    (state.lookup.dest.id === withStays.id || state.lookup.dest.name === withStays.name)
  ) {
    state.lookup.dest = withStays;
  }
  if (state.selectedHotel?.id && withStays.stayOptions?.some((h) => h.id === state.selectedHotel.id)) {
    return state.selectedHotel;
  }
  state.selectedHotel =
    withStays.defaultHotel || pickDefaultHotel({ hotels: withStays.stayOptions || [] });
  return state.selectedHotel;
}

function costOptsFromPrefs() {
  const hotel = state.selectedHotel;
  return {
    homeAirport: state.prefs.homeAirport || 'IAH',
    travelMode: state.prefs.travelMode || 'fly',
    home: state.prefs.home || DEFAULT_HOME,
    mpg: state.prefs.mpg,
    gasPrice: state.prefs.gasPrice,
    driveRoute: state.driveRoute,
    selectedHotel: hotel,
    lodgingNightly: hotel?.nightly,
    allInclusive: Boolean(hotel?.allInclusive),
    foodDaily: hotel?.allInclusive ? 0 : undefined,
    lodgingTier: state.selected?.dest?.lodgingTier,
  };
}

function renderStaySection(dest) {
  const hotels = dest.stayOptions || [];
  if (!hotels.length) return '';
  const selectedId = state.selectedHotel?.id || null;
  const topNote = dest.lodgingTopOfMarket
    ? ' The top pick is the nicest stay we have here — the trip still comes in under your budget because that is the top of the local market.'
    : ' Your budget is a target: we default to the nicest stay that lands close without going over.';
  return `
    <section class="stay-section print-hide" aria-label="Where to stay">
      <h3 class="cost-heading">Where to stay</h3>
      <p class="estimate-note">Ranked for your ${formatMoney(state.prefs.budget)} budget${dest.lodgingAllowance ? ` (about ${formatMoney(dest.lodgingAllowance)}/night for lodging after flights, food, and activities)` : ''}.${topNote}${dest.lodgingAllInclusive || hotels.some((h) => h.allInclusive) ? ' All-inclusive rates fold meals into the nightly price.' : ''}</p>
      <div class="stay-grid">
        ${hotels
          .map((h) => {
            const active = selectedId === h.id;
            const range =
              h.nightlyMin && h.nightlyMax
                ? `${formatMoney(h.nightlyMin)}–${formatMoney(h.nightlyMax)}/night`
                : `${formatMoney(h.nightly)}/night`;
            return `
          <article class="stay-card ${active ? 'is-selected' : ''}${h.bestFit ? ' is-best-fit' : ''}">
            ${h.image ? `<img class="stay-card-img" src="${escapeAttr(h.image)}" alt="" loading="lazy" referrerpolicy="no-referrer" />` : '<div class="stay-card-ph" aria-hidden="true"></div>'}
            <div class="stay-card-body">
              <div class="stay-badges">
                <span class="stay-tier">${escapeHtml(h.tier || 'mid')}${h.allInclusive ? ' · all-inclusive' : ''}</span>
                ${h.bestFit ? '<span class="stay-best-fit">Best fit for your budget</span>' : ''}
              </div>
              <h4>${escapeHtml(h.name)}</h4>
              <p class="stay-area">${escapeHtml(h.area || dest.name || '')}</p>
              <p>${escapeHtml((h.description || '').slice(0, 140))}</p>
              <p class="stay-price"><strong>${escapeHtml(range)}</strong> · est. ${formatMoney(h.nightly)}/night</p>
              ${h.budgetFitLabel ? `<p class="stay-fit">${escapeHtml(h.budgetFitLabel)}${h.tripTotal ? ` · trip ~${formatMoney(h.tripTotal)}` : ''}</p>` : ''}
              <button type="button" class="btn ${active ? 'btn-secondary' : 'btn-primary'}" data-action="select-hotel" data-id="${escapeAttr(h.id)}">${active ? 'Selected' : 'Stay here'}</button>
            </div>
          </article>`;
          })
          .join('')}
      </div>
    </section>
  `;
}

function driveWarningHtml(dest) {
  if ((state.prefs.travelMode || 'fly') !== 'drive') return '';
  const check = isNotDrivable(dest, state.prefs.home || DEFAULT_HOME);
  if (check.ok) return '';
  return `<div class="drive-warning" role="alert">${escapeHtml(check.reason)} <button type="button" class="btn btn-secondary" data-action="switch-to-fly">Switch to Fly</button></div>`;
}

function liveCostHtml(cost, cmp) {
  if (cost?.notDrivable) {
    return `<span class="budget-status budget-well_over">Not drivable</span> — switch to Fly`;
  }
  if (cost?.mode === 'drive') {
    return `Estimated ${formatMoney(cost.total)} driving from ${escapeHtml(cost.homeLabel || 'home')}
      (~${escapeHtml(cost.durationText || '?')}, ${escapeHtml(String(cost.oneWayMi || '?'))} mi one-way, fuel ${formatMoney(cost.driveFuel || cost.fuelCost || 0)})
      · <span class="budget-status budget-${cmp.status}">${escapeHtml(cmp.label)}</span>`;
  }
  return `Estimated ${formatMoney(cost.total)} including flights from ${cost.homeAirport || 'IAH'}
    · <span class="budget-status budget-${cmp.status}">${escapeHtml(cmp.label)}</span>`;
}

let liveDriveTimer = null;
async function refreshDriveRouteForLiveCost() {
  const dest = state.lookup?.dest;
  if (!dest) return;
  const mode = state.prefs.travelMode || 'fly';
  if (mode !== 'drive' && mode !== 'either') {
    state.driveRoute = null;
    return;
  }
  const home = state.prefs.home || DEFAULT_HOME;
  if (isNotDrivable(dest, home).ok === false) {
    state.driveRoute = null;
    return;
  }
  const drive = await fetchDriveRoute(home, dest);
  if (drive.ok && drive.route) state.driveRoute = drive.route;
}

function updateLiveCost() {
  const el = document.querySelector('[data-live-cost]');
  if (!el || !state.lookup?.dest) return;
  readPrefsFromDom();
  clearTimeout(liveDriveTimer);
  const mode = state.prefs.travelMode || 'fly';
  const apply = () => {
    if (!document.querySelector('[data-live-cost]') || !state.lookup?.dest) return;
    const cost = estimateTripCost(state.lookup.dest, state.prefs.nights, costOptsFromPrefs());
    if (state.lookup.autoBudget && !cost.notDrivable && cost.total > 0) {
      state.prefs.budget = Math.max(400, Math.ceil((cost.total * 1.15) / 100) * 100);
      const budgetEl = document.querySelector('#place-budget');
      if (budgetEl) budgetEl.value = state.prefs.budget;
    }
    const liveEl = document.querySelector('[data-live-cost]');
    if (liveEl) liveEl.innerHTML = liveCostHtml(cost, budgetComparison(cost, state.prefs.budget));
    const warnHost = document.querySelector('.place-tune');
    const existing = warnHost?.querySelector('.drive-warning');
    const html = driveWarningHtml(state.lookup.dest);
    if (existing) existing.remove();
    if (html && warnHost) {
      const wrap = document.createElement('div');
      wrap.innerHTML = html;
      const travel = warnHost.querySelector('.travel-mode-field');
      travel?.after(wrap.firstElementChild);
    }
    const gen = document.querySelector('[data-action="place-generate"]');
    if (gen) gen.disabled = Boolean(cost.notDrivable);
  };
  apply();
  if (mode === 'drive' || mode === 'either') {
    liveDriveTimer = setTimeout(async () => {
      await refreshDriveRouteForLiveCost();
      apply();
    }, 350);
  }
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
              ? meta.travelMode === 'drive'
                ? ` <span class="meta-pill">${meta.total || results.length} within ${escapeHtml(String(meta.maxDriveHours || state.prefs.maxDriveHours))}h of ${escapeHtml(meta.homeLabel || state.prefs.home?.label || 'home')}</span>`
                : ` <span class="meta-pill">${meta.liveCount ?? liveN} live · ${meta.curatedCount ?? '—'} curated seed</span>`
              : ''
          }
          </p>
          ${state.error ? `<p class="error-banner" role="alert">${escapeHtml(state.error)}</p>` : ''}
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
  const { dest, match, cost, why = [] } = item;
  const tags = (dest.tags || []).slice(0, 4);
  const cmp = budgetComparison(cost, state.prefs.budget);
  const sourceLabel = dest.live ? 'Live discovery' : 'Curated seed';
  return `
    <article class="dest-card" style="animation-delay:${index * 0.04}s">
      <div class="dest-media">
        <span class="match-badge"><strong>${escapeHtml(match)}%</strong> match</span>
        <span class="source-badge">${sourceLabel}</span>
        <img
          src="${escapeAttr(destImage(dest))}"
          data-fallback="${escapeHtml(dest.imageFallback || '')}"
          alt="${escapeHtml(dest.name)}"
          width="800"
          height="600"
          decoding="async"
          referrerpolicy="no-referrer"
        />
      </div>
      <div class="dest-body">
        <h3>${escapeHtml(dest.name)}</h3>
        <p class="dest-region">${escapeHtml(dest.region)}</p>
        <p class="dest-short">${escapeHtml(dest.short)}</p>
        <div class="tag-row">${tags.map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join('')}</div>
        <ul class="why-list">${why.map((w) => `<li>${escapeHtml(w)}</li>`).join('')}</ul>
        <p class="cost-line">Estimated trip cost: <strong>${formatMoney(cost.total)}</strong>
          ${
            cost.mode === 'drive'
              ? `(drive fuel ${formatMoney(cost.driveFuel || 0)}, lodging ${formatMoney(cost.lodging)}, food ${formatMoney(cost.food)},
          activities ${formatMoney(cost.activities)}${cost.overnightLodging ? `, road nights ${formatMoney(cost.overnightLodging)}` : ''})`
              : `(flights ${formatMoney(cost.flights || 0)}, lodging ${formatMoney(cost.lodging)}, food ${formatMoney(cost.food)},
          activities ${formatMoney(cost.activities)}, local transport ${formatMoney(cost.transport || 0)})`
          }
          <span class="budget-status budget-${cmp.status}">${escapeHtml(cmp.label)}</span></p>
        ${item.driveNote ? `<p class="estimate-note">${escapeHtml(item.driveNote)}</p>` : ''}
        <div class="dest-actions">
          <button class="btn btn-primary" type="button" data-action="select" data-id="${escapeHtml(dest.id)}">Build itinerary</button>
        </div>
      </div>
    </article>
  `;
}

function renderItinerary() {
  let { dest, match, cost: rawCost } = state.selected;
  dest = ensureStayOptions(dest, { force: true });
  if (state.selected?.dest) state.selected.dest = dest;
  ensureSelectedHotel(dest);
  const days = state.itinerary;
  const prefs = state.prefs;
  const dayCount = days.length || tripDayCount(prefs.nights);
  const cost = estimateTripCost(dest, prefs.nights, costOptsFromPrefs());
  const cmp = budgetComparison(cost, prefs.budget, { topOfMarket: dest.lodgingTopOfMarket });
  // Keep selected.cost fresh for save/share
  state.selected.cost = cost;
  const mapped = days.some((d) => d.stops?.length);
  const isDrive = cost.mode === 'drive';

  return `
    <section class="panel active itinerary-panel">
      <div class="itinerary-hero">
        <img
          src="${escapeAttr(destImage(dest))}"
          data-fallback="${escapeHtml(dest.imageFallback)}"
          alt="${escapeHtml(dest.name)}"
          width="1200"
          height="700"
        />
        <div class="overlay">
          <h2>${escapeHtml(dest.name)}</h2>
          <p>${escapeHtml(dest.region)} · ${prefs.nights} nights · ${dayCount} days · ${escapeHtml(match)}% match${isDrive ? ' · Drive' : ''}${state.selectedHotel ? ` · Stay: ${escapeHtml(state.selectedHotel.name)}` : ''}</p>
        </div>
      </div>

      ${state.driveWarning ? `<div class="drive-warning" role="alert">${escapeHtml(state.driveWarning)}</div>` : ''}

      <h3 class="cost-heading">Estimated trip cost</h3>
      <div class="summary-strip cost-breakdown">
        <div class="summary-item"><div class="label">Est. total</div><div class="value">${formatMoney(cost.total)}</div></div>
        ${
          isDrive
            ? `<div class="summary-item"><div class="label">Drive fuel (round trip)</div><div class="value">${formatMoney(cost.driveFuel || 0)}</div></div>
               <div class="summary-item"><div class="label">One-way drive</div><div class="value">${escapeHtml(String(cost.oneWayMi || '?'))} mi · ${escapeHtml(cost.durationText || '?')}</div></div>
               ${cost.overnightLodging ? `<div class="summary-item"><div class="label">Road overnight lodging</div><div class="value">${formatMoney(cost.overnightLodging)}</div></div>` : ''}`
            : `<div class="summary-item"><div class="label">Flights (RT from ${escapeHtml(cost.homeAirport || 'IAH')})</div><div class="value">${formatMoney(cost.flights || 0)}</div></div>`
        }
        <div class="summary-item"><div class="label">Lodging (${formatMoney(cost.lodgingNightly || Math.round((cost.lodging || 0) / Math.max(1, prefs.nights)))} × ${prefs.nights} nights)</div><div class="value">${formatMoney(cost.lodging)}</div></div>
        <div class="summary-item"><div class="label">Food${cost.lodgingAllInclusive ? ' (incl. in lodging)' : ` (${formatMoney(cost.foodDaily || 0)} × ${cost.foodDays || dayCount} days)`}</div><div class="value">${formatMoney(cost.food)}</div></div>
        <div class="summary-item"><div class="label">Activities</div><div class="value">${formatMoney(cost.activities)}</div></div>
        <div class="summary-item"><div class="label">Local transit</div><div class="value">${formatMoney(cost.transport || cost.localTransport || 0)}</div></div>
      </div>
      ${cost.lodgingHotel ? `<p class="estimate-note">Lodging based on <strong>${escapeHtml(cost.lodgingHotel)}</strong>${cost.lodgingAllInclusive ? ' (all-inclusive — meals included in the nightly rate)' : ''}.</p>` : ''}
      ${renderStaySection(dest)}
      ${renderResortBalanceControls(dest)}
      ${
        isDrive
          ? `<div class="drive-details print-hide">
              <p><strong>From ${escapeHtml(cost.homeLabel || 'home')}</strong> · ${escapeHtml(cost.source === 'osrm' ? 'OSRM route' : 'distance estimate')} · MPG ${escapeHtml(String(cost.mpg || prefs.mpg))} @ $${escapeHtml(String(cost.gasPrice || prefs.gasPrice))}/gal</p>
              ${
                cost.overnightNightsEachWay
                  ? `<p>Overnight stops recommended (${cost.overnightNightsEachWay} each way) — drives over ~9–10 hours.</p>
                     <ul>${(cost.overnightStops || []).map((s) => `<li>${escapeHtml(s.tip || s.label)}</li>`).join('')}</ul>`
                  : '<p>Same-day drive if you leave early — no overnight stop needed.</p>'
              }
            </div>`
          : ''
      }
      <p class="budget-banner budget-${cmp.status}" role="status">${escapeHtml(cmp.label)}${cmp.pct != null ? ` · ${cmp.pct}% of budget` : ''}</p>

      ${hasMapData(dest, days, dest.stayOptions || []) ? `<div class="map-block print-hide">
        <h2 class="map-title">Trip map</h2>
        <div id="trip-map" class="trip-map" role="region" aria-label="Map of itinerary stops"></div>
        <p class="estimate-note">${mapped ? (days.some((d) => d.segment) ? 'Numbered pins mark each day’s stops. Orange lines show trekking segments.' : 'Numbered pins mark each day’s stops.') : 'Showing the destination area.'} Stay options appear as brown pins when coordinates are known.</p>
      </div>` : ''}

      <div class="section-head plan-tabs-head">
        <div>
          <div class="plan-tabs print-hide" role="tablist">
            <button type="button" class="plan-tab ${state.planTab === 'itinerary' ? 'is-active' : ''}" data-action="tab-itinerary" role="tab" aria-selected="${state.planTab === 'itinerary'}">Day-by-day</button>
            <button type="button" class="plan-tab ${state.planTab === 'explore' ? 'is-active' : ''}" data-action="tab-explore" role="tab" aria-selected="${state.planTab === 'explore'}">Explore things to do</button>
          </div>
          <p class="print-only"><strong>Day-by-day plan</strong></p>
          <p>${prefs.nights} nights → ${dayCount} days${
            days.some((d) => d.segment)
              ? ', with named trails and trailhead transport from open data'
              : days.some((d) => d.route)
                ? ', using named day hikes and attractions from open data'
                : isDrive
                  ? ', including drive days to and from home'
                  : ''
          }.</p>
        </div>
        <div class="itinerary-actions print-hide">
          <button class="btn btn-primary" type="button" data-action="save-trip">Save trip</button>
          <button class="btn btn-secondary" type="button" data-action="share-trip">Share link</button>
          <button class="btn btn-secondary" type="button" data-action="print-trip">Print</button>
          ${state.planMode === 'place' && state.lookup?.dest
            ? '<button class="btn btn-secondary" type="button" data-action="edit-place">Edit interests</button>'
            : state.results.length > 1
              ? '<button class="btn btn-secondary" type="button" data-action="results">Other places</button>'
              : ''}
          <button class="btn btn-secondary" type="button" data-action="home">New trip</button>
        </div>
      </div>

      ${state.routeNote ? `<p class="route-alert" role="status">${escapeHtml(state.routeNote)}</p>` : ''}
      ${state.error ? `<div class="error-banner" role="alert"><span>${escapeHtml(state.error)}</span> <button class="btn btn-secondary print-hide" type="button" data-action="retry-itinerary">Retry</button></div>` : ''}
      ${state.aiUsed ? `<p class="estimate-note">Day wording refined with optional AI using only retrieved trail and attraction names — shaped by your weights.</p>` : ''}

      ${state.planTab === 'explore' ? renderExplorePanel(dest) : `<div class="day-list">${days.map(renderDay).join('')}</div>`}
      <p class="estimate-note">All costs are demo estimates for planning — not live quotes. ${
        isDrive
          ? `Drive uses public OSRM routing when available, otherwise ~1.25× straight-line distance.`
          : `Flight estimate assumes round-trip from ${escapeHtml(cost.homeAirport || 'IAH')}.`
      } Place and trail names come from open data when available. Verify permits, shuttles, and conditions before you go.</p>
    </section>
  `;
}

function renderExplorePanel(dest) {
  const meta = dest.attractionMeta || {};
  const features = Object.entries(meta).map(([name, p]) => ({
    name,
    lat: p.lat,
    lon: p.lon,
    type: p.kind || p.category || p.type,
    category: p.category || p.kind,
    description: p.description,
    image: p.image || p.thumbnail,
    source: p.source || 'poi',
  }));
  // Also include placePoints that may not be in meta yet
  for (const [name, p] of Object.entries(dest.placePoints || {})) {
    if (meta[name]) continue;
    features.push({
      name,
      lat: p.lat,
      lon: p.lon,
      type: p.type || p.kind,
      source: 'poi',
    });
  }
  const resortCards = buildResortActivityCards(state.selectedHotel);
  const allCards = [
    ...resortCards,
    ...buildActivityCards(dest, {
      features,
      weights: state.prefs.weights,
      attractionMeta: meta,
      filterByWeights: false,
    }),
  ];
  // Stash for add-to-plan lookups
  state._exploreCards = allCards;
  const pickedIds = new Set(state.myPlan.map((p) => p.id));
  const remaining = allCards.filter((c) => !pickedIds.has(c.id));
  let cat = state.exploreCategory || 'all';
  const chipPreview = exploreChipModel(
    allCards.filter((c) => !pickedIds.has(c.id)),
    { includeResort: resortCards.length > 0, hideEmpty: true },
  );
  if (cat !== 'all' && !chipPreview.some((c) => c.id === cat && c.count > 0)) {
    cat = 'all';
    state.exploreCategory = 'all';
  }
  const filtered =
    cat === 'resort'
      ? remaining.filter((c) => c.category === 'resort' || c.resortAmenity)
      : filterCardsByCategory(
          remaining.filter((c) => !c.resortAmenity),
          cat,
        );
  const ranked = rerankByProximity(filtered, state.myPlan);
  const near = ranked.near;
  const rest = ranked.rest;
  const resortRemaining = remaining.filter((c) => c.resortAmenity);
  const showResortSection = resortRemaining.length && (cat === 'all' || cat === 'resort');

  const cardHtml = (c) => `
    <article class="explore-card ${c.resortAmenity ? 'explore-card-resort' : ''}" data-card-id="${escapeAttr(c.id)}">
      ${c.image ? `<img class="explore-card-img" src="${escapeAttr(c.image)}" alt="" loading="lazy" referrerpolicy="no-referrer" />` : '<div class="explore-card-ph" aria-hidden="true"></div>'}
      <div class="explore-card-body">
        <span class="explore-cat">${escapeHtml(c.resortAmenity ? 'At your resort' : c.category)}</span>
        <h3>${escapeHtml(c.name)}</h3>
        <p>${escapeHtml((c.description || '').slice(0, 120))}</p>
        <p class="explore-meta">~${escapeHtml(String(c.durationHours || 2))}h${
          c.distMi != null ? ` · ${escapeHtml(String(c.distMi))} mi from your picks` : ''
        }${c.lat != null ? ` · ${escapeHtml(String(c.lat.toFixed?.(3) || c.lat))}, ${escapeHtml(String(c.lon.toFixed?.(3) || c.lon))}` : ''}</p>
        <button type="button" class="btn btn-primary" data-action="add-to-plan" data-id="${escapeAttr(c.id)}">Add to My plan</button>
      </div>
    </article>`;

  const exploreCats = exploreChipModel(remaining, {
    includeResort: resortCards.length > 0,
    hideEmpty: true,
  });

  return `
    <div class="explore-layout">
      <div class="explore-main">
        <div class="chip-row print-hide" role="group" aria-label="Filter by category">
          ${exploreCats
            .map(
              (c) =>
                `<button type="button" class="chip-btn ${cat === c.id ? 'is-active' : ''}${c.disabled ? ' is-disabled' : ''}" data-action="explore-cat" data-cat="${c.id}" ${c.disabled ? 'disabled aria-disabled="true"' : ''}>${escapeHtml(c.label)}</button>`,
            )
            .join('')}
        </div>
        ${
          showResortSection && cat === 'all'
            ? `<h3 class="explore-section-title">At your resort · ${escapeHtml(state.selectedHotel?.name || '')}</h3>
               <div class="explore-grid">${resortRemaining.map(cardHtml).join('')}</div>`
            : ''
        }
        ${
          near.length && cat !== 'resort'
            ? `<h3 class="explore-section-title">Near your picks</h3>
               <div class="explore-grid">${near.map(cardHtml).join('')}</div>`
            : ''
        }
        <h3 class="explore-section-title">${
          cat === 'resort'
            ? `At ${escapeHtml(state.selectedHotel?.name || 'your resort')}`
            : near.length
              ? 'More ideas'
              : 'Things to do'
        }</h3>
        <div class="explore-grid">${
          cat === 'resort'
            ? resortRemaining.map(cardHtml).join('') || '<p class="empty-state">No resort amenities listed.</p>'
            : (near.length ? rest : ranked.all).map(cardHtml).join('') ||
              '<p class="empty-state">No more suggestions in this filter.</p>'
        }</div>
      </div>
      <aside class="my-plan-panel">
        <h3>My plan <span class="count">${state.myPlan.length}</span></h3>
        ${
          !state.myPlan.length
            ? '<p class="hint">Tap Add on activity cards to build a custom day plan.</p>'
            : `<ul class="my-plan-list">${state.myPlan
                .map(
                  (p, i) =>
                    `<li><span>${escapeHtml(p.name)}</span>
                     <button type="button" class="btn-link" data-action="remove-from-plan" data-index="${i}" aria-label="Remove">Remove</button></li>`,
                )
                .join('')}</ul>
               <button type="button" class="btn btn-primary" data-action="build-from-picks">Build days from my picks</button>`
        }
      </aside>
    </div>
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

function renderBlockEntry(entry) {
  const text = typeof entry === 'string' ? entry : entry?.text || '';
  if (!text) return '';
  const meta = [];
  if (typeof entry === 'object' && entry.durationHours != null) meta.push(`~${entry.durationHours}h`);
  if (typeof entry === 'object' && entry.travelNote) meta.push(entry.travelNote);
  return `<li><span class="block-text">${escapeHtml(text)}</span>${
    meta.length ? ` <span class="block-meta">${escapeHtml(meta.join(' · '))}</span>` : ''
  }</li>`;
}

function renderDayBlocks(day) {
  const blocks = day.blocks;
  const slots = [
    ['morning', 'Morning'],
    ['afternoon', 'Afternoon'],
    ['evening', 'Evening'],
  ];
  if (blocks && slots.some(([k]) => (blocks[k] || []).length)) {
    return slots
      .map(([key, label]) => {
        const entries = blocks[key] || [];
        if (!entries.length) return '';
        return `<div class="day-block day-block-${key}">
          <h4 class="day-block-label">${label}</h4>
          <ul>${entries.map(renderBlockEntry).join('')}</ul>
        </div>`;
      })
      .join('');
  }
  return `<ul>${(day.items || []).map((i) => `<li>${escapeHtml(i)}</li>`).join('')}</ul>`;
}

function renderDay(day) {
  const resort = Boolean(day.resortDay || day.focus === 'resort');
  return `
    <article class="day-card ${resort ? 'day-card-resort' : ''}">
      <div class="day-top">
        <div>
          <div class="day-num">Day ${escapeHtml(String(day.day))}${resort ? ' <span class="resort-day-tag">Resort day</span>' : ''}</div>
          <h3>${escapeHtml(day.title)}</h3>
        </div>
        <span class="focus-chip ${resort ? 'focus-chip-resort' : ''}">${escapeHtml(
          resort ? 'resort' : day.pacing === 'rest' ? 'rest' : day.focus,
        )}</span>
      </div>
      <div class="day-blocks">${renderDayBlocks(day)}</div>
      ${renderRouteBox(day)}
      ${day.tips?.length ? `<p class="tips">${escapeHtml(day.tips.join(' · '))}</p>` : ''}
    </article>
  `;
}

function renderResortBalanceControls(dest) {
  const hotel = state.selectedHotel;
  if (!hotel || !isResortStay(hotel)) return '';
  const bal = state.resortBalance || 'balanced';
  const n = countResortDays({
    nights: state.prefs.nights,
    occasion: state.prefs.occasion,
    weights: state.prefs.weights,
    resortBalance: bal,
    isResort: true,
  });
  return `
    <div class="resort-balance print-hide" role="group" aria-label="Resort time balance">
      <p class="estimate-note">Stay: <strong>${escapeHtml(hotel.name)}</strong> · about <strong>${n}</strong> resort day${n === 1 ? '' : 's'} planned</p>
      <div class="chip-row">
        <button type="button" class="plan-tab ${bal === 'more_resort' ? 'is-active' : ''}" data-action="resort-balance" data-balance="more_resort">More resort time</button>
        <button type="button" class="plan-tab ${bal === 'balanced' ? 'is-active' : ''}" data-action="resort-balance" data-balance="balanced">Balanced</button>
        <button type="button" class="plan-tab ${bal === 'more_explore' ? 'is-active' : ''}" data-action="resort-balance" data-balance="more_explore">More exploring</button>
      </div>
    </div>
  `;
}

function rebuildItineraryForStay() {
  const dest = state.selected?.dest;
  if (!dest || !state.itinerary?.length) return;
  const prefs = {
    ...state.prefs,
    selectedHotel: state.selectedHotel,
    resortBalance: state.resortBalance || 'balanced',
  };
  // Preserve custom "My plan" days if user built from picks
  const custom = state.itinerary.some((d) => d.pacing === 'custom');
  if (custom) {
    state.itinerary = state.itinerary.map((d) => ({
      ...d,
      tips: [`Based at ${state.selectedHotel?.name || 'your stay'}.`, ...(d.tips || []).filter((t) => !/based at|start from/i.test(t))].slice(0, 4),
      stayName: state.selectedHotel?.name,
    }));
    return;
  }
  state.itinerary = buildItinerary(dest, prefs);
}

function renderRouteBox(day) {
  if (day.segment) {
    const s = day.segment;
    return `
      <div class="route-box">
        <h4>${escapeHtml(day.routeMeta?.name || 'Route')} — today’s segment</h4>
        <div class="route-meta">
          <span><strong>Start:</strong> ${escapeHtml(s.start)}</span>
          <span><strong>End:</strong> ${escapeHtml(s.end)}</span>
        </div>
        <div class="route-meta">
          <span>${escapeHtml(s.distanceMi)} mi</span>
          <span>${Number(s.elevationFt || 0).toLocaleString()} ft gain</span>
          ${day.routeMeta?.difficulty ? `<span>${escapeHtml(day.routeMeta.difficulty)}</span>` : ''}
        </div>
        <div class="route-meta">
          <span><strong>Sleep:</strong> ${escapeHtml(s.sleep)}</span>
        </div>
        ${s.notes ? `<p class="route-note">${escapeHtml(s.notes)}</p>` : ''}
      </div>
    `;
  }

  if (day.route) {
    const r = day.route;
    return `
      <div class="route-box">
        <h4>Route: ${escapeHtml(r.name)}</h4>
        <div class="route-meta">
          <span>${escapeHtml(r.distanceMi)} mi</span>
          <span>${Number(r.elevationFt || 0).toLocaleString()} ft gain</span>
          <span>${escapeHtml(r.difficulty)}</span>
        </div>
        <div class="route-meta">
          <span><strong>To:</strong> ${escapeHtml(r.transport.toTrailhead)}</span>
        </div>
        <div class="route-meta">
          <span><strong>From:</strong> ${escapeHtml(r.transport.fromTrailhead)}</span>
        </div>
      </div>
    `;
  }

  if (day.routeMeta?.kind === 'staging' && day.routeMeta.transport) {
    return `
      <div class="route-box">
        <h4>${escapeHtml(day.routeMeta.name)} — staging</h4>
        <div class="route-meta">
          <span><strong>Trailhead plan:</strong> ${escapeHtml(day.routeMeta.transport)}</span>
        </div>
      </div>
    `;
  }

  return '';
}

function readPrefsFromDom() {
  const val = (sel) => document.querySelector(sel)?.value;
  const budget = Math.max(0, Number(val('#budget') ?? val('#place-budget') ?? state.prefs.budget) || 0);
  const nights = Math.max(1, Math.min(14, Math.round(Number(val('#nights') ?? val('#place-nights') ?? state.prefs.nights) || 1)));
  const region = val('input[name="region"]:checked') || state.prefs.region;
  const homeAirport = normalizeAirportCode(val('#home-airport') ?? val('#place-home-airport') ?? state.prefs.homeAirport);
  const occasionRaw = String(val('#trip-occasion') ?? val('#place-occasion') ?? state.prefs.occasion ?? '').toLowerCase();
  const occasion = ['honeymoon', 'family', 'adventure', 'friends'].includes(occasionRaw) ? occasionRaw : null;
  const travelMode =
    val('input[name="travel-mode"]:checked') ||
    val('input[name="place-travel-mode"]:checked') ||
    state.prefs.travelMode ||
    'fly';
  const homeLabel = String(
    val('#home-location') ?? val('#place-home-location') ?? state.prefs.home?.label ?? DEFAULT_HOME.label,
  ).trim();
  const mpg = Math.max(8, Math.min(80, Number(val('#mpg') ?? val('#place-mpg') ?? state.prefs.mpg) || DEFAULT_MPG));
  const gasPrice = Math.max(0.5, Math.min(12, Number(val('#gas-price') ?? val('#place-gas-price') ?? state.prefs.gasPrice) || DEFAULT_GAS_PRICE));
  const maxDriveHours = Math.max(3, Math.min(24, Number(val('#max-drive') ?? val('#place-max-drive') ?? state.prefs.maxDriveHours) || 12));
  const weights = { ...state.prefs.weights };
  document.querySelectorAll('[data-weight]').forEach((el) => {
    weights[el.dataset.weight] = Number(el.value);
  });
  const prevHome = state.prefs.home || DEFAULT_HOME;
  const home = {
    ...prevHome,
    label: homeLabel || DEFAULT_HOME.label,
    lat: prevHome.lat ?? DEFAULT_HOME.lat,
    lon: prevHome.lon ?? DEFAULT_HOME.lon,
    nearAirport: prevHome.nearAirport || homeAirport || DEFAULT_HOME.nearAirport,
  };
  // If user picked a nearer airport from geocode, prefer it when fly mode
  const resolvedAirport =
    home.nearAirport && HOME_AIRPORTS[home.nearAirport]
      ? home.nearAirport
      : homeAirport;
  state.prefs = {
    budget,
    nights,
    region,
    homeAirport: resolvedAirport,
    occasion,
    weights,
    travelMode: ['fly', 'drive', 'either'].includes(travelMode) ? travelMode : 'fly',
    home,
    mpg,
    gasPrice,
    maxDriveHours,
  };
}

async function geocodeHomeFromInput(force = false) {
  const label = String(
    document.querySelector('#home-location')?.value ||
      document.querySelector('#place-home-location')?.value ||
      state.prefs.home?.label ||
      '',
  ).trim();
  if (!label) return state.prefs.home;
  if (
    !force &&
    state.prefs.home?.label === label &&
    state.prefs.home?.lat != null &&
    state.prefs.home?.source
  ) {
    return state.prefs.home;
  }
  try {
    const data = await geocodeHome(label);
    if (data?.home?.lat != null) {
      state.prefs.home = {
        label: data.home.label || label,
        lat: data.home.lat,
        lon: data.home.lon,
        nearAirport: data.home.nearAirport || state.prefs.homeAirport || 'IAH',
        source: data.home.source || 'nominatim',
      };
      if (data.home.nearAirport) {
        state.prefs.homeAirport = data.home.nearAirport;
        const sel = document.querySelector('#home-airport, #place-home-airport');
        if (sel) sel.value = data.home.nearAirport;
      }
      return state.prefs.home;
    }
  } catch (err) {
    console.warn('Home geocode failed', err);
  }
  return state.prefs.home;
}

let toastTimer = null;
function showToast(msg, ms = 2800) {
  document.querySelector('.toast')?.remove();
  const el = document.createElement('div');
  el.className = 'toast';
  el.setAttribute('role', 'status');
  el.textContent = msg;
  document.body.appendChild(el);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.remove(), ms);
}

async function runSearch() {
  readPrefsFromDom();
  await geocodeHomeFromInput(true);
  state.loading = true;
  state.loadingKind = 'discover';
  state.error = null;
  state.loadingMessage =
    state.prefs.travelMode === 'drive'
      ? `Finding places within ~${state.prefs.maxDriveHours || 12} hours of ${state.prefs.home?.label || 'home'}…`
      : 'Searching Wikidata for parks & heritage sites, then pulling Wikipedia photos and summaries…';
  state.step = 'loading';
  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });

  try {
    const discoverPrefs = {
      ...state.prefs,
      enforceMaxDrive: state.prefs.travelMode === 'drive',
    };
    const payload = await discoverDestinations(discoverPrefs);
    const pool = payload.destinations?.length ? payload.destinations : [];
    state.discoverMeta = payload.meta || null;
    state.results = rankDestinations(pool.length ? pool : DESTINATIONS, {
      ...state.prefs,
      enforceMaxDrive: state.prefs.travelMode === 'drive',
    });
    if (!state.results.length) {
      if (state.prefs.travelMode === 'drive') {
        state.results = rankDestinations(DESTINATIONS, state.prefs);
        state.error =
          'No places within your max drive hours — try raising the slider or switching to Either/Fly.';
      } else {
        state.results = rankDestinations(DESTINATIONS, state.prefs);
        state.error = 'Live discovery returned no matches for that filter — showing curated seeds.';
      }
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
  state.error = null;
  state.savedTripId = null;
  state.driveWarning = null;
  state.driveRoute = null;
  state.myPlan = [];
  state.planTab = 'itinerary';
  state.exploreCategory = 'all';
  state.selectedHotel = null;
  state.loadingKind = 'itinerary';
  state.loading = true;
  state.loadingMessage = item.dest.live
    ? `Pulling real trails and attractions for ${item.dest.name} from OpenStreetMap, Wikipedia, and Wikivoyage…`
    : `Building your ${item.dest.name} itinerary…`;
  state.step = 'loading';
  render();

  const home = state.prefs.home || DEFAULT_HOME;
  const mode = state.prefs.travelMode || 'fly';

  await geocodeHomeFromInput();
  const homeNow = state.prefs.home || home;

  if (mode === 'drive') {
    const check = isNotDrivable(item.dest, homeNow);
    if (!check.ok) {
      state.driveWarning = check.reason;
      state.loading = false;
      state.selected = item;
      state.itinerary = [];
      setStep('itinerary');
      return;
    }
    state.loadingMessage = `Estimating drive from ${homeNow.label} to ${item.dest.name}…`;
    render();
    const drive = await fetchDriveRoute(homeNow, item.dest);
    if (drive.notDrivable) {
      state.driveWarning = drive.reason;
      state.loading = false;
      setStep('itinerary');
      return;
    }
    state.driveRoute = drive.route;
  } else if (mode === 'either') {
    const check = isNotDrivable(item.dest, homeNow);
    if (check.ok) {
      const drive = await fetchDriveRoute(homeNow, item.dest);
      if (drive.ok) state.driveRoute = drive.route;
    }
  }

  // Rank stays against the dollar budget before AI so the prompt and cost use the chosen hotel.
  state.selected = { ...item, dest: ensureStayOptions(item.dest, { force: true }) };
  ensureSelectedHotel(state.selected.dest);

  let itinerary = buildItinerary(state.selected.dest, {
    ...state.prefs,
    selectedHotel: state.selectedHotel,
    resortBalance: state.resortBalance || 'balanced',
  });

  try {
    const grounded = await fetchAiItinerary(state.selected.dest, {
      ...state.prefs,
      selectedHotel: state.selectedHotel,
      resortBalance: state.resortBalance || 'balanced',
    });
    if (grounded?.destination) {
      const priorStays = state.selected.dest.stayOptions;
      const priorDefault = state.selected.dest.defaultHotel;
      state.selected = {
        ...state.selected,
        dest: {
          ...state.selected.dest,
          ...grounded.destination,
          // Keep budget-ranked stays from the client when the API omits labels.
          stayOptions: grounded.destination.stayOptions?.some((h) => h.bestFit)
            ? grounded.destination.stayOptions
            : priorStays || grounded.destination.stayOptions,
          defaultHotel: grounded.destination.defaultHotel || priorDefault,
          lodgingTopOfMarket:
            grounded.destination.lodgingTopOfMarket ?? state.selected.dest.lodgingTopOfMarket,
          lodgingAllowance:
            grounded.destination.lodgingAllowance ?? state.selected.dest.lodgingAllowance,
        },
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
    state.routeNote = grounded?.noVerifiedRouteNote || null;
    if (grounded?.aiError) console.warn('AI itinerary unavailable', grounded.aiError);
  } catch (err) {
    console.warn('Grounded itinerary failed, using local draft', err);
    state.error = `We couldn’t reach the itinerary service (${err.message}). Showing a draft plan.`;
  }

  state.selected.dest = ensureStayOptions(state.selected.dest, { force: !state.selected.dest.stayOptions?.some((h) => h.bestFit) });
  ensureSelectedHotel(state.selected.dest);

  // Shape days around the chosen stay (preserves AI wording on non-resort days when possible).
  if (state.selectedHotel) {
    const shaped = applyStayAwareItinerary(itinerary, state.selected.dest, {
      ...state.prefs,
      selectedHotel: state.selectedHotel,
      resortBalance: state.resortBalance || 'balanced',
    }, state.selectedHotel);
    itinerary = attachMapStops(state.selected.dest, shaped);
  }

  const cost = estimateTripCost(state.selected.dest, state.prefs.nights, costOptsFromPrefs());
  state.selected.cost = cost;

  // Replace day 1 + last day with drive days (keeps nights+1 length)
  const useDriveDays =
    mode === 'drive' || (mode === 'either' && cost.recommendedMode === 'drive' && cost.mode === 'drive');
  if (useDriveDays && state.driveRoute) {
    let roadStops = suggestRoadTripStops(homeNow, state.selected.dest, state.driveRoute.durationHours, {
      geometry: state.driveRoute.geometry,
    });
    try {
      const resolved = await fetchDriveStops({
        home: homeNow,
        dest: state.selected.dest,
        route: state.driveRoute,
      });
      if (resolved?.stops?.length) roadStops = resolved.stops;
    } catch (err) {
      console.warn('Drive stop towns unavailable', err);
    }
    itinerary = wrapItineraryWithDriveDays(
      itinerary,
      state.selected.dest,
      { ...cost, ...state.driveRoute, homeLabel: homeNow.label },
      roadStops,
    );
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
        curatedId: s.curatedId,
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
    state.placeSearch.suggestions = (data.suggestions || []).slice(0, 5);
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

function openPlace(dest, suggested) {
  const homeAirport = normalizeAirportCode(state.prefs.homeAirport);
  const s = suggestPrefsForDestination(dest, state.prefs.nights, homeAirport);
  state.planMode = 'place';
  state.prefs = {
    ...state.prefs,
    nights: s.prefs.nights,
    budget: s.prefs.budget,
    region: s.prefs.region,
    homeAirport,
    weights: { ...s.prefs.weights },
  };
  state.lookup = { dest, suggested: s || suggested, autoBudget: true };
  setStep('lookup');
}

async function resolveLookup({ query, wikiTitle, kind, qid, curatedId } = {}) {
  const q = (wikiTitle || query || state.placeSearch.query || '').trim();
  if (!q) return;
  clearTimeout(suggestTimer);
  state.planMode = 'place';
  state.placeSearch.open = false;
  state.placeSearch.loading = false;
  state.placeSearch.error = null;
  state.loading = true;
  state.loadingKind = 'lookup';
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
      curatedId: curatedId || undefined,
      nights: state.prefs.nights,
      homeAirport: state.prefs.homeAirport,
      resolve: true,
    });
    if (!data.destination) {
      state.lookup = null;
      state.placeSearch.error = data.error || 'No matching place found';
      state.placeSearch.suggestions = (data.suggestions || []).slice(0, 5);
      state.placeSearch.open = Boolean(data.suggestions?.length);
      state.placeSearch.query = q;
      state.loading = false;
      setStep('lookup');
      return;
    }
    state.placeSearch.query = data.destination.name;
    state.placeSearch.suggestions = [];
    state.loading = false;
    openPlace(data.destination, data.suggested);
  } catch (err) {
    state.loading = false;
    state.lookup = null;
    state.placeSearch.error = err.message || 'Lookup failed';
    setStep('lookup');
  }
}

async function generatePlaceFirstItinerary() {
  const dest = state.lookup?.dest;
  if (!dest) return;
  readPrefsFromDom();
  await geocodeHomeFromInput(true);
  state.lookup.autoBudget = false;
  state.prefs.region = 'ANY';
  const scored = scoreDestination(dest, state.prefs);
  if (!scored) {
    showToast('This place isn’t reachable with your current Drive settings.');
    return;
  }
  const item = { dest, ...scored };
  state.results = [item];
  await buildItineraryForItem(item);
}

function openFeaturedPlace(id) {
  const dest = DESTINATIONS.find((d) => d.id === id);
  if (dest) openPlace(dest);
}

function showTrip(trip, { savedId = null } = {}) {
  state.prefs = {
    ...state.prefs,
    ...trip.prefs,
    homeAirport: normalizeAirportCode(trip.prefs?.homeAirport),
    weights: { ...state.prefs.weights, ...(trip.prefs?.weights || {}) },
    home: { ...DEFAULT_HOME, ...(trip.prefs?.home || {}) },
    travelMode: trip.prefs?.travelMode || state.prefs.travelMode || 'fly',
    mpg: trip.prefs?.mpg || state.prefs.mpg,
    gasPrice: trip.prefs?.gasPrice || state.prefs.gasPrice,
    maxDriveHours: trip.prefs?.maxDriveHours || state.prefs.maxDriveHours,
  };
  const dest = DESTINATIONS.find((d) => d.id === trip.dest.id) || trip.dest;
  const scored = scoreDestination(dest, { ...state.prefs, region: 'ANY' }) || {
    match: trip.match || 50,
    cost: trip.cost,
  };
  state.selected = { dest, ...scored, match: trip.match || scored.match };
  state.itinerary = trip.itinerary || [];
  state.myPlan = Array.isArray(trip.myPlan) ? trip.myPlan : [];
  state.planTab = 'itinerary';
  state.results = [state.selected];
  state.aiUsed = Boolean(trip.aiUsed);
  state.routeNote = null;
  state.error = null;
  state.driveWarning = null;
  state.savedTripId = savedId;
  state.planMode = 'place';
  state.lookup = { dest, suggested: suggestPrefsForDestination(dest, state.prefs.nights, state.prefs.homeAirport) };
  state.step = 'itinerary';
}

function restoreShareIfPresent() {
  const shared = decodeShareHash(location.hash);
  if (shared) showTrip(shared);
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
    totalEl.textContent = sum > 0
      ? 'Shares are normalized to 100%. Higher weights get more days in your itinerary.'
      : 'All sliders are at zero, so interests will be weighted evenly.';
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

function currentTrip() {
  return {
    dest: state.selected.dest,
    prefs: state.prefs,
    itinerary: state.itinerary,
    match: state.selected.match,
    cost: state.selected.cost,
    aiUsed: state.aiUsed,
    myPlan: state.myPlan,
  };
}

function findExploreCard(id) {
  if (state._exploreCards?.length) {
    const hit = state._exploreCards.find((c) => c.id === id);
    if (hit) return hit;
  }
  const dest = state.selected?.dest;
  if (!dest) return null;
  const resortHit = buildResortActivityCards(state.selectedHotel).find((c) => c.id === id);
  if (resortHit) return resortHit;
  const meta = dest.attractionMeta || {};
  const features = Object.entries(meta).map(([name, p]) => ({
    name,
    lat: p.lat,
    lon: p.lon,
    type: p.kind || p.category,
    description: p.description,
    image: p.image || p.thumbnail,
    source: p.source || 'poi',
  }));
  return (
    buildActivityCards(dest, {
      features,
      weights: state.prefs.weights,
      attractionMeta: meta,
    }).find((c) => c.id === id) || null
  );
}

const actions = {
  home: () => setStep('home'),
  'mode-discover': () => {
    readPrefsFromDom();
    state.planMode = 'discover';
    if (state.step === 'home') render();
    else setStep('prefs');
  },
  'mode-place': () => {
    readPrefsFromDom();
    state.planMode = 'place';
    if (state.step === 'home') render();
    else if (state.step !== 'lookup') setStep('lookup');
  },
  start: () => {
    state.planMode = 'discover';
    setStep('prefs');
  },
  'start-outdoors': () => {
    state.planMode = 'discover';
    state.prefs = {
      ...state.prefs,
      budget: 2200,
      region: 'US',
      nights: 4,
      homeAirport: state.prefs.homeAirport || 'IAH',
      occasion: null,
      weights: { sightseeing: 10, hiking: 25, outdoors: 35, city: 10, backpacking: 20, beach: 0 },
    };
    setStep('prefs');
  },
  'switch-to-fly': () => {
    state.prefs.travelMode = 'fly';
    state.driveWarning = null;
    render();
  },
  'tab-itinerary': () => {
    state.planTab = 'itinerary';
    render();
  },
  'tab-explore': () => {
    state.planTab = 'explore';
    render();
  },
  'explore-cat': (el) => {
    state.exploreCategory = el.dataset.cat || 'all';
    render();
  },
  'select-hotel': (el) => {
    const id = el.dataset.id;
    const hotels = state.selected?.dest?.stayOptions || [];
    const hotel = hotels.find((h) => h.id === id);
    if (!hotel) return;
    state.selectedHotel = hotel;
    if (state.selected?.dest) {
      state.selected.dest = {
        ...state.selected.dest,
        nightlyLodging: hotel.nightly,
        lodgingAllInclusive: Boolean(hotel.allInclusive),
        dailyFood: hotel.allInclusive ? 0 : state.selected.dest.dailyFood,
        selectedHotelName: hotel.name,
      };
    }
    rebuildItineraryForStay();
    if (state.selected) {
      state.selected.cost = estimateTripCost(
        state.selected.dest,
        state.prefs.nights,
        costOptsFromPrefs(),
      );
    }
    render();
  },
  'resort-balance': (el) => {
    const bal = el.dataset.balance || 'balanced';
    if (!['more_resort', 'balanced', 'more_explore'].includes(bal)) return;
    state.resortBalance = bal;
    rebuildItineraryForStay();
    render();
  },
  'add-to-plan': (el) => {
    const card = findExploreCard(el.dataset.id);
    if (!card) return;
    if (state.myPlan.some((p) => p.id === card.id)) return;
    state.myPlan = [...state.myPlan, card];
    render();
  },
  'remove-from-plan': (el) => {
    const i = Number(el.dataset.index);
    state.myPlan = state.myPlan.filter((_, idx) => idx !== i);
    render();
  },
  'build-from-picks': () => {
    if (!state.myPlan.length || !state.selected?.dest) return;
    const days = clusterPicksIntoDays(state.myPlan, state.prefs.nights);
    // Keep drive wrap if present
    const existing = state.itinerary || [];
    const driveOut = existing.find((d) => d.routeMeta?.kind === 'drive' && /drive to/i.test(d.title || ''));
    const driveBack = existing.find((d) => d.routeMeta?.kind === 'drive' && /drive home/i.test(d.title || ''));
    let built = days;
    if (driveOut && driveBack) {
      built = wrapItineraryWithDriveDays(days, state.selected.dest, state.selected.cost || {}, []);
      // restore richer drive day copy
      built[0] = { ...driveOut, day: 1 };
      built[built.length - 1] = { ...driveBack, day: built.length };
    }
    state.itinerary = built.map((d, i) => ({ ...d, day: i + 1 }));
    state.planTab = 'itinerary';
    showToast('Built days from your picks — check the map');
    render();
  },
  prefs: () => {
    state.planMode = 'discover';
    setStep('prefs');
  },
  search: () => runSearch(),
  results: () => setStep('results'),
  select: (el) => selectDestination(el.dataset.id),
  'featured-place': (el) => openFeaturedPlace(el.dataset.id),
  'my-trips': () => {
    state.trips = listTrips();
    setStep('trips');
  },
  'focus-search': () => {
    state.planMode = 'place';
    state.lookup = null;
    state.placeSearch = { query: '', suggestions: [], open: false, loading: false, error: null };
    setStep('lookup');
    document.querySelector('#place-search')?.focus();
  },
  'lookup-submit': () => resolveLookup({ query: state.placeSearch.query }),
  'lookup-pick': (el) => {
    const s = state.placeSearch.suggestions[Number(el.dataset.index)];
    if (!s) return;
    state.placeSearch.query = s.title || s.wikiTitle;
    resolveLookup({ wikiTitle: s.wikiTitle || s.title, kind: s.kind, qid: s.qid, curatedId: s.curatedId });
  },
  'reset-place-weights': () => {
    const dest = state.lookup?.dest;
    if (!dest) return;
    readPrefsFromDom();
    const suggested = suggestPrefsForDestination(dest, state.prefs.nights, state.prefs.homeAirport);
    state.prefs.weights = { ...suggested.prefs.weights };
    state.lookup = { ...state.lookup, suggested };
    render();
  },
  'place-generate': () => generatePlaceFirstItinerary(),
  'edit-place': () => setStep('lookup'),
  'retry-itinerary': () => buildItineraryForItem(state.selected),
  'save-trip': () => {
    if (!state.selected?.dest) return;
    try {
      const entry = saveTrip({ ...currentTrip(), id: state.savedTripId || undefined, name: state.selected.dest.name });
      state.savedTripId = entry.id;
      state.trips = listTrips();
      showToast(`Saved “${entry.name}” to My trips`);
    } catch {
      showToast('Could not save this trip. Browser storage may be full or disabled.');
    }
  },
  'share-trip': async () => {
    if (!state.selected?.dest) return;
    const trip = currentTrip();
    const url = shareUrlForTrip(trip);
    history.replaceState(null, '', encodeShareHash(trip));
    try {
      await navigator.clipboard.writeText(url);
      showToast('Share link copied');
    } catch {
      showToast('Copy the link from your address bar to share');
    }
  },
  'print-trip': () => window.print(),
  'open-trip': (el) => {
    const trip = getTrip(el.dataset.id);
    if (!trip) return;
    showTrip(trip, { savedId: trip.id });
    setStep('itinerary');
  },
  'delete-trip': (el) => {
    if (!window.confirm('Delete this saved trip?')) return;
    state.trips = deleteTrip(el.dataset.id);
    render();
  },
};

function bindEvents() {
  app.querySelectorAll('[data-action]').forEach((el) => {
    el.addEventListener('click', () => actions[el.dataset.action]?.(el));
  });

  app.querySelectorAll('[data-weight]').forEach((el) => {
    el.addEventListener('input', () => {
      updateWeightLabels();
      readPrefsFromDom();
    });
  });

  document.querySelector('#nights')?.addEventListener('input', updateNightsHint);

  const placeNights = document.querySelector('#place-nights');
  placeNights?.addEventListener('input', () => {
    const n = Math.max(1, Math.min(14, Number(placeNights.value) || 1));
    const el = document.querySelector('[data-nights-days]');
    if (el) el.textContent = String(tripDayCount(n));
  });
  document.querySelector('#place-budget')?.addEventListener('input', () => {
    if (state.lookup) state.lookup.autoBudget = false;
  });

  document.querySelectorAll('[data-travel-mode]').forEach((el) => {
    el.addEventListener('change', () => {
      readPrefsFromDom();
      render();
    });
  });
  document.querySelectorAll('[data-max-drive]').forEach((el) => {
    el.addEventListener('input', () => {
      const label = document.querySelector('[data-max-drive-label]');
      if (label) label.textContent = el.value;
      readPrefsFromDom();
    });
  });

  for (const sel of ['#home-location', '#place-home-location']) {
    const el = document.querySelector(sel);
    el?.addEventListener('change', async () => {
      readPrefsFromDom();
      await geocodeHomeFromInput(true);
      updateLiveCost();
      // Reflect geocoded label
      if (state.prefs.home?.label && el) el.value = state.prefs.home.label;
    });
    el?.addEventListener('blur', async () => {
      readPrefsFromDom();
      await geocodeHomeFromInput(true);
      updateLiveCost();
    });
  }

  for (const sel of [
    '#place-nights',
    '#place-budget',
    '#place-home-airport',
    '#place-mpg',
    '#place-gas-price',
    '#mpg',
    '#gas-price',
  ]) {
    const el = document.querySelector(sel);
    el?.addEventListener('input', updateLiveCost);
    el?.addEventListener('change', updateLiveCost);
  }

  const searchInput = document.querySelector('#place-search');
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      state.placeSearch.query = e.target.value;
      clearTimeout(suggestTimer);
      suggestTimer = setTimeout(() => fetchSuggestions(state.placeSearch.query), 280);
    });
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        resolveLookup({ query: e.target.value });
      }
      if (e.key === 'Escape') {
        state.placeSearch.open = false;
        render();
      }
    });
  }
}

restoreShareIfPresent();
render();

window.addEventListener('hashchange', () => {
  if (location.hash.startsWith('#trip=')) {
    restoreShareIfPresent();
    render();
  }
});

if (import.meta.env.PROD && 'serviceWorker' in navigator && !window.Capacitor?.isNativePlatform?.()) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(assetUrl('sw.js'), { scope: import.meta.env.BASE_URL }).catch(() => {});
  });
}
