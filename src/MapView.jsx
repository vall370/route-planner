import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { esc } from './lib/util.js';

// Kartverket's topographic map — the same map norgeskart.no shows.
// Layers: 'topo' (colour) and 'topograatone' (grey). Web Mercator tiles, zoom 0–18.
const tileUrl = (layer) => `https://cache.kartverket.no/v1/wmts/1.0.0/${layer}/default/webmercator/{z}/{y}/{x}.png`;
const ATTR =
  '© <a href="https://www.kartverket.no/" target="_blank" rel="noopener">Kartverket</a> · Route: <a href="https://project-osrm.org/" target="_blank" rel="noopener">OSRM</a> / <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>';

const pinIcon = (text, cls = '') =>
  L.divIcon({ className: 'pin-wrap', html: `<div class="pin ${cls}">${esc(text)}</div>`, iconSize: [32, 32], iconAnchor: [16, 16], popupAnchor: [0, -14] });

export default function MapView({ layer, start, stops, route, placing, onPick, focus, fitKey }) {
  const el = useRef(null);
  const map = useRef(null);
  const tiles = useRef(null);
  const marks = useRef(null);
  const line = useRef(null);
  const byId = useRef({});
  const pickRef = useRef(onPick);
  const placingRef = useRef(placing);
  pickRef.current = onPick;
  placingRef.current = placing;

  useEffect(() => {
    const m = L.map(el.current, { zoomSnap: 0.5, tap: true }).setView([64.6, 12.5], 5);
    m.attributionControl.setPrefix('<a href="https://leafletjs.com" target="_blank" rel="noopener">Leaflet</a>');
    line.current = L.layerGroup().addTo(m);
    marks.current = L.layerGroup().addTo(m);
    m.on('click', (e) => {
      if (placingRef.current) pickRef.current(e.latlng);
    });
    map.current = m;
    const ro = new ResizeObserver(() => m.invalidateSize());
    ro.observe(el.current);
    return () => {
      ro.disconnect();
      m.remove();
    };
  }, []);

  useEffect(() => {
    tiles.current?.remove();
    tiles.current = L.tileLayer(tileUrl(layer), { maxNativeZoom: 18, maxZoom: 19, attribution: ATTR }).addTo(map.current);
  }, [layer]);

  useEffect(() => {
    const g = marks.current;
    g.clearLayers();
    byId.current = {};
    if (start?.lat != null) {
      const mk = L.marker([start.lat, start.lon], { icon: pinIcon('S', 'start'), zIndexOffset: 1000 }).bindPopup(
        `<b>Start</b><br>${esc(start.label || start.address)}`
      );
      g.addLayer(mk);
      byId.current.start = mk;
    }
    stops.forEach((s) => {
      if (s.lat == null) return;
      const mk = L.marker([s.lat, s.lon], { icon: pinIcon(s.stop ?? '?', s.status === 'manual' ? 'manual' : '') }).bindPopup(
        `<b>${esc(s.stop ?? '?')} · ${esc(s.name || 'No name')}</b><br>${esc(s.label || s.address)}`
      );
      g.addLayer(mk);
      byId.current[s.id] = mk;
    });
  }, [start, stops]);

  useEffect(() => {
    const g = line.current;
    g.clearLayers();
    if (!route?.coords?.length) return;
    const dash = route.fallback ? '6 10' : null;
    L.polyline(route.coords, { color: '#ffffff', weight: 9, opacity: 0.9, interactive: false }).addTo(g);
    L.polyline(route.coords, { color: '#e0312b', weight: 5, opacity: 0.95, dashArray: dash, interactive: false }).addTo(g);
  }, [route]);

  useEffect(() => {
    if (!fitKey) return;
    const pts = Object.values(byId.current).map((mk) => mk.getLatLng());
    if (route?.coords?.length) pts.push(...route.coords);
    if (!pts.length) return;
    const b = L.latLngBounds(pts);
    if (pts.length === 1) map.current.setView(b.getCenter(), 15);
    else map.current.fitBounds(b, { padding: [36, 36], maxZoom: 16 });
  }, [fitKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!focus) return;
    const mk = byId.current[focus.id];
    if (!mk) return;
    map.current.flyTo(mk.getLatLng(), Math.max(map.current.getZoom(), 15), { duration: 0.6 });
    mk.openPopup();
  }, [focus]);

  return <div ref={el} className={'map' + (placing ? ' placing' : '')} />;
}
