"""
Generates clean two-tone origami step PNGs WITH exact fold lines & arrows baked in
(blue dashed = valley fold toward you, red dash-dot = mountain fold behind),
matching the PDF diagrams for Dog Face, Heart, and Whale.
"""

from pathlib import Path
import math
import cv2
import numpy as np

BASE = Path(__file__).resolve().parent / "images"
W, H = 400, 400
BG = (248, 249, 252)        # clean card background (stripped for on-paper ghost overlay)
WHITE = (255, 255, 255)
ORANGE = (55, 95, 225)      # origami orange-red (BGR)
INK = (35, 38, 45)
VALLEY = (230, 120, 20)     # bright blue (BGR)
MOUNTAIN = (40, 60, 235)    # bright red-orange (BGR)
ARROW = (20, 25, 35)


def canvas(title: str) -> np.ndarray:
    img = np.full((H, W, 3), BG, dtype=np.uint8)
    cv2.putText(img, title, (16, 30), cv2.FONT_HERSHEY_SIMPLEX, 0.58, (90, 95, 110), 2, cv2.LINE_AA)
    return img


def poly(img: np.ndarray, pts: list[tuple[int, int]], fill, outline=INK, lw: int = 3) -> None:
    arr = np.array(pts, dtype=np.int32)
    if fill is not None:
        cv2.fillPoly(img, [arr], fill, cv2.LINE_AA)
    cv2.polylines(img, [arr], True, outline, lw, cv2.LINE_AA)


def dashed_line(
    img: np.ndarray,
    p1: tuple[int, int],
    p2: tuple[int, int],
    col=VALLEY,
    lw: int = 4,
    mountain: bool = False,
) -> None:
    x1, y1 = p1
    x2, y2 = p2
    dist = math.hypot(x2 - x1, y2 - y1)
    if dist < 1:
        return
    dx, dy = (x2 - x1) / dist, (y2 - y1) / dist
    pattern = [18, 9, 4, 9] if mountain else [15, 10]
    pos = 0.0
    idx = 0
    while pos < dist:
        seg = pattern[idx % len(pattern)]
        if idx % 2 == 0:
            a = (int(x1 + dx * pos), int(y1 + dy * pos))
            b = (int(x1 + dx * min(dist, pos + seg)), int(y1 + dy * min(dist, pos + seg)))
            cv2.line(img, a, b, col, lw, cv2.LINE_AA)
        pos += seg
        idx += 1


def fold_arrow(
    img: np.ndarray,
    p1: tuple[int, int],
    p2: tuple[int, int],
    col=ARROW,
    lw: int = 4,
    double: bool = False,
) -> None:
    cv2.arrowedLine(img, p1, p2, col, lw, cv2.LINE_AA, tipLength=0.22)
    if double:
        cv2.arrowedLine(img, p2, p1, col, lw, cv2.LINE_AA, tipLength=0.22)


def save(rel: str, img: np.ndarray) -> None:
    out = BASE / rel
    out.parent.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(str(out), img)


def make_dog() -> None:
    # Step 1: White diamond, fold top corner down to bottom corner
    im = canvas("Dog 1: Fold top down")
    poly(im, [(200, 65), (335, 200), (200, 335), (65, 200)], WHITE)
    dashed_line(im, (55, 200), (345, 200), VALLEY)
    fold_arrow(im, (200, 125), (200, 270))
    save("dog/step1.png", im)

    # Step 2: Upside-down orange triangle, fold left corner down for ear
    im = canvas("Dog 2: Left ear down")
    poly(im, [(60, 130), (340, 130), (200, 295)], ORANGE)
    dashed_line(im, (135, 118), (85, 200), VALLEY)
    fold_arrow(im, (95, 145), (125, 215))
    save("dog/step2.png", im)

    # Step 3: Left ear done, fold right corner down for ear
    im = canvas("Dog 3: Right ear down")
    poly(im, [(125, 130), (340, 130), (200, 295), (105, 210)], ORANGE)
    poly(im, [(125, 130), (65, 210), (110, 260)], ORANGE)
    dashed_line(im, (265, 118), (315, 200), VALLEY)
    fold_arrow(im, (305, 145), (275, 215))
    save("dog/step3.png", im)

    # Step 4: Both ears done, fold front bottom tip up for nose
    im = canvas("Dog 4: Front tip up")
    poly(im, [(125, 130), (275, 130), (295, 210), (200, 305), (105, 210)], ORANGE)
    poly(im, [(125, 130), (65, 210), (110, 265)], ORANGE)
    poly(im, [(275, 130), (335, 210), (290, 265)], ORANGE)
    dashed_line(im, (145, 262), (255, 262), VALLEY)
    fold_arrow(im, (200, 298), (200, 222))
    save("dog/step4.png", im)

    # Step 5: Snout done, mountain-fold top edge behind
    im = canvas("Dog 5: Top edge behind")
    poly(im, [(125, 130), (275, 130), (295, 210), (200, 305), (105, 210)], ORANGE)
    poly(im, [(125, 130), (65, 210), (110, 265)], ORANGE)
    poly(im, [(275, 130), (335, 210), (290, 265)], ORANGE)
    poly(im, [(155, 260), (245, 260), (200, 305)], WHITE)
    poly(im, [(155, 260), (245, 260), (200, 215)], WHITE)
    dashed_line(im, (95, 152), (305, 152), MOUNTAIN, mountain=True)
    fold_arrow(im, (200, 128), (200, 180), MOUNTAIN)
    save("dog/step5.png", im)


def make_heart() -> None:
    # Step 1: White diamond, fold top corner to centre
    im = canvas("Heart 1: Top to centre")
    poly(im, [(200, 65), (335, 200), (200, 335), (65, 200)], WHITE)
    dashed_line(im, (118, 132), (282, 132), VALLEY)
    fold_arrow(im, (200, 88), (200, 188))
    save("heart/step1.png", im)

    # Step 2: Fold bottom corner all the way up to top edge
    im = canvas("Heart 2: Bottom to top")
    poly(im, [(132, 132), (268, 132), (335, 200), (200, 335), (65, 200)], WHITE)
    poly(im, [(132, 132), (268, 132), (200, 200)], ORANGE)
    dashed_line(im, (68, 234), (332, 234), VALLEY)
    fold_arrow(im, (200, 305), (200, 160))
    save("heart/step2.png", im)

    # Step 3: Fold lower left edge up to centre line
    im = canvas("Heart 3: Left to centre")
    poly(im, [(132, 160), (268, 160), (335, 228), (295, 268), (105, 268), (65, 228)], WHITE)
    poly(im, [(132, 160), (268, 160), (200, 228)], ORANGE)
    poly(im, [(105, 268), (295, 268), (200, 160)], ORANGE)
    dashed_line(im, (125, 185), (208, 275), VALLEY)
    fold_arrow(im, (125, 250), (185, 195))
    save("heart/step3.png", im)

    # Step 4: Fold lower right edge up to centre line
    im = canvas("Heart 4: Right to centre")
    poly(im, [(200, 170), (268, 170), (335, 238), (295, 278), (200, 278)], WHITE)
    poly(im, [(200, 170), (268, 170), (200, 238)], ORANGE)
    poly(im, [(200, 278), (295, 278), (200, 170)], ORANGE)
    poly(im, [(200, 278), (85, 180), (142, 122), (200, 175)], ORANGE)
    dashed_line(im, (275, 192), (192, 282), VALLEY)
    fold_arrow(im, (275, 255), (215, 200))
    save("heart/step4.png", im)

    # Step 5: Turn over
    im = canvas("Heart 5: Turn over")
    poly(im, [(200, 310), (75, 185), (140, 120), (200, 180), (260, 120), (325, 185)], ORANGE)
    cv2.line(im, (200, 180), (200, 310), INK, 2, cv2.LINE_AA)
    fold_arrow(im, (150, 295), (255, 295), ARROW, lw=4)
    save("heart/step5.png", im)

    # Step 6: Fold both top points behind
    im = canvas("Heart 6: Top points behind")
    poly(im, [(200, 310), (75, 185), (140, 120), (200, 180), (260, 120), (325, 185)], ORANGE)
    poly(im, [(95, 165), (140, 120), (185, 165)], WHITE)
    poly(im, [(215, 165), (260, 120), (305, 165)], WHITE)
    dashed_line(im, (105, 145), (295, 145), MOUNTAIN, mountain=True)
    fold_arrow(im, (140, 122), (140, 165), MOUNTAIN)
    fold_arrow(im, (260, 122), (260, 165), MOUNTAIN)
    save("heart/step6.png", im)

    # Step 7: Fold left side point behind
    im = canvas("Heart 7: Left point behind")
    poly(im, [(200, 310), (75, 185), (120, 140), (160, 140), (200, 180), (240, 140), (280, 140), (325, 185)], ORANGE)
    poly(im, [(95, 165), (120, 140), (160, 140), (185, 165)], WHITE)
    poly(im, [(215, 165), (240, 140), (280, 140), (305, 165)], WHITE)
    dashed_line(im, (96, 150), (96, 225), MOUNTAIN, mountain=True)
    fold_arrow(im, (72, 185), (118, 185), MOUNTAIN)
    save("heart/step7.png", im)

    # Step 8: Fold right side point behind
    im = canvas("Heart 8: Right point behind")
    poly(im, [(200, 310), (94, 204), (94, 166), (120, 140), (160, 140), (200, 180), (240, 140), (280, 140), (325, 185)], ORANGE)
    poly(im, [(95, 165), (120, 140), (160, 140), (185, 165)], WHITE)
    poly(im, [(215, 165), (240, 140), (280, 140), (305, 165)], WHITE)
    dashed_line(im, (304, 150), (304, 225), MOUNTAIN, mountain=True)
    fold_arrow(im, (328, 185), (282, 185), MOUNTAIN)
    save("heart/step8.png", im)


def make_whale() -> None:
    # Step 1: White diamond, fold in half horizontally and unfold
    im = canvas("Whale 1: Fold & unfold")
    poly(im, [(200, 65), (335, 200), (200, 335), (65, 200)], WHITE)
    dashed_line(im, (55, 200), (345, 200), VALLEY)
    fold_arrow(im, (200, 130), (200, 270), double=True)
    save("whale/step1.png", im)

    # Step 2: Fold upper left edge to centre line
    im = canvas("Whale 2: Upper left to centre")
    poly(im, [(200, 65), (335, 200), (200, 335), (65, 200)], WHITE)
    cv2.line(im, (65, 200), (335, 200), (180, 190, 205), 2, cv2.LINE_AA)
    dashed_line(im, (60, 200), (272, 122), VALLEY)
    fold_arrow(im, (150, 125), (185, 192))
    save("whale/step2.png", im)

    # Step 3: Fold lower left edge to centre line (kite base)
    im = canvas("Whale 3: Lower left to centre")
    poly(im, [(65, 200), (262, 128), (335, 200), (200, 335)], WHITE)
    poly(im, [(65, 200), (262, 128), (262, 200)], ORANGE)
    dashed_line(im, (60, 200), (272, 278), VALLEY)
    fold_arrow(im, (150, 275), (185, 208))
    save("whale/step3.png", im)

    # Step 4: Fold blunt right point in for head
    im = canvas("Whale 4: Fold head in")
    poly(im, [(65, 200), (265, 125), (335, 200), (265, 275)], WHITE)
    poly(im, [(65, 200), (265, 125), (265, 200)], ORANGE)
    poly(im, [(65, 200), (265, 275), (265, 200)], ORANGE)
    dashed_line(im, (302, 152), (302, 248), VALLEY)
    fold_arrow(im, (332, 200), (272, 200))
    save("whale/step4.png", im)

    # Step 5: Fold bottom half behind
    im = canvas("Whale 5: Fold half behind")
    poly(im, [(65, 200), (265, 125), (305, 165), (305, 235), (265, 275)], WHITE)
    poly(im, [(65, 200), (265, 125), (265, 200)], ORANGE)
    poly(im, [(65, 200), (265, 275), (265, 200)], ORANGE)
    poly(im, [(305, 165), (305, 235), (265, 200)], ORANGE)
    dashed_line(im, (50, 200), (330, 200), MOUNTAIN, mountain=True)
    fold_arrow(im, (215, 252), (215, 158), MOUNTAIN)
    save("whale/step5.png", im)

    # Step 6: Fold pointed left end up for tail
    im = canvas("Whale 6: Tail up")
    poly(im, [(65, 265), (270, 175), (330, 215), (330, 265)], WHITE)
    poly(im, [(65, 265), (270, 175), (270, 265)], ORANGE)
    poly(im, [(330, 215), (330, 265), (270, 265)], ORANGE)
    dashed_line(im, (125, 222), (205, 275), VALLEY)
    fold_arrow(im, (105, 255), (150, 195))
    save("whale/step6.png", im)


if __name__ == "__main__":
    make_dog()
    make_heart()
    make_whale()
    print("Generated 19 step diagrams with fold lines & arrows under images/{dog,heart,whale}/")
