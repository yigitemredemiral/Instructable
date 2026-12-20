// ============================================================
//  COACH — the live loop: frame -> Gemini -> overlay + voice -> next step.
// ============================================================
import { $, S, minIntervalMs, currentStep } from "./state.js";
import { t, stepInstruction, planName } from "./i18n.js";
import { gemini, COACH_SYSTEM, PLAN_SYSTEM, PLAN_SCHEMA, coachPrompt, coachSchema, planLanguageLine } from "./gemini.js";
import { getCV } from "./cv.js";
import { video, captureJpeg, refB64, grabTiny, diff } from "./camera.js";
import { captureSmall } from "./tracker.js";
import { setOverlay, setStepGuide, clearOverlay } from "./overlay.js";
import { speak, maybeSpeak } from "./speech.js";
import { showFeedback, showError, log, updateRate, updateStartButton, renderStep, renderPlanList, toast, hideToast, escapeHtml } from "./ui.js";

const DONE_CONFIDENCE = 0.7;   // an answer counts as "done" only with at least this confidence…
const DONE_STREAK = 2;         // …and only after this many such answers in a row

// ---------- plan / steps ----------
export function loadPlan(p) {
  S.plan = p;
  goToStep(0, false);
  renderPlanList();
}

export function clearPlan() {
  S.plan = null; S.stepIdx = 0; S.lastFb = null;
  setStepGuide(null);
  $("ref").hidden = true;
  renderStep();
  renderPlanList();
}

export function goToStep(i, announce = true) {
  if (!S.plan) return;
  S.stepIdx = Math.max(0, Math.min(S.plan.steps.length - 1, i));
  S.lastFb = null; S.mistakeStreak = 0; S.completeStreak = 0;
  const s = currentStep();
  setStepGuide(s, !!S.plan.paper);
  renderStep();
  const img = $("ref");
  img.hidden = true;
  img.onload = img.onerror = null;
  if (s.image) {
    img.onload = () => (img.hidden = false);
    img.onerror = () => (img.hidden = true);   // photo not added yet -> just no reference
    img.src = s.image;
  } else img.removeAttribute("src");
  if (announce) {
    showFeedback({ status: "on_track", do_this: stepInstruction(s), avoid_this: "", what_i_see: "" });
    speak(`${t("stepN", { n: S.stepIdx + 1 })} ${stepInstruction(s)}`, true);
  }
}

// Any-task mode: one frame + the goal -> a step plan.
export async function planFromGoal(goal) {
  toast(t("planning", { goal: escapeHtml(goal) }));
  try {
    const p = await gemini(PLAN_SYSTEM, [
      { text: `User's goal: "${goal}"\n${planLanguageLine()}` },
      { inline_data: { mime_type: "image/jpeg", data: captureJpeg() } },
    ], PLAN_SCHEMA);
    if (!p || !Array.isArray(p.steps) || !p.steps.length) throw new Error(t("noSteps"));
    p.steps = p.steps.filter((s) => s && s.instruction).slice(0, 8);
    if (!p.steps.length) throw new Error(t("noSteps"));
    p.name = p.name || goal;
    p.paper = p.is_paper_folding === true;
    loadPlan(p);
    hideToast();
    return true;
  } catch (e) {
    toast(escapeHtml(t("cantPlan", { msg: e.message })), 5000);
    return false;
  }
}

// ---------- one round trip ----------
export async function coachOnce() {
  if (S.busy || !S.plan || !video.videoWidth) return;
  S.busy = true;
  const sentAt = Date.now(), stepAtSend = S.stepIdx, planAtSend = S.plan;
  S.lastSendAt = sentAt; sentTiny = grabTiny();
  try {
    const ref = refB64();
    const small = S.plan.paper ? captureSmall() : null;   // what the paper looked like in the sent frame
    const cv = S.plan.paper ? getCV() : null;             // OpenCV's view of the paper at send time (if the server runs)
    const parts = [{ text: coachPrompt(!!ref, cv ? cv.summary : "") }, { inline_data: { mime_type: "image/jpeg", data: captureJpeg() } }];
    if (ref) parts.push({ inline_data: { mime_type: "image/jpeg", data: ref } });
    const fb = await gemini(COACH_SYSTEM, parts, coachSchema());
    S.latency = Date.now() - sentAt;
    S.interval = Math.max(minIntervalMs(), S.interval * 0.85);
    if (S.stepIdx !== stepAtSend || S.plan !== planAtSend) return; // user changed step meanwhile -> stale answer
    handleFeedback(normalize(fb), small, cv);
  } catch (e) {
    if (e.status === 429) {
      S.interval = Math.min(S.interval * 2, 15000);
      log(t("rateLimited", { s: (S.interval / 1000).toFixed(1) }));
    } else if (e.code === "noanswer" || e.code === "timeout") {
      log("skip: " + e.message);                 // one bad answer is not worth an error on screen
    } else if (e.code === "nokey") {
      showError(e.message); stopLive();
    } else {
      showError(e.message); log("error: " + e.message);
    }
  } finally {
    S.busy = false;
    updateRate();
  }
}

// Make the answer safe to use even if a field is missing or has the wrong type.
function normalize(fb) {
  const status = ["done", "on_track", "mistake", "unclear"].includes(fb.status) ? fb.status : "unclear";
  const conf = Number(fb.confidence);
  return {
    ...fb,
    status,
    step_complete: fb.step_complete === true,
    confidence: Number.isFinite(conf) ? (conf > 1 ? conf / 100 : conf) : 0,
    do_this: typeof fb.do_this === "string" ? fb.do_this : "",
    avoid_this: typeof fb.avoid_this === "string" ? fb.avoid_this : "",
    what_i_see: typeof fb.what_i_see === "string" ? fb.what_i_see : "",
    highlights: Array.isArray(fb.highlights) ? fb.highlights : [],
  };
}

export function handleFeedback(fb, sentFrame = null, cvAtSend = null) {
  S.lastFb = fb;
  const paperInfo = S.plan && S.plan.paper
    ? ` [outline ${Array.isArray(fb.outline) ? fb.outline.length : 0} pts, keypoints ${Array.isArray(fb.keypoints) ? fb.keypoints.length : 0}${cvAtSend ? ", opencv" : ""}]`
    : "";
  log(`[${S.stepIdx + 1}] ${fb._model || ""} ${fb.status} ${Math.round(fb.confidence * 100)}% — ${fb.do_this}${fb.avoid_this ? " | " + fb.avoid_this : ""}${paperInfo}`);

  // Advance only after DONE_STREAK confident "done" answers in a row (one lucky false positive is not enough).
  if (fb.step_complete && fb.confidence >= DONE_CONFIDENCE) S.completeStreak++;
  else S.completeStreak = 0;

  if (S.completeStreak >= DONE_STREAK) {
    S.completeStreak = 0;
    if (S.stepIdx < S.plan.steps.length - 1) {
      const praise = fb.do_this;
      goToStep(S.stepIdx + 1, false);
      const s = currentStep();
      showFeedback({ status: "done", do_this: stepInstruction(s), avoid_this: "", what_i_see: fb.what_i_see });
      speak(`${praise} ${t("next")} ${stepInstruction(s)}`, true);
    } else {
      clearOverlay();
      showFeedback({ status: "done", do_this: t("finished", { name: planName(S.plan) }), avoid_this: "", what_i_see: fb.what_i_see });
      speak(`${fb.do_this} ${t("youFinished")}`, true);
      stopLive();
    }
    return;
  }

  S.mistakeStreak = fb.status === "mistake" ? S.mistakeStreak + 1 : 0;
  if (fb.status !== "unclear") setOverlay(fb, sentFrame, cvAtSend);   // "can't see" answers keep the last drawing (it fades)
  showFeedback(fb);
  maybeSpeak(fb);
}

// ---------- live loop ----------
// Sends a new frame as soon as the last answer is back, but skips frames when nothing changed.
let prevTiny = null, sentTiny = null, motion = 0;
setInterval(() => {
  const cur = grabTiny();
  if (!cur) return;
  motion = motion * 0.6 + diff(cur, prevTiny) * 0.4;
  prevTiny = cur;
  if (!S.live || S.busy) return;
  const since = Date.now() - S.lastSendAt;
  const changed = diff(cur, sentTiny);
  const due = since >= S.interval;
  // something moved, heartbeat, first frame, or a "done" waiting for its confirmation
  const worth = changed > 4 || since > 6000 || !S.lastFb || S.completeStreak > 0;
  const tooShaky = motion > 30 && since < 4000;   // camera whipping around -> wait a beat
  if (due && worth && !tooShaky) coachOnce();
}, 120);

export async function startLive() {
  S.live = true; S.interval = minIntervalMs();
  updateStartButton();
  await requestWakeLock();
  updateRate();
  coachOnce();
}

export function stopLive() {
  S.live = false;
  updateStartButton();
  try { S.wakeLock && S.wakeLock.release(); } catch { /* ignore */ }
  S.wakeLock = null;
  updateRate();
}

// Keep the screen on while live. Browsers drop the lock when the tab is hidden; main.js asks again on return.
export async function requestWakeLock() {
  if (!S.live || !("wakeLock" in navigator)) return;
  try { S.wakeLock = await navigator.wakeLock.request("screen"); } catch { /* not allowed now */ }
}

export function resetCoachUi() {
  clearOverlay();
  showFeedback({ status: "unclear", do_this: t("pointCamera"), avoid_this: "", what_i_see: "" });
}
