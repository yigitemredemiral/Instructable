# Instructable

Point your phone camera at anything and get live, step-by-step guidance, with the next move highlighted on screen.

**Loop:** camera frame → Gemini (sees the frame, checks the step, finds the parts) → exact highlights drawn over the live video + spoken aloud → next frame.

## Run on a laptop
```
npx serve .
```
Open http://localhost:3000, tap ⚙, paste your key from https://aistudio.google.com/apikey, pick a preset (or type a goal), then press Start.
(The app uses ES modules, so it must be served; opening `index.html` directly as a file will not work.)

## Run on a phone
Phone browsers only allow the camera over **https**. Pick one:
- **Netlify Drop** (easiest): drag this folder onto https://app.netlify.com/drop and open the https link on your phone.
- **Tunnel**: `npx serve .` on the laptop, then `cloudflared tunnel --url http://localhost:3000`, then open the https URL on the phone.
- Or use the phone as a laptop webcam (Continuity Camera, Camo, DroidCam) and pick it in ⚙ → Camera.

## How it works
- **Presets** (`js/presets.js`), Turkish + English: paper cup (8 steps), cat face (9), dog face (8), samurai helmet (9), fortune teller (10), heart (13). Folding sequences from origami.me and redtedart.com. Use these for the demo.
- **Shown on the paper:** on paper tasks the AI outlines the paper every frame (white glowing outline = "paper recognised"). For each fold, the part that moves is coloured, a looping animation folds it over the crease, the place it lands is dashed green, the crease is dashed white, plus a *grab* dot and a *here* ring.
- **Exact folds:** on preset steps the AI only finds the paper's corners (keypoints); `js/geometry.js` computes exactly which corner goes where, the crease, the flap and where it lands. Steps without exact geometry (e.g. "make the ears") use the AI's own from→to arrow, drawn the same way on the paper.
- **Follows the paper:** between AI answers `js/tracker.js` follows the paper by its colour (~10×/s), so the drawing stays on the paper when it moves. If the paper and the table have nearly the same colour it switches itself off — use coloured paper on a contrasting table.
- **Any task:** type a goal ("fold a paper boat", "wire an LED on this breadboard"). The AI looks at the first frame and writes a 3–8 step plan; highlights are the AI's boxes (cyan = move this, green = put it here, amber = wrong) and arrow.
- **Step check:** a step only advances after **two confident "done" answers in a row**. ◀ ▶ always work manually.
- **Live:** a new frame goes out as soon as the previous answer is back (min interval in ⚙). Frames are skipped when nothing changed; slows down automatically on rate limits (HTTP 429). A "can't see" answer keeps the last drawing, which fades.
- **Voice:** speaks only when the advice changes, interrupts for a new mistake. Optional voice commands (Chrome/Edge/Safari), Turkish or English.
- **Camera:** pick any camera, rotate 0/90/180/270, mirror. On a laptop webcam tilted at the desk, use **180°** so left/right match what you see.

## Settings (⚙)
| Setting | Default | Notes |
|---|---|---|
| Language | browser language | Türkçe / English: UI, speech, AI answers, voice commands |
| Model | `gemini-3.8-flash` | Pinned id, not a `-latest` alias. Suggestions in the list; `gemini-robotics-er-2-preview` is worth testing. |
| Thinking | `low` | Lower = faster. If a model rejects it, the app stops sending it automatically. |
| Interval | 1.5 s | Fastest update interval. |

Use a billing-enabled key for the demo: on the free tier, rate limits can slow updates to 15 s.

## Code map
```
index.html        layout + CSS
js/main.js        boot, all button/keyboard/settings bindings, render loop
js/coach.js       live loop, step logic (advance rule), any-task planning
js/gemini.js      prompts, JSON schemas, API call (timeout, thinking fallback, robust JSON)
js/overlay.js     drawing: paper outline, folding flap animation, AI boxes/arrow
js/geometry.js    fold math (target point, crease, flap, landing, fold animation)
js/tracker.js     follows the paper between AI answers
js/camera.js      camera start/switch, rotate/mirror, frame capture
js/speech.js      text-to-speech, voice commands
js/ui.js          status, instruction sheet, toast, log
js/i18n.js        Turkish / English texts
js/state.js       settings + shared state
js/presets.js     preset step lists
images/<preset>/  reference photos step1.jpg, step2.jpg, … (finished state of each step, taken on the demo setup)
```

## Reference photos
Fold the model once on the demo setup (same phone, table, light) and save the finished state of each step as `images/<preset-id>/step1.jpg`, `step2.jpg`, … (e.g. `images/origami-cup/step3.jpg`, long side ≤ 1024 px). They are shown in the corner and sent to the AI, which makes the "is this step done?" check much more reliable.
