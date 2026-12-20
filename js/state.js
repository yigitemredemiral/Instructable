// ============================================================
//  STATE — settings (saved in localStorage) + shared runtime state.
//  Every module reads/writes the same `S` object.
// ============================================================
export const $ = (id) => document.getElementById(id);

export const LS = {
  get(k, d) {
    try { const v = localStorage.getItem("lc_" + k); return v ?? d; } catch { return d; }
  },
  set(k, v) {
    try { localStorage.setItem("lc_" + k, String(v)); } catch { /* storage may be unavailable */ }
  },
  has(k) {
    try { return localStorage.getItem("lc_" + k) !== null; } catch { return false; }
  },
};

// Pinned model ids (not "-latest" aliases, which can change under us on demo day).
export const DEFAULT_MODEL = "gemini-3.8-flash";
// Tried in this order when the chosen model is overloaded (429/5xx), times out or does not exist.
export const FALLBACK_MODELS = [
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash-lite",
  "gemini-2.5-flash",
  "gemini-flash-latest",
];
export const MODEL_SUGGESTIONS = [
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash-lite",
  "gemini-robotics-er-2-preview",
];

const defaultLang = (navigator.language || "en").toLowerCase().startsWith("tr") ? "tr" : "en";

export const S = {
  // settings
  settings: {
    key: LS.get("key", ""),
    model: LS.get("model", DEFAULT_MODEL),
    thinking: LS.get("thinking", "low"),          // "off" | "minimal" | "low" | "medium"
    minInterval: parseFloat(LS.get("minInterval", "1.5")) || 1.5,
    mirror: LS.has("mirror") ? LS.get("mirror") === "true" : null, // null = decide from the camera
    rotate: [0, 90, 180, 270].includes(Number(LS.get("rotate", "0"))) ? Number(LS.get("rotate", "0")) : 0,
    speak: LS.get("speak", "true") === "true",
    lang: LS.get("lang", defaultLang) === "tr" ? "tr" : "en",
    cam: LS.get("cam", "") || null,
  },
  // models that answered 400 to thinkingConfig: we stop sending it to them
  noThinkingModels: new Set(),

  // task
  plan: null,          // { name, context, steps:[{title,instruction,looks_like,mistakes,image?,keypoints?,guide?}] }
  stepIdx: 0,

  // live loop
  live: false,
  busy: false,
  lastFb: null,
  mistakeStreak: 0,
  completeStreak: 0,
  interval: 1500,      // adaptive: grows on rate limits, shrinks back on success
  lastSendAt: 0,
  latency: 0,
  wakeLock: null,
};

export function saveSetting(name, value) {
  S.settings[name] = value;
  LS.set(name, value);
}

export const minIntervalMs = () => Math.max(500, (S.settings.minInterval || 1.5) * 1000);

export const currentStep = () => (S.plan ? S.plan.steps[S.stepIdx] : null);
