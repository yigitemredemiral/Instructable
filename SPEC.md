# Instructable — Spec (current codebase)

Point a camera (phone or computer) at a task and get live step-by-step guidance, with the next move highlighted on screen and spoken aloud. Hackathon demo: folding an origami paper cup.

**Status (branch `feat/web-app`, merged with `main` b699372):** the modular web app (§3–§4) plus the team's Python server. `python server.py` serves the app and runs live OpenCV paper detection (`/ws/track`, `vision.py`, now robust to wooden/coloured tables and with sharpened corners); the browser reads named corners straight off that outline, so fold guides appear on the paper immediately, and the AI only judges the step and handles free-form folds. Without the server the AI outlines the paper and a colour tracker follows it. Gemini calls fall back across models on 429/5xx/timeouts. 7 presets: cup, cat, dog, helmet, fortune teller, heart, whale (dog/heart/whale from `dataset.json` with diagrams). The sections below are the original plan; see README.md for how the code is organised now.

This spec describes the code, then how we split it and build features on branches. Coding agents: read the whole file first and only touch the files your task allows.

---

## 1. What exists now (commit `e6f6205`)

No build step. Plain HTML + JavaScript, served as static files (`npx serve .`, Netlify Drop, or any static host).

| File | What it does |
|---|---|
| `index.html` | Layout and CSS: top bar (preset select, goal input, Start, ⚙), camera stage (`<video>` hidden, `<canvas id="view">` visible, HUD pills, reference image, toast), bottom sheet (step bar, instruction, warning, "I see", buttons ◀ / Check now / 🔊 / ▶), settings drawer (API key, model, camera, interval, mirror, speech, voice commands, plan, log). |
| `presets.js` | `window.PRESETS`: hand-written step rubrics. Includes `origami-cup` (7 steps: start position, triangle, right corner across, left corner across, front flap down, flip + back flap down, open). Each step: `title`, `instruction`, `looks_like`, `mistakes[]`, optional `image`. |
| `app.js` | Everything else (~550 lines): settings in `localStorage`, prompts and JSON schemas, camera + render, overlay drawing, Gemini calls, live loop, step logic, UI, speech, voice commands, boot. |
| `images/` | Empty. Reference photos `step1.jpg` … `step7.jpg` go here. |

### 1.1 Runtime flow
1. Boot: camera starts (`facingMode: ideal "environment"`, or the saved `deviceId`), render loop starts.
2. User picks a preset, or types a goal. With a goal, Start sends one frame + the goal to Gemini with `PLAN_SYSTEM` / `PLAN_SCHEMA` and gets a 3–8 step plan.
3. Start → live mode. A 120 ms timer measures motion on a 64×48 thumbnail. A frame is sent (`coachOnce`) when: the interval has passed, nothing is in flight, and either the picture changed, 6 s passed, or there is no feedback yet; not while the camera is shaking.
4. `coachOnce` sends `COACH_SYSTEM` + `coachPrompt()` + live JPEG (Image 1) + optional reference image (Image 2) with `COACH_SCHEMA`.
5. The answer (`status`, `step_complete`, `confidence`, `do_this`, `avoid_this`, `highlights[]` boxes, optional `arrow`) is drawn on the canvas, shown in the sheet and maybe spoken.
6. Step done → next step and its instruction is spoken. Last step → finish.
7. HTTP 429 → interval doubles up to 15 s; success → interval shrinks back.

### 1.2 Things done right (keep them)
- Video and overlay are drawn on ONE canvas; the frame sent to Gemini goes through the same `drawFrame` transform, so boxes line up with the screen.
- Coordinates are `0–1000`, boxes `[ymin, xmin, ymax, xmax]`, points `[y, x]`, relative to Image 1 (the live frame). The prompt says so explicitly.
- Answers that arrive after the user changed step are dropped.
- Speech only talks when the advice changes, interrupts for a new mistake.

## 2. Non-negotiables

1. Camera needs HTTPS on phones (`http://localhost` is fine on a computer).
2. One canvas for video + overlay. Every rotation/mirror happens in `drawFrame`, never in CSS, and the captured frame uses the same transform.
3. Image 1 is always the live frame; all coordinates refer to it.
4. Never more than one Gemini request in flight.
5. Manual buttons (◀ ▶ 🔊) and keyboard always work, whatever the AI does.
6. Never commit an API key. The key is typed in ⚙ and stays in the browser's `localStorage`.
7. Use a billing-enabled key for the demo; on the free tier the 429 back-off can freeze the demo for up to 15 s.

---

## 3. Phase 0 — split `app.js` into modules on `main` (one person, ~45 min, NO behaviour change)

Four people editing one 550-line file means merge conflicts. Before any feature branch, split it into ES modules. Behaviour, UI and prompts must stay exactly the same.

`index.html`: replace the two script tags with `<script type="module" src="js/main.js"></script>`. (Modules need a server; `npx serve .` already is one. Opening the file directly will not work.)

```
js/
  state.js      shared mutable state + settings (LS helper, minIntervalMs, isMobile)
  presets.js    export const PRESETS = {...}   (moved from /presets.js)
  camera.js     startCamera, drawFrame, captureJpeg, refB64, grabTiny, diff
  overlay.js    setOverlay, clearOverlay, drawOverlay, pillLabel, KIND_COLOR
  gemini.js     gemini(), COACH_SYSTEM, COACH_SCHEMA, PLAN_SYSTEM, PLAN_SCHEMA, coachPrompt
  speech.js     speak, maybeSpeak, similar, words, initVoiceCommands(handlers)
  ui.js         setStatus, showFeedback, toast, log, updateRate, renderStepBar  (display only, imports nothing from coach)
  coach.js      coachOnce, handleFeedback, live timer, startLive, stopLive, loadPlan, goToStep, planFromGoal
  main.js       boot + all DOM event bindings (buttons, keyboard, settings inputs, preset select, voice commands)
  geometry.js   created empty in Phase 0, filled by feat/geometry
```

Dependency direction (no cycles): `main → coach → {gemini, overlay, speech, ui, camera, state}`; `ui`, `overlay`, `camera`, `speech`, `gemini` import only `state` (and `presets` where needed). Shared mutable values (`plan`, `stepIdx`, `live`, `busy`, `lastFb`, streaks, `interval`, `latency`…) live in one exported object `S` in `state.js`.

Done when: app behaves exactly as before on a phone and a laptop (preset run, any-task run, skip/back/repeat, settings, voice commands), no console errors. Commit `refactor: split app.js into modules`, tag `v0-modules`.

---

## 4. Team and branches

| Person | Role | Branches | Owns these files |
|---|---|---|---|
| **P1** | App, camera, integrator (merges all PRs) | Phase 0, `feat/camera` | `js/main.js`, `js/camera.js`, `js/state.js`, `index.html` |
| **P2** | AI reliability | `feat/reliability` | `js/gemini.js`, `js/coach.js` |
| **P3** | Geometry, overlay, reference photos | `feat/geometry`, `feat/refs` | `js/geometry.js`, `js/overlay.js`, `js/presets.js` (geometry fields), `images/*` |
| **P4** | Language, demo, pitch, QA | `feat/lang` | `js/speech.js`, `js/ui.js`, text fields of `js/presets.js` |

Rules:
- Edit only your files. Need a change elsewhere → ask the owner.
- Branch from latest `main`, small commits, push often, open a PR. P1 merges after testing it on a phone.
- `js/presets.js` is shared: P3 adds geometry fields, P4 adds Turkish text fields. Each only adds fields, never rewrites the other's.
- Merge order: `feat/reliability` → `feat/camera` → `feat/geometry` → `feat/lang` → `feat/refs` (any time).

### 4.1 `feat/reliability` (P2)
- **Pin the model.** `gemini-flash-latest` is an alias that can change under us. Put an exact model id (pick it in AI Studio) as the default. Also try `gemini-robotics-er-2-preview` (built for pointing + success detection) and keep whichever wins in testing.
- **Thinking:** set the thinking level explicitly (low or medium) in `generationConfig`, check the exact field name in the current docs, measure latency.
- **Temperature:** check the docs for the chosen model; for Gemini 3-family models Google recommends leaving it at the default. Remove `temperature: 0.2` if so.
- **Robust parsing:** if `candidates` is empty or `finishReason` is not `STOP`, or `JSON.parse` fails → treat as `status: "unclear"`, log it, do not show a raw error.
- **Advance rule:** always require 2 consecutive `step_complete` answers with `confidence >= 0.7` (remove the single-answer shortcut).
- **`mistakeStreak`:** reset to 0 on any non-mistake answer.
- **Schema extension for geometry (contract for P3):** add optional `keypoints: [{ label: STRING, point: [INTEGER, INTEGER] }]` to `COACH_SCHEMA`. In `coachPrompt`, when the current step has `keypoints` defined, append:
  ```
  Also return "keypoints": for each of these labels, the [y, x] point (0-1000, Image 1) on the PAPER. Omit a label you cannot see. Never invent labels.
  - "<label>": <desc>
  ```
- Done when: 3 full preset runs on the demo rig with no false step advance.

### 4.2 `feat/camera` (P1)
- **Rotate setting** in ⚙: 0 / 90 / 180 / 270, saved in `localStorage`. Applied in `drawFrame` together with mirror (canvas width/height swap for 90/270). A laptop webcam tilted down at the desk sees the table from the far side, so its picture is upside down for the user; 180° fixes it.
- **Mirror default:** replace the user-agent test (iPads report as Mac) with the track: mirror on by default only if `track.getSettings().facingMode === "user"` or the facing mode is unknown on a computer.
- **Wake lock:** request again on `visibilitychange` when the page becomes visible.
- **Camera errors:** clear messages for `NotAllowedError`, `NotFoundError`, `NotReadableError`; refresh the camera list on `devicechange`.
- Done when: works on iPhone Safari, Android Chrome, Mac Chrome/Safari, Windows Chrome with built-in and USB webcam; with 180° on, boxes still land on the right parts.

### 4.3 `feat/geometry` (P3) — the precise "move this corner exactly here"
Model boxes are rough guesses. For preset steps we let the model find **corners** (easy for it) and compute the **exact** target and crease with geometry.

Add to preset steps (in `js/presets.js`):
```js
keypoints: [{ label, desc }],          // sent to the model (via P2's schema extension)
guide: "fold" ,                        // which compute function to use
```

`js/geometry.js` (all math in canvas pixels, never in 0–1000 space, because x and y scale differently):
```js
export const add=(a,b)=>({x:a.x+b.x,y:a.y+b.y}), sub=(a,b)=>({x:a.x-b.x,y:a.y-b.y});
export const mul=(a,k)=>({x:a.x*k,y:a.y*k}), dot=(a,b)=>a.x*b.x+a.y*b.y, len=(a)=>Math.hypot(a.x,a.y);
export const lerp=(a,b,t)=>add(a,mul(sub(b,a),t));
// Folding P onto Q: the crease is the perpendicular bisector of PQ.
export function creaseFromFold(p,q,halfLenFactor){
  const m=mul(add(p,q),0.5), v=sub(q,p), L=len(v), n={x:-v.y/L,y:v.x/L};
  return [add(m,mul(n,halfLenFactor*L)), sub(m,mul(n,halfLenFactor*L))];
}
// Reflect P across the line through A and B.
export function reflect(p,a,b){
  const d=sub(b,a), t=dot(sub(p,a),d)/dot(d,d);
  return sub(mul(add(a,mul(d,t)),2),p);
}
```

Origami cup mapping (preset step numbers as in `presets.js`):

| Preset step | keypoints | grab → target, crease |
|---|---|---|
| 2 Fold into a triangle | `top_corner`, `bottom_corner` | bottom_corner → top_corner; crease = creaseFromFold(grab, target, 0.5) |
| 3 Right corner across | `left_corner` (A), `right_corner` (B), `top_corner` (C) of the triangle | B → lerp(A, C, 2 − √2 ≈ 0.5858); crease factor (√2 − 1)/2 ≈ 0.207 |
| 4 Left corner across | `left_corner`, `right_tip` (rightmost point of the shape, made by the previous fold) | left_corner → right_tip; crease factor (√2 − 1)/2 |
| 5 Front flap down | `apex`, `left_shoulder` (leftmost point), `right_shoulder` (rightmost point) | apex → reflect(apex, left_shoulder, right_shoulder); crease = [left_shoulder, right_shoulder] |
| 6 Flip it over | — | no guide |
| 7 Back flap down | same as 5 | same as 5 |
| 8 Open the cup | — | no guide |

Why: in a right-isosceles triangle A (left), B (right), C (top), folding B onto the left edge so the flap's top edge is horizontal puts B at A + (2 − √2)(C − A); the crease reaches ≈ 0.207·|B→target| each side of its midpoint. Step 4 is the mirror and its target is exactly the corner made in step 3. The flaps' top edges form the line through both shoulders: the crease for steps 5 and 7. Assumes a roughly top-down camera.

Drawing (in `js/overlay.js`), when the step has a guide and all its keypoints are present:
- grab: pulsing filled circle (cyan, label "grab"/"tut"); target: ring (green, "here"/"buraya"); curved arrow grab → target; crease: dashed white line.
- Smooth keypoints between answers: EMA with alpha 0.5 if the new point is within 8 % of the frame diagonal, else jump.
- If a keypoint is missing → fall back to the model's boxes/arrow for that answer.
- Model "warning" boxes are always drawn.
- Also fix the existing glitch: match boxes between answers **by `kind`**, not by array index.

Done when: on the demo rig, the target ring for step 3 lands on the left edge with the flap's top edge level when folded to it, 9/10 tries.

### 4.4 `feat/refs` (P3)
- Fold the cup on the demo rig (same phone, same light, same table) and photograph the finished state of each step → `images/step1.jpg` … `step8.jpg` (long side ≤ 1024 px).
- Keep ~10 extra photos per step (done / not done / hands in view / typical mistake) in a separate folder outside the repo for testing prompts; note the results per step.

### 4.5 `feat/lang` (P4)
- Language setting in ⚙: `tr` / `en`, saved in `localStorage`.
- Turkish fields in presets: `instruction_tr`, `title_tr`; UI shows/speaks the selected language.
- Prompt line added via an exported getter in `speech.js`/`ui.js` that P2's `coachPrompt` reads: `Write do_this, avoid_this and labels in Turkish.` (coordinate with P2: one line in `gemini.js`).
- Speech: `u.lang = "tr-TR"` when Turkish; pick a Turkish voice if available.
- **Fix `words()`** in `speech.js`: `/[^a-z0-9 ]/g` deletes ş, ı, ğ, ü, ö, ç and breaks the "don't repeat yourself" check. Use `/[^\p{L}\p{N} ]/gu`.
- Voice commands in Turkish too: "ileri", "geri", "tekrar", "dur", "devam", "kontrol".
- All UI strings (buttons, status pills, toasts) in both languages.

---

## 5. Demo settings checklist
- Exact model id pinned (not an alias), billing-enabled key entered in ⚙ on the demo phone.
- Interval 1.5 s, speech on, language chosen, rotate/mirror correct for the rig.
- Phone on a stand 35–45 cm above a matte, contrasting table, looking straight down; lamp on; own hotspot.
- Reference photos present for every step.
- Backup video of a full successful run recorded.

## 6. Acceptance checks (before code freeze)
- Full origami cup preset run, 3 times in a row, no false advance, on the demo rig.
- Any-task mode makes a sensible plan for at least one prepared second object.
- iPhone Safari, Android Chrome, Mac, Windows: camera starts, correct camera, no black screen, overlay aligned after rotating the phone or resizing the window.
- Slow network: no request pile-up; buttons still work.
- No API key anywhere in the repo.

## 7. Agent prompts

Phase 0 (P1):
```
Read SPEC.md fully. Do Phase 0 (§3): split app.js and presets.js into the ES modules listed, with exactly the same behaviour, UI, prompts and settings. No new features. Then tell me how to verify nothing changed.
```

Feature branch (everyone):
```
Read SPEC.md fully. We are on branch <branch>. You may ONLY edit: <files from §4>. Implement §<section> exactly. Do not change prompts, schemas or behaviour outside that section. After each piece, stop and tell me how to test it on my phone.
```
