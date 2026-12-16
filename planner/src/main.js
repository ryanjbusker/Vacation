import './styles.css';
import { ACTIVITY_KEYS, DESTINATIONS } from './data/destinations.js';
import {
  rankDestinations,
  buildItinerary,
  formatMoney,
  normalizeWeights,
} from './lib/scoring.js';

const state = {
  step: 'home', // home | prefs | results | itinerary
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
};

const app = document.querySelector('#app');

function setStep(step) {
  state.step = step;
  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function attachImageFallback(img, fallbackUrl) {
  let triedFallback = false;
  img.addEventListener('error', () => {
    if (!triedFallback && fallbackUrl && img.src !== fallbackUrl) {
      triedFallback = true;
      img.classList.add('is-fallback');
      img.src = fallbackUrl;
      return;
    }
    // Final graceful placeholder
    img.style.display = 'none';
    const parent = img.parentElement;
    if (parent && !parent.querySelector('.img-placeholder')) {
      const ph = document.createElement('div');
      ph.className = 'img-placeholder';
      ph.setAttribute(
        'style',
        'position:absolute;inset:0;display:grid;place-items:center;background:linear-gradient(135deg,#d4ebe8,#f3d9c8);color:#0a4f52;font-weight:600;padding:1rem;text-align:center;',
      );
      ph.textContent = img.alt || 'Photo unavailable';
      parent.appendChild(ph);
    }
  });
}

function weightTotal() {
  return Object.values(state.prefs.weights).reduce((a, b) => a + Number(b || 0), 0);
}

function render() {
  app.innerHTML = `
    <div class="app-shell">
      ${state.step !== 'home' ? renderBrandBar() : ''}
      ${state.step === 'home' ? renderHome() : ''}
      ${state.step === 'prefs' ? renderPrefs() : ''}
      ${state.step === 'results' ? renderResults() : ''}
      ${state.step === 'itinerary' ? renderItinerary() : ''}
    </div>
  `;
  bindEvents();
  // Attach image fallbacks after DOM paint
  app.querySelectorAll('img[data-fallback]').forEach((img) => {
    attachImageFallback(img, img.dataset.fallback);
  });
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
            const cls =
              i === current ? 'active' : i < current ? 'done' : '';
            return `<span class="step-pill ${cls}">${s.label}</span>`;
          })
          .join('')}
      </nav>
    </header>
  `;
}

function renderHome() {
  return `
    <section class="panel active hero-panel" aria-label="Welcome">
      <div class="hero-inner">
        <p class="hero-brand">Wander<em>Weight</em></p>
        <p class="hero-lead">Tell us your budget, nights, and what matters most — we’ll rank real places and build a day-by-day plan.</p>
        <div class="hero-actions">
          <button class="btn btn-primary" type="button" data-action="start">Plan a trip</button>
          <button class="btn btn-ghost" type="button" data-action="start-outdoors">Try outdoors-heavy demo</button>
        </div>
      </div>
    </section>
  `;
}

function renderPrefs() {
  const { budget, region, nights, weights } = state.prefs;
  const total = weightTotal();
  const normalized = normalizeWeights(weights);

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
            <p class="hint">Used for cost estimates and backpacking route length.</p>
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
  return `
    <section class="panel active">
      <div class="section-head">
        <div>
          <h2>Recommended places</h2>
          <p>${results.length} matches for your weights, budget, and ${state.prefs.nights}-night trip. Costs are estimates.</p>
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
  return `
    <article class="dest-card" style="animation-delay:${index * 0.04}s">
      <div class="dest-media">
        <span class="match-badge"><strong>${match}%</strong> match</span>
        <img
          src="${dest.image}"
          data-fallback="${dest.imageFallback}"
          alt="${dest.name}"
          loading="eager"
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

  return `
    <section class="panel active">
      <div class="itinerary-hero">
        <img
          src="${dest.image}"
          data-fallback="${dest.imageFallback}"
          alt="${dest.name}"
        />
        <div class="overlay">
          <h2>${dest.name}</h2>
          <p>${dest.region} · ${prefs.nights} nights · ${match}% match</p>
        </div>
      </div>

      <div class="summary-strip">
        <div class="summary-item"><div class="label">Est. total</div><div class="value">${formatMoney(cost.total)}</div></div>
        <div class="summary-item"><div class="label">Lodging</div><div class="value">${formatMoney(cost.lodging)}</div></div>
        <div class="summary-item"><div class="label">Food</div><div class="value">${formatMoney(cost.food)}</div></div>
        <div class="summary-item"><div class="label">Activities + local transit</div><div class="value">${formatMoney(cost.activities + cost.transport)}</div></div>
      </div>

      <div class="section-head">
        <div>
          <h2>Day-by-day plan</h2>
          <p>Built from your activity weights${hasOutdoorRoutes(dest) ? ', including recommended routes and trailhead transport' : ''}.</p>
        </div>
        <div style="display:flex;gap:0.5rem;flex-wrap:wrap">
          <button class="btn btn-secondary" type="button" data-action="results">Other places</button>
          <button class="btn btn-secondary" type="button" data-action="prefs">New search</button>
        </div>
      </div>

      <div class="day-list">
        ${days.map(renderDay).join('')}
      </div>
      <p class="estimate-note">All costs are demo estimates for planning — not live quotes. Verify permits, shuttles, and conditions before you go.</p>
    </section>
  `;
}

function hasOutdoorRoutes(dest) {
  return (dest.routes || []).length > 0;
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
      ${
        day.route
          ? `<div class="route-box">
              <h4>Route: ${day.route.name}</h4>
              <div class="route-meta">
                <span>${day.route.distanceMi} mi</span>
                <span>${day.route.elevationFt.toLocaleString()} ft gain</span>
                <span>${day.route.difficulty}</span>
                ${day.route.nights ? `<span>${day.route.nights} trail nights</span>` : ''}
              </div>
              <div class="route-meta">
                <span><strong>To:</strong> ${day.route.transport.toTrailhead}</span>
              </div>
              <div class="route-meta">
                <span><strong>From:</strong> ${day.route.transport.fromTrailhead}</span>
              </div>
            </div>`
          : ''
      }
      ${day.tips?.length ? `<p class="tips">${day.tips.join(' · ')}</p>` : ''}
    </article>
  `;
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

function runSearch() {
  readPrefsFromDom();
  state.results = rankDestinations(DESTINATIONS, state.prefs);
  setStep('results');
}

function selectDestination(id) {
  const item = state.results.find((r) => r.dest.id === id);
  if (!item) return;
  state.selected = item;
  state.itinerary = buildItinerary(item.dest, state.prefs, item);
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
}

// Boot
render();
