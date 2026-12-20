// ============================================================
//  MAIN — boot + every DOM event binding.
//  Instructable: point a camera at anything, get live step-by-step guidance
//  with the next move highlighted on screen.
// ============================================================
import { $, S, LS, saveSetting, MODEL_SUGGESTIONS } from "./state.js";
import { t, applyStaticTexts, stepInstruction } from "./i18n.js";
import { PRESETS } from "./presets.js";
import { video, startCamera, refreshCameraList, onCameraError, drawFrame, viewSize } from "./camera.js";
import { drawOverlay, clearOverlay, paperSource } from "./overlay.js";
import { startCV } from "./cv.js";
import { speak, unlockSpeech, stopSpeech, startVoiceCommands, stopVoiceCommands, voiceSupported } from "./speech.js";
import { setStatus, toast, renderStep, renderPlanList, updateRate, updateStartButton, showFeedback } from "./ui.js";
import { loadPlan, clearPlan, goToStep, planFromGoal, coachOnce, startLive, stopLive, requestWakeLock, resetCoachUi } from "./coach.js";

// ---------- settings drawer ----------
function fillSettings() {
  $("apiKey").value = S.settings.key;
  $("model").value = S.settings.model;
  $("modelList").innerHTML = MODEL_SUGGESTIONS.map((m) => `<option value="${m}"></option>`).join("");
  $("thinking").value = S.settings.thinking;
  $("minInterval").value = String(S.settings.minInterval);
  $("mirror").checked = !!S.settings.mirror;
  $("rotate").value = String(S.settings.rotate);
  $("speakOn").checked = S.settings.speak;
  $("lang").value = S.settings.lang;
}

$("apiKey").onchange = () => saveSetting("key", $("apiKey").value.trim());
$("model").onchange = () => saveSetting("model", $("model").value.trim());
$("thinking").onchange = () => saveSetting("thinking", $("thinking").value);
$("minInterval").onchange = () => {
  const v = Math.max(0.5, parseFloat($("minInterval").value) || 1.5);
  $("minInterval").value = String(v);
  saveSetting("minInterval", v);
};
$("mirror").onchange = () => { saveSetting("mirror", $("mirror").checked); clearOverlay(); };
$("rotate").onchange = () => { saveSetting("rotate", Number($("rotate").value)); clearOverlay(); };
$("speakOn").onchange = () => { saveSetting("speak", $("speakOn").checked); if (!S.settings.speak) stopSpeech(); };
$("lang").onchange = () => {
  saveSetting("lang", $("lang").value);
  applyStaticTexts();
  buildPresetList();
  renderStep(); renderPlanList(); updateRate(); updateStartButton();
  if (S.plan) showFeedback({ status: "on_track", do_this: stepInstruction(S.plan.steps[S.stepIdx]), avoid_this: "", what_i_see: "" });
  if ($("voiceIn").checked) startVoiceCommands(voiceHandlers);   // restart in the new language
};
$("camera").onchange = (e) => { saveSetting("cam", e.target.value); S.settings.cam = e.target.value; clearOverlay(); startCamera(e.target.value); };
$("btnSettings").onclick = () => $("settings").classList.add("open");
$("btnClose").onclick = () => $("settings").classList.remove("open");
$("settings").onclick = (e) => { if (e.target.id === "settings") $("settings").classList.remove("open"); };
$("btnReset").onclick = () => {
  stopLive();
  if (S.plan) goToStep(0);
  $("log").innerHTML = "";
  $("settings").classList.remove("open");
};

// ---------- presets / goal ----------
function buildPresetList() {
  const sel = $("preset"), cur = sel.value;
  sel.innerHTML = "";
  const any = document.createElement("option");
  any.value = ""; any.textContent = t("anyTask");
  sel.appendChild(any);
  for (const [k, p] of Object.entries(PRESETS)) {
    const o = document.createElement("option");
    o.value = k; o.textContent = (S.settings.lang === "tr" && p.name_tr) || p.name;
    sel.appendChild(o);
  }
  sel.value = cur;
}

function onPresetChange() {
  stopLive();
  const key = $("preset").value, p = PRESETS[key];
  $("goal").hidden = !!p;
  if (p) {
    const plan = structuredClone(p);
    // reference photo of each step (shown + sent to the AI) if the team added one
    plan.steps.forEach((s, i) => { if (!s.image) s.image = `images/${key}/step${i + 1}.jpg`; });
    loadPlan(plan);
  } else clearPlan();
  resetCoachUi();
  setStatus(t("ready"), "var(--grey)");
}
$("preset").onchange = () => { saveSetting("preset", $("preset").value); onPresetChange(); };
$("goal").oninput = () => { if (!$("preset").value && S.plan) { stopLive(); clearPlan(); } };
$("goal").onkeydown = (e) => { if (e.key === "Enter") $("btnStart").click(); };

// ---------- start / buttons ----------
let starting = false;
$("btnStart").onclick = async () => {
  unlockSpeech();                                 // mobile: speech only works after a tap
  if (S.live) return stopLive();
  if (starting) return;
  starting = true;
  try {
    if (!video.videoWidth) return toast(t("cameraNotReady"), 2000);
    if (!S.settings.key) { $("settings").classList.add("open"); $("apiKey").focus(); return toast(t("addKey"), 3000); }
    if (!S.plan) {
      const goal = $("goal").value.trim();
      if (!goal) { $("goal").focus(); return; }
      if (!(await planFromGoal(goal))) return;
    }
    const s = S.plan.steps[S.stepIdx];
    showFeedback({ status: "on_track", do_this: stepInstruction(s), avoid_this: "", what_i_see: "" });
    speak(`${t("stepN", { n: S.stepIdx + 1 })} ${stepInstruction(s)}`, true);
    await startLive();
  } finally {
    starting = false;
  }
};

$("btnCheck").onclick = () => { unlockSpeech(); if (!S.plan) return $("btnStart").click(); coachOnce(); };
$("btnSkip").onclick = () => goToStep(S.stepIdx + 1);
$("btnBack").onclick = () => goToStep(S.stepIdx - 1);
$("btnRepeat").onclick = () => { unlockSpeech(); speak($("doThis").textContent, true); };

document.addEventListener("keydown", (e) => {
  const tag = e.target.tagName;
  if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
  if (tag === "BUTTON" && (e.code === "Space" || e.code === "Enter")) return; // the button handles it itself
  if (e.code === "Space") { e.preventDefault(); $("btnStart").click(); }
  else if (e.code === "ArrowRight") goToStep(S.stepIdx + 1);
  else if (e.code === "ArrowLeft") goToStep(S.stepIdx - 1);
  else if (e.code === "KeyR") $("btnRepeat").click();
  else if (e.code === "KeyC") $("btnCheck").click();
});

// ---------- voice commands ----------
const voiceHandlers = {
  next: () => goToStep(S.stepIdx + 1),
  back: () => goToStep(S.stepIdx - 1),
  repeat: () => $("btnRepeat").click(),
  pause: () => stopLive(),
  start: () => { if (!S.live && S.plan) startLive(); },
  check: () => coachOnce(),
};
$("voiceIn").onchange = () => {
  if ($("voiceIn").checked) {
    if (!voiceSupported() || !startVoiceCommands(voiceHandlers)) { alert(t("voiceNeedsChrome")); $("voiceIn").checked = false; }
  } else stopVoiceCommands();
};

// ---------- screen on / camera list ----------
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") requestWakeLock(); });
if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
  navigator.mediaDevices.addEventListener("devicechange", () => refreshCameraList());
}
onCameraError((msg) => { toast(msg); setStatus(t("status_error"), "var(--red)"); });

// ---------- render loop (video and overlay share one canvas = one coordinate system) ----------
const view = $("view");
const vctx = view.getContext("2d");
let pillState = "";
function updatePaperPill() {
  const src = paperSource();                       // null = not a paper task
  const key = src === "cv" ? "paperCv" : src === "ai" ? "paperAi" : src === "none" ? "paperMissing" : "";
  if (key + S.settings.lang === pillState) return;
  pillState = key + S.settings.lang;
  const el = $("paperPill");
  el.hidden = !key;
  if (key) { el.textContent = t(key); el.classList.toggle("miss", key === "paperMissing"); }
}

function render(ts) {
  if (video.videoWidth) {
    const [W, H] = viewSize();
    if (view.width !== W || view.height !== H) { view.width = W; view.height = H; }
    drawFrame(vctx, W, H);
    drawOverlay(vctx, W, H, ts);
  }
  updatePaperPill();
  requestAnimationFrame(render);
}

// ---------- boot ----------
fillSettings();
applyStaticTexts();
buildPresetList();
if (PRESETS[LS.get("preset", "")]) $("preset").value = LS.get("preset", "");
onPresetChange();
updateRate();
updateStartButton();
startCamera(S.settings.cam || undefined);
startCV();                                         // live OpenCV paper detection when served by server.py
requestAnimationFrame(render);
