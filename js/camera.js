// ============================================================
//  CAMERA — start/switch camera, draw the (rotated/mirrored) frame,
//  capture JPEGs for the AI. The screen and the AI see the SAME transform,
//  so coordinates from the AI land on the right spot.
// ============================================================
import { $, S, saveSetting } from "./state.js";
import { t } from "./i18n.js";

export const video = $("video");
const snap = document.createElement("canvas");
const tiny = document.createElement("canvas");
tiny.width = 64; tiny.height = 48;
const tctx = tiny.getContext("2d", { willReadFrequently: true });

let onError = () => {};
export function onCameraError(fn) { onError = fn; }

export function cameraErrorMessage(e) {
  const name = e && e.name;
  if (!window.isSecureContext) return t("camInsecure");
  if (name === "NotAllowedError" || name === "SecurityError") return t("camDenied");
  if (name === "NotFoundError" || name === "OverconstrainedError") return t("camNotFound");
  if (name === "NotReadableError" || name === "AbortError") return t("camBusy");
  return t("camOther", { msg: (e && e.message) || String(e) });
}

export function stopCamera() {
  const s = video.srcObject;
  if (s) s.getTracks().forEach((tr) => tr.stop());
  video.srcObject = null;
}

export async function startCamera(deviceId) {
  stopCamera();
  const v = { width: { ideal: 1280 }, height: { ideal: 720 } };
  if (deviceId) v.deviceId = { exact: deviceId };
  else v.facingMode = { ideal: "environment" }; // phone: back camera; computer: falls back to the webcam
  try {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw Object.assign(new Error("no mediaDevices"), { name: "SecurityError" });
    video.srcObject = await navigator.mediaDevices.getUserMedia({ video: v, audio: false });
    await video.play().catch(() => {});
    const track = video.srcObject.getVideoTracks()[0];
    const st = (track && track.getSettings && track.getSettings()) || {};
    // Mirror default (only if the user never chose): selfie-type cameras are mirrored, back cameras are not.
    if (S.settings.mirror === null) {
      const touch = (navigator.maxTouchPoints || 0) > 1;
      S.settings.mirror = st.facingMode ? st.facingMode === "user" : !touch;
      const box = $("mirror"); if (box) box.checked = S.settings.mirror;
    }
    await refreshCameraList(st.deviceId);
    return true;
  } catch (e) {
    if (deviceId) {                       // saved camera unplugged -> forget it and use the default one
      saveSetting("cam", "");
      S.settings.cam = null;
      return startCamera();
    }
    onError(cameraErrorMessage(e));
    return false;
  }
}

export async function refreshCameraList(currentId) {
  try {
    const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput");
    const cur = currentId || (video.srcObject && video.srcObject.getVideoTracks()[0]?.getSettings?.().deviceId);
    const sel = $("camera");
    sel.innerHTML = "";
    devs.forEach((d, i) => {
      const o = document.createElement("option");
      o.value = d.deviceId;
      o.textContent = d.label || t("cameraN", { n: i + 1 });
      if (d.deviceId === cur) o.selected = true;
      sel.appendChild(o);
    });
  } catch { /* enumerateDevices unsupported */ }
}

// Size of the picture after rotation (90/270 swap width and height).
export function viewSize() {
  const vw = video.videoWidth, vh = video.videoHeight;
  const swap = S.settings.rotate === 90 || S.settings.rotate === 270;
  return swap ? [vh, vw] : [vw, vh];
}

// Draw the current video frame into ctx (size w x h, already rotated size) with rotate + mirror.
export function drawFrame(ctx, w, h) {
  const rot = S.settings.rotate;
  const swap = rot === 90 || rot === 270;
  const dw = swap ? h : w, dh = swap ? w : h;   // drawing size in the video's own orientation
  ctx.save();
  ctx.translate(w / 2, h / 2);
  if (S.settings.mirror) ctx.scale(-1, 1);       // mirror in screen space, before rotating
  if (rot) ctx.rotate((rot * Math.PI) / 180);
  ctx.drawImage(video, -dw / 2, -dh / 2, dw, dh);
  ctx.restore();
}

// JPEG of the transformed frame, long side 768 px, base64 without the "data:" prefix.
export function captureJpeg() {
  const [W, H] = viewSize();
  const s = 768 / Math.max(W, H || 1);
  snap.width = Math.max(1, Math.round(W * s));
  snap.height = Math.max(1, Math.round(H * s));
  drawFrame(snap.getContext("2d"), snap.width, snap.height);
  return snap.toDataURL("image/jpeg", 0.75).split(",")[1];
}

// Reference photo of the current step (if loaded), as base64 JPEG.
export function refB64() {
  const img = $("ref");
  if (img.hidden || !img.naturalWidth) return null;
  try {
    const c = document.createElement("canvas"), s = Math.min(1, 512 / img.naturalWidth);
    c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s);
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", 0.75).split(",")[1];
  } catch { return null; }
}

// Small thumbnail for motion detection (orientation does not matter here).
export function grabTiny() {
  if (!video.videoWidth) return null;
  tctx.drawImage(video, 0, 0, 64, 48);
  return tctx.getImageData(0, 0, 64, 48).data;
}

export function diff(a, b) {
  if (!a || !b) return 255;
  let s = 0;
  for (let i = 0; i < a.length; i += 4) s += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
  return s / (a.length / 4) / 3;
}
