// ============================================================
//  UI — display only (status pill, instruction sheet, toast, log, step bar).
//  No logic here; js/coach.js and js/main.js decide what to show.
// ============================================================
import { $, S } from "./state.js";
import { t, stepTitle, stepInstruction, planName } from "./i18n.js";

const STATUS_COLOR = {
  done: "var(--green)", on_track: "var(--cyan)", mistake: "var(--amber)", unclear: "var(--grey)",
};

export function setStatus(text, color) {
  const el = $("status");
  el.textContent = text; el.style.background = color; el.style.color = "#06121a";
}

export function showFeedback(fb) {
  const st = STATUS_COLOR[fb.status] ? fb.status : "unclear";
  setStatus(t("status_" + st), STATUS_COLOR[st]);
  $("doThis").textContent = fb.do_this || "";
  $("avoidThis").textContent = fb.avoid_this ? "⚠ " + fb.avoid_this : "";
  $("seen").textContent = fb.what_i_see ? t("iSee") + fb.what_i_see : "";
}

export function showError(msg) {
  setStatus(t("status_error"), "var(--red)");
  $("doThis").textContent = msg;
}

// html is only ever built from our own strings; user/AI text goes through escapeHtml first.
export function toast(html, ms = 0) {
  const el = $("toast");
  el.innerHTML = html; el.hidden = false;
  clearTimeout(toast._t);
  if (ms) toast._t = setTimeout(() => (el.hidden = true), ms);
}
export function hideToast() { $("toast").hidden = true; }

export const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export function log(msg) {
  const d = document.createElement("div");
  d.textContent = new Date().toLocaleTimeString() + " " + msg;
  const box = $("log");
  box.prepend(d);
  while (box.childNodes.length > 200) box.removeChild(box.lastChild);
}

export function updateRate() {
  $("rate").className = "pill" + (S.live ? " on" : "");
  $("rate").textContent = S.live
    ? t("live", { lat: (S.latency / 1000).toFixed(1), int: (S.interval / 1000).toFixed(1) })
    : t("paused");
}

export function updateStartButton() {
  const b = $("btnStart");
  b.textContent = S.live ? t("stop") : t("start");
  b.classList.toggle("live", S.live);
}

export function renderStep() {
  const p = S.plan;
  if (!p) {
    $("stepbar").innerHTML = "";
    $("stepTitle").textContent = $("preset").value ? t("pickHint") : t("typeHint");
    return;
  }
  const s = p.steps[S.stepIdx];
  const bar = $("stepbar");
  bar.innerHTML = "";
  p.steps.forEach((_, k) => {
    const d = document.createElement("div");
    if (k < S.stepIdx) d.className = "done"; else if (k === S.stepIdx) d.className = "cur";
    bar.appendChild(d);
  });
  $("stepTitle").textContent = t("stepTitle", { name: planName(p), n: S.stepIdx + 1, total: p.steps.length, title: stepTitle(s) });
}

export function renderPlanList() {
  const ol = $("planList");
  ol.innerHTML = "";
  (S.plan ? S.plan.steps : []).forEach((s) => {
    const li = document.createElement("li");
    const b = document.createElement("b");
    b.textContent = stepTitle(s);
    li.appendChild(b);
    li.appendChild(document.createTextNode(" — " + stepInstruction(s)));
    ol.appendChild(li);
  });
}
