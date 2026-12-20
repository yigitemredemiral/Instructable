// ============================================================
//  SPEECH — talk only when the advice actually changes (a new frame arrives every ~2 s),
//  interrupt for a new mistake. Plus optional voice commands.
// ============================================================
import { S } from "./state.js";
import { speechLang } from "./i18n.js";

let lastSpoken = { text: "", at: 0, status: "" };
const hasTTS = typeof window !== "undefined" && "speechSynthesis" in window;

// \p{L} keeps Turkish letters (ş, ı, ğ, ü, ö, ç) — a plain a-z filter would break words apart.
export const words = (s) => new Set(String(s || "").toLocaleLowerCase().replace(/[^\p{L}\p{N} ]/gu, " ").split(/\s+/).filter((w) => w.length > 2));

export function similar(a, b) {
  const A = words(a), B = words(b);
  if (!A.size || !B.size) return false;
  let inter = 0; A.forEach((w) => B.has(w) && inter++);
  return inter / (A.size + B.size - inter) > 0.45;
}

function pickVoice(lang) {
  if (!hasTTS) return null;
  const vs = speechSynthesis.getVoices() || [];
  const base = lang.slice(0, 2).toLowerCase();
  return vs.find((v) => v.lang && v.lang.toLowerCase() === lang.toLowerCase()) ||
         vs.find((v) => v.lang && v.lang.toLowerCase().startsWith(base)) || null;
}

// Must be called inside a tap/click once: mobile browsers only allow speech after a user gesture.
export function unlockSpeech() {
  if (!hasTTS) return;
  try { const u = new SpeechSynthesisUtterance(" "); u.volume = 0; speechSynthesis.speak(u); } catch { /* ignore */ }
}

export function stopSpeech() { if (hasTTS) speechSynthesis.cancel(); }

export function speak(text, interrupt = false) {
  if (!hasTTS || !S.settings.speak || !text) return;
  if (interrupt) speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  const lang = speechLang();
  u.lang = lang;
  const v = pickVoice(lang);
  if (v) u.voice = v;
  u.rate = 1.05;
  speechSynthesis.speak(u);
  lastSpoken = { text, at: Date.now(), status: (S.lastFb && S.lastFb.status) || "" };
}

export function maybeSpeak(fb) {
  if (!hasTTS) return;
  const text = fb.status === "mistake" && fb.avoid_this ? `${fb.avoid_this} ${fb.do_this}` : fb.do_this;
  const since = Date.now() - lastSpoken.at;
  const newMistake = fb.status === "mistake" && lastSpoken.status !== "mistake";
  if (newMistake) return speak(text, true);                    // interrupt for a new mistake
  if (speechSynthesis.speaking) return;                         // let the current sentence finish
  if (fb.status === "unclear" && since < 7000) return;          // don't nag about the view
  if (!similar(text, lastSpoken.text) && since > 2500) return speak(text);
  if (since > 15000) return speak(text);                        // gentle reminder if stuck
}

// ---------- voice commands ----------
let rec = null;
const CMD = {
  next: /\b(next|skip)\b|ileri|sonraki|geç/i,
  back: /\b(back|previous)\b|geri|önceki/i,
  repeat: /\b(repeat|again)\b|tekrar/i,
  pause: /\b(pause|stop)\b|\bdur\b|durdur/i,
  start: /\b(start|go|resume)\b|başla|devam/i,
  check: /\b(check|look)\b|kontrol|bak/i,
};

export const voiceSupported = () => !!(window.SpeechRecognition || window.webkitSpeechRecognition);

// handlers: { next, back, repeat, pause, start, check }
export function startVoiceCommands(handlers) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) return false;
  stopVoiceCommands();
  rec = new SR();
  rec.continuous = true;
  rec.lang = speechLang();
  rec.onresult = (ev) => {
    if (hasTTS && speechSynthesis.speaking) return; // ignore our own voice
    const said = ev.results[ev.results.length - 1][0].transcript.toLocaleLowerCase();
    for (const name of ["next", "back", "repeat", "pause", "start", "check"]) {
      if (CMD[name].test(said)) { handlers[name] && handlers[name](); break; }
    }
  };
  rec.onend = () => { if (rec) try { rec.start(); } catch { /* already running */ } };
  try { rec.start(); } catch { /* ignore */ }
  return true;
}

export function stopVoiceCommands() {
  if (!rec) return;
  const r = rec; rec = null;
  r.onend = null;
  try { r.stop(); } catch { /* ignore */ }
}
