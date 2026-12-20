// ============================================================
//  TRACKER — keeps the drawing glued to the paper between AI answers.
//
//  The AI answers 1-3 s after a frame was taken, and the paper moves while you fold.
//  When an answer arrives we look at the frame that was SENT: the AI's paper outline tells us
//  the paper's colour. Then, ~10× a second, we find the pixels of that colour in the live frame
//  and follow how far their centre has moved. Everything drawn on the paper is shifted by that.
//  If the paper colour is too close to the table colour, tracking turns itself off (no shift).
// ============================================================
import { drawFrame, viewSize } from "./camera.js";

const TW = 160;                              // tracking resolution (width)
const small = document.createElement("canvas");
const sctx = small.getContext("2d", { willReadFrequently: true });

let ref = null;                              // { color:[r,g,b], tol, cx, cy, count }  cx,cy in 0-1000
let offset = { dx: 0, dy: 0 };               // current shift in 0-1000 units
let lastUpdate = 0;

// Small copy of the current (rotated/mirrored) frame. Store it when a frame is sent to the AI.
export function captureSmall() {
  const [W, H] = viewSize();
  if (!W || !H) return null;
  const w = TW, h = Math.max(1, Math.round((TW * H) / W));
  if (small.width !== w || small.height !== h) { small.width = w; small.height = h; }
  drawFrame(sctx, w, h);
  return { w, h, data: sctx.getImageData(0, 0, w, h).data };
}

function inPoly(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a[1] > y) !== (b[1] > y) && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

const dist = (d, i, c) => Math.hypot(d[i] - c[0], d[i + 1] - c[1], d[i + 2] - c[2]);

function maskStats(frame, color, tol) {
  const { w, h, data } = frame;
  let n = 0, sx = 0, sy = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    if (dist(data, i, color) < tol) { n++; sx += x; sy += y; }
  }
  return n ? { count: n, cx: (sx / n / w) * 1000, cy: (sy / n / h) * 1000 } : { count: 0, cx: 0, cy: 0 };
}

// frame: from captureSmall() at send time; outline: [[y,x], ...] in 0-1000 (AI answer for that frame).
export function setReference(frame, outline) {
  offset = { dx: 0, dy: 0 };
  ref = null;
  if (!frame || !Array.isArray(outline) || outline.length < 3) return false;
  const { w, h, data } = frame;
  const poly = outline.map(([y, x]) => [(x / 1000) * w, (y / 1000) * h]);
  const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]);
  const pad = 4;
  const bx0 = Math.max(0, Math.min(...xs) - pad), bx1 = Math.min(w - 1, Math.max(...xs) + pad);
  const by0 = Math.max(0, Math.min(...ys) - pad), by1 = Math.min(h - 1, Math.max(...ys) + pad);
  const inC = [0, 0, 0], outC = [0, 0, 0];
  let nIn = 0, nOut = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    if (inPoly(x + 0.5, y + 0.5, poly)) { inC[0] += data[i]; inC[1] += data[i + 1]; inC[2] += data[i + 2]; nIn++; }
    else if (x < bx0 || x > bx1 || y < by0 || y > by1) { outC[0] += data[i]; outC[1] += data[i + 1]; outC[2] += data[i + 2]; nOut++; }
  }
  if (nIn < 30 || nOut < 30) return false;
  const pc = inC.map((v) => v / nIn), bc = outC.map((v) => v / nOut);
  const sep = Math.hypot(pc[0] - bc[0], pc[1] - bc[1], pc[2] - bc[2]);
  if (sep < 45) return false;                          // paper looks like the table: don't guess
  const tol = Math.max(25, Math.min(80, sep * 0.5));
  const st = maskStats(frame, pc, tol);
  if (st.count < nIn * 0.3) return false;
  ref = { color: pc, tol, cx: st.cx, cy: st.cy, count: st.count };
  return true;
}

// Call often (it limits itself to ~10×/s). Returns the current shift in 0-1000 units.
export function updateTracking(now = performance.now()) {
  if (!ref) return offset;
  if (now - lastUpdate < 100) return offset;   // (pass -Infinity to just read the current shift)
  lastUpdate = now;
  const f = captureSmall();
  if (!f) return offset;
  const st = maskStats(f, ref.color, ref.tol);
  // a hand over the paper or a lighting change: the colour area changes a lot -> keep the last shift
  if (st.count < ref.count * 0.5 || st.count > ref.count * 2) return offset;
  const tx = st.cx - ref.cx, ty = st.cy - ref.cy;
  offset = { dx: offset.dx * 0.5 + tx * 0.5, dy: offset.dy * 0.5 + ty * 0.5 };
  return offset;
}

export const getOffset = () => offset;
export const isTracking = () => !!ref;
export function resetTracking() { ref = null; offset = { dx: 0, dy: 0 }; }
