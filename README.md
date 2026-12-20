# Instructable

Point your phone camera at anything and get live, step-by-step guidance, with the next move drawn on the real object.

**How it works:** the camera frame goes to **OpenCV** (local, ~7×/s, finds the paper and its corners) and to **Gemini** (every ~1.5 s: checks the step, spots mistakes, coaches). The fold is drawn on the paper itself: the part that moves is coloured and folds over in a loop, the place it lands is dashed green, the crease is dashed white, plus a *grab* dot and a *here* ring. Instructions are spoken (Turkish or English).

## Run (recommended: with the Python server → live OpenCV paper tracking)
```
pip install -r requirements.txt
python server.py
```
Open http://localhost:8765, tap ⚙, paste your key from https://aistudio.google.com/apikey, pick a preset, press **Başla / Start**.
The pill **"Kağıt ✓ canlı / Paper ✓ live"** means OpenCV sees the paper: the fold guide appears right away, even before the AI answers.

### On a phone
Phone browsers only allow the camera over **https**. With `python server.py` running:
`cloudflared tunnel --url http://localhost:8765` → open the `https://…trycloudflare.com` link on the phone.
Or use the phone as a laptop webcam (Continuity Camera, Camo, DroidCam) and pick it in ⚙ → Camera.

## Run without Python (static files)
`npx serve .` (or Netlify Drop). Everything works, but there is no OpenCV: the AI outlines the paper in each answer and a colour tracker keeps the drawing on the paper between answers. The pill then says **"Kağıt ✓ (AI)"**.

## Tips for good tracking
- Coloured paper on a plain table of a clearly different colour/brightness (white paper on a dark table is fine too).
- Phone on a stand 35–45 cm above the table, looking straight down; even light.
- Keep the whole paper in view.

## Presets (`js/presets.js`, Turkish + English)
| Preset | Steps | Source |
|---|---|---|
| Paper cup | 8 | traditional |
| Cat face | 9 | origami.me |
| Dog face | 5 | team dataset (`dataset.json`, diagrams `images/dog`) |
| Samurai helmet | 9 | origami.me |
| Fortune teller | 10 | origami.me |
| Heart | 8 | team dataset (diagrams `images/heart`) |
| Whale | 6 | team dataset (diagrams `images/whale`) |

Exact folds (corner onto corner, corner to centre, edge onto a line…) are computed with geometry from the paper's corners (`moves` in the preset, math in `js/geometry.js`); free-form folds ("make the ears") use the AI's own arrow, drawn the same way on the paper. Steps only advance after **two confident "done" answers in a row**; ◀ ▶ always work manually.

Reference pictures (finished state of each step) are shown in the corner and sent to the AI: dog/heart/whale use the team's diagrams; for the others add photos as `images/<preset-id>/step1.jpg`, `step2.jpg`, … (e.g. `images/origami-cup/step3.jpg`). `python generate_diagrams.py` regenerates the dog/heart/whale diagrams.

## Settings (⚙)
| Setting | Default | Notes |
|---|---|---|
| Language | browser language | Türkçe / English: UI, speech, AI answers, voice commands |
| Model | `gemini-3.8-flash` | If it is busy (429/5xx), slow, or missing, the app moves on to the next model automatically. |
| Thinking | `low` | Lower = faster. Turned off automatically for models that reject it. |
| Camera / Rotate / Mirror | auto | Laptop webcam tilted at the desk: use **180°** so left/right match what you see. |

Use a billing-enabled key for the demo; free-tier rate limits slow the updates down.

## Code map
```
server.py         FastAPI: serves the app, /ws/track live OpenCV tracking, /api/health
vision.py         OpenCV paper detection (outline + sharp corners)
generate_diagrams.py  draws the dog/heart/whale reference diagrams
dataset.json      team dataset for dog/heart/whale
index.html        layout + CSS
js/main.js        boot, all button/keyboard/settings bindings, render loop, paper pill
js/coach.js       live loop, step logic (advance rule), any-task planning
js/gemini.js      prompts, schemas, API call with model fallback, robust JSON
js/cv.js          talks to /ws/track (live outline from OpenCV)
js/overlay.js     drawing: paper outline, folding flap animation, AI boxes/arrow
js/geometry.js    fold math + reading named corners off the outline
js/tracker.js     colour tracking when there is no OpenCV server
js/camera.js      camera start/switch, rotate/mirror, frame capture
js/speech.js      text-to-speech, voice commands
js/ui.js, js/i18n.js, js/state.js, js/presets.js
```
