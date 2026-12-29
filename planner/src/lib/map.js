/**
 * Leaflet day-stop map. Vanilla DOM mount — Capacitor WebView friendly.
 */
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

let activeMap = null;

function jitter(i, n) {
  const angle = (i / Math.max(n, 1)) * Math.PI * 2;
  const r = 0.018 + (i % 3) * 0.006;
  return { dLat: Math.sin(angle) * r, dLon: Math.cos(angle) * r };
}

export function destroyTripMap() {
  if (activeMap) {
    try {
      activeMap.remove();
    } catch {
      /* ignore */
    }
    activeMap = null;
  }
}

/**
 * @param {HTMLElement|string} el
 * @param {{ dest: object, itinerary: object[] }} opts
 */
export function mountTripMap(el, { dest, itinerary = [] } = {}) {
  destroyTripMap();
  const node = typeof el === 'string' ? document.querySelector(el) : el;
  if (!node) return null;

  const baseLat = Number(dest?.lat);
  const baseLon = Number(dest?.lon);
  const hasBase = Number.isFinite(baseLat) && Number.isFinite(baseLon);
  const center = hasBase ? [baseLat, baseLon] : [39.5, -98.35];

  const map = L.map(node, {
    scrollWheelZoom: false,
    attributionControl: true,
  }).setView(center, hasBase ? 10 : 4);

  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 18,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(map);

  const markers = [];
  const days = itinerary.length ? itinerary : [{ day: 1, title: dest?.name || 'Destination' }];

  days.forEach((day, i) => {
    const seg = day.segment;
    let lat = Number(seg?.lat ?? day.lat ?? dest?.lat);
    let lon = Number(seg?.lon ?? day.lon ?? dest?.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      if (!hasBase) return;
      const j = jitter(i, days.length);
      lat = baseLat + j.dLat;
      lon = baseLon + j.dLon;
    }
    const label = `Day ${day.day}: ${day.title || day.focus || 'Stop'}`;
    const m = L.circleMarker([lat, lon], {
      radius: 8,
      color: '#0a4f52',
      fillColor: '#0d6e6e',
      fillOpacity: 0.9,
      weight: 2,
    })
      .bindPopup(`<strong>${label}</strong>${seg ? `<br>${seg.start || ''} → ${seg.end || ''}` : ''}`)
      .addTo(map);
    markers.push(m);
  });

  if (markers.length > 1) {
    const group = L.featureGroup(markers);
    map.fitBounds(group.getBounds().pad(0.35));
  } else if (markers.length === 1) {
    map.setView(markers[0].getLatLng(), 11);
  }

  // Fix grey tiles when container was hidden during init
  setTimeout(() => map.invalidateSize(), 50);
  activeMap = map;
  return map;
}
