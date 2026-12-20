#!/usr/bin/env python3
"""Build the Retake Planner's app icons from the ANDERSONLOGIC ai mark.

The mark (assets/images/brand/andersonlogic/al-logo-mark.png) is white and gold artwork for
dark grounds only, so every icon puts it, unedited, on the brand's steel. Only the size
changes; the artwork is never redrawn. Off the test path on purpose; run it again only if
the mark changes:

    python3 -I scripts/build-app-icons.py      (needs: pip install pillow)
"""
import os
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MARK = os.path.join(ROOT, 'assets', 'images', 'brand', 'andersonlogic', 'al-logo-mark.png')
OUT = os.path.join(ROOT, 'assets', 'images', 'app')
STEEL = (0x1A, 0x1C, 0x1D, 255)  # Steel #1A1C1D, the memo profile (2026-12-20)

# (file, size, share of the square the mark's width takes). A maskable icon is cropped
# to a circle or squircle by the computer, so its mark sits inside the middle 60%.
ICONS = [
    ('retake-planner-192.png', 192, 0.66),
    ('retake-planner-512.png', 512, 0.66),
    ('retake-planner-maskable-512.png', 512, 0.50),
    ('retake-planner-apple-180.png', 180, 0.62),
]

def build(name, size, share):
    mark = Image.open(MARK).convert('RGBA')
    w = round(size * share)
    h = round(mark.height * w / mark.width)
    mark = mark.resize((w, h), Image.LANCZOS)
    icon = Image.new('RGBA', (size, size), STEEL)
    icon.alpha_composite(mark, ((size - w) // 2, (size - h) // 2))
    icon.convert('RGB').save(os.path.join(OUT, name), optimize=True)

os.makedirs(OUT, exist_ok=True)
for icon in ICONS:
    build(*icon)
    print('wrote assets/images/app/' + icon[0])
