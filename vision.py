"""
OpenCV paper tracker + real-time AR guide generator.

Finds the origami paper on a contrasting desk, extracts its real corners/edges,
measures basic geometry (shape, vertex count, aspect ratio, orientation), and
computes live 0-1000 normalized arrows, fold lines, and corner highlights.
"""

from __future__ import annotations

import base64
import math
from typing import Any

import cv2
import numpy as np


def _norm_pt(x: float, y: float, w: int, h: int) -> list[int]:
    return [
        max(0, min(1000, int(round(y * 1000.0 / h)))),
        max(0, min(1000, int(round(x * 1000.0 / w)))),
    ]


def _lerp_pt(p1: list[int], p2: list[int], t: float) -> list[int]:
    return [int(round(p1[0] + (p2[0] - p1[0]) * t)), int(round(p1[1] + (p2[1] - p1[1]) * t))]


def decode_jpeg(jpeg_bytes: bytes) -> np.ndarray | None:
    arr = np.frombuffer(jpeg_bytes, dtype=np.uint8)
    if arr.size == 0:
        return None
    return cv2.imdecode(arr, cv2.IMREAD_COLOR)


def detect_paper(img: np.ndarray) -> dict[str, Any]:
    """Detect the largest bright/colored paper polygon on a contrasting background."""
    h, w = img.shape[:2]
    frame_area = float(h * w)

    # Work at a steady resolution for consistent morphology & speed
    scale = min(1.0, 480.0 / max(w, h))
    small = cv2.resize(img, (int(w * scale), int(h * scale))) if scale < 1.0 else img
    sh, sw = small.shape[:2]
    small_area = float(sh * sw)

    blur = cv2.GaussianBlur(small, (5, 5), 0)
    lab = cv2.cvtColor(blur, cv2.COLOR_BGR2LAB)
    hsv = cv2.cvtColor(blur, cv2.COLOR_BGR2HSV)

    # Combine lightness (white paper) + saturation (colored paper) masks
    l_chan = lab[:, :, 0]
    s_chan = hsv[:, :, 1]

    _, mask_bright = cv2.threshold(l_chan, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    # Only include bright mask if the image isn't mostly bright background
    if np.mean(mask_bright > 0) > 0.72:
        mask_bright = cv2.inRange(l_chan, 175, 255)

    # Coloured paper = saturated AND reasonably bright (a dark brown wooden table is also "saturated")
    _, mask_color = cv2.threshold(s_chan, 55, 255, cv2.THRESH_BINARY)
    _, mask_lit = cv2.threshold(hsv[:, :, 2], 70, 255, cv2.THRESH_BINARY)
    mask_color = cv2.bitwise_and(mask_color, mask_lit)
    mask = cv2.bitwise_or(mask_bright, mask_color)

    # The paper must also look different from the table. Estimate the table colour from the frame border
    # (the paper is normally not touching all edges) and keep only pixels clearly different from it.
    b = max(2, int(0.04 * min(sh, sw)))
    border = np.concatenate([lab[:b].reshape(-1, 3), lab[-b:].reshape(-1, 3),
                             lab[:, :b].reshape(-1, 3), lab[:, -b:].reshape(-1, 3)]).astype(np.float32)
    bg = np.median(border, axis=0)
    dist = np.linalg.norm(lab.astype(np.float32) - bg, axis=2)
    mask_diff = (dist > 28).astype(np.uint8) * 255
    combined = cv2.bitwise_and(mask, mask_diff)
    if np.mean(combined > 0) > 0.01:      # trust the combination when it finds something
        mask = combined

    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (7, 7))
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, kernel, iterations=2)
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, kernel, iterations=1)

    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)  # all points: needed to fit straight edges

    best_cnt = None
    best_area = 0.0
    for cnt in contours:
        area = cv2.contourArea(cnt)
        frac = area / small_area
        if frac < 0.035 or frac > 0.85:
            continue
        x, y, bw, bh = cv2.boundingRect(cnt)
        # Skip contours that touch all 4 edges (likely the whole table)
        touches = (x <= 2) + (y <= 2) + (x + bw >= sw - 2) + (y + bh >= sh - 2)
        if touches >= 3:
            continue
        if area > best_area:
            best_area = area
            best_cnt = cnt

    if best_cnt is None:
        return {
            "found": False,
            "shape": "none",
            "vertex_count": 0,
            "summary": "No paper clearly detected. Place the paper on a darker surface in the center of the camera.",
            "polygon": [],
            "bbox": None,
            "landmarks": {},
        }

    # Scale contour back to original image coordinates
    cnt_full = (best_cnt.astype(np.float32) / scale).astype(np.int32)
    peri = cv2.arcLength(cnt_full, True)
    approx = cv2.approxPolyDP(cnt_full, 0.035 * peri, True)
    pts_px = _refine_corners(cnt_full.reshape(-1, 2).astype(np.float32), approx.reshape(-1, 2).astype(np.float32), peri)

    # Bounding box & min-area rotated rectangle
    bx, by, bw, bh = cv2.boundingRect(cnt_full)
    rect = cv2.minAreaRect(cnt_full)
    (_, _), (rw, rh), angle = rect
    long_side = max(rw, rh, 1.0)
    short_side = max(min(rw, rh), 1.0)
    aspect = round(long_side / short_side, 2)
    area_pct = round(cv2.contourArea(cnt_full) * 100.0 / frame_area, 1)

    # Normalize polygon vertices to [y, x] in 0..1000
    poly_norm = [_norm_pt(float(p[0]), float(p[1]), w, h) for p in pts_px]
    bbox_norm = [
        max(0, min(1000, int(round(by * 1000.0 / h)))),
        max(0, min(1000, int(round(bx * 1000.0 / w)))),
        max(0, min(1000, int(round((by + bh) * 1000.0 / h)))),
        max(0, min(1000, int(round((bx + bw) * 1000.0 / w)))),
    ]

    # Key extreme landmarks from actual contour points (more stable than approx vertices)
    all_pts = cnt_full.reshape(-1, 2)
    top_px = all_pts[np.argmin(all_pts[:, 1])]
    bot_px = all_pts[np.argmax(all_pts[:, 1])]
    left_px = all_pts[np.argmin(all_pts[:, 0])]
    right_px = all_pts[np.argmax(all_pts[:, 0])]

    top = _norm_pt(float(top_px[0]), float(top_px[1]), w, h)
    bottom = _norm_pt(float(bot_px[0]), float(bot_px[1]), w, h)
    left = _norm_pt(float(left_px[0]), float(left_px[1]), w, h)
    right = _norm_pt(float(right_px[0]), float(right_px[1]), w, h)
    center = _norm_pt(bx + bw / 2.0, by + bh / 2.0, w, h)

    # Classify shape
    n = len(poly_norm)
    # Angle near 45 deg means rotated like a diamond
    norm_angle = abs(angle) % 90.0
    is_diamond_rot = 25.0 <= norm_angle <= 65.0

    if n == 3:
        shape = "triangle"
    elif n == 4:
        if aspect >= 1.45:
            shape = "rectangle"
        elif is_diamond_rot:
            shape = "diamond"
        else:
            shape = "square"
    elif n == 5:
        shape = "pentagon"
    else:
        shape = "polygon"

    # Estimate whether bottom edge is wide/flat (useful for triangle orientation)
    y0, x0, y1, x1 = bbox_norm
    landmarks = {
        "top": top,
        "bottom": bottom,
        "left": left,
        "right": right,
        "center": center,
        "left_mid": _lerp_pt(top, left, 0.52),
        "right_mid": _lerp_pt(top, right, 0.52),
        "bbox_top_mid": [y0, (x0 + x1) // 2],
        "bbox_bot_mid": [y1, (x0 + x1) // 2],
        "bbox_left_mid": [(y0 + y1) // 2, x0],
        "bbox_right_mid": [(y0 + y1) // 2, x1],
    }

    summary = (
        f"OpenCV detected paper: {shape} ({n} corners, aspect ratio {aspect}, "
        f"rotation {round(norm_angle)}°, {area_pct}% of frame)."
    )

    return {
        "found": True,
        "shape": shape,
        "vertex_count": n,
        "aspect": aspect,
        "angle": round(norm_angle, 1),
        "area_pct": area_pct,
        "summary": summary,
        "polygon": poly_norm,
        "bbox": bbox_norm,
        "bbox_px": [int(bx), int(by), int(bw), int(bh)],
        "landmarks": landmarks,
    }


def _refine_corners(contour: np.ndarray, approx: np.ndarray, peri: float) -> np.ndarray:
    """Sharpen corners: fit a straight line to the middle part of each edge and intersect neighbouring lines.
    Blur, JPEG and morphology round the paper's corners; real corners lie where the straight edges meet."""
    n = len(approx)
    if n < 3:
        return approx.astype(np.int32)
    lines = []
    for i in range(n):
        a, b = approx[i], approx[(i + 1) % n]
        ab = b - a
        L2 = float(ab @ ab)
        if L2 < 1:
            return approx.astype(np.int32)
        t = ((contour - a) @ ab) / L2                      # position along the edge (0..1)
        rel = contour - a
        d = np.abs(ab[0] * rel[:, 1] - ab[1] * rel[:, 0]) / np.sqrt(L2)  # distance from the edge
        sel = contour[(t > 0.15) & (t < 0.85) & (d < 0.03 * peri)]
        if len(sel) < 4:
            lines.append((a, ab / np.sqrt(L2)))
            continue
        vx, vy, x0, y0 = cv2.fitLine(sel, cv2.DIST_HUBER, 0, 0.01, 0.01).flatten()
        lines.append((np.array([x0, y0], np.float32), np.array([vx, vy], np.float32)))
    out = []
    for i in range(n):
        (p1, d1), (p2, d2) = lines[i - 1], lines[i]          # edge ending at vertex i, edge starting at vertex i
        den = d1[0] * d2[1] - d1[1] * d2[0]
        v = approx[i]
        if abs(den) > 1e-3:
            w = p2 - p1
            tt = (w[0] * d2[1] - w[1] * d2[0]) / den
            q = p1 + tt * d1
            if np.linalg.norm(q - v) < 0.08 * peri:           # only small corrections; otherwise keep the vertex
                v = q
        out.append(v)
    return np.round(np.array(out)).astype(np.int32)


def crop_paper_jpeg_b64(img: np.ndarray, geom: dict[str, Any], max_side: int = 768) -> str:
    """Return a clean cropped JPEG (base64) of the paper with padding so Gemini sees details clearly."""
    h, w = img.shape[:2]
    if geom.get("found") and geom.get("bbox_px"):
        bx, by, bw, bh = geom["bbox_px"]
        pad_x = int(bw * 0.22)
        pad_y = int(bh * 0.22)
        x1 = max(0, bx - pad_x)
        y1 = max(0, by - pad_y)
        x2 = min(w, bx + bw + pad_x)
        y2 = min(h, by + bh + pad_y)
        crop = img[y1:y2, x1:x2]
    else:
        crop = img

    ch, cw = crop.shape[:2]
    if max(ch, cw) > max_side:
        s = max_side / float(max(ch, cw))
        crop = cv2.resize(crop, (int(cw * s), int(ch * s)))

    ok, buf = cv2.imencode(".jpg", crop, [int(cv2.IMWRITE_JPEG_QUALITY), 80])
    if not ok:
        return ""
    return base64.b64encode(buf.tobytes()).decode("ascii")


def build_origami_guide(geom: dict[str, Any], step_idx: int, preset_id: str = "origami-cup") -> dict[str, Any]:
    """
    Build real-time AR overlays (arrows, dashed fold lines, glowing dots)
    anchored to the paper's actual OpenCV landmarks for Dog Face, Heart, Whale, and Cup.
    """
    if not geom.get("found"):
        return {
            "found": False,
            "polygon": [],
            "points": [],
            "arrow": None,
            "fold_line": None,
            "local_hint": "Place your square paper on a darker surface under the camera.",
            "local_status": "unclear",
        }

    lm = geom["landmarks"]
    shape = geom["shape"]
    y0, x0, y1, x1 = geom["bbox"]
    cx, cy = (x0 + x1) // 2, (y0 + y1) // 2
    bw, bh = max(1, x1 - x0), max(1, y1 - y0)

    points: list[dict[str, Any]] = []
    arrow: dict[str, Any] | None = None
    fold_line: list[int] | None = None
    local_hint = ""
    local_status = "on_track"

    # ---------------- DOG FACE (5 steps) ----------------
    if preset_id == "dog-face":
        if step_idx == 0:
            if shape == "rectangle":
                local_hint = "That looks like a rectangle — unfold and fold corner to corner!"
                local_status = "mistake"
                points = [{"pos": lm["center"], "label": "Unfold!", "kind": "warning"}]
            elif shape == "triangle":
                local_hint = "Triangle detected! Make sure the flat edge is at the top."
                local_status = "done_hint"
                points = [{"pos": lm["bottom"], "label": "Bottom point", "kind": "destination"}]
            else:
                fold_line = [lm["left"][0], lm["left"][1], lm["right"][0], lm["right"][1]]
                arrow = {"from": lm["top"], "to": lm["bottom"], "label": "Fold down"}
                points = [
                    {"pos": lm["top"], "label": "Top corner", "kind": "target"},
                    {"pos": lm["bottom"], "label": "Meet here", "kind": "destination"},
                ]
        elif step_idx == 1:
            crease_a = [y0, x0 + int(bw * 0.28)]
            crease_b = [y0 + int(bh * 0.45), x0 + int(bw * 0.08)]
            dest = [y0 + int(bh * 0.72), x0 + int(bw * 0.16)]
            fold_line = [crease_a[0], crease_a[1], crease_b[0], crease_b[1]]
            arrow = {"from": lm["left"], "to": dest, "label": "Left ear down"}
            points = [
                {"pos": lm["left"], "label": "Left corner", "kind": "target"},
                {"pos": dest, "label": "Ear tip", "kind": "destination"},
            ]
        elif step_idx == 2:
            crease_a = [y0, x1 - int(bw * 0.28)]
            crease_b = [y0 + int(bh * 0.45), x1 - int(bw * 0.08)]
            dest = [y0 + int(bh * 0.72), x1 - int(bw * 0.16)]
            fold_line = [crease_a[0], crease_a[1], crease_b[0], crease_b[1]]
            arrow = {"from": lm["right"], "to": dest, "label": "Right ear down"}
            points = [
                {"pos": lm["right"], "label": "Right corner", "kind": "target"},
                {"pos": dest, "label": "Ear tip", "kind": "destination"},
            ]
        elif step_idx == 3:
            fy = y1 - int(bh * 0.22)
            dest = [y1 - int(bh * 0.40), cx]
            fold_line = [fy, cx - int(bw * 0.18), fy, cx + int(bw * 0.18)]
            arrow = {"from": lm["bottom"], "to": dest, "label": "Front tip up"}
            points = [
                {"pos": lm["bottom"], "label": "Front layer only", "kind": "target"},
                {"pos": dest, "label": "Nose", "kind": "destination"},
            ]
        else:
            fy = y0 + int(bh * 0.14)
            fold_line = [fy, x0 + int(bw * 0.20), fy, x1 - int(bw * 0.20)]
            arrow = {"from": [y0, cx], "to": [y0 + int(bh * 0.25), cx], "label": "Tuck behind"}
            points = [{"pos": [y0, cx], "label": "Fold top behind", "kind": "target"}]

    # ---------------- HEART (8 steps) ----------------
    elif preset_id == "heart":
        if step_idx == 0:
            fy = y0 + int(bh * 0.25)
            fold_line = [fy, x0 + int(bw * 0.22), fy, x1 - int(bw * 0.22)]
            arrow = {"from": lm["top"], "to": lm["center"], "label": "To centre"}
            points = [
                {"pos": lm["top"], "label": "Top corner", "kind": "target"},
                {"pos": lm["center"], "label": "Centre", "kind": "destination"},
            ]
        elif step_idx == 1:
            fy = y0 + int(bh * 0.50)
            fold_line = [fy, x0 + int(bw * 0.10), fy, x1 - int(bw * 0.10)]
            arrow = {"from": lm["bottom"], "to": [y0, cx], "label": "Up to top edge"}
            points = [
                {"pos": lm["bottom"], "label": "Bottom corner", "kind": "target"},
                {"pos": [y0, cx], "label": "Top edge", "kind": "destination"},
            ]
        elif step_idx == 2:
            fold_line = [y1, cx, y0 + int(bh * 0.15), x0 + int(bw * 0.25)]
            dest = [y0 + int(bh * 0.25), cx]
            arrow = {"from": [y1 - int(bh * 0.18), x0 + int(bw * 0.22)], "to": dest, "label": "Up to centre"}
            points = [
                {"pos": lm["left"], "label": "Left side", "kind": "target"},
                {"pos": dest, "label": "Centre line", "kind": "destination"},
            ]
        elif step_idx == 3:
            fold_line = [y1, cx, y0 + int(bh * 0.15), x1 - int(bw * 0.25)]
            dest = [y0 + int(bh * 0.25), cx]
            arrow = {"from": [y1 - int(bh * 0.18), x1 - int(bw * 0.22)], "to": dest, "label": "Up to centre"}
            points = [
                {"pos": lm["right"], "label": "Right side", "kind": "target"},
                {"pos": dest, "label": "Centre line", "kind": "destination"},
            ]
        elif step_idx == 4:
            arrow = {"from": [cy, x0 + int(bw * 0.25)], "to": [cy, x1 - int(bw * 0.25)], "label": "Turn over"}
            points = [{"pos": lm["center"], "label": "Flip over", "kind": "target"}]
        elif step_idx == 5:
            fy = y0 + int(bh * 0.16)
            fold_line = [fy, x0 + int(bw * 0.15), fy, x1 - int(bw * 0.15)]
            arrow = {"from": [y0, x0 + int(bw * 0.30)], "to": [fy + int(bh * 0.10), x0 + int(bw * 0.30)], "label": "Tuck behind"}
            points = [
                {"pos": [y0, x0 + int(bw * 0.30)], "label": "Top left", "kind": "target"},
                {"pos": [y0, x1 - int(bw * 0.30)], "label": "Top right", "kind": "target"},
            ]
        elif step_idx == 6:
            fx = x0 + int(bw * 0.12)
            fold_line = [y0 + int(bh * 0.25), fx, y0 + int(bh * 0.55), fx]
            arrow = {"from": lm["left"], "to": [lm["left"][0], fx + int(bw * 0.10)], "label": "Tuck behind"}
            points = [{"pos": lm["left"], "label": "Left point", "kind": "target"}]
        else:
            fx = x1 - int(bw * 0.12)
            fold_line = [y0 + int(bh * 0.25), fx, y0 + int(bh * 0.55), fx]
            arrow = {"from": lm["right"], "to": [lm["right"][0], fx - int(bw * 0.10)], "label": "Tuck behind"}
            points = [{"pos": lm["right"], "label": "Right point", "kind": "target"}]

    # ---------------- WHALE (6 steps) ----------------
    elif preset_id == "whale":
        if step_idx == 0:
            fold_line = [lm["left"][0], lm["left"][1], lm["right"][0], lm["right"][1]]
            arrow = {"from": lm["top"], "to": lm["bottom"], "label": "Fold & unfold"}
            points = [
                {"pos": lm["top"], "label": "Crease", "kind": "target"},
                {"pos": lm["bottom"], "label": "Then unfold", "kind": "destination"},
            ]
        elif step_idx == 1:
            fold_line = [lm["left"][0], lm["left"][1], y0 + int(bh * 0.18), cx + int(bw * 0.15)]
            arrow = {"from": [y0 + int(bh * 0.20), x0 + int(bw * 0.28)], "to": [cy, cx - int(bw * 0.08)], "label": "Edge to centre"}
            points = [
                {"pos": [y0 + int(bh * 0.22), x0 + int(bw * 0.25)], "label": "Upper left edge", "kind": "target"},
                {"pos": [cy, cx], "label": "Centre line", "kind": "destination"},
            ]
        elif step_idx == 2:
            fold_line = [lm["left"][0], lm["left"][1], y1 - int(bh * 0.18), cx + int(bw * 0.15)]
            arrow = {"from": [y1 - int(bh * 0.20), x0 + int(bw * 0.28)], "to": [cy, cx - int(bw * 0.08)], "label": "Edge to centre"}
            points = [
                {"pos": [y1 - int(bh * 0.22), x0 + int(bw * 0.25)], "label": "Lower left edge", "kind": "target"},
                {"pos": [cy, cx], "label": "Centre line", "kind": "destination"},
            ]
        elif step_idx == 3:
            fx = x1 - int(bw * 0.18)
            fold_line = [y0 + int(bh * 0.22), fx, y1 - int(bh * 0.22), fx]
            arrow = {"from": lm["right"], "to": [cy, fx - int(bw * 0.14)], "label": "Fold head in"}
            points = [
                {"pos": lm["right"], "label": "Blunt right tip", "kind": "target"},
                {"pos": [cy, fx - int(bw * 0.12)], "label": "Inward", "kind": "destination"},
            ]
        elif step_idx == 4:
            fold_line = [cy, x0, cy, x1]
            arrow = {"from": [y1 - int(bh * 0.15), cx], "to": [y0 + int(bh * 0.20), cx], "label": "Bottom behind"}
            points = [{"pos": [y1 - int(bh * 0.15), cx], "label": "Fold behind", "kind": "target"}]
        else:
            fold_line = [y0 + int(bh * 0.55), x0 + int(bw * 0.22), y1, x0 + int(bw * 0.42)]
            dest = [y0 + int(bh * 0.10), x0 + int(bw * 0.08)]
            arrow = {"from": lm["left"], "to": dest, "label": "Tail up"}
            points = [
                {"pos": lm["left"], "label": "Pointed end", "kind": "target"},
                {"pos": dest, "label": "Raised tail", "kind": "destination"},
            ]

    # ---------------- PAPER CUP (default) ----------------
    else:
        if step_idx == 0:
            if shape == "diamond":
                local_hint = "Nice diamond! Hold still to confirm."
                local_status = "done_hint"
                points = [{"pos": lm["top"], "label": "Top corner", "kind": "destination"}]
            elif shape == "square":
                local_hint = "Rotate the square 45° so a corner points down at you."
                local_status = "mistake"
                p_from = [y0, x1]
                p_to = _lerp_pt([y0, x1], [y1, x1], 0.45)
                arrow = {"from": p_from, "to": p_to, "label": "Rotate 45°"}
                points = [{"pos": lm["center"], "label": "Turn like a diamond", "kind": "warning"}]
            else:
                local_hint = "Flatten a square sheet like a diamond, white side up."
                points = [{"pos": lm["center"], "label": "Center paper", "kind": "target"}]

        elif step_idx == 1:
            if shape == "rectangle":
                local_hint = "That looks like a rectangle — unfold and fold corner to corner!"
                local_status = "mistake"
                points = [{"pos": lm["center"], "label": "Unfold!", "kind": "warning"}]
            elif shape == "triangle":
                local_hint = "Looks like a triangle! Hold still to verify."
                local_status = "done_hint"
                points = [{"pos": lm["top"], "label": "Top point", "kind": "destination"}]
            else:
                fold_line = [lm["left"][0], lm["left"][1], lm["right"][0], lm["right"][1]]
                arrow = {"from": lm["bottom"], "to": lm["top"], "label": "Fold up"}
                points = [
                    {"pos": lm["bottom"], "label": "Grab corner", "kind": "target"},
                    {"pos": lm["top"], "label": "Meet here", "kind": "destination"},
                ]

        elif step_idx == 2:
            target_left = lm["left_mid"]
            crease_top = _lerp_pt(lm["top"], lm["right"], 0.45)
            crease_bot = _lerp_pt(lm["bottom"], lm["right"], 0.35)
            fold_line = [crease_top[0], crease_top[1], crease_bot[0], crease_bot[1]]
            arrow = {"from": lm["right"], "to": target_left, "label": "Fold across"}
            points = [
                {"pos": lm["right"], "label": "Right corner", "kind": "target"},
                {"pos": target_left, "label": "Touch edge", "kind": "destination"},
            ]

        elif step_idx == 3:
            target_right = lm["right_mid"]
            crease_top = _lerp_pt(lm["top"], lm["left"], 0.45)
            crease_bot = _lerp_pt(lm["bottom"], lm["left"], 0.35)
            fold_line = [crease_top[0], crease_top[1], crease_bot[0], crease_bot[1]]
            arrow = {"from": lm["left"], "to": target_right, "label": "Fold across"}
            points = [
                {"pos": lm["left"], "label": "Left corner", "kind": "target"},
                {"pos": target_right, "label": "Touch edge", "kind": "destination"},
            ]

        elif step_idx == 4:
            mid_y = int(y0 + bh * 0.38)
            fold_line = [mid_y, x0 + int(bw * 0.15), mid_y, x1 - int(bw * 0.15)]
            dest = [int(y0 + bh * 0.72), cx]
            arrow = {"from": lm["top"], "to": dest, "label": "Front flap down"}
            points = [
                {"pos": lm["top"], "label": "Front flap only", "kind": "target"},
                {"pos": dest, "label": "Fold here", "kind": "destination"},
            ]

        elif step_idx == 5:
            mid_y = int(y0 + bh * 0.38)
            fold_line = [mid_y, x0 + int(bw * 0.15), mid_y, x1 - int(bw * 0.15)]
            dest = [int(y0 + bh * 0.72), cx]
            arrow = {"from": lm["top"], "to": dest, "label": "Flip & fold down"}
            points = [
                {"pos": lm["top"], "label": "Back flap", "kind": "target"},
                {"pos": dest, "label": "Fold down", "kind": "destination"},
            ]

        else:
            left_in = _lerp_pt(lm["bbox_left_mid"], lm["center"], 0.35)
            arrow = {"from": lm["bbox_left_mid"], "to": left_in, "label": "Squeeze sides"}
            points = [
                {"pos": lm["bbox_left_mid"], "label": "Pinch", "kind": "target"},
                {"pos": lm["bbox_right_mid"], "label": "Pinch", "kind": "target"},
                {"pos": lm["bbox_top_mid"], "label": "Opens here", "kind": "destination"},
            ]

    return {
        "found": True,
        "shape": shape,
        "vertex_count": geom["vertex_count"],
        "summary": geom["summary"],
        "polygon": geom["polygon"],
        "points": points,
        "arrow": arrow,
        "fold_line": fold_line,
        "local_hint": local_hint,
        "local_status": local_status,
    }
