// Driving route through points in the given order, using an OSRM server.
// The public demo server takes a limited number of points per request, so long
// routes are split into overlapping chunks and stitched back together.
const CHUNK = 25;

export async function routeThrough(points, base, signal) {
  const root = String(base || 'https://router.project-osrm.org').replace(/\/+$/, '');
  let coords = [], distance = 0, duration = 0;
  const legs = [];
  for (let i = 0; i < points.length - 1; i += CHUNK - 1) {
    const seg = points.slice(i, i + CHUNK);
    const path = seg.map((p) => `${p.lon.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
    const r = await fetch(`${root}/route/v1/driving/${path}?overview=full&geometries=geojson&steps=false`, { signal });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.code !== 'Ok' || !j.routes?.length) throw new Error(j.message || `routing server answered ${r.status}`);
    const rt = j.routes[0];
    const c = rt.geometry.coordinates.map(([x, y]) => [y, x]);
    coords = coords.length ? coords.concat(c.slice(1)) : c;
    distance += rt.distance;
    duration += rt.duration;
    legs.push(...rt.legs.map((l) => ({ distance: l.distance, duration: l.duration })));
  }
  return { coords, distance, duration, legs, fallback: false };
}

// Straight lines between points, used when the routing server can't be reached.
export function straightLines(points) {
  const legs = [];
  let distance = 0;
  for (let i = 1; i < points.length; i++) {
    const d = haversine(points[i - 1], points[i]) * 1.3; // rough road factor
    legs.push({ distance: d, duration: null });
    distance += d;
  }
  return { coords: points.map((p) => [p.lat, p.lon]), distance, duration: null, legs, fallback: true };
}

function haversine(a, b) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
