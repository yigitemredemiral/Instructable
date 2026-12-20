// ============================================================
//  GEMINI — prompts, JSON schemas and the API call.
// ============================================================
import { S, $, DEFAULT_MODEL, FALLBACK_MODELS, currentStep } from "./state.js";
import { t, outputLanguageName } from "./i18n.js";

export const COACH_SYSTEM = `You are a live, hands-on coach looking through the user's camera in real time. You see a new frame every couple of seconds.
The user's hands are busy, so your words are read aloud and your highlights are drawn on top of the live video.

FEEDBACK RULES
- do_this: exactly ONE concrete next physical move, as a command, max 12 words. ("Fold the bottom corner up to the top corner.")
- Name parts by what is visible: "the top point", "the red wire", "the corner nearest you". Left/right = as seen in the image.
- avoid_this: if something is wrong or about to go wrong, a short "Don't ..." warning. Else "".
- A mistake that must be undone: do_this starts with "Undo"/"Unfold" and says how to redo it.
- Step finished: step_complete=true, do_this = short praise.
- Can't see (no object, hands covering it, blurry, too far): status "unclear" and tell them how to fix the view.
- Only mark step_complete when the "done" criteria are clearly visible.

HIGHLIGHT RULES (drawn on the video, so be precise)
- highlights: 1-2 boxes on Image 1. kind "target" = the exact part to grab/touch/move next.
  kind "destination" = where it should go. kind "warning" = the part that is wrong.
- box_2d = [ymin, xmin, ymax, xmax], integers normalized 0-1000 relative to Image 1. Keep boxes tight.
- arrow: if the move has a direction (fold, slide, rotate, plug in), give from=[y,x] on the part and to=[y,x] where it goes (0-1000). Leave it out if no motion.
- label: 1-3 words ("this corner", "fold to here", "wrong side").
- If status is "unclear", return empty highlights.
- keypoints: only when the prompt asks for them. Each is {label, point:[y, x]} (0-1000, Image 1), exactly on the named point of the object.
- outline: only when the prompt asks for it. The visible outline of the paper as corner points [y, x] (0-1000, Image 1), in order around the shape.`;

export const COACH_SCHEMA = {
  type: "OBJECT",
  properties: {
    what_i_see: { type: "STRING" },
    status: { type: "STRING", enum: ["done", "on_track", "mistake", "unclear"] },
    step_complete: { type: "BOOLEAN" },
    confidence: { type: "NUMBER" },
    do_this: { type: "STRING" },
    avoid_this: { type: "STRING" },
    highlights: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          label: { type: "STRING" },
          kind: { type: "STRING", enum: ["target", "destination", "warning"] },
          box_2d: { type: "ARRAY", items: { type: "INTEGER" } },
        },
        required: ["label", "kind", "box_2d"],
      },
    },
    arrow: {
      type: "OBJECT",
      properties: {
        from: { type: "ARRAY", items: { type: "INTEGER" } },
        to: { type: "ARRAY", items: { type: "INTEGER" } },
        label: { type: "STRING" },
      },
      required: ["from", "to", "label"],
    },
    outline: { type: "ARRAY", items: { type: "ARRAY", items: { type: "INTEGER" } } },
    keypoints: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          label: { type: "STRING" },
          point: { type: "ARRAY", items: { type: "INTEGER" } },
        },
        required: ["label", "point"],
      },
    },
  },
  required: ["what_i_see", "status", "step_complete", "confidence", "do_this", "avoid_this", "highlights"],
  propertyOrdering: ["what_i_see", "status", "step_complete", "confidence", "do_this", "avoid_this", "highlights", "arrow", "outline", "keypoints"],
};

export const PLAN_SYSTEM = `You turn a user's goal into a short plan of physical steps that a camera can verify one by one.
Look at the image to see what they actually have, and adapt the plan to it.
3-8 steps. Each step: short title, a one-sentence instruction (a command), what it visibly looks like when done, and 1-3 common mistakes written as "symptom -> fix".
is_paper_folding: true if the task is folding a sheet of paper (origami, paper plane, envelope...), else false.`;

export const PLAN_SCHEMA = {
  type: "OBJECT",
  properties: {
    name: { type: "STRING" },
    context: { type: "STRING" },
    is_paper_folding: { type: "BOOLEAN" },
    steps: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          title: { type: "STRING" },
          instruction: { type: "STRING" },
          looks_like: { type: "STRING" },
          mistakes: { type: "ARRAY", items: { type: "STRING" } },
        },
        required: ["title", "instruction", "looks_like", "mistakes"],
      },
    },
  },
  required: ["name", "context", "steps"],
};

export const planLanguageLine = () =>
  `Write name, title and instruction in ${outputLanguageName()}. Write looks_like and mistakes in English.`;

// Schema for this call: on paper tasks the outline (and the step's keypoints) are REQUIRED,
// otherwise models often leave optional fields out and nothing can be drawn on the paper.
export function coachSchema() {
  const s = currentStep();
  if (!S.plan || !S.plan.paper) return COACH_SCHEMA;
  const req = [...COACH_SCHEMA.required, "outline"];
  if (s && s.keypoints && s.keypoints.length) req.push("keypoints");
  return { ...COACH_SCHEMA, required: req };
}

export function coachPrompt(hasRef, cvSummary = "") {
  const s = currentStep(), plan = S.plan;
  const prev = plan.steps[S.stepIdx - 1], next = plan.steps[S.stepIdx + 1];
  const kp = s.keypoints && s.keypoints.length
    ? `Also return "keypoints": for each label below, the [y, x] point (0-1000, Image 1) on the object. Omit a label you cannot see. Never invent labels.\n` +
      s.keypoints.map((k) => `- "${k.label}": ${k.desc}`).join("\n")
    : "";
  return [
    `TASK: ${plan.name}. ${plan.context || ""}`,
    `CURRENT STEP ${S.stepIdx + 1}/${plan.steps.length}: "${s.title}"`,
    `Instruction: ${s.instruction}`,
    `Done looks like: ${s.looks_like}`,
    `Common mistakes:\n${(s.mistakes || []).map((m) => "- " + m).join("\n")}`,
    prev ? `Previous step (should already be done): ${prev.looks_like}` : "",
    next ? `Next step: ${next.instruction}` : "This is the final step.",
    S.lastFb ? `Your last instruction was: "${S.lastFb.do_this}" — check if they did it; don't repeat yourself word for word if they're mid-move.` : "",
    S.mistakeStreak >= 2 ? "They keep struggling: break it into the very first tiny move and highlight exactly where to put their fingers." : "",
    kp,
    plan.paper ? paperLines(s) : "",
    cvSummary ? `LOCAL OPENCV MEASUREMENT: ${cvSummary}` : "",
    `Write do_this, avoid_this, what_i_see and all labels in ${outputLanguageName()}.`,
    `Image 1 = LIVE camera frame (all coordinates refer to it).${hasRef ? " Image 2 = REFERENCE of this step done." : ""}`,
  ].filter(Boolean).join("\n");
}

function paperLines(s) {
  const lines = [`PAPER TASK: also return "outline": the visible outline of the whole paper (all layers together) as 3-12 corner points [y, x] (0-1000, Image 1), going around the shape in order. Follow the real paper edges, not a bounding box.`];
  if (!s.moves && !s.action) lines.push(`If the next move is a fold: arrow.from = the exact point of the paper that moves (e.g. the corner), arrow.to = exactly where that point must land.`);
  return lines.join("\n");
}

// Pulls JSON out of a model answer even if it is wrapped in ``` fences or has text around it.
export function parseJsonLoose(text) {
  try { return JSON.parse(text); } catch { /* try harder */ }
  const cleaned = String(text || "").replace(/```(?:json)?/gi, "");
  const a = cleaned.indexOf("{"), b = cleaned.lastIndexOf("}");
  if (a >= 0 && b > a) {
    try { return JSON.parse(cleaned.slice(a, b + 1)); } catch { /* fall through */ }
  }
  return null;
}

const TIMEOUT_MS = 12000;
const cooldown = new Map();    // model -> time (ms) until we try it again
let lastGood = "";

// Models to try, in order: the one that worked last, the chosen one, then the fallbacks; cooling-down ones last.
function candidates() {
  const chosen = (S.settings.model || "").trim() || DEFAULT_MODEL;
  const list = [];
  for (const m of [lastGood, chosen, ...FALLBACK_MODELS]) if (m && !list.includes(m)) list.push(m);
  const now = Date.now();
  return [...list.filter((m) => (cooldown.get(m) || 0) <= now), ...list.filter((m) => (cooldown.get(m) || 0) > now)];
}

async function callModel(model, key, system, parts, schema) {
  const useThinking = S.settings.thinking !== "off" && !S.noThinkingModels.has(model);
  const generationConfig = { responseMimeType: "application/json", responseSchema: schema };
  if (useThinking) generationConfig.thinkingConfig = { thinkingLevel: S.settings.thinking };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  let res;
  try {
    res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      signal: ctrl.signal,
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ role: "user", parts }], generationConfig }),
    });
  } catch (e) {
    if (e.name === "AbortError") throw Object.assign(new Error(`${model} timeout`), { code: "timeout" });
    throw Object.assign(new Error(`${model}: ${e.message}`), { code: "network" });
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    const body = await res.text();
    // this model does not accept the thinking setting -> stop sending it and retry once
    if (res.status === 400 && useThinking && /thinking/i.test(body)) {
      S.noThinkingModels.add(model);
      return callModel(model, key, system, parts, schema);
    }
    throw Object.assign(new Error(`Gemini ${res.status} (${model}): ${body.slice(0, 160)}`), { status: res.status });
  }
  const data = await res.json();
  const cand = data.candidates && data.candidates[0];
  const text = ((cand && cand.content && cand.content.parts) || []).filter((p) => !p.thought).map((p) => p.text || "").join("");
  const obj = text ? parseJsonLoose(text) : null;
  if (!obj) {
    const why = (cand && cand.finishReason) || (data.promptFeedback && data.promptFeedback.blockReason) || "empty";
    throw Object.assign(new Error(`No usable answer from ${model} (${why})`), { code: "noanswer" });
  }
  return obj;
}

// Calls Gemini; on overload (429/5xx), timeout, network error or unknown model it moves on to the next model.
// Returns the parsed JSON (with ._model = the model that answered).
// Throws Error with .status (HTTP) or .code ("nokey" | "noanswer" | "timeout" | "network").
export async function gemini(system, parts, schema) {
  const key = (S.settings.key || "").trim();
  if (!key) {
    $("settings").classList.add("open");
    throw Object.assign(new Error(t("addKey")), { code: "nokey" });
  }
  let lastErr = null;
  for (const model of candidates()) {
    try {
      const obj = await callModel(model, key, system, parts, schema);
      lastGood = model;
      cooldown.delete(model);
      obj._model = model;
      return obj;
    } catch (e) {
      lastErr = e;
      const st = e.status;
      if (st === 429) cooldown.set(model, Date.now() + 45000);
      else if (st >= 500 || e.code === "timeout" || e.code === "network") cooldown.set(model, Date.now() + 20000);
      else if (st === 404) cooldown.set(model, Date.now() + 3600000);
      else throw e;                       // 400/401/403 or a bad answer: trying other models will not help
      if (lastGood === model) lastGood = "";
    }
  }
  throw lastErr || new Error("Gemini unavailable");
}
