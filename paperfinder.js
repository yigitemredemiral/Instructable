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

    const paperIsSkin = prev && prev.skin;
    const mask0 = new Uint8Array(n);
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      if (dist[i] <= th) continue;
      // shadow: same colour as the table, only darker -> not paper
      if (L[i] < bg[0] && Math.hypot(A[i] - bg[1], B[i] - bg[2]) < 7) continue;
      if (prev && !paperIsSkin && isSkinRGB(data[j], data[j + 1], data[j + 2])) continue;  // hands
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
          if (isSkinRGB(data[j], data[j + 1], data[j + 2]) && pointInPoly(x + 0.5, y + 0.5, pp)) covered++;
        }
      const now = performance.now();
      // only when part of the paper disappeared (a moving paper keeps its size; a hidden corner does not)
      if (covered > Math.max(25, 0.02 * prev.area) && best.area < 0.97 * prev.area) {
        if (!holdSince) holdSince = now;
        if (now - holdSince < HOLD_MS) return result(pp, w, h, prev.area, true);
      } else holdSince = 0;
    }

    // 5. outline -> polygon with sharp corners
    const sx = best.first % w, sy = (best.first / w) | 0;
    const contour = traceBoundary(lab, best.id, w, h, sx, sy);
    if (contour.length < 12) return null;
    let peri = 0;
    for (let i = 0; i < contour.length; i++) {
      const a = contour[i], b = contour[(i + 1) % contour.length];
      peri += Math.hypot(a[0] - b[0], a[1] - b[1]);
    }
    const idx = simplifyClosed(contour, Math.max(1.5, 0.025 * peri));
    if (idx.length < 3) return null;
    let poly = dropFlat(refineCorners(contour, idx, peri));
    if (poly.length > 12) poly = poly.filter((_, i) => i % Math.ceil(poly.length / 12) === 0);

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
    let cr = 0, cg = 0, cbv = 0, cnt = 0;
    for (let i = 0, j = 0; i < n; i++, j += 4) if (lab[i] === best.id && (i & 3) === 0) { cr += data[j]; cg += data[j + 1]; cbv += data[j + 2]; cnt++; }
    const skinPaper = cnt ? isSkinRGB(cr / cnt, cg / cnt, cbv / cnt) : false;
    prev = { poly, cx: best.cx, cy: best.cy, skin: skinPaper, area: best.area, w, h };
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
