// ============================================================
//  PAPERFINDER — finds the sheet of paper in the camera picture, in the browser, ~10×/s.
//  (Classic script: app.js uses window.createPaperFinder. Everything else stays private.)
//  No server, no AI, no library: plain pixel work on a small (≈256 px wide) copy of the frame.
//
//  1. Table colour: median colour of a ring along the frame border (Lab colour space).
//     The paper is whatever clearly differs from the table (threshold chosen automatically, Otsu).
//  2. Hands are removed (skin colours), unless the paper itself is skin-coloured.
//  3. Small holes/specks are cleaned up, the picture is split into connected blobs.
//  4. The blob that is most paper-like wins: big enough, compact, not the whole table, close to
//     where the paper was last time — or the blob the user tapped.
//  5. Its outline is traced and simplified to a polygon; every corner is sharpened by intersecting
//     straight lines fitted to the two edges that meet there (blur and the cleanup round the corners).
//  6. Corners are smoothed over time so the drawing does not shake.
//  Output: polygon as [[y, x], ...] in 0-1000 units of the frame, or null when no paper is found.
// ============================================================
(function () {
"use strict";

// ---------- colour ----------
const LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) { const c = i / 255; LIN[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }
const fLab = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);

function toLab(data, n) {
  const L = new Float32Array(n), A = new Float32Array(n), B = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const r = LIN[data[j]], g = LIN[data[j + 1]], b = LIN[data[j + 2]];
    const x = fLab((r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047);
    const y = fLab(r * 0.2126 + g * 0.7152 + b * 0.0722);
    const z = fLab((r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883);
    L[i] = 116 * y - 16; A[i] = 500 * (x - y); B[i] = 200 * (y - z);
  }
  return { L, A, B };
}

function isSkinRGB(r, g, b) {
  const y = 0.299 * r + 0.587 * g + 0.114 * b;
  const cr = 128 + 0.5 * r - 0.4187 * g - 0.0813 * b;
  const cb = 128 - 0.1687 * r - 0.3313 * g + 0.5 * b;
  return y > 50 && cr >= 138 && cr <= 173 && cb >= 77 && cb <= 127;
}

function median(arr) {
  if (!arr.length) return 0;
  const s = Float32Array.from(arr).sort();
  return s[s.length >> 1];
}

// ---------- binary image helpers ----------
function dilate(m, w, h) {
  const o = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 0;
    for (let dy = -1; dy <= 1 && !v; dy++) { const yy = y + dy; if (yy < 0 || yy >= h) continue;
      for (let dx = -1; dx <= 1; dx++) { const xx = x + dx; if (xx >= 0 && xx < w && m[yy * w + xx]) { v = 1; break; } } }
    o[y * w + x] = v;
  }
  return o;
}
function erode(m, w, h) {
  const o = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 1;
    for (let dy = -1; dy <= 1 && v; dy++) { const yy = y + dy;
      for (let dx = -1; dx <= 1; dx++) { const xx = x + dx;
        if (yy < 0 || yy >= h || xx < 0 || xx >= w || !m[yy * w + xx]) { v = 0; break; } } }
    o[y * w + x] = v;
  }
  return o;
}

function otsu(values, bins = 128, max = 128) {
  const hist = new Float64Array(bins);
  for (const v of values) hist[Math.min(bins - 1, Math.max(0, Math.floor((v / max) * bins)))]++;
  const total = values.length;
  let sum = 0; for (let i = 0; i < bins; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = 0, th = 0;
  for (let i = 0; i < bins; i++) {
    wB += hist[i]; if (!wB) continue;
    const wF = total - wB; if (!wF) break;
    sumB += i * hist[i];
    const mB = sumB / wB, mF = (sum - sumB) / wF, between = wB * wF * (mB - mF) ** 2;
    if (between > best) { best = between; th = i; }
  }
  return ((th + 0.5) / bins) * max;
}

// ---------- outline ----------
// Moore-neighbour tracing of the outer boundary of the blob containing pixel `start` (top-most, left-most).
const DIRS = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]]; // clockwise (x right, y down)
function traceBoundary(lab, id, w, h, sx, sy) {
  const inside = (x, y) => x >= 0 && y >= 0 && x < w && y < h && lab[y * w + x] === id;
  const pts = [[sx, sy]];
  let cx = sx, cy = sy, dir = 0;                  // start as if we arrived moving east: first look north, then clockwise
  const maxSteps = 8 * w * h;
  for (let step = 0; step < maxSteps; step++) {
    let found = false;
    for (let k = 0; k < 8; k++) {
      const d = (dir + 6 + k) % 8;                 // start looking left of where we came from
      const nx = cx + DIRS[d][0], ny = cy + DIRS[d][1];
      if (inside(nx, ny)) { cx = nx; cy = ny; dir = d; found = true; break; }
    }
    if (!found) break;                              // single pixel
    if (cx === sx && cy === sy) break;
    pts.push([cx, cy]);
  }
  return pts;
}

// Douglas–Peucker on an open polyline (indices into pts)
function dp(pts, i0, i1, eps, keep) {
  const [x0, y0] = pts[i0], [x1, y1] = pts[i1];
  const dx = x1 - x0, dy = y1 - y0, L = Math.hypot(dx, dy) || 1;
  let best = -1, bi = -1;
  for (let i = i0 + 1; i < i1; i++) {
    const d = Math.abs(dy * (pts[i][0] - x0) - dx * (pts[i][1] - y0)) / L;
    if (d > best) { best = d; bi = i; }
  }
  if (best > eps) { dp(pts, i0, bi, eps, keep); keep.push(bi); dp(pts, bi, i1, eps, keep); }
}

function simplifyClosed(pts, eps) {
  const n = pts.length;
  if (n < 4) return pts.map((_, i) => i);
  // split at the point farthest from pts[0]
  let far = 0, fd = -1;
  for (let i = 1; i < n; i++) { const d = (pts[i][0] - pts[0][0]) ** 2 + (pts[i][1] - pts[0][1]) ** 2; if (d > fd) { fd = d; far = i; } }
  const ring = [...pts, pts[0]];
  const keep = [0];
  dp(ring, 0, far, eps, keep); keep.push(far); dp(ring, far, n, eps, keep);
  return keep.sort((a, b) => a - b).filter((v, i, a) => i === 0 || v !== a[i - 1]).filter((v) => v < n);
}

// Least-squares line through points: centre + unit direction (principal axis).
function fitLine(pts) {
  let mx = 0, my = 0;
  for (const p of pts) { mx += p[0]; my += p[1]; }
  mx /= pts.length; my /= pts.length;
  let sxx = 0, syy = 0, sxy = 0;
  for (const p of pts) { const dx = p[0] - mx, dy = p[1] - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
  const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  return { p: [mx, my], d: [Math.cos(ang), Math.sin(ang)] };
}

// Sharpen corners: fit a line to the middle 70% of each edge's outline points, intersect neighbours.
function refineCorners(contour, idx, peri) {
  const n = idx.length;
  if (n < 3) return idx.map((i) => contour[i].slice());
  const lines = [];
  for (let k = 0; k < n; k++) {
    const a = idx[k], b = idx[(k + 1) % n];
    const seg = [];
    const len = (b - a + contour.length) % contour.length;
    for (let t = Math.floor(len * 0.15); t <= Math.ceil(len * 0.85); t++) seg.push(contour[(a + t) % contour.length]);
    lines.push(seg.length >= 4 ? fitLine(seg) : null);
  }
  const out = [];
  for (let k = 0; k < n; k++) {
    const v = contour[idx[k]], l1 = lines[(k - 1 + n) % n], l2 = lines[k];
    let q = v;
    if (l1 && l2) {
      const den = l1.d[0] * l2.d[1] - l1.d[1] * l2.d[0];
      if (Math.abs(den) > 0.08) {                       // lines not (almost) parallel
        const wx = l2.p[0] - l1.p[0], wy = l2.p[1] - l1.p[1];
        const t = (wx * l2.d[1] - wy * l2.d[0]) / den;
        const c = [l1.p[0] + t * l1.d[0], l1.p[1] + t * l1.d[1]];
        if (Math.hypot(c[0] - v[0], c[1] - v[1]) < 0.06 * peri) q = c;   // only small corrections
      }
    }
    out.push([q[0], q[1]]);
  }
  return out;
}

// drop corners where the outline is nearly straight (angle close to 180°)
function dropFlat(poly) {
  let changed = true;
  while (changed && poly.length > 3) {
    changed = false;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[(i - 1 + poly.length) % poly.length], b = poly[i], c = poly[(i + 1) % poly.length];
      const v1 = [a[0] - b[0], a[1] - b[1]], v2 = [c[0] - b[0], c[1] - b[1]];
      const cos = (v1[0] * v2[0] + v1[1] * v2[1]) / ((Math.hypot(...v1) * Math.hypot(...v2)) || 1);
      if (cos < -0.985) { poly.splice(i, 1); changed = true; break; }   // > ~170°
    }
  }
  return poly;
}

// Binary mask of one blob inside its (padded) bounding box.
function blobMask(lab, c, w, h, pad) {
  const x0 = Math.max(0, c.x0 - pad), y0 = Math.max(0, c.y0 - pad), x1 = Math.min(w - 1, c.x1 + pad), y1 = Math.min(h - 1, c.y1 + pad);
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1, m = new Uint8Array(bw * bh);
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (lab[y * w + x] === c.id) m[(y - y0) * bw + (x - x0)] = 1;
  return { m, bw, bh, x0, y0 };
}

// Largest 4-connected part of a binary mask -> its pixel count and boundary pixels.
function largestPart(m, bw, bh) {
  const seen = new Int32Array(bw * bh), stack = new Int32Array(bw * bh);
  let bestId = 0, bestN = 0, id = 0;
  for (let i = 0; i < m.length; i++) {
    if (!m[i] || seen[i]) continue;
    id++; let sp = 0, n = 0; stack[sp++] = i; seen[i] = id;
    while (sp) {
      const p = stack[--sp], x = p % bw; n++;
      if (x > 0 && m[p - 1] && !seen[p - 1]) { seen[p - 1] = id; stack[sp++] = p - 1; }
      if (x < bw - 1 && m[p + 1] && !seen[p + 1]) { seen[p + 1] = id; stack[sp++] = p + 1; }
      if (p >= bw && m[p - bw] && !seen[p - bw]) { seen[p - bw] = id; stack[sp++] = p - bw; }
      if (p + bw < m.length && m[p + bw] && !seen[p + bw]) { seen[p + bw] = id; stack[sp++] = p + bw; }
    }
    if (n > bestN) { bestN = n; bestId = id; }
  }
  const pts = [];
  for (let i = 0; i < m.length; i++) {
    if (seen[i] !== bestId) continue;
    const x = i % bw, y = (i / bw) | 0;
    if (x === 0 || y === 0 || x === bw - 1 || y === bh - 1 || seen[i - 1] !== bestId || seen[i + 1] !== bestId || seen[i - bw] !== bestId || seen[i + bw] !== bestId) pts.push([x, y]);
  }
  return { n: bestN, pts };
}

// Convex hull (Andrew's monotone chain), counter-clockwise in screen coordinates.
function convexHull(points) {
  const p = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const q of p) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}

function polyArea(P) {
  let s = 0;
  for (let i = 0; i < P.length; i++) { const a = P[i], b = P[(i + 1) % P.length]; s += a[0] * b[1] - a[1] * b[0]; }
  return Math.abs(s) / 2;
}

// Shrink a convex polygon to fewer corners: repeatedly remove the edge whose removal (extending its two
// neighbouring edges until they meet) adds the least area. Returns { k: polygon } for every k reached.
function collapseToFewCorners(hull, kMin, kMax) {
  let P = hull.map((q) => q.slice());
  const out = {};
  if (P.length <= kMax) out[P.length] = P.map((q) => q.slice());
  while (P.length > kMin) {
    const n = P.length;
    let bestI = -1, bestCost = Infinity, bestX = null;
    for (let i = 0; i < n; i++) {
      const a = P[(i - 1 + n) % n], b = P[i], c = P[(i + 1) % n], d = P[(i + 2) % n];
      // lines a->b and d->c, extended past b and c
      const r = [b[0] - a[0], b[1] - a[1]], q = [c[0] - d[0], c[1] - d[1]];
      const den = r[0] * q[1] - r[1] * q[0];
      if (Math.abs(den) < 1e-9) continue;
      const t = ((c[0] - b[0]) * q[1] - (c[1] - b[1]) * q[0]) / den;
      const u = ((c[0] - b[0]) * r[1] - (c[1] - b[1]) * r[0]) / den;
      if (t < 0 || u < 0) continue;               // the extended edges would not meet outside: not allowed
      const X = [b[0] + t * r[0], b[1] + t * r[1]];
      const cost = Math.abs((c[0] - b[0]) * (X[1] - b[1]) - (c[1] - b[1]) * (X[0] - b[0])) / 2;
      if (cost < bestCost) { bestCost = cost; bestI = i; bestX = X; }
    }
    if (bestI < 0) break;
    const i2 = (bestI + 1) % n;
    P[bestI] = bestX;
    P.splice(i2, 1);
    if (P.length <= kMax) out[P.length] = P.map((q) => q.slice());
  }
  return out;
}

// The paper polygon for one blob: opening -> hull -> fewest corners. Pixels of the small frame.
function paperPolygon(lab, c, w, h) {
  const pad = 4;
  const { m, bw, bh, x0, y0 } = blobMask(lab, c, w, h, pad);
  // opening with a 7×7 square: removes attachments thinner than ~7 px (pens, cables) — corners come back below
  let o = m;
  for (let k = 0; k < 3; k++) o = erode(o, bw, bh);
  for (let k = 0; k < 3; k++) o = dilate(o, bw, bh);
  let part = largestPart(o, bw, bh);
  if (part.n < 0.4 * c.area) part = largestPart(m, bw, bh);   // very thin paper: do not lose it
  if (part.pts.length < 6) return null;
  const hull = convexHull(part.pts.map(([x, y]) => [x + x0, y + y0]));
  if (hull.length < 3) return null;
  const hullA = polyArea(hull);
  if (hullA < 20) return null;
  const fits = collapseToFewCorners(hull, 3, 8);
  // smallest k that is barely bigger than the hull (corner rounding from the cleanup costs a few %)
  let poly = null;
  for (let k = 3; k <= 8 && !poly; k++) if (fits[k] && polyArea(fits[k]) <= hullA * 1.06 + 12) poly = fits[k];
  if (!poly) poly = fits[8] || hull;
  // d) put every edge exactly on the paper's real border: fit a straight line to the original (uncleaned)
  //    border pixels along the middle of that edge, ignoring anything off the line (a touching pen), then
  //    intersect neighbouring edges -> sharp, accurate corners.
  const border = largestPart(m, bw, bh).pts.map(([x, y]) => [x + x0, y + y0]);
  return snapEdges(poly, border);
}

function snapEdges(poly, border) {
  const n = poly.length, lines = [];
  for (let i = 0; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n];
    const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
    if (L < 4) { lines.push(null); continue; }
    let line = { p: [a[0], a[1]], d: [dx / L, dy / L] };
    for (const tol of [3, 1.5]) {                 // two rounds: rough, then tight around the fitted line
      const pts = [];
      for (const q of border) {
        const t = ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / (L * L);
        if (t < 0.12 || t > 0.88) continue;       // stay away from the (rounded) corners
        const dist = Math.abs((q[0] - line.p[0]) * line.d[1] - (q[1] - line.p[1]) * line.d[0]);
        if (dist < tol) pts.push(q);
      }
      if (pts.length < 6) break;
      line = fitLine(pts);
    }
    lines.push(line);
  }
  const out = [];
  for (let i = 0; i < n; i++) {
    const l1 = lines[(i - 1 + n) % n], l2 = lines[i], v = poly[i];
    let q = v;
    if (l1 && l2) {
      const den = l1.d[0] * l2.d[1] - l1.d[1] * l2.d[0];
      if (Math.abs(den) > 0.05) {
        const wx = l2.p[0] - l1.p[0], wy = l2.p[1] - l1.p[1];
        const t = (wx * l2.d[1] - wy * l2.d[0]) / den;
        const c = [l1.p[0] + t * l1.d[0], l1.p[1] + t * l1.d[1]];
        if (Math.hypot(c[0] - v[0], c[1] - v[1]) < 10) q = c;
      }
    }
    out.push([q[0], q[1]]);
  }
  return out;
}

function pointInPoly(px, py, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// ---------- the detector ----------
function createPaperFinder() {
  let prev = null;        // { poly:[[x,y]...] (pixels of small frame), cx, cy, color:[L,a,b], w, h }
  let seed = null;        // {x, y} in 0..1 (user tapped the paper)
  let misses = 0;
  let holdSince = 0;
  const HOLD_MS = 1500;

  function setSeed(nx, ny) { seed = { x: nx, y: ny }; prev = null; }

  // frame: { data (RGBA), w, h }. Returns { polygon:[[y,x]...] 0-1000, shape, summary } or null.
  function detect(frame) {
    const { data, w, h } = frame, n = w * h;
    const { L, A, B } = toLab(data, n);

    // 1. table colour from the border ring (pixels of the last known paper are skipped)
    const ring = Math.max(2, Math.round(Math.min(w, h) * 0.05));
    const rl = [], ra = [], rb = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (x >= ring && x < w - ring && y >= ring && y < h - ring) continue;
      const i = y * w + x;
      rl.push(L[i]); ra.push(A[i]); rb.push(B[i]);
    }
    const bg = [median(rl), median(ra), median(rb)];

    // 2. difference from the table (lightness counts less: shadows mostly change lightness)
    const dist = new Float32Array(n);
    for (let i = 0; i < n; i++) dist[i] = Math.sqrt(0.5 * (L[i] - bg[0]) ** 2 + (A[i] - bg[1]) ** 2 + (B[i] - bg[2]) ** 2);
    const th = Math.min(40, Math.max(10, otsu(dist)));

    // 3-4. mask -> blobs -> the most paper-like blob. Hands (skin colours) are left out once the paper
    //      is known and is not skin-coloured itself.
    const segment = (excludeSkin) => {
      const mask0 = new Uint8Array(n);
      for (let i = 0, j = 0; i < n; i++, j += 4) {
        if (dist[i] <= th) continue;
        // shadow: same colour as the table, only darker -> not paper
        if (L[i] < bg[0] && Math.hypot(A[i] - bg[1], B[i] - bg[2]) < 7) continue;
        // black/grey objects (phones, keyboards, cables, black pens) are never the paper
        if (L[i] < 38 && Math.hypot(A[i], B[i]) < 14) continue;
        // hands: skin-coloured pixels that do NOT look like the paper (warm papers can look skin-like too)
      if (excludeSkin && isSkinRGB(data[j], data[j + 1], data[j + 2]) && labDist(i) > 18) continue;
        mask0[i] = 1;
      }
      // 3. clean up: close small gaps, then remove specks
      let m = erode(dilate(dilate(mask0, w, h), w, h), w, h);
      m = erode(m, w, h); m = erode(m, w, h); m = dilate(dilate(m, w, h), w, h);

      // connected blobs (4-neighbour flood fill)
      const lab = new Int32Array(n);
      const comps = [];
      const stack = new Int32Array(n);
      let next = 0;
      for (let i = 0; i < n; i++) {
        if (!m[i] || lab[i]) continue;
        next++;
        let sp = 0; stack[sp++] = i; lab[i] = next;
        let area = 0, sx = 0, sy = 0, x0 = w, y0 = h, x1 = 0, y1 = 0, first = i;
        while (sp) {
          const p = stack[--sp], px = p % w, py = (p / w) | 0;
          area++; sx += px; sy += py;
          if (px < x0) x0 = px; if (px > x1) x1 = px; if (py < y0) y0 = py; if (py > y1) y1 = py;
          if (p < first) first = p;
          if (px > 0 && m[p - 1] && !lab[p - 1]) { lab[p - 1] = next; stack[sp++] = p - 1; }
          if (px < w - 1 && m[p + 1] && !lab[p + 1]) { lab[p + 1] = next; stack[sp++] = p + 1; }
          if (py > 0 && m[p - w] && !lab[p - w]) { lab[p - w] = next; stack[sp++] = p - w; }
          if (py < h - 1 && m[p + w] && !lab[p + w]) { lab[p + w] = next; stack[sp++] = p + w; }
        }
        comps.push({ id: next, area, cx: sx / area, cy: sy / area, x0, y0, x1, y1, first });
      }

      // 4. pick the most paper-like blob
      const target = seed ? { x: seed.x * w, y: seed.y * h } : prev ? { x: prev.cx, y: prev.cy } : { x: w / 2, y: h / 2 };
      const diag = Math.hypot(w, h);
      let best = null, bestScore = 0;
      for (const c of comps) {
        const frac = c.area / n;
        if (frac < 0.012 || frac > 0.8) continue;
        const touches = (c.x0 <= 1) + (c.y0 <= 1) + (c.x1 >= w - 2) + (c.y1 >= h - 2);
        if (touches >= 3) continue;
        const fill = c.area / ((c.x1 - c.x0 + 1) * (c.y1 - c.y0 + 1));     // compact shapes fill their box
        const d = Math.hypot(c.cx - target.x, c.cy - target.y) / diag;
        let score = frac * (0.4 + fill) / (1 + 6 * d) / (1 + touches);
        if (seed) {
          const sxp = Math.min(w - 1, Math.max(0, Math.round(seed.x * w))), syp = Math.min(h - 1, Math.max(0, Math.round(seed.y * h)));
          if (lab[syp * w + sxp] === c.id) score *= 20;
        }
        if (score > bestScore) { bestScore = score; best = c; }
      }
      return { lab, best };
    };
    // (only once the paper and its colour are known)
    const pc = prev && prev.color;
    const labDist = (i) => (pc ? Math.hypot(L[i] - pc[0], A[i] - pc[1], B[i] - pc[2]) : 999);
    const paperIsSkin = false;
    const { lab, best } = segment(!!pc);
    const diag = Math.hypot(w, h);
    if (!best) {
      if (++misses > 5) prev = null;               // lost it for a while: forget the old position
      return null;
    }
    // too little contrast with the table (e.g. white paper on a white desk): better nothing than a wrong outline
    let dsum = 0;
    for (let i = 0; i < n; i++) if (lab[i] === best.id) dsum += dist[i];
    if (dsum / best.area < 14) { if (++misses > 5) prev = null; return null; }
    misses = 0;

    // hands over the paper: the outline would follow the hand (or get a notch where it hides a corner),
    // so while hand-coloured pixels cover part of where the paper just was, keep the last clean outline.
    // (A hand can look just like a light wooden table, so colour alone is checked inside the old outline.)
    // The hold lasts at most HOLD_MS, so a real change of shape (a finished fold) is always taken over.
    if (prev && prev.poly && !paperIsSkin) {
      const pp = prev.poly;
      let x0 = w, y0 = h, x1 = 0, y1 = 0;
      for (const [x, y] of pp) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
      let covered = 0;
      for (let y = Math.max(0, Math.floor(y0)); y <= Math.min(h - 1, Math.ceil(y1)); y++)
        for (let x = Math.max(0, Math.floor(x0)); x <= Math.min(w - 1, Math.ceil(x1)); x++) {
          const i = y * w + x, j = i * 4;
          if (lab[i] === best.id) continue;
          if (!isSkinRGB(data[j], data[j + 1], data[j + 2]) || labDist(i) <= 18) continue;
          // only pixels clearly inside the old outline: paper edges blended with the table look skin-like
          const cx2 = x + 0.5, cy2 = y + 0.5;
          if (pointInPoly(cx2 - 2.5, cy2, pp) && pointInPoly(cx2 + 2.5, cy2, pp) && pointInPoly(cx2, cy2 - 2.5, pp) && pointInPoly(cx2, cy2 + 2.5, pp)) covered++;
        }
      const now = performance.now();
      // only when part of the paper disappeared (a moving paper keeps its size; a hidden corner does not)
      if (covered > Math.max(25, 0.02 * prev.area) && best.area < 0.97 * prev.area) {
        if (!holdSince) holdSince = now;
        if (now - holdSince < HOLD_MS) return result(pp, w, h, prev.area, true);
      } else holdSince = 0;
    }

    // 5. clean outline -> polygon with the FEWEST corners that still covers the paper
    //    a) cut off thin things stuck to the paper (pens, cables, crease shadows): morphological opening
    //    b) convex hull of what is left
    //    c) shrink the hull to 3, 4, 5… corners by extending its long edges until they meet; take the
    //       smallest corner count whose polygon is barely bigger than the hull (a triangle gives 3 corners,
    //       a square 4, and stray bumps cannot add corners).
    const poly0 = paperPolygon(lab, best, w, h);
    if (!poly0) return null;
    let poly = poly0;

    // 6. smooth over time when the shape is the same and only moved a little
    if (prev && prev.poly.length === poly.length) {
      let bestShift = 0, bestErr = Infinity;
      for (let s = 0; s < poly.length; s++) {
        let e = 0;
        for (let i = 0; i < poly.length; i++) { const a = poly[i], b = prev.poly[(i + s) % poly.length]; e += Math.hypot(a[0] - b[0], a[1] - b[1]); }
        if (e < bestErr) { bestErr = e; bestShift = s; }
      }
      // average only tiny differences (jitter); a corner that really moved is taken as it is (no lag)
      const jitter = 0.015 * diag;
      poly = poly.map((a, i) => {
        const b = prev.poly[(i + bestShift) % poly.length];
        return Math.hypot(a[0] - b[0], a[1] - b[1]) < jitter ? [b[0] * 0.5 + a[0] * 0.5, b[1] * 0.5 + a[1] * 0.5] : a;
      });
    }

    // paper colour (for the hand filter next time)
    // paper colour (average Lab), used next time to tell hands from paper
    let cl = 0, ca = 0, cb2 = 0, cnt = 0;
    for (let i = 0; i < n; i++) if (lab[i] === best.id) { cl += L[i]; ca += A[i]; cb2 += B[i]; cnt++; }
    const color = cnt ? [cl / cnt, ca / cnt, cb2 / cnt] : null;
    prev = { poly, cx: best.cx, cy: best.cy, color, area: best.area, w, h };
    if (seed) seed = null;                          // the tapped blob is now the tracked one
    return result(poly, w, h, best.area, false);
  }

  function result(poly, w, h, area, occluded) {
    const shape = poly.length === 3 ? "triangle" : poly.length === 4 ? "quadrilateral" : `${poly.length}-gon`;
    return {
      polygon: poly.map(([x, y]) => [Math.round((y / h) * 1000), Math.round((x / w) * 1000)]),
      shape,
      occluded,
      summary: `Local detector: paper outline is a ${shape} with ${poly.length} corners, ${Math.round((area / (w * h)) * 100)}% of the frame${occluded ? " (hands over it, last clean outline)" : ""}.`,
    };
  }

  return { detect, setSeed, reset: () => { prev = null; seed = null; holdSince = 0; } };
}

window.createPaperFinder = createPaperFinder;
})();
