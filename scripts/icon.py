"""Draw the app icon with the skill's own brushes: one stroke and the pen that made it.

Also makes the picture at the side of the Windows installer. `pnpm tauri icon
src-tauri/icons/source.png` turns the icon into the sizes that every system needs.
"""

import sys
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "skills/lets-drawing/scripts"))

from drawing import Drawing  # noqa: E402
from render import Renderer  # noqa: E402

SIZE = 1024
art = Drawing(SIZE, SIZE)
paper = art.layer("紙")
paper.fill("M284 100H740C842 100 924 182 924 284V740C924 842 842 924 740 924H284C182 924 100 842 100 740V284C100 182 182 100 284 100Z", "#f6f1e7")
line = art.layer("線", clip=paper)
line.stroke(
    "M214 700 C268 470 420 402 474 520 C528 640 420 772 356 700 C300 632 470 560 604 610",
    "#1f2d46",
    70,
    brush="brush_pen",
    pressure=[0.12, 0.62, 1, 0.86, 0.7, 0.92, 0.8, 0.5, 0.34],
)
pen = art.layer("ペン")
# The nib points at the end of the stroke, with its shaft towards the corner.
pen.fill("M604 610 L640 486 C646 466 656 448 670 434 L764 340 C784 320 816 320 836 340 L874 378 C894 398 894 430 874 450 L780 544 C766 558 748 568 728 574 Z", "#3f78bd")
pen.fill("M604 610 L640 486 C646 466 656 448 670 434 L686 418 L796 528 L780 544 C766 558 748 568 728 574 Z", "#dfe7f2")
pen.stroke("M604 610 L694 520", "#1f2d46", 13)
pen.ellipse(702, 512, 17, 17, "#1f2d46")

out = ROOT / "src-tauri/icons"
out.mkdir(parents=True, exist_ok=True)
icon = Renderer(art).advance().preview()
icon.save(out / "source.png")

side = Image.new("RGB", (164, 314), "#2b2c30")
small = icon.convert("RGBA").resize((132, 132), Image.LANCZOS)
side.paste(small, (16, 84), small)
side.save(out / "installer.bmp")
