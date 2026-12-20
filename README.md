# Live Co-Pilot (Python OpenCV + Gemini)

**OpenCV** tracks your paper in real time (~7 FPS, local, zero API calls) and draws live arrows, dashed fold lines, and glowing corner markers directly on the video.  
**Gemini** verifies the folds and speaks coaching instructions — assisted by OpenCV's cropped paper view + geometry measurements, with automatic timeout and multi-model fallback when a model has high demand (503/429).

## Quick Start

1. Install Python dependencies (one time):
   ```powershell
   cd C:\Users\nilsu\.gemini\antigravity\scratch\origami-copilot
   pip install -r requirements.txt
   ```
2. Start the server:
   ```powershell
   python server.py
   ```
3. Open **http://localhost:8765** in Chrome or Edge.
4. Click **⚙**, paste your free Gemini API key from https://aistudio.google.com/apikey, and press **Start**.

## Using on a phone
Phone browsers require HTTPS for camera access. With `python server.py` running on port 8765:
- Run `cloudflared tunnel --url http://localhost:8765` and open the `https://...trycloudflare.com` URL on your phone.
- Or use your phone as a laptop webcam (DroidCam / Camo) and select it in **⚙ → Camera**.

## How it works
- **In-browser paper detector (`paperfinder.js`, default)**: finds the paper outline and corners right in the browser (~10×/s, no server needed, robust to wooden/coloured tables, shadows and hands; tap the paper to pick it). It feeds the same on-paper overlay; nothing is drawn on the paper unless it is really found. Turn off "Detect paper in the browser" in ⚙ to use the Python OpenCV tracker for this instead.
- **Live OpenCV tracker (`/ws/track`)**: detects the paper polygon, corners, and orientation locally on every frame. Draws the paper outline, dashed fold line, animated arrow, and corner targets — even if Gemini is busy.
- **OpenCV-assisted Gemini (`/api/coach`)**: sends Gemini a zoomed-in crop of the paper + OpenCV's measured shape/corners, only when your hands pause after a fold. Automatically falls back across `gemini-2.5-flash` → `gemini-2.5-flash-lite` → `gemini-2.0-flash` → `gemini-flash-latest` on 503/429 or timeout.
