// ============================================================
//  Live Co-Pilot — Python OpenCV (real-time AR arrows & fold lines)
//                  + Gemini (smart fold verification & spoken coaching)
// ============================================================
const $ = (id) => document.getElementById(id);
const LS = { get: (k, d) => localStorage.getItem("lc_" + k) ?? d, set: (k, v) => localStorage.setItem("lc_" + k, v) };

// ---------- settings ----------
const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
$("apiKey").value = LS.get("key", "");
$("model").value = LS.get("model", "gemini-2.5-flash-lite");
$("minInterval").value = LS.get("minInterval", "3.0");
$("mirror").checked = LS.get("mirror", String(!isMobile)) === "true";
$("speakOn").checked = LS.get("speak", "true") === "true";
$("ghostOn").checked = LS.get("ghostOn", "true") === "true";
$("browserCv").checked = LS.get("browserCv", "true") === "true";
$("ghostAlpha").value = LS.get("ghostAlpha", "0.55");
$("apiKey").onchange = () => LS.set("key", $("apiKey").value.trim());
$("model").onchange = () => LS.set("model", $("model").value.trim());
$("minInterval").onchange = () => LS.set("minInterval", $("minInterval").value);
$("mirror").onchange = () => LS.set("mirror", $("mirror").checked);
$("speakOn").onchange = () => LS.set("speak", $("speakOn").checked);
function syncGhostBtn() {
  const on = $("ghostOn").checked;
  $("btnGhost").textContent = on ? "👻 On" : "👻 Off";
  $("btnGhost").style.background = on ? "#1d4ed8" : "#2b3140";
}
$("ghostOn").onchange = () => { LS.set("ghostOn", $("ghostOn").checked); syncGhostBtn(); };
$("ghostAlpha").oninput = () => LS.set("ghostAlpha", $("ghostAlpha").value);
$("browserCv").onchange = () => { LS.set("browserCv", $("browserCv").checked); cvData = null; if (finder) finder.reset(); browserLocked = false; };
$("btnGhost").onclick = () => { $("ghostOn").checked = !$("ghostOn").checked; $("ghostOn").onchange(); };
syncGhostBtn();
$("btnSettings").onclick = () => $("settings").classList.add("open");
$("btnClose").onclick = () => $("settings").classList.remove("open");
$("settings").onclick = (e) => { if (e.target.id === "settings") $("settings").classList.remove("open"); };

const minIntervalMs = () => Math.max(1000, (parseFloat($("minInterval").value) || 3.0) * 1000);

// ---------- state ----------
let plan = null;
let stepIdx = 0;
let live = false;
let busy = false;
let lastFb = null;
let lastModelUsed = "";
let mistakeStreak = 0, completeStreak = 0;
let interval = 3000;
let lastSendAt = 0, latency = 0;
let wakeLock = null;

// ============================================================
//  CAMERA + CANVAS
// ============================================================
const video = $("video");
const view = $("view");
const vctx = view.getContext("2d");
const snap = document.createElement("canvas");
const cvSnap = document.createElement("canvas");
const tiny = document.createElement("canvas");
tiny.width = 64; tiny.height = 48;
const tctx = tiny.getContext("2d", { willReadFrequently: true });

async function startCamera(deviceId) {
  if (video.srcObject) video.srcObject.getTracks().forEach((t) => t.stop());
  const v = { width: { ideal: 1280 }, height: { ideal: 720 } };
  if (deviceId) v.deviceId = { exact: deviceId }; else v.facingMode = { ideal: "environment" };
  try {
    video.srcObject = await navigator.mediaDevices.getUserMedia({ video: v, audio: false });
    await video.play();
    const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput");
    const cur = video.srcObject.getVideoTracks()[0].getSettings().deviceId;
    $("camera").innerHTML = devs.map((d, i) => `<option value="${d.deviceId}" ${d.deviceId === cur ? "selected" : ""}>${d.label || "Camera " + (i + 1)}</option>`).join("");
  } catch (e) {
    if (deviceId) return startCamera();
    toast("Camera blocked: " + e.message + "<br>Open over https:// or http://localhost and allow the camera.");
  }
}
$("camera").onchange = (e) => { LS.set("cam", e.target.value); startCamera(e.target.value); };

function drawFrame(ctx, w, h) {
  ctx.save();
  if ($("mirror").checked) { ctx.translate(w, 0); ctx.scale(-1, 1); }
  ctx.drawImage(video, 0, 0, w, h);
  ctx.restore();
}

function render(t) {
  if (video.videoWidth) {
    if (view.width !== video.videoWidth || view.height !== video.videoHeight) {
      view.width = video.videoWidth; view.height = video.videoHeight;
    }
    drawFrame(vctx, view.width, view.height);
    drawOverlay(vctx, view.width, view.height, t);
  }
  requestAnimationFrame(render);
}

function captureJpeg(maxW = 768, quality = 0.78, canvas = snap) {
  const w = maxW, h = Math.round((w * video.videoHeight) / video.videoWidth) || Math.round(maxW * 0.5625);
  canvas.width = w; canvas.height = h;
  drawFrame(canvas.getContext("2d"), w, h);
  return canvas.toDataURL("image/jpeg", quality).split(",")[1];
}

function refB64() {
  const img = $("ref");
  if (img.hidden || !img.naturalWidth) return null;
  try {
    const c = document.createElement("canvas"), s = Math.min(1, 512 / img.naturalWidth);
    c.width = img.naturalWidth * s; c.height = img.naturalHeight * s;
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", 0.75).split(",")[1];
  } catch { return null; }
}

// ============================================================
//  REAL-TIME OPENCV WEBSOCKET TRACKER (/ws/track)
// ============================================================
let cvWs = null;
let cvInFlight = false;
let cvData = null;        // latest guide from Python OpenCV
let cvSmooth = { bbox: null, arrow: null, foldLine: null, points: [] };
let ghostCanvas = null;   // background-stripped step diagram for on-paper AR overlay

function buildGhostFromRef(img) {
  try {
    const w = img.naturalWidth, h = img.naturalHeight;
    if (!w || !h) { ghostCanvas = null; return; }
    // Crop out top title bar (~12% height) so only the origami shape overlays the paper
    const topCrop = Math.round(h * 0.12);
    const ch = h - topCrop;
    const c = document.createElement("canvas");
    c.width = w; c.height = ch;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, topCrop, w, ch, 0, 0, w, ch);
    const id = ctx.getImageData(0, 0, w, ch);
    const d = id.data;
    // Flood-fill from outer border to strip only the card background (keeps white paper interior)
    const bgR = d[0], bgG = d[1], bgB = d[2];
    const isBg = (i) => Math.abs(d[i] - bgR) + Math.abs(d[i + 1] - bgG) + Math.abs(d[i + 2] - bgB) < 30;
    const seen = new Uint8Array(w * ch);
    const stack = [];
    for (let x = 0; x < w; x++) { stack.push(x, (ch - 1) * w + x); }
    for (let y = 0; y < ch; y++) { stack.push(y * w, y * w + (w - 1)); }
    let minX = w, minY = ch, maxX = 0, maxY = 0;
    while (stack.length) {
      const p = stack.pop();
      if (seen[p]) continue;
      seen[p] = 1;
      const i = p * 4;
      if (!isBg(i)) continue;
      d[i + 3] = 0;
      const x = p % w, y = (p - x) / w;
      if (x > 0) stack.push(p - 1);
      if (x < w - 1) stack.push(p + 1);
      if (y > 0) stack.push(p - w);
      if (y < ch - 1) stack.push(p + w);
    }
    // Tightly crop to non-transparent shape bounds so it aligns cleanly with the paper bbox
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < w; x++) {
        if (d[(y * w + x) * 4 + 3] > 20) {
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
        }
      }
    }
    ctx.putImageData(id, 0, 0);
    if (maxX <= minX || maxY <= minY) { ghostCanvas = c; return; }
    const out = document.createElement("canvas");
    out.width = maxX - minX + 1; out.height = maxY - minY + 1;
    out.getContext("2d").drawImage(c, minX, minY, out.width, out.height, 0, 0, out.width, out.height);
    ghostCanvas = out;
  } catch {
    ghostCanvas = null;
  }
}

function connectTracker() {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const url = `${proto}//${location.host}/ws/track`;
  cvWs = new WebSocket(url);
  cvWs.onopen = () => { if (!useBrowserCv()) $("cvPill").textContent = "CV: live"; };
  cvWs.onmessage = (ev) => {
    cvInFlight = false;
    try {
      const d = JSON.parse(ev.data);
      if (useBrowserCv()) { serverGuide = d; return; }   // paper position comes from the browser detector
      cvData = d;
      updateCvHud(cvData);
    } catch {}
  };
  cvWs.onclose = () => {
    cvInFlight = false;
    if (!useBrowserCv()) $("cvPill").textContent = "CV: offline";   // the browser detector keeps the pill up to date
    setTimeout(connectTracker, 2000);
  };
  cvWs.onerror = () => { cvInFlight = false; };
}

let pendingTap = null;
let pendingUnlock = false;

function updateCvHud(d) {
  if (!d || !d.found) {
    $("cvPill").textContent = d?.locked ? "🔒 lost paper (tap to unlock)" : "CV: tap your paper";
    $("cvPill").style.color = "#f59e0b";
    return;
  }
  const lock = d.locked ? "🔒 " : "";
  $("cvPill").textContent = `${lock}CV: ${d.shape || "paper"}`;
  $("cvPill").style.color = d.local_status === "mistake" ? "#f59e0b" : "#22d3ee";

  if (d.local_status === "mistake" && d.local_hint) {
    $("avoidThis").textContent = "⚠ " + d.local_hint;
  } else if (d.local_hint && !lastFb) {
    $("seen").textContent = d.local_hint;
  }
}

// Click/tap directly on the paper in the video to lock OpenCV onto that paper's exact color
view.style.cursor = "crosshair";
view.addEventListener("click", (e) => {
  if (!view.width || !view.height) return;
  const rect = view.getBoundingClientRect();
  // Account for object-fit: contain letterboxing
  const scale = Math.min(rect.width / view.width, rect.height / view.height);
  const drawW = view.width * scale, drawH = view.height * scale;
  const offX = (rect.width - drawW) / 2, offY = (rect.height - drawH) / 2;
  const rx = (e.clientX - rect.left - offX) / drawW;
  const ry = (e.clientY - rect.top - offY) / drawH;
  if (rx < 0 || rx > 1 || ry < 0 || ry > 1) return;
  pendingTap = [Math.round(ry * 1000), Math.round(rx * 1000)];
  pendingUnlock = false;
  if (finder) { finder.setSeed(rx, ry); browserLocked = true; }
  toast("🔒 Locked onto paper! (Tap CV badge to reset)", 1800);
});

$("cvPill").addEventListener("click", () => {
  pendingUnlock = true;
  pendingTap = null;
  if (finder) { finder.reset(); browserLocked = false; }
  toast("🔓 Auto paper tracking", 1400);
});

// Stream lightweight frames to Python OpenCV at ~7 FPS
setInterval(() => {
  if (!video.videoWidth || !cvWs || cvWs.readyState !== 1 || cvInFlight) return;
  cvInFlight = true;
  const payload = {
    jpeg_b64: captureJpeg(360, 0.6, cvSnap),
    step_idx: stepIdx,
    preset_id: $("preset").value || "",
  };
  if (pendingTap) { payload.tap = pendingTap; pendingTap = null; }
  if (pendingUnlock) { payload.unlock = true; pendingUnlock = false; }
  cvWs.send(JSON.stringify(payload));
}, 140);

// ============================================================
//  IN-BROWSER PAPER DETECTOR (paperfinder.js, ~10×/s, no server needed)
//  Finds the paper (outline + corners) right here in the browser and fills `cvData` in the same
//  shape the Python tracker sends, so the overlay below works unchanged. Nothing is drawn on the
//  paper unless a detector really sees it. The Python tracker's hints are still shown when it runs.
//  ⚙ "Detect paper in the browser" off -> the Python OpenCV tracker finds the paper, as before.
// ============================================================
const finder = window.createPaperFinder ? window.createPaperFinder() : null;
const pfCanvas = document.createElement("canvas");
const pfCtx = pfCanvas.getContext("2d", { willReadFrequently: true });
let serverGuide = null;     // latest message from /ws/track while the browser detector is in charge
let browserLocked = false;  // user tapped the paper
const useBrowserCv = () => !!finder && $("browserCv").checked;

setInterval(() => {
  if (!useBrowserCv() || !video.videoWidth) return;
  const w = 256, h = Math.round((w * video.videoHeight) / video.videoWidth) || 144;
  if (pfCanvas.width !== w || pfCanvas.height !== h) { pfCanvas.width = w; pfCanvas.height = h; }
  drawFrame(pfCtx, w, h);                       // same (mirrored) picture as the screen
  const r = finder.detect({ data: pfCtx.getImageData(0, 0, w, h).data, w, h });
  const sg = serverGuide && serverGuide.found ? serverGuide : null;
  if (r) {
    const ys = r.polygon.map((p) => p[0]), xs = r.polygon.map((p) => p[1]);
    cvData = {
      found: true, shape: r.occluded ? "paper (hands)" : r.shape, polygon: r.polygon,
      bbox: [Math.min(...ys), Math.min(...xs), Math.max(...ys), Math.max(...xs)],
      summary: r.summary, locked: browserLocked,
      local_status: sg ? sg.local_status : "on_track", local_hint: sg ? sg.local_hint : "",
    };
  } else {
    cvData = { found: false, locked: browserLocked, polygon: [], bbox: null, summary: "", local_status: "unclear", local_hint: "" };
  }
  updateCvHud(cvData);
}, 100);

// ============================================================
//  OVERLAY RENDERER (OpenCV live AR + Gemini boxes fallback)
// ============================================================
const KIND_COLOR = { target: "#22d3ee", destination: "#22c55e", warning: "#f59e0b" };
let aiBoxes = [];
let aiArrow = null;
let aiOverlayAt = 0;
const c1000 = (n) => Math.max(0, Math.min(1000, Number(n) || 0));

function setAiOverlay(fb) {
  const hs = (fb.highlights || []).filter((h) => Array.isArray(h.box_2d) && h.box_2d.length === 4).slice(0, 3);
  aiBoxes = hs.map((h, i) => {
    let [y0, x0, y1, x1] = h.box_2d.map(c1000);
    const t = [Math.min(y0, y1), Math.min(x0, x1), Math.max(y0, y1), Math.max(x0, x1)];
    const prev = aiBoxes[i];
    return { cur: prev ? prev.cur : t.slice(), tgt: t, label: h.label || "", kind: KIND_COLOR[h.kind] ? h.kind : "target" };
  });
  const a = fb.arrow;
  if (a && a.from?.length === 2 && a.to?.length === 2) {
    const t = [...a.from, ...a.to].map(c1000);
    aiArrow = { cur: aiArrow ? aiArrow.cur : t.slice(), tgt: t, label: a.label || "" };
  } else aiArrow = null;
  aiOverlayAt = Date.now();
}
function clearOverlay() { aiBoxes = []; aiArrow = null; cvSmooth = { bbox: null, arrow: null, foldLine: null, points: [] }; }

function lerpArr(cur, tgt, alpha = 0.28) {
  if (!cur || cur.length !== tgt.length) return tgt.slice();
  return cur.map((v, i) => v + (tgt[i] - v) * alpha);
}

function drawOverlay(ctx, W, H, t) {
  const sx = W / 1000, sy = H / 1000;
  const lw = Math.max(3, W / 210);
  const font = Math.max(14, Math.round(W / 40));
  const pulse = 0.65 + 0.35 * Math.sin(t / 200);

  // 1) Live OpenCV on-paper overlay image (fold lines & arrows are baked cleanly into the diagram)
  const hasCv = cvData && cvData.found;
  if (hasCv) {
    // 1a) Translucent step diagram (with exact fold line & arrow) overlaid directly ON the paper
    if ($("ghostOn").checked && ghostCanvas && cvData.bbox && cvData.bbox.length === 4) {
      cvSmooth.bbox = lerpArr(cvSmooth.bbox, cvData.bbox, 0.22);
      const [y0, x0, y1, x1] = cvSmooth.bbox;
      const bx = x0 * sx, by = y0 * sy, bw = (x1 - x0) * sx, bh = (y1 - y0) * sy;
      const scale = Math.min(bw / ghostCanvas.width, bh / ghostCanvas.height);
      const dw = ghostCanvas.width * scale, dh = ghostCanvas.height * scale;
      const dx = bx + (bw - dw) / 2, dy = by + (bh - dh) / 2;
      ctx.save();
      ctx.globalAlpha = parseFloat($("ghostAlpha").value) || 0.55;
      ctx.drawImage(ghostCanvas, dx, dy, dw, dh);
      ctx.restore();
    } else if (!cvData.bbox) {
      cvSmooth.bbox = null;
    }

    // 1b) Subtle paper contour outline so you know OpenCV is locked onto the paper
    if (cvData.polygon && cvData.polygon.length >= 3) {
      ctx.save();
      ctx.strokeStyle = cvData.local_status === "mistake" ? "rgba(245,158,11,0.85)" : "rgba(34,211,238,0.55)";
      ctx.lineWidth = lw * 0.7;
      ctx.beginPath();
      cvData.polygon.forEach(([py, px], idx) => {
        if (idx === 0) ctx.moveTo(px * sx, py * sy);
        else ctx.lineTo(px * sx, py * sy);
      });
      ctx.closePath();
      ctx.stroke();
      ctx.restore();
    }
  }

  // 2) Gemini boxes/arrows (used in "Any task" mode when OpenCV has no step-specific guide)
  const useAiOverlay = !$("preset").value;
  if (!useAiOverlay || (!aiBoxes.length && !aiArrow)) return;

  const age = Date.now() - aiOverlayAt;
  const fade = Math.max(0.3, Math.min(1, 1 - (age - 5000) / 5000));

  for (const b of aiBoxes) {
    for (let k = 0; k < 4; k++) b.cur[k] += (b.tgt[k] - b.cur[k]) * 0.2;
    const [y0, x0, y1, x1] = b.cur;
    const x = x0 * sx, y = y0 * sy, w = (x1 - x0) * sx, h = (y1 - y0) * sy;
    const col = KIND_COLOR[b.kind];
    ctx.save();
    ctx.globalAlpha = fade;
    ctx.strokeStyle = col; ctx.lineWidth = lw; ctx.shadowColor = col; ctx.shadowBlur = 22 * pulse;
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(x, y, w, h, lw * 3) : ctx.rect(x, y, w, h);
    ctx.stroke();
    ctx.globalAlpha = fade * 0.14 * pulse; ctx.fillStyle = col; ctx.fill();
    ctx.globalAlpha = fade; ctx.shadowBlur = 0;
    if (b.label) pillLabel(ctx, b.label, x, y < font * 1.8 ? y + h + font * 1.5 : y - font * 0.5, col, font);
    ctx.restore();
  }
  if (aiArrow) {
    for (let k = 0; k < 4; k++) aiArrow.cur[k] += (aiArrow.tgt[k] - aiArrow.cur[k]) * 0.2;
    drawArrow(ctx, aiArrow.cur, aiArrow.label, sx, sy, lw, font, t, fade);
  }
}

function drawArrow(ctx, coords, label, sx, sy, lw, font, t, alpha) {
  const [fy, fx, ty, tx] = coords;
  const ax = fx * sx, ay = fy * sy, bx = tx * sx, by = ty * sy;
  if (Math.hypot(bx - ax, by - ay) < 12) return;
  const ang = Math.atan2(by - ay, bx - ax), head = lw * 5.2;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = ctx.fillStyle = "#ffffff";
  ctx.shadowColor = "#22d3ee"; ctx.shadowBlur = 18;
  ctx.lineWidth = lw * 1.5; ctx.lineCap = "round";
  ctx.setLineDash([lw * 4, lw * 3]); ctx.lineDashOffset = -t / 22;
  ctx.beginPath(); ctx.moveTo(ax, ay);
  ctx.lineTo(bx - Math.cos(ang) * head * 0.75, by - Math.sin(ang) * head * 0.75);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.beginPath(); ctx.moveTo(bx, by);
  ctx.lineTo(bx - head * Math.cos(ang - 0.45), by - head * Math.sin(ang - 0.45));
  ctx.lineTo(bx - head * Math.cos(ang + 0.45), by - head * Math.sin(ang + 0.45));
  ctx.closePath(); ctx.fill();
  ctx.shadowBlur = 0;
  if (label) pillLabel(ctx, label, (ax + bx) / 2 - font * 2, (ay + by) / 2 - font * 0.6, "#ffffff", font);
  ctx.restore();
}

function pillLabel(ctx, text, x, y, col, font) {
  ctx.font = `800 ${font}px system-ui, sans-serif`;
  const w = ctx.measureText(text).width + font, h = font * 1.5;
  x = Math.max(4, Math.min(ctx.canvas.width - w - 4, x));
  y = Math.max(h + 4, Math.min(ctx.canvas.height - 6, y));
  ctx.fillStyle = col;
  ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x, y - h + font * 0.35, w, h, h / 2) : ctx.rect(x, y - h + font * 0.35, w, h); ctx.fill();
  ctx.fillStyle = "#06121a"; ctx.fillText(text, x + font / 2, y);
}

// ============================================================
//  BACKEND GEMINI CALLS (with timeout + auto-fallback on 503/429)
// ============================================================
async function postJson(url, body, timeoutMs = 22000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const e = new Error(data.detail || `Server ${res.status}`);
      e.status = res.status;
      throw e;
    }
    return data;
  } catch (e) {
    if (e.name === "AbortError") {
      const te = new Error("Request timed out — retrying shortly.");
      te.status = 504;
      throw te;
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function coachOnce() {
  if (busy || !plan || !video.videoWidth) return;
  const key = $("apiKey").value.trim();
  if (!key) { $("settings").classList.add("open"); toast("Paste your free Gemini API key in ⚙ settings.", 3000); return; }

  busy = true;
  const sentAt = Date.now(), stepAtSend = stepIdx;
  lastSendAt = sentAt; sentTiny = grabTiny();
  updateRate();
  try {
    const res = await postJson("/api/coach", {
      image_b64: captureJpeg(768, 0.8),
      step_idx: stepIdx,
      preset_id: $("preset").value || "",
      plan,
      last_instruction: lastFb?.do_this || "",
      mistake_streak: mistakeStreak,
      ref_b64: refB64(),
      api_key: key,
      model: $("model").value.trim() || "gemini-2.5-flash-lite",
    });
    latency = Date.now() - sentAt;
    lastModelUsed = res.model_used || "";
    interval = Math.max(minIntervalMs(), interval * 0.85);
    if (stepIdx !== stepAtSend) return;
    handleFeedback(res.feedback);
  } catch (e) {
    if ([429, 500, 502, 503, 504].includes(e.status)) {
      interval = Math.min(interval * 1.6, 12000);
      log(`Gemini busy (${e.status}), slowing to ${(interval / 1000).toFixed(1)}s — OpenCV still live`);
      if (cvData && cvData.found && cvData.local_hint) {
        $("seen").textContent = `OpenCV: ${cvData.local_hint} (Gemini retrying in ${(interval / 1000).toFixed(0)}s)`;
      } else {
        $("seen").textContent = "Gemini busy right now — retrying automatically (OpenCV arrows still live).";
      }
    } else {
      setStatus("ERROR", "var(--red)");
      $("doThis").textContent = e.message;
      log("error: " + e.message);
    }
  } finally {
    busy = false;
    updateRate();
  }
}

function handleFeedback(fb) {
  lastFb = fb;
  log(`[${stepIdx + 1}] (${lastModelUsed}) ${fb.status} ${Math.round((fb.confidence ?? 0) * 100)}% — ${fb.do_this}${fb.avoid_this ? " | " + fb.avoid_this : ""}`);
  if (!fb.step_complete) completeStreak = 0;
  const done = fb.step_complete && ((fb.confidence ?? 1) >= 0.75 || ++completeStreak >= 2);
  if (done) {
    completeStreak = 0;
    if (stepIdx < plan.steps.length - 1) {
      const praise = fb.do_this;
      goToStep(stepIdx + 1, false);
      showFeedback({ status: "done", do_this: plan.steps[stepIdx].instruction, avoid_this: "", what_i_see: fb.what_i_see });
      speak(`${praise} Next: ${plan.steps[stepIdx].instruction}`, true);
    } else {
      clearOverlay();
      showFeedback({ status: "done", do_this: `🎉 Done — ${plan.name}!`, avoid_this: "", what_i_see: fb.what_i_see });
      speak(`${fb.do_this} You finished!`, true);
      stopLive();
    }
    return;
  }
  if (fb.status === "mistake") mistakeStreak++;
  setAiOverlay(fb);
  showFeedback(fb);
  maybeSpeak(fb);
}

// ============================================================
//  SMART GEMINI SCHEDULER (only asks Gemini when hands settle)
// ============================================================
let prevTiny = null, sentTiny = null, motion = 0, stillSince = 0;
function grabTiny() {
  if (!video.videoWidth) return null;
  tctx.drawImage(video, 0, 0, 64, 48);
  return tctx.getImageData(0, 0, 64, 48).data;
}
function diff(a, b) {
  if (!a || !b) return 255;
  let s = 0;
  for (let i = 0; i < a.length; i += 4) s += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
  return s / (a.length / 4) / 3;
}

setInterval(() => {
  const cur = grabTiny();
  if (!cur) return;
  const m = diff(cur, prevTiny);
  motion = motion * 0.6 + m * 0.4;
  prevTiny = cur;
  const now = Date.now();
  if (m > 5) stillSince = now;
  if (!live || busy) return;

  const since = now - lastSendAt;
  const changed = diff(cur, sentTiny);
  const settled = (now - stillSince) > 700;     // hands paused / pulled back
  const due = since >= interval;
  const worth = changed > 5 || since > 9000 || !lastFb;
  if (due && worth && (settled || since > 7000)) coachOnce();
}, 150);

function updateRate() {
  $("rate").className = "pill" + (live ? " on" : "");
  const m = lastModelUsed ? lastModelUsed.replace("gemini-", "") : "AI";
  $("rate").textContent = live
    ? `${busy ? "checking…" : "LIVE"} · ${m} · ${(latency / 1000).toFixed(1)}s`
    : "paused";
}

async function startLive() {
  live = true; interval = minIntervalMs();
  $("btnStart").textContent = "Stop"; $("btnStart").classList.add("live");
  try { wakeLock = await navigator.wakeLock?.request("screen"); } catch {}
  updateRate();
  coachOnce();
}
function stopLive() {
  live = false;
  $("btnStart").textContent = "Start"; $("btnStart").classList.remove("live");
  try { wakeLock?.release(); } catch {} wakeLock = null;
  updateRate();
}

// ============================================================
//  UI + VOICE
// ============================================================
const STATUS = {
  done: ["✓ STEP DONE", "var(--green)"], on_track: ["→ KEEP GOING", "var(--cyan)"],
  mistake: ["✋ FIX THIS", "var(--amber)"], unclear: ["? CAN'T SEE", "var(--grey)"],
};
function setStatus(text, color) { $("status").textContent = text; $("status").style.background = color; $("status").style.color = "#06121a"; }
function showFeedback(fb) {
  const [label, color] = STATUS[fb.status] || STATUS.unclear;
  setStatus(label, color);
  $("doThis").textContent = fb.do_this || "";
  $("avoidThis").textContent = fb.avoid_this ? "⚠ " + fb.avoid_this : "";
  $("seen").textContent = fb.what_i_see ? "I see: " + fb.what_i_see : "";
}
function toast(html, ms = 0) {
  $("toast").innerHTML = html; $("toast").hidden = false;
  if (ms) setTimeout(() => ($("toast").hidden = true), ms);
}
function log(msg) {
  const d = document.createElement("div");
  d.textContent = new Date().toLocaleTimeString() + " " + msg;
  $("log").prepend(d);
}

let lastSpoken = { text: "", at: 0, status: "" };
const words = (s) => new Set(s.toLowerCase().replace(/[^a-z0-9 ]/g, "").split(/\s+/).filter((w) => w.length > 2));
function similar(a, b) {
  const A = words(a), B = words(b);
  if (!A.size || !B.size) return false;
  let inter = 0; A.forEach((w) => B.has(w) && inter++);
  return inter / (A.size + B.size - inter) > 0.45;
}
function maybeSpeak(fb) {
  const text = fb.status === "mistake" && fb.avoid_this ? `${fb.avoid_this} ${fb.do_this}` : fb.do_this;
  const since = Date.now() - lastSpoken.at;
  const newMistake = fb.status === "mistake" && lastSpoken.status !== "mistake";
  if (newMistake) return speak(text, true);
  if (speechSynthesis.speaking) return;
  if (fb.status === "unclear" && since < 7000) return;
  if (!similar(text, lastSpoken.text) && since > 2500) return speak(text);
  if (since > 15000) return speak(text);
}
function speak(text, interrupt = false) {
  if (!$("speakOn").checked || !text) return;
  if (interrupt) speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = "en-US"; u.rate = 1.05;
  speechSynthesis.speak(u);
  lastSpoken = { text, at: Date.now(), status: lastFb?.status || "" };
}

// ---------- plan / steps ----------
function loadPlan(p) {
  plan = p; goToStep(0, false);
  $("planList").innerHTML = p.steps.map((s) => `<li><b>${s.title}</b> — ${s.instruction}</li>`).join("");
}
function goToStep(i, announce = true) {
  if (!plan) return;
  stepIdx = Math.max(0, Math.min(plan.steps.length - 1, i));
  lastFb = null; mistakeStreak = 0; completeStreak = 0; clearOverlay();
  const s = plan.steps[stepIdx];
  $("stepbar").innerHTML = plan.steps.map((_, k) => `<div class="${k < stepIdx ? "done" : k === stepIdx ? "cur" : ""}"></div>`).join("");
  $("stepTitle").textContent = `${plan.name} · step ${stepIdx + 1}/${plan.steps.length}: ${s.title}`;
  const img = $("ref");
  img.hidden = true;
  ghostCanvas = null;
  if (s.image) {
    img.onload = () => { img.hidden = false; buildGhostFromRef(img); };
    img.onerror = () => { img.hidden = true; ghostCanvas = null; };
    img.src = s.image;
  }
  if (announce) {
    showFeedback({ status: "on_track", do_this: s.instruction, avoid_this: "", what_i_see: "" });
    speak(`Step ${stepIdx + 1}. ${s.instruction}`, true);
  }
}

$("preset").innerHTML =
  Object.entries(window.PRESETS || {}).map(([k, p]) => `<option value="${k}">${p.name}</option>`).join("") +
  `<option value="">✨ Any task</option>`;

$("preset").onchange = () => {
  stopLive();
  const p = window.PRESETS[$("preset").value];
  $("goal").hidden = !!p;
  if (p) loadPlan(structuredClone(p));
  else { plan = null; $("stepbar").innerHTML = ""; $("stepTitle").textContent = "Type what you want to do, then Start."; }
};
$("goal").oninput = () => { if (!$("preset").value) plan = null; };

$("btnStart").onclick = async () => {
  speechSynthesis.speak(new SpeechSynthesisUtterance(""));
  if (live) return stopLive();
  if (!plan) {
    const goal = $("goal").value.trim();
    if (!goal) { $("goal").focus(); return; }
    if (!video.videoWidth) return toast("Camera not ready yet.", 2000);
    const key = $("apiKey").value.trim();
    if (!key) { $("settings").classList.add("open"); return; }
    toast("🧠 Planning steps for:<br>" + goal);
    try {
      const res = await postJson("/api/plan", {
        goal,
        image_b64: captureJpeg(768, 0.8),
        api_key: key,
        model: $("model").value.trim() || "gemini-2.5-flash",
      });
      if (!res.plan?.steps?.length) throw new Error("No steps returned");
      loadPlan(res.plan);
      $("toast").hidden = true;
    } catch (e) { toast("Couldn't plan: " + e.message, 5000); return; }
  }
  const s = plan.steps[stepIdx];
  showFeedback({ status: "on_track", do_this: s.instruction, avoid_this: "", what_i_see: "" });
  speak(`Step ${stepIdx + 1}. ${s.instruction}`, true);
  startLive();
};

$("btnCheck").onclick = () => { if (!plan) return $("btnStart").click(); coachOnce(); };
$("btnSkip").onclick = () => goToStep(stepIdx + 1);
$("btnBack").onclick = () => goToStep(stepIdx - 1);
$("btnRepeat").onclick = () => speak($("doThis").textContent, true);
$("btnReset").onclick = () => { stopLive(); if (plan) goToStep(0); $("log").innerHTML = ""; $("settings").classList.remove("open"); };
document.addEventListener("keydown", (e) => {
  if (e.target.tagName === "INPUT") return;
  if (e.code === "Space") { e.preventDefault(); $("btnStart").click(); }
  if (e.code === "ArrowRight") goToStep(stepIdx + 1);
  if (e.code === "ArrowLeft") goToStep(stepIdx - 1);
  if (e.code === "KeyR") $("btnRepeat").click();
  if (e.code === "KeyC") $("btnCheck").click();
});

// ---------- voice commands ----------
let rec = null;
$("voiceIn").onchange = () => {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { alert("Voice commands need Chrome or Edge."); $("voiceIn").checked = false; return; }
  if ($("voiceIn").checked) {
    rec = new SR(); rec.continuous = true; rec.lang = "en-US";
    rec.onresult = (ev) => {
      if (speechSynthesis.speaking) return;
      const said = ev.results[ev.results.length - 1][0].transcript.toLowerCase();
      if (/\b(next|skip)\b/.test(said)) goToStep(stepIdx + 1);
      else if (/\b(back|previous)\b/.test(said)) goToStep(stepIdx - 1);
      else if (/\b(repeat|again)\b/.test(said)) $("btnRepeat").click();
      else if (/\b(pause|stop)\b/.test(said)) stopLive();
      else if (/\b(start|go|resume)\b/.test(said) && !live && plan) startLive();
      else if (/\b(check|look)\b/.test(said)) coachOnce();
    };
    rec.onend = () => { if ($("voiceIn").checked) try { rec.start(); } catch {} };
    rec.start();
  } else if (rec) { rec.onend = null; rec.stop(); }
};

// ---------- boot ----------
$("preset").onchange();
startCamera(LS.get("cam", undefined));
connectTracker();
requestAnimationFrame(render);
