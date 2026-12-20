// ============================================================
//  I18N — Turkish / English UI text.
// ============================================================
import { S } from "./state.js";

const T = {
  en: {
    goalPlaceholder: "What do you want to do? e.g. fold a paper boat",
    anyTask: "✨ Any task",
    start: "Start", stop: "Stop",
    check: "Check now",
    ready: "READY", paused: "paused",
    live: "LIVE · {lat}s · every {int}s",
    pickHint: "Pick a preset or type a goal, then press Start.",
    typeHint: "Type what you want to do, then Start.",
    pointCamera: "Point the camera at your stuff.",
    stepTitle: "{name} · step {n}/{total}: {title}",
    iSee: "I see: ",
    settings: "Settings",
    apiKey: "Gemini API key (aistudio.google.com/apikey)",
    model: "Model id",
    thinking: "Thinking (lower = faster)",
    thinkingOff: "Off (don't send)",
    camera: "Camera",
    rotate: "Rotate picture",
    interval: "Fastest update interval (seconds)",
    mirror: "Mirror (front/laptop camera)",
    speak: "Speak instructions",
    voiceIn: "Voice commands (“next”, “back”, “repeat”, “pause”)",
    language: "Language",
    reset: "Reset task",
    plan: "Plan", log: "Log", close: "Close",
    status_done: "✓ STEP DONE", status_on_track: "→ KEEP GOING",
    status_mistake: "✋ FIX THIS", status_unclear: "? CAN'T SEE", status_error: "ERROR",
    addKey: "Add your Gemini API key in ⚙ settings.",
    planning: "🧠 Planning steps for:<br>{goal}",
    cantPlan: "Couldn't plan: {msg}",
    noSteps: "No steps returned",
    cameraNotReady: "Camera not ready yet.",
    finished: "🎉 Done — {name}!",
    youFinished: "You finished!",
    next: "Next:",
    stepN: "Step {n}.",
    voiceNeedsChrome: "Voice commands need Chrome, Edge or Safari.",
    rateLimited: "rate limited, slowing to {s}s",
    camDenied: "Camera blocked. Allow the camera for this site in the browser settings, then reload.",
    camNotFound: "No camera found.",
    camBusy: "The camera is being used by another app. Close it and reload.",
    camInsecure: "The camera only works over https:// (or http://localhost).",
    camOther: "Camera error: {msg}",
    grab: "grab", here: "here",
    showPaper: "Show the whole paper to the camera",
    cameraN: "Camera {n}",
    flipIt: "Turn over", rotateIt: "Rotate",
    paperCv: "Paper ✓ live", paperAi: "Paper ✓ (AI)", paperMissing: "Paper not found",
  },
  tr: {
    goalPlaceholder: "Ne yapmak istiyorsun? örn. kağıttan kayık katla",
    anyTask: "✨ Herhangi bir görev",
    start: "Başla", stop: "Durdur",
    check: "Şimdi kontrol et",
    ready: "HAZIR", paused: "duraklatıldı",
    live: "CANLI · {lat}sn · her {int}sn",
    pickHint: "Hazır bir görev seç ya da hedefini yaz, sonra Başla'ya bas.",
    typeHint: "Ne yapmak istediğini yaz, sonra Başla.",
    pointCamera: "Kamerayı malzemelerine doğrult.",
    stepTitle: "{name} · adım {n}/{total}: {title}",
    iSee: "Görüyorum: ",
    settings: "Ayarlar",
    apiKey: "Gemini API anahtarı (aistudio.google.com/apikey)",
    model: "Model",
    thinking: "Düşünme (düşük = hızlı)",
    thinkingOff: "Kapalı (gönderme)",
    camera: "Kamera",
    rotate: "Görüntüyü döndür",
    interval: "En kısa güncelleme aralığı (saniye)",
    mirror: "Ayna (ön/laptop kamerası)",
    speak: "Talimatları sesli oku",
    voiceIn: "Sesli komutlar (“ileri”, “geri”, “tekrar”, “dur”)",
    language: "Dil",
    reset: "Görevi sıfırla",
    plan: "Plan", log: "Kayıt", close: "Kapat",
    status_done: "✓ ADIM TAMAM", status_on_track: "→ DEVAM",
    status_mistake: "✋ DÜZELT", status_unclear: "? GÖREMİYORUM", status_error: "HATA",
    addKey: "⚙ ayarlarından Gemini API anahtarını ekle.",
    planning: "🧠 Adımlar hazırlanıyor:<br>{goal}",
    cantPlan: "Plan çıkarılamadı: {msg}",
    noSteps: "Hiç adım gelmedi",
    cameraNotReady: "Kamera henüz hazır değil.",
    finished: "🎉 Bitti — {name}!",
    youFinished: "Tamamladın!",
    next: "Sıradaki:",
    stepN: "Adım {n}.",
    voiceNeedsChrome: "Sesli komutlar için Chrome, Edge veya Safari gerekli.",
    rateLimited: "istek limiti, aralık {s}sn'ye çıkarıldı",
    camDenied: "Kamera engellendi. Tarayıcı ayarlarından bu siteye kamera izni ver ve sayfayı yenile.",
    camNotFound: "Kamera bulunamadı.",
    camBusy: "Kamera başka bir uygulamada açık. Onu kapatıp sayfayı yenile.",
    camInsecure: "Kamera sadece https:// (veya http://localhost) üzerinden çalışır.",
    camOther: "Kamera hatası: {msg}",
    grab: "tut", here: "buraya",
    showPaper: "Kağıdın tamamını kameraya göster",
    cameraN: "Kamera {n}",
    flipIt: "Ters çevir", rotateIt: "Döndür",
    paperCv: "Kağıt ✓ canlı", paperAi: "Kağıt ✓ (AI)", paperMissing: "Kağıt bulunamadı",
  },
};

export function t(key, vars = {}) {
  const s = (T[S.settings.lang] && T[S.settings.lang][key]) ?? T.en[key] ?? key;
  return s.replace(/\{(\w+)\}/g, (_, k) => (k in vars ? String(vars[k]) : `{${k}}`));
}

// Step text in the chosen language (presets carry *_tr fields; AI plans are already in the chosen language).
export const stepTitle = (s) => (S.settings.lang === "tr" && s.title_tr) || s.title;
export const stepInstruction = (s) => (S.settings.lang === "tr" && s.instruction_tr) || s.instruction;
export const planName = (p) => (S.settings.lang === "tr" && p.name_tr) || p.name;

export const speechLang = () => (S.settings.lang === "tr" ? "tr-TR" : "en-US");
export const outputLanguageName = () => (S.settings.lang === "tr" ? "Turkish" : "English");

// Fill every element that has data-i18n="key" (text) or data-i18n-ph="key" (placeholder).
export function applyStaticTexts() {
  document.documentElement.lang = S.settings.lang;
  document.querySelectorAll("[data-i18n]").forEach((el) => { el.textContent = t(el.dataset.i18n); });
  document.querySelectorAll("[data-i18n-ph]").forEach((el) => { el.placeholder = t(el.dataset.i18nPh); });
}
