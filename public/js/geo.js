// Great-circle geometry helpers.

const R_NM = 3440.065;
const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

export function hasCoords(ap) {
  return ap && Number.isFinite(ap.lat) && Number.isFinite(ap.lon);
}

export function gcDistanceNm(a, b) {
  if (!hasCoords(a) || !hasCoords(b)) return null;
  const p1 = rad(a.lat), p2 = rad(b.lat);
  const dp = p2 - p1, dl = rad(b.lon - a.lon);
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R_NM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Intermediate points along the great circle a->b, longitudes unwrapped for smooth drawing. */
export function gcPath(a, b, n = 64) {
  if (!hasCoords(a) || !hasCoords(b)) return [];
  const p1 = rad(a.lat), l1 = rad(a.lon), p2 = rad(b.lat), l2 = rad(b.lon);
  const d = 2 * Math.asin(Math.sqrt(Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin((l2 - l1) / 2) ** 2));
  if (d === 0) return [[a.lat, a.lon], [b.lat, b.lon]];
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const f = i / n;
    const A = Math.sin((1 - f) * d) / Math.sin(d);
    const B = Math.sin(f * d) / Math.sin(d);
    const x = A * Math.cos(p1) * Math.cos(l1) + B * Math.cos(p2) * Math.cos(l2);
    const y = A * Math.cos(p1) * Math.sin(l1) + B * Math.cos(p2) * Math.sin(l2);
    const z = A * Math.sin(p1) + B * Math.sin(p2);
    pts.push([deg(Math.atan2(z, Math.sqrt(x * x + y * y))), deg(Math.atan2(y, x))]);
  }
  return unwrap(pts);
}

/** Makes longitudes continuous so lines crossing the antimeridian draw correctly. */
export function unwrap(pts) {
  const out = [];
  let offset = 0;
  for (let i = 0; i < pts.length; i++) {
    const [lat, lon] = pts[i];
    if (i > 0) {
      const prev = pts[i - 1][1];
      const d = lon - prev;
      if (d > 180) offset -= 360;
      else if (d < -180) offset += 360;
    }
    out.push([lat, lon + offset]);
  }
  return out;
}
