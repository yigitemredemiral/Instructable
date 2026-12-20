// ============================================================
//  OVERLAY — what is drawn on top of the live video.
//
//  Paper tasks (origami presets, or an AI plan for folding paper):
//    • the paper the AI found is outlined (so you see it was recognised),
//    • the part that moves is coloured, a looping animation folds it over the crease,
//    • the place it lands is shown dashed, the crease is a dashed white line,
//    • "grab" dot and "here" ring, and the drawing follows the paper as it moves (js/tracker.js).
//    Exact preset steps use geometry (js/geometry.js); other paper steps use the AI's arrow.
//  Other tasks: the AI's boxes (cyan = move this, green = put it here, amber = wrong) + arrow.
//  Everything glides between updates and dims when it gets old.
// ============================================================
import { computeMoves, foldPlan, foldStep, centroid, deriveKeypoint } from "./geometry.js";
import { setReference, updateTracking, resetTracking, isTracking } from "./tracker.js";
import { getCV, polyCenter } from "./cv.js";
import { t } from "./i18n.js";

const KIND_COLOR = { target: "#22d3ee", destination: "#22c55e", warning: "#f59e0b" };
const GRAB = "#22d3ee", LAND = "#22c55e", FLAP_BACK = "#a78bfa";

let boxes = [];       // {cur:[y0,x0,y1,x1], tgt:[...], label, kind}
let arrow = null;     // {cur:[fy,fx,ty,tx], tgt:[...], label}
let kps = {};         // label -> {cur:[y,x], tgt:[y,x]}   (0-1000)
let outline = null;   // {cur:[[y,x],...], tgt:[[y,x],...]}
let step = null;      // current step object
let paper = false;    // paper-folding task?
let overlayAt = 0;
let aiCvRef = null;   // centre of the OpenCV paper outline in the frame the last AI answer was about

const c1000 = (n) => Math.max(0, Math.min(1000, Number(n) || 0));
const validPair = (p) => Array.isArray(p) && p.length === 2 && p.every((v) => Number.isFinite(Number(v)));

export function clearOverlay() {
  boxes = []; arrow = null; kps = {}; outline = null; overlayAt = 0; aiCvRef = null;
  resetTracking();
}

// Called on every step change (also clears everything).
export function setStepGuide(s, isPaper = false) {
  clearOverlay();
  step = s || null;
  paper = !!isPaper;
}

const neededLabels = () => (step && step.keypoints ? step.keypoints.map((k) => k.label) : []);

// fb: AI answer. sentFrame: small copy of the sent frame (colour tracker).
// cvAtSend: OpenCV detection at send time (if the Python server runs) — used to move AI points with the paper.
export function setOverlay(fb, sentFrame, cvAtSend = null) {
  // ---- boxes: match to the previous ones by KIND (not by array position) so they don't swap places
  const hs = (fb.highlights || []).filter((h) => Array.isArray(h.box_2d) && h.box_2d.length === 4).slice(0, 3);
  const prevByKind = {};
  boxes.forEach((b) => { (prevByKind[b.kind] ||= []).push(b); });
  boxes = hs.map((h) => {
    const [y0, x0, y1, x1] = h.box_2d.map(c1000);
    const tgt = [Math.min(y0, y1), Math.min(x0, x1), Math.max(y0, y1), Math.max(x0, x1)];
    const kind = KIND_COLOR[h.kind] ? h.kind : "target";
    const prev = prevByKind[kind] && prevByKind[kind].shift();
    return { cur: prev ? prev.cur : tgt.slice(), tgt, label: h.label || "", kind };
  });

  // ---- arrow
  const a = fb.arrow;
  if (a && validPair(a.from) && validPair(a.to)) {
    const tgt = [...a.from, ...a.to].map(c1000);
    arrow = { cur: arrow ? arrow.cur : tgt.slice(), tgt, label: a.label || "" };
  } else arrow = null;

  // ---- keypoints (only labels this step asked for). Missing ones keep their last position.
  const needs = neededLabels();
  if (needs.length && Array.isArray(fb.keypoints)) {
    for (const k of fb.keypoints) {
      if (!k || !needs.includes(k.label) || !validPair(k.point)) continue;
      const p = k.point.map(c1000);
      const old = kps[k.label];
      if (old) {
        const d = Math.hypot(p[0] - old.tgt[0], p[1] - old.tgt[1]);
        // close to the last answer -> average (less jitter); far -> the paper really moved, jump
        old.tgt = d < 80 ? [old.tgt[0] * 0.5 + p[0] * 0.5, old.tgt[1] * 0.5 + p[1] * 0.5] : p;
      } else kps[k.label] = { cur: p.slice(), tgt: p };
    }
  }

  // ---- paper outline + tracking reference
  if (paper) {
    const pts = Array.isArray(fb.outline) ? fb.outline.filter(validPair).map((p) => p.map(c1000)).slice(0, 16) : [];
    if (pts.length >= 3) {
      if (outline && outline.cur.length === pts.length) outline.tgt = pts;
      else outline = { cur: pts.map((p) => p.slice()), tgt: pts };
      if (!cvAtSend) setReference(sentFrame, pts);   // OpenCV follows the paper itself when it runs
    } else if (!cvAtSend) {
      resetTracking();
    }
    aiCvRef = cvAtSend ? polyCenter(cvAtSend.polygon) : null;
  }
  overlayAt = Date.now();
}

// Where the paper outline currently comes from: "cv" (OpenCV, live), "ai" (AI answer), "none"; null = not a paper task.
export function paperSource() {
  if (!paper) return null;
  if (getCV()) return "cv";
  return outline && overlayAt ? "ai" : "none";
}

// For tests/debugging: the fold plans currently on screen (pixels), or null.
export function currentPlans(W, H) {
  return buildScene(W, H, currentOffset(paper ? getCV() : null, false), paper ? getCV() : null).plans;
}

// Shift (0-1000 units) for points that came from the AI: how far the paper moved since that frame was sent.
function currentOffset(cv, update = true) {
  if (cv && aiCvRef) { const c = polyCenter(cv.polygon); return { dx: c.x - aiCvRef.x, dy: c.y - aiCvRef.y }; }
  if (paper && !cv && isTracking()) return update ? updateTracking() : updateTracking(-Infinity);
  return { dx: 0, dy: 0 };
}

function buildScene(W, H, off, cv) {
  const toPx = (p) => ({ x: ((p[1] + off.dx) / 1000) * W, y: ((p[0] + off.dy) / 1000) * H });
  const cvPx = cv ? cv.polygon.map((p) => ({ x: (p[1] / 1000) * W, y: (p[0] / 1000) * H })) : null;
  const outlinePx = cvPx || (outline ? outline.cur.map(toPx) : null);
  let moves = null;
  if (step && step.moves) {
    const px = {};
    for (const k of neededLabels()) {
      const d = cvPx ? deriveKeypoint(k, cvPx) : undefined;   // read the corner straight off the live outline…
      if (d) px[k] = d;
      else if (kps[k]) px[k] = toPx(kps[k].cur);              // …or use the point the AI found
    }
    moves = computeMoves(step.moves, px, Math.max(8, Math.min(W, H) * 0.02));
  } else if (paper && step && !step.action && arrow) {
    // no exact geometry for this step: use the AI's own arrow as "this point goes there"
    const [fy, fx, ty, tx] = arrow.cur;
    const g = toPx([fy, fx]), tg = toPx([ty, tx]);
    if (Math.hypot(tg.x - g.x, tg.y - g.y) > Math.min(W, H) * 0.02) moves = [{ grab: g, target: tg, creaseLen: 0.5 }];
  }
  const plans = moves ? moves.map((m) => foldPlan(m, outlinePx)).filter(Boolean) : null;
  return { outlinePx, plans: plans && plans.length ? plans : null };
}

export function drawOverlay(ctx, W, H, t0) {
  const cv = paper ? getCV() : null;
  if (!overlayAt && !cv) return;              // with OpenCV the guide shows even before the first AI answer
  const age = Date.now() - overlayAt;
  const fade = cv ? 1 : Math.max(0.3, Math.min(1, 1 - (age - 5000) / 5000)); // dims when stale
  const pulse = 0.65 + 0.35 * Math.sin(t0 / 220);
  const lw = Math.max(3, W / 220);
  const font = Math.max(14, Math.round(W / 42));
  const off = currentOffset(cv);

  // glide everything toward the latest answer
  for (const k of Object.values(kps)) for (let i = 0; i < 2; i++) k.cur[i] += (k.tgt[i] - k.cur[i]) * 0.25;
  if (outline) outline.cur.forEach((p, j) => { for (let i = 0; i < 2; i++) p[i] += (outline.tgt[j][i] - p[i]) * 0.25; });
  for (const b of boxes) for (let i = 0; i < 4; i++) b.cur[i] += (b.tgt[i] - b.cur[i]) * 0.2;
  if (arrow) for (let i = 0; i < 4; i++) arrow.cur[i] += (arrow.tgt[i] - arrow.cur[i]) * 0.2;

  const { outlinePx, plans } = buildScene(W, H, off, cv);
  const onPaper = paper && (outlinePx || plans);

  // AI boxes: on paper tasks only the "warning" ones (the fold drawing replaces the others)
  for (const b of boxes) {
    if (onPaper && b.kind !== "warning") continue;
    drawBox(ctx, b, W, H, fade, pulse, lw, font, paper ? off : { dx: 0, dy: 0 });
  }

  if (outlinePx) drawOutline(ctx, outlinePx, fade, lw);

  if (plans) {
    const phase = foldPhase(t0);
    for (const p of plans) drawFold(ctx, p, fade, pulse, lw, phase);
    for (const p of plans) drawGrabTarget(ctx, p, fade, pulse, lw, font);
  } else if (paper && step && step.action && outlinePx) {
    drawAction(ctx, step.action, centroid(outlinePx), outlinePx, fade, lw, font, t0);
  } else if (!onPaper && arrow) {
    drawArrow(ctx, arrow, W, H, fade, lw, font, t0);
  }

  if (paper && !outlinePx && !plans && !boxes.length) {
    ctx.save(); ctx.globalAlpha = 0.9;
    pillLabel(ctx, t("showPaper"), W / 2 - font * 8, H - font * 1.5, "#ffffff", font);
    ctx.restore();
  }
}

// 0 → 1 over 1.5 s (eased), hold folded for 0.9 s, repeat.
function foldPhase(t0) {
  const u = Math.min(1, (t0 % 2400) / 1500);
  return u * u * (3 - 2 * u);
}

function path(ctx, poly) {
  ctx.beginPath();
  poly.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  ctx.closePath();
}

function drawOutline(ctx, poly, fade, lw) {
  ctx.save();
  ctx.globalAlpha = fade * 0.06; ctx.fillStyle = "#ffffff";
  path(ctx, poly); ctx.fill();
  ctx.globalAlpha = fade;
  ctx.lineJoin = "round";
  ctx.strokeStyle = "rgba(0,0,0,.6)"; ctx.lineWidth = lw * 1.8; path(ctx, poly); ctx.stroke();
  ctx.strokeStyle = "#ffffff"; ctx.shadowColor = GRAB; ctx.shadowBlur = 14; ctx.lineWidth = lw * 0.8;
  path(ctx, poly); ctx.stroke();
  ctx.restore();
}

function drawFold(ctx, p, fade, pulse, lw, phase) {
  ctx.save();
  ctx.lineJoin = "round";
  if (p.flap && p.landed) {
    // where it will land: dashed green
    ctx.globalAlpha = fade * 0.18; ctx.fillStyle = LAND; path(ctx, p.landed); ctx.fill();
    ctx.globalAlpha = fade; ctx.setLineDash([lw * 2.5, lw * 2]); ctx.strokeStyle = LAND; ctx.lineWidth = lw * 0.9;
    path(ctx, p.landed); ctx.stroke(); ctx.setLineDash([]);
    // the part that moves: coloured
    ctx.globalAlpha = fade * (0.16 + 0.1 * pulse); ctx.fillStyle = GRAB; path(ctx, p.flap); ctx.fill();
    // the moving flap, folding over the crease
    const moving = p.flap.map((q) => foldStep(q, p.line, phase));
    ctx.globalAlpha = fade * 0.38; ctx.fillStyle = phase < 0.5 ? GRAB : FLAP_BACK;
    path(ctx, moving); ctx.fill();
    ctx.globalAlpha = fade; ctx.strokeStyle = "#ffffff"; ctx.lineWidth = lw * 0.6; path(ctx, moving); ctx.stroke();
  }
  // crease: dashed white with dark outline
  const [a, b] = p.crease;
  ctx.globalAlpha = fade; ctx.lineCap = "round"; ctx.setLineDash([lw * 3, lw * 2.5]);
  ctx.strokeStyle = "rgba(0,0,0,.6)"; ctx.lineWidth = lw * 1.6;
  ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
  ctx.strokeStyle = "#ffffff"; ctx.lineWidth = lw * 0.9;
  ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();
}

function drawGrabTarget(ctx, p, fade, pulse, lw, font) {
  const { grab, target } = p;
  ctx.save();
  ctx.globalAlpha = fade;
  // curved arrow grab -> target (bulges to one side so it reads as a fold)
  const dx = target.x - grab.x, dy = target.y - grab.y, d = Math.hypot(dx, dy) || 1;
  const cx = (grab.x + target.x) / 2 - (dy / d) * d * 0.25, cy = (grab.y + target.y) / 2 + (dx / d) * d * 0.25;
  const head = lw * 4.5, ang = Math.atan2(target.y - cy, target.x - cx);
  const ex = target.x - Math.cos(ang) * head * 0.8, ey = target.y - Math.sin(ang) * head * 0.8;
  ctx.lineCap = "round";
  ctx.strokeStyle = "rgba(0,0,0,.55)"; ctx.lineWidth = lw * 2.2;
  ctx.beginPath(); ctx.moveTo(grab.x, grab.y); ctx.quadraticCurveTo(cx, cy, ex, ey); ctx.stroke();
  ctx.strokeStyle = "#ffffff"; ctx.lineWidth = lw * 1.2;
  ctx.beginPath(); ctx.moveTo(grab.x, grab.y); ctx.quadraticCurveTo(cx, cy, ex, ey); ctx.stroke();
  ctx.fillStyle = "#ffffff";
  ctx.beginPath(); ctx.moveTo(target.x, target.y);
  ctx.lineTo(target.x - head * Math.cos(ang - 0.45), target.y - head * Math.sin(ang - 0.45));
  ctx.lineTo(target.x - head * Math.cos(ang + 0.45), target.y - head * Math.sin(ang + 0.45));
  ctx.closePath(); ctx.fill();
  // target ring
  const rT = lw * 5;
  ctx.strokeStyle = LAND; ctx.lineWidth = lw * 1.1;
  ctx.beginPath(); ctx.arc(target.x, target.y, rT, 0, Math.PI * 2); ctx.stroke();
  // grab dot (pulsing)
  const rG = lw * (2.6 + 1.1 * pulse);
  ctx.fillStyle = GRAB; ctx.shadowColor = GRAB; ctx.shadowBlur = 22 * pulse;
  ctx.beginPath(); ctx.arc(grab.x, grab.y, rG, 0, Math.PI * 2); ctx.fill();
  ctx.shadowBlur = 0; ctx.strokeStyle = "#ffffff"; ctx.lineWidth = lw * 0.6; ctx.stroke();
  pillLabel(ctx, t("grab"), grab.x + rG + 4, grab.y - rG, GRAB, font);
  pillLabel(ctx, t("here"), target.x + rT + 4, target.y - rT, LAND, font);
  ctx.restore();
}

function drawAction(ctx, action, c, poly, fade, lw, font, t0) {
  if (action !== "flip" && action !== "rotate") return;
  const xs = poly.map((p) => p.x), r = Math.max(30, (Math.max(...xs) - Math.min(...xs)) * 0.35);
  const sweep = 0.5 + 0.5 * Math.sin(t0 / 300);
  ctx.save();
  ctx.globalAlpha = fade;
  ctx.strokeStyle = "#ffffff"; ctx.fillStyle = "#ffffff"; ctx.lineWidth = lw * 1.3; ctx.lineCap = "round";
  ctx.shadowColor = GRAB; ctx.shadowBlur = 16;
  const a0 = action === "flip" ? Math.PI * 1.1 : 0, a1 = action === "flip" ? Math.PI * 1.9 : Math.PI * 1.5 * (0.4 + 0.6 * sweep);
  ctx.beginPath(); ctx.arc(c.x, c.y, r, a0, a1); ctx.stroke();
  const ex = c.x + r * Math.cos(a1), ey = c.y + r * Math.sin(a1), ang = a1 + Math.PI / 2, head = lw * 4.5;
  ctx.beginPath(); ctx.moveTo(ex, ey);
  ctx.lineTo(ex - head * Math.cos(ang - 0.45), ey - head * Math.sin(ang - 0.45));
  ctx.lineTo(ex - head * Math.cos(ang + 0.45), ey - head * Math.sin(ang + 0.45));
  ctx.closePath(); ctx.fill();
  ctx.shadowBlur = 0;
  pillLabel(ctx, t(action === "flip" ? "flipIt" : "rotateIt"), c.x - font * 3, c.y + font * 0.5, "#ffffff", font);
  ctx.restore();
}

function drawBox(ctx, b, W, H, fade, pulse, lw, font, off) {
  const sx = W / 1000, sy = H / 1000;
  const [y0, x0, y1, x1] = b.cur;
  const x = (x0 + off.dx) * sx, y = (y0 + off.dy) * sy, w = (x1 - x0) * sx, h = (y1 - y0) * sy;
  const col = KIND_COLOR[b.kind];
  ctx.save();
  ctx.globalAlpha = fade;
  ctx.strokeStyle = col; ctx.lineWidth = lw; ctx.shadowColor = col; ctx.shadowBlur = 25 * pulse;
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, lw * 3); else ctx.rect(x, y, w, h);
  ctx.stroke();
  ctx.globalAlpha = fade * 0.15 * pulse; ctx.fillStyle = col; ctx.fill();
  ctx.globalAlpha = fade; ctx.shadowBlur = 0;
  if (b.label) pillLabel(ctx, b.label, x, y < font * 1.8 ? y + h + font * 1.5 : y - font * 0.5, col, font);
  ctx.restore();
}

function drawArrow(ctx, a, W, H, fade, lw, font, t0) {
  const sx = W / 1000, sy = H / 1000;
  const [fy, fx, ty, tx] = a.cur;
  const ax = fx * sx, ay = fy * sy, bx = tx * sx, by = ty * sy;
  const ang = Math.atan2(by - ay, bx - ax), head = lw * 5;
  ctx.save();
  ctx.globalAlpha = fade;
  ctx.strokeStyle = ctx.fillStyle = "#ffffff"; ctx.shadowColor = "#22d3ee"; ctx.shadowBlur = 18;
  ctx.lineWidth = lw * 1.4; ctx.lineCap = "round";
  ctx.setLineDash([lw * 4, lw * 3]); ctx.lineDashOffset = -t0 / 25; // marching = direction of motion
  ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx - Math.cos(ang) * head * 0.8, by - Math.sin(ang) * head * 0.8); ctx.stroke();
  ctx.setLineDash([]);
  ctx.beginPath(); ctx.moveTo(bx, by);
  ctx.lineTo(bx - head * Math.cos(ang - 0.45), by - head * Math.sin(ang - 0.45));
  ctx.lineTo(bx - head * Math.cos(ang + 0.45), by - head * Math.sin(ang + 0.45));
  ctx.closePath(); ctx.fill();
  ctx.shadowBlur = 0;
  if (a.label) pillLabel(ctx, a.label, (ax + bx) / 2, (ay + by) / 2 - font * 0.6, "#ffffff", font);
  ctx.restore();
}

function pillLabel(ctx, text, x, y, col, font) {
  ctx.font = `800 ${font}px system-ui, sans-serif`;
  const w = ctx.measureText(text).width + font, h = font * 1.5;
  x = Math.max(4, Math.min(ctx.canvas.width - w - 4, x));
  y = Math.max(h, Math.min(ctx.canvas.height - 4, y));
  ctx.fillStyle = col;
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y - h + font * 0.35, w, h, h / 2); else ctx.rect(x, y - h + font * 0.35, w, h);
  ctx.fill();
  ctx.fillStyle = "#06121a"; ctx.fillText(text, x + font / 2, y);
}
