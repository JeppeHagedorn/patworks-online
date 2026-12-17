#!/usr/bin/env python3
"""Draw the app icons (web/icons/*.png): a white spectrum on the page's accent blue.

    python3 tools/make_icons.py
"""
import math
import pathlib

from PIL import Image, ImageDraw

ACCENT = (27, 100, 190)
OUT = pathlib.Path(__file__).resolve().parent.parent / "web" / "icons"


def spectrum(x: float) -> float:
    """A smooth absorbance-like curve on 0..1: two bands on a rising baseline."""
    return 0.18 + 0.25 * x + 0.32 * math.exp(-((x - 0.33) / 0.07) ** 2) + 0.22 * math.exp(-((x - 0.7) / 0.05) ** 2)


def draw(size: int) -> Image.Image:
    scale = 4  # draw large, then downsample for smooth edges
    big = size * scale
    image = Image.new("RGB", (big, big), ACCENT)
    pen = ImageDraw.Draw(image)
    margin = 0.18 * big
    width = big - 2 * margin
    # A round pen: discs every fraction of a pixel along the curve.
    radius = 0.028 * big
    steps = 4000
    for k in range(steps + 1):
        x = k / steps
        cx, cy = margin + x * width, big - margin - spectrum(x) * width
        pen.ellipse((cx - radius, cy - radius, cx + radius, cy + radius), fill=(255, 255, 255))
    baseline = big - margin + 0.05 * big
    pen.line([(margin, baseline), (big - margin, baseline)], fill=(255, 255, 255, 140), width=int(0.02 * big))
    return image.resize((size, size), Image.LANCZOS)


def main() -> None:
    OUT.mkdir(exist_ok=True)
    for size in (180, 192, 512):
        draw(size).save(OUT / f"icon-{size}.png", optimize=True)
    print("wrote", ", ".join(f"icon-{s}.png" for s in (180, 192, 512)))


if __name__ == "__main__":
    main()
