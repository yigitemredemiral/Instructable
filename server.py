"""
FastAPI backend for Live Co-Pilot.

- /ws/track  : Real-time local OpenCV paper tracking + AR guide (no API calls, ~10-20ms/frame)
- /api/coach : OpenCV-assisted Gemini coaching with 12s timeout + automatic model fallback on 503/429
- /api/plan  : Generates a step-by-step plan for "Any task" mode
- /          : Serves the web app (index.html, app.js, presets.js, images/)
"""

from __future__ import annotations

import base64
import json
import os
import time
from pathlib import Path
from typing import Any

import httpx
from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import vision

BASE_DIR = Path(__file__).resolve().parent
FALLBACK_MODELS = [
    "gemini-2.5-flash-lite",
    "gemini-2.5-flash",
    "gemini-2.0-flash",
    "gemini-flash-latest",
    "gemini-flash-lite-latest",
]

# Remember models that recently failed (model -> unix timestamp when we can retry it)
_MODEL_COOLDOWN: dict[str, float] = {}
_LAST_GOOD_MODEL: str = ""

COACH_SYSTEM = """You are a live, hands-on coach watching the user's camera. Your words are read aloud while their hands are busy.

FEEDBACK RULES
- do_this: exactly ONE concrete next physical move, as a short imperative command (max 12 words).
  Good: "Fold the bottom corner up to meet the top corner."
  Bad: "You might want to adjust the paper."
- Name parts by visible landmarks: "the top point", "the corner nearest you", "the coloured flap". Left/right = as seen in the image.
- avoid_this: if something is wrong or about to go wrong, a short "Don't ..." warning. Otherwise "".
- If a mistake must be undone, do_this starts with "Unfold"/"Undo" and says how to redo it.
- If the step is finished, set step_complete=true and do_this = short praise (max 6 words).
- If no object is visible, hands cover it, or it's blurry, set status="unclear" and tell them how to fix the view.
- Use the OpenCV geometry measurement provided in the prompt to help judge shape/orientation, and use your vision to verify creases, colours, and flaps.

HIGHLIGHT RULES (for general tasks)
- highlights: 0-2 boxes on Image 1. kind "target" = part to move, "destination" = where it goes, "warning" = wrong part.
- box_2d = [ymin, xmin, ymax, xmax] integers 0-1000.
- arrow: optional {from:[y,x], to:[y,x], label} in 0-1000.
- If status is "unclear", return empty highlights."""

COACH_SCHEMA = {
    "type": "OBJECT",
    "properties": {
        "what_i_see": {"type": "STRING"},
        "status": {"type": "STRING", "enum": ["done", "on_track", "mistake", "unclear"]},
        "step_complete": {"type": "BOOLEAN"},
        "confidence": {"type": "NUMBER"},
        "do_this": {"type": "STRING"},
        "avoid_this": {"type": "STRING"},
        "highlights": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "properties": {
                    "label": {"type": "STRING"},
                    "kind": {"type": "STRING", "enum": ["target", "destination", "warning"]},
                    "box_2d": {"type": "ARRAY", "items": {"type": "INTEGER"}},
                },
                "required": ["label", "kind", "box_2d"],
            },
        },
        "arrow": {
            "type": "OBJECT",
            "properties": {
                "from": {"type": "ARRAY", "items": {"type": "INTEGER"}},
                "to": {"type": "ARRAY", "items": {"type": "INTEGER"}},
                "label": {"type": "STRING"},
            },
            "required": ["from", "to", "label"],
        },
    },
    "required": ["what_i_see", "status", "step_complete", "confidence", "do_this", "avoid_this", "highlights"],
    "propertyOrdering": ["what_i_see", "status", "step_complete", "confidence", "do_this", "avoid_this", "highlights", "arrow"],
}

PLAN_SYSTEM = """You turn a user's goal into a short plan of physical steps that a camera can verify one by one.
Look at the image to see what they actually have, and adapt the plan to it.
3-8 steps. Each step: short title, a one-sentence command, what it visibly looks like when done, and 1-3 common mistakes written as "symptom -> fix"."""

PLAN_SCHEMA = {
    "type": "OBJECT",
    "properties": {
        "name": {"type": "STRING"},
        "context": {"type": "STRING"},
        "steps": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "properties": {
                    "title": {"type": "STRING"},
                    "instruction": {"type": "STRING"},
                    "looks_like": {"type": "STRING"},
                    "mistakes": {"type": "ARRAY", "items": {"type": "STRING"}},
                },
                "required": ["title", "instruction", "looks_like", "mistakes"],
            },
        },
    },
    "required": ["name", "context", "steps"],
}


app = FastAPI(title="Live Co-Pilot Backend")


@app.middleware("http")
async def no_cache(request, call_next):
    res = await call_next(request)
    res.headers["Cache-Control"] = "no-store"
    return res


class CoachRequest(BaseModel):
    image_b64: str
    step_idx: int
    preset_id: str = ""
    plan: dict[str, Any]
    last_instruction: str = ""
    mistake_streak: int = 0
    ref_b64: str | None = None
    api_key: str = ""
    model: str = "gemini-2.5-flash"


class PlanRequest(BaseModel):
    goal: str
    image_b64: str
    api_key: str = ""
    model: str = "gemini-2.5-flash"


def _candidate_models(preferred: str) -> list[str]:
    now = time.time()
    ordered: list[str] = []
    for m in [_LAST_GOOD_MODEL, preferred.strip(), *FALLBACK_MODELS]:
        if m and m not in ordered:
            ordered.append(m)
    # Put non-cooled-down models first; still keep cooled-down ones as last resort
    ready = [m for m in ordered if _MODEL_COOLDOWN.get(m, 0) <= now]
    cooling = [m for m in ordered if _MODEL_COOLDOWN.get(m, 0) > now]
    return ready + cooling


async def call_gemini_resilient(
    api_key: str,
    preferred_model: str,
    system: str,
    parts: list[dict[str, Any]],
    schema: dict[str, Any],
) -> tuple[dict[str, Any], str]:
    """Call Gemini with fast non-thinking config, short timeout, and automatic model fallback."""
    global _LAST_GOOD_MODEL
    key = api_key.strip() or os.environ.get("GEMINI_API_KEY", "").strip()
    if not key:
        raise HTTPException(status_code=400, detail="Missing Gemini API key. Paste it in ⚙ settings.")

    models = _candidate_models(preferred_model)
    last_err = "Unknown error"
    last_status = 502

    async with httpx.AsyncClient(timeout=7.5) as client:
        for m in models:
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{m}:generateContent"
            gen_cfg: dict[str, Any] = {
                "temperature": 0.2,
                "responseMimeType": "application/json",
                "responseSchema": schema,
            }
            # Disable thinking on 2.5 Flash models -> ~1s replies instead of 10s+ timeouts
            if "2.5-flash" in m:
                gen_cfg["thinkingConfig"] = {"thinkingBudget": 0}

            payload = {
                "systemInstruction": {"parts": [{"text": system}]},
                "contents": [{"role": "user", "parts": parts}],
                "generationConfig": gen_cfg,
            }
            try:
                res = await client.post(url, headers={"x-goog-api-key": key}, json=payload)
            except httpx.TimeoutException:
                print(f"[gemini] {m} -> TIMEOUT (7.5s)")
                _MODEL_COOLDOWN[m] = time.time() + 25
                last_err = f"{m} timed out"
                last_status = 504
                continue
            except httpx.RequestError as exc:
                print(f"[gemini] {m} -> NETWORK ERROR: {exc}")
                last_err = f"Network error: {exc}"
                last_status = 502
                continue

            if res.status_code == 400 and "thinkingConfig" in gen_cfg:
                # Model doesn't support thinkingConfig — retry once without it
                gen_cfg.pop("thinkingConfig", None)
                res = await client.post(url, headers={"x-goog-api-key": key}, json=payload)

            if res.status_code in (429, 500, 502, 503, 504):
                print(f"[gemini] {m} -> {res.status_code} ({res.text[:120]})")
                _MODEL_COOLDOWN[m] = time.time() + (45 if res.status_code == 429 else 20)
                last_status = res.status_code
                last_err = f"{m} returned {res.status_code}"
                continue

            if res.status_code == 404:
                print(f"[gemini] {m} -> 404 not found (skipping)")
                _MODEL_COOLDOWN[m] = time.time() + 3600
                last_status = 404
                last_err = f"Model {m} not found"
                continue

            if not res.is_success:
                print(f"[gemini] {m} -> {res.status_code}: {res.text[:200]}")
                raise HTTPException(status_code=res.status_code, detail=f"Gemini {res.status_code}: {res.text[:220]}")

            data = res.json()
            c_parts = data.get("candidates", [{}])[0].get("content", {}).get("parts", [])
            text = "".join(p.get("text", "") for p in c_parts if not p.get("thought"))
            try:
                parsed = json.loads(text)
                _LAST_GOOD_MODEL = m
                print(f"[gemini] {m} -> OK ({parsed.get('status', 'ok')})")
                return parsed, m
            except json.JSONDecodeError:
                print(f"[gemini] {m} -> invalid JSON")
                last_err = f"{m} returned invalid JSON"
                last_status = 502
                continue

    raise HTTPException(status_code=last_status, detail=f"All Gemini models busy: {last_err}")


ORIGAMI_PRESETS = {"dog-face", "heart", "whale", "origami-cup"}


@app.websocket("/ws/track")
async def ws_track(ws: WebSocket) -> None:
    """Real-time OpenCV tracker: browser sends small JPEG frames, gets back AR arrows & fold lines."""
    await ws.accept()
    locked_lab: list[int] | None = None
    tap_norm: list[int] | None = None
    try:
        while True:
            msg = await ws.receive_json()
            b64 = msg.get("jpeg_b64", "")
            step_idx = int(msg.get("step_idx", 0))
            preset_id = msg.get("preset_id", "")

            if msg.get("unlock"):
                locked_lab = None
                tap_norm = None

            if not b64:
                await ws.send_json({"found": False, "locked": locked_lab is not None})
                continue

            img = vision.decode_jpeg(base64.b64decode(b64))
            if img is None:
                await ws.send_json({"found": False, "locked": locked_lab is not None})
                continue

            tap = msg.get("tap")
            if isinstance(tap, list) and len(tap) == 2:
                tap_norm = [int(tap[0]), int(tap[1])]
                locked_lab = vision.sample_lab_color(img, tap_norm[0], tap_norm[1])

            geom = vision.detect_paper(img, locked_lab=locked_lab, tap_norm=tap_norm)
            if preset_id in ORIGAMI_PRESETS:
                guide = vision.build_origami_guide(geom, step_idx, preset_id)
            else:
                guide = {
                    "found": geom["found"],
                    "shape": geom.get("shape", "none"),
                    "summary": geom.get("summary", ""),
                    "bbox": geom.get("bbox"),
                    "polygon": geom.get("polygon", []),
                    "points": [],
                    "arrow": None,
                    "fold_line": None,
                    "local_hint": "",
                    "local_status": "on_track" if geom["found"] else "unclear",
                }
            guide["locked"] = locked_lab is not None
            await ws.send_json(guide)
    except WebSocketDisconnect:
        pass


@app.post("/api/coach")
async def api_coach(req: CoachRequest) -> dict[str, Any]:
    """OpenCV pre-processes & crops the frame, then asks Gemini to verify and coach."""
    img = vision.decode_jpeg(base64.b64decode(req.image_b64))
    geom = vision.detect_paper(img) if img is not None else {"found": False, "summary": ""}

    # For origami preset, send the zoomed-in crop of the paper so Gemini reads folds much better.
    # For "Any task" mode, send the full frame so Gemini's box coordinates match the canvas.
    use_crop = req.preset_id in ORIGAMI_PRESETS and img is not None and geom.get("found")
    send_b64 = vision.crop_paper_jpeg_b64(img, geom) if use_crop else req.image_b64

    steps = req.plan.get("steps", [])
    if not steps or req.step_idx < 0 or req.step_idx >= len(steps):
        raise HTTPException(status_code=400, detail="Invalid step index")

    s = steps[req.step_idx]
    prev = steps[req.step_idx - 1] if req.step_idx > 0 else None
    nxt = steps[req.step_idx + 1] if req.step_idx + 1 < len(steps) else None

    prompt_lines = [
        f"TASK: {req.plan.get('name', '')}. {req.plan.get('context', '')}",
        f"CURRENT STEP {req.step_idx + 1}/{len(steps)}: \"{s.get('title', '')}\"",
        f"Instruction: {s.get('instruction', '')}",
        f"Done looks like: {s.get('looks_like', '')}",
        "Common mistakes:\n" + "\n".join(f"- {m}" for m in s.get("mistakes", [])),
    ]
    if prev:
        prompt_lines.append(f"Previous step (should already be done): {prev.get('looks_like', '')}")
    if nxt:
        prompt_lines.append(f"Next step: {nxt.get('instruction', '')}")
    else:
        prompt_lines.append("This is the final step.")
    if geom.get("summary"):
        prompt_lines.append(f"LOCAL OPENCV MEASUREMENT: {geom['summary']}")
    if req.last_instruction:
        prompt_lines.append(
            f"Your last instruction was: \"{req.last_instruction}\" — check if they did it."
        )
    if req.mistake_streak >= 2:
        prompt_lines.append(
            "They are struggling on this step — give the very first small physical move clearly."
        )
    if use_crop:
        prompt_lines.append("Image 1 is a zoomed-in crop of the paper from the live camera.")
    else:
        prompt_lines.append("Image 1 is the LIVE camera frame (all coordinates refer to it).")
    if req.ref_b64:
        prompt_lines.append("Image 2 is a REFERENCE photo of what this step should look like when done.")

    parts: list[dict[str, Any]] = [
        {"text": "\n".join(prompt_lines)},
        {"inline_data": {"mime_type": "image/jpeg", "data": send_b64}},
    ]
    if req.ref_b64:
        parts.append({"inline_data": {"mime_type": "image/jpeg", "data": req.ref_b64}})

    fb, model_used = await call_gemini_resilient(req.api_key, req.model, COACH_SYSTEM, parts, COACH_SCHEMA)
    return {
        "feedback": fb,
        "model_used": model_used,
        "opencv_summary": geom.get("summary", ""),
    }


@app.post("/api/plan")
async def api_plan(req: PlanRequest) -> dict[str, Any]:
    parts = [
        {"text": f"User's goal: \"{req.goal}\""},
        {"inline_data": {"mime_type": "image/jpeg", "data": req.image_b64}},
    ]
    plan, model_used = await call_gemini_resilient(req.api_key, req.model, PLAN_SYSTEM, parts, PLAN_SCHEMA)
    return {"plan": plan, "model_used": model_used}


@app.get("/api/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


# Serve the frontend from the same directory (must be mounted last)
app.mount("/", StaticFiles(directory=str(BASE_DIR), html=True), name="static")


if __name__ == "__main__":
    import uvicorn

    print("\n  >>> Open http://localhost:8765 in Chrome or Edge <<<\n")
    uvicorn.run("server:app", host="127.0.0.1", port=8765, reload=False)
