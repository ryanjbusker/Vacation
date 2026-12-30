/**
 * Leaflet itinerary map. Only plots stops that have known coordinates.
 */
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

let activeMap = null;

const hasCoords = (p) => p?.lat != null && p?.lon != null && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lon));

function popup(title, body) {
  const el = document.createElement('div');
  const strong = document.createElement('strong');
  strong.textContent = title;
  el.appendChild(strong);
  if (body) {
    el.appendChild(document.createElement('br'));
    el.appendChild(document.createTextNode(body));
  }
  return el;
}

export function destroyTripMap() {
  if (activeMap) {
    activeMap.remove();
    activeMap = null;
  }
}

export function hasMapData(dest, itinerary = [], hotels = []) {
  return (
    hasCoords(dest) ||
    itinerary.some((d) => (d.stops || []).some(hasCoords)) ||
    (hotels || []).some(hasCoords)
  );
}

export function mountTripMap(el, { dest, itinerary = [], hotels = [], selectedHotelId = null } = {}) {
  destroyTripMap();
  const node = typeof el === 'string' ? document.querySelector(el) : el;
  if (!node || !hasMapData(dest, itinerary, hotels)) return null;

  const map = L.map(node, { scrollWheelZoom: false });
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 18,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);

  const bounds = [];
  const placed = new Map();

  for (const day of itinerary) {
    const stops = (day.stops || []).filter(hasCoords).map((s) => ({ ...s, ll: [Number(s.lat), Number(s.lon)] }));
    if (day.segment && stops.length > 1) {
      L.polyline(stops.map((s) => s.ll), { color: '#c45c26', weight: 4, opacity: 0.85 })
        .bindPopup(popup(`Day ${day.day}`, `${day.segment.start} → ${day.segment.end} (${day.segment.distanceMi} mi)`))
        .addTo(map);
    } else if (stops.length > 1) {
      L.polyline(stops.map((s) => s.ll), { color: '#0d6e6e', weight: 2, opacity: 0.6, dashArray: '4 6' }).addTo(map);
    }
    for (const s of stops) {
      const key = s.ll.join(',');
      bounds.push(s.ll);
      if (placed.has(key)) continue;
      const icon = L.divIcon({
        className: 'map-pin',
        html: `<span>${Number(day.day) || ''}</span>`,
        iconSize: [26, 26],
        iconAnchor: [13, 13],
      });
      placed.set(key, L.marker(s.ll, { icon, title: `Day ${day.day}: ${s.name}` })
        .bindPopup(popup(`Day ${day.day}: ${s.name}`, day.title))
        .addTo(map));
    }
  }

  if (!bounds.length && hasCoords(dest)) {
    const ll = [Number(dest.lat), Number(dest.lon)];
    L.circleMarker(ll, { radius: 9, color: '#0a4f52', fillColor: '#0d6e6e', fillOpacity: 0.9 })
      .bindPopup(popup(dest.name, dest.region))
      .addTo(map);
    bounds.push(ll);
  }

  for (const h of hotels || []) {
    if (!hasCoords(h)) continue;
    const ll = [Number(h.lat), Number(h.lon)];
    bounds.push(ll);
    const selected = selectedHotelId && h.id === selectedHotelId;
    L.circleMarker(ll, {
      radius: selected ? 10 : 7,
      color: selected ? '#8b4513' : '#5c4033',
      fillColor: selected ? '#c45c26' : '#a67c52',
      fillOpacity: 0.9,
      weight: selected ? 3 : 1,
    })
      .bindPopup(popup(h.name, `${h.area || 'Stay'} · ~$${h.nightly}/night`))
      .addTo(map);
  }

  if (bounds.length > 1) map.fitBounds(bounds, { padding: [30, 30], maxZoom: 14 });
  else if (bounds.length) map.setView(bounds[0], 11);

  setTimeout(() => activeMap === map && map.invalidateSize(), 60);
  activeMap = map;
  return map;
}
