// ============================================================
//  GEOMETRY — exact fold guidance on the paper.
//
//  A fold is always "move point GRAB onto point TARGET". Then:
//    • the crease is the perpendicular bisector of GRAB→TARGET,
//    • the part of the paper on GRAB's side of the crease is the flap that moves,
//    • the flap lands where it is mirrored across the crease.
//  Preset steps describe GRAB/TARGET with small expressions over keypoints the AI finds:
//    "label"                           a keypoint
//    { mid: [a, b] }                   midpoint
//    { center: [a, b, c, ...] }        average of points
//    { lerp: [a, b, t] }               a + t·(b − a)
//    { reflect: [p, a, b] }            p mirrored across line a–b
//    { swing: [pivot, point, toward] } point rotated around pivot until it points at `toward`
//    { rotate: [pivot, point, deg] }   point rotated around pivot by deg (+ = clockwise on screen)
//  All math is in canvas PIXELS (x and y scale differently in 0-1000 space).
// ============================================================
export const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
export const mul = (a, k) => ({ x: a.x * k, y: a.y * k });
export const dot = (a, b) => a.x * b.x + a.y * b.y;
export const len = (a) => Math.hypot(a.x, a.y);
export const lerp = (a, b, t) => add(a, mul(sub(b, a), t));
const cross = (a, b) => a.x * b.y - a.y * b.x;

// Mirror point P across the line through A and B.
export function reflect(p, a, b) {
  const d = sub(b, a), dd = dot(d, d);
  if (!(dd > 1e-9)) return null;
  const t = dot(sub(p, a), d) / dd;
  return sub(mul(add(a, mul(d, t)), 2), p);
}

// Foot of the perpendicular from P onto the line through A and B.
export function foot(p, a, b) {
  const d = sub(b, a), dd = dot(d, d);
  if (!(dd > 1e-9)) return null;
  return add(a, mul(d, dot(sub(p, a), d) / dd));
}

// Crease line of "fold P onto Q": midpoint m, unit direction d along the crease, unit normal n (from P toward Q).
export function creaseLine(p, q) {
  const v = sub(q, p), L = len(v);
  if (!(L > 1e-6)) return null;
  return { m: mul(add(p, q), 0.5), d: { x: -v.y / L, y: v.x / L }, n: { x: v.x / L, y: v.y / L } };
}

// Crease segment without a paper outline: halfLenFactor·|PQ| on each side of the midpoint.
export function creaseFromFold(p, q, halfLenFactor) {
  const c = creaseLine(p, q);
  if (!c) return null;
  const h = halfLenFactor * len(sub(q, p));
  return [add(c.m, mul(c.d, h)), sub(c.m, mul(c.d, h))];
}

// ---------- point expressions ----------
export function evalPoint(expr, kp) {
  if (expr == null || !kp) return null;
  if (typeof expr === "string") return kp[expr] || null;
  if (typeof expr !== "object" || Array.isArray(expr)) return null;
  const all = (arr) => {
    if (!Array.isArray(arr)) return null;
    const r = arr.map((e) => evalPoint(e, kp));
    return r.every(Boolean) ? r : null;
  };
  if (expr.mid) { const r = all(expr.mid); return r && r.length === 2 ? lerp(r[0], r[1], 0.5) : null; }
  if (expr.center) {
    const r = all(expr.center); if (!r || !r.length) return null;
    return mul(r.reduce(add, { x: 0, y: 0 }), 1 / r.length);
  }
  if (expr.lerp) { const r = all(expr.lerp.slice(0, 2)); return r ? lerp(r[0], r[1], Number(expr.lerp[2])) : null; }
  if (expr.reflect) { const r = all(expr.reflect); return r && r.length === 3 ? reflect(r[0], r[1], r[2]) : null; }
  if (expr.rotate) {
    const r = all(expr.rotate.slice(0, 2)); if (!r) return null;
    const [pivot, point] = r, a = (Number(expr.rotate[2]) * Math.PI) / 180, v = sub(point, pivot);
    return add(pivot, { x: v.x * Math.cos(a) - v.y * Math.sin(a), y: v.x * Math.sin(a) + v.y * Math.cos(a) });
  }
  if (expr.swing) {
    const r = all(expr.swing); if (!r || r.length !== 3) return null;
    const [pivot, point, toward] = r, dir = sub(toward, pivot), dl = len(dir);
    if (!(dl > 1e-6)) return null;
    return add(pivot, mul(dir, len(sub(point, pivot)) / dl));
  }
  return null;
}

// Keypoint labels used by an expression (or a list of moves).
export function labelsIn(expr, out = new Set()) {
  if (typeof expr === "string") out.add(expr);
  else if (Array.isArray(expr)) expr.forEach((e) => labelsIn(e, out));
  else if (expr && typeof expr === "object") Object.values(expr).forEach((v) => labelsIn(v, out));
  return out;
}

// moves: [{ grab, target, creaseLen? }] -> pixel moves, or null if a point is missing / degenerate.
export function computeMoves(moves, kp, minDist = 8) {
  if (!Array.isArray(moves) || !moves.length || !kp) return null;
  const out = [];
  for (const m of moves) {
    const grab = evalPoint(m.grab, kp), target = evalPoint(m.target, kp);
    if (!grab || !target || !(len(sub(target, grab)) >= minDist)) return null;
    out.push({ grab, target, creaseLen: m.creaseLen ?? 0.5 });
  }
  return out;
}

// ---------- polygons ----------
// Part of polygon `poly` where dot(p − m, n) · side ≥ 0 (Sutherland–Hodgman against one line).
export function clipHalfPlane(poly, m, n, side) {
  const f = (p) => dot(sub(p, m), n) * side;
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], fa = f(a), fb = f(b);
    if (fa >= 0) out.push(a);
    if ((fa >= 0) !== (fb >= 0)) out.push(lerp(a, b, fa / (fa - fb)));
  }
  return out.length >= 3 && Math.abs(polygonArea(out)) > 1 ? out : null;
}

// Where the infinite line (point m, direction d) crosses the polygon outline: the two outermost crossings.
export function lineThroughPolygon(poly, m, d) {
  const ts = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], e = sub(b, a);
    const den = cross(d, e);
    if (Math.abs(den) < 1e-9) continue;
    const w = sub(a, m);
    const t = cross(w, e) / den, u = cross(w, d) / den;
    if (u >= -1e-9 && u <= 1 + 1e-9) ts.push(t);
  }
  if (ts.length < 2) return null;
  const t0 = Math.min(...ts), t1 = Math.max(...ts);
  if (t1 - t0 < 1e-6) return null;
  return [add(m, mul(d, t0)), add(m, mul(d, t1))];
}

export function polygonArea(poly) {
  let s = 0;
  for (let i = 0; i < poly.length; i++) s += cross(poly[i], poly[(i + 1) % poly.length]);
  return s / 2;
}

export function centroid(poly) {
  return mul(poly.reduce(add, { x: 0, y: 0 }), 1 / poly.length);
}

export function pointInPolygon(p, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

// Everything needed to draw one fold on the paper.
//   outline (optional): paper outline polygon in pixels.
// Returns { grab, target, crease:[P,P], flap: polygon|null, landed: polygon|null, line } or null.
export function foldPlan(move, outline) {
  const c = creaseLine(move.grab, move.target);
  if (!c) return null;
  let crease = null, flap = null, landed = null;
  if (outline && outline.length >= 3) {
    crease = lineThroughPolygon(outline, c.m, c.d);
    // the flap is the part of the paper on GRAB's side of the crease (n points from GRAB to TARGET)
    flap = clipHalfPlane(outline, c.m, c.n, -1);
    if (flap) landed = flap.map((p) => reflect(p, add(c.m, c.d), c.m));
  }
  if (!crease) crease = creaseFromFold(move.grab, move.target, move.creaseLen ?? 0.5);
  return { grab: move.grab, target: move.target, crease, flap, landed, line: c };
}

// Where point p is while the flap turns over the crease: phase 0 = flat, 1 = folded flat on the other side.
// Seen from above, a flap rotating around the crease shrinks toward it by cos(angle).
export function foldStep(p, line, phase) {
  const f = foot(p, add(line.m, line.d), line.m);
  return add(f, mul(sub(p, f), Math.cos(Math.PI * phase)));
}

// ---------- keypoints from a detected paper outline ----------
// Named corners can be read straight off the paper's outline (polygon in pixels, y grows downward).
// Labels that cannot be read this way (e.g. "ears_meet") return undefined and come from the AI instead.
const PICK = {
  top_corner: (p) => -p.y, apex: (p) => -p.y,
  bottom_corner: (p) => p.y, bottom_point: (p) => p.y,
  left_corner: (p) => -p.x, left_shoulder: (p) => -p.x,
  right_corner: (p) => p.x, right_shoulder: (p) => p.x, right_tip: (p) => p.x,
  top_left: (p) => -(p.x + p.y), bottom_right: (p) => p.x + p.y,
  top_right: (p) => p.x - p.y, bottom_left: (p) => p.y - p.x,
};

export function deriveKeypoint(label, poly) {
  if (!poly || poly.length < 3) return undefined;
  if (label === "top_edge_mid") {               // middle of the flat top edge = between the two highest corners
    const s = [...poly].sort((a, b) => a.y - b.y);
    return lerp(s[0], s[1], 0.5);
  }
  if (label === "bottom_edge_left" || label === "bottom_edge_right") {   // ends of the flat bottom edge
    const s = [...poly].sort((a, b) => b.y - a.y).slice(0, 2).sort((a, b) => a.x - b.x);
    const p = label === "bottom_edge_left" ? s[0] : s[1];
    return { x: p.x, y: p.y };
  }
  const f = PICK[label];
  if (!f) return undefined;
  let best = poly[0], bv = f(poly[0]);
  for (const p of poly) { const v = f(p); if (v > bv) { bv = v; best = p; } }
  return { x: best.x, y: best.y };
}

export const derivableLabel = (label) => ["top_edge_mid", "bottom_edge_left", "bottom_edge_right"].includes(label) || label in PICK;
