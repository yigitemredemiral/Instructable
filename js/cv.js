// ============================================================
//  CV — live paper detection by the Python/OpenCV server (server.py → vision.py).
//
//  When the app is served by `python server.py`, a WebSocket (/ws/track) receives a small frame
//  ~7× a second and answers with the paper's outline, found locally by OpenCV in ~10-20 ms
//  (no API calls). The outline is the SAME picture the user sees (rotated/mirrored frame).
//  When the app is served as plain static files there is no server: this module stays off and
//  the app falls back to the AI's outline + colour tracking (js/tracker.js).
// ============================================================
import { video, drawFrame, viewSize } from "./camera.js";

const SEND_MS = 140, FRESH_MS = 700, REPLY_TIMEOUT_MS = 1200;
const snap = document.createElement("canvas");
let ws = null, available = false, inFlight = false, sentAt = 0, failures = 0;
let latest = null;   // { found, polygon:[[y,x]...] 0-1000, shape, summary, at }

function connect() {
  if (location.protocol === "file:") return;
  let sock;
  try { sock = new WebSocket(`${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/ws/track`); }
  catch { return; }
  ws = sock;
  sock.onopen = () => { available = true; failures = 0; };
  sock.onmessage = (ev) => {
    inFlight = false;
    try {
      const d = JSON.parse(ev.data);
      latest = { found: !!d.found, polygon: Array.isArray(d.polygon) ? d.polygon : [], shape: d.shape || "", summary: d.summary || "", at: performance.now() };
    } catch { /* ignore a bad message */ }
  };
  sock.onclose = () => {
    const was = available;
    available = false; inFlight = false; ws = null;
    if (!was) failures++;
    // a static host has no /ws/track: give up after 3 tries; a running server that dropped: reconnect
    if (was || failures < 3) setTimeout(connect, was ? 2000 : 4000);
  };
  sock.onerror = () => { inFlight = false; };
}

function sendFrame() {
  if (!available || !ws || ws.readyState !== 1 || !video.videoWidth) return;
  if (inFlight && performance.now() - sentAt < REPLY_TIMEOUT_MS) return;
  const [W, H] = viewSize();
  const w = 360, h = Math.max(1, Math.round((w * H) / W));
  if (snap.width !== w || snap.height !== h) { snap.width = w; snap.height = h; }
  drawFrame(snap.getContext("2d"), w, h);          // same rotate/mirror as the screen
  inFlight = true; sentAt = performance.now();
  ws.send(JSON.stringify({ jpeg_b64: snap.toDataURL("image/jpeg", 0.6).split(",")[1], step_idx: 0, preset_id: "" }));
}

// Only connect when the page is served by server.py (it answers /api/health); a static host has no tracker.
export async function startCV() {
  if (location.protocol === "file:") return;
  try {
    const r = await fetch("/api/health", { cache: "no-store" });
    const j = r.ok ? await r.json() : null;
    if (!j || j.status !== "ok") return;
  } catch { return; }
  connect();
  setInterval(sendFrame, SEND_MS);
}

export const cvAvailable = () => available;

// Latest detection if it is fresh and found something, else null.
export function getCV() {
  if (!available || !latest || !latest.found || latest.polygon.length < 3) return null;
  if (performance.now() - latest.at > FRESH_MS) return null;
  return latest;
}

// Centre of a 0-1000 polygon ([y,x] pairs), as {y, x}.
export function polyCenter(poly) {
  let y = 0, x = 0;
  for (const p of poly) { y += p[0]; x += p[1]; }
  return { y: y / poly.length, x: x / poly.length };
}
