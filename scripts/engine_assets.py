"""Dump the skill's brush catalog and paper textures for the on-screen renderer.

Run through `pnpm engine:assets` whenever the bundled skill gains or changes a brush.
"""

import json
import sys
from dataclasses import asdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SKILL = ROOT / "skills/lets-drawing/scripts"
sys.path.insert(0, str(SKILL))

import blending  # noqa: E402
import numpy as np  # noqa: E402
import pigment  # noqa: E402
import skia  # noqa: E402
from brush_presets import DEFAULT_INK, PRESETS  # noqa: E402
from ink_style import PRESETS as INK_STYLES  # noqa: E402
from ink_style import ROLES  # noqa: E402
from PIL import Image  # noqa: E402

tiles = ROOT / "public/grain"
tiles.mkdir(parents=True, exist_ok=True)
for old in tiles.glob("*.png"):
    old.unlink()

brushes = {}
for name, tip in PRESETS.items():
    row = asdict(tip)
    if tip.grain or tip.pattern:
        key = f"{tip.pattern or 'paper'}-{round(tip.grain * 100):03d}"
        row["tile"] = key
        image = pigment._tile(tip.pattern, tip.grain, 0)
        alpha = np.asarray(
            image.toarray(colorType=skia.ColorType.kAlpha_8_ColorType)
        ).reshape(image.height(), image.width())
        Image.fromarray(alpha).save(tiles / f"{key}.png", optimize=True)
    brushes[name] = row

catalog = {
    "defaultInk": DEFAULT_INK,
    "roles": ROLES,
    "inkStyles": INK_STYLES,
    "modes": list(blending.MODES),
    "brushes": brushes,
}
target = ROOT / "src/engine/assets/catalog.json"
target.write_text(json.dumps(catalog, ensure_ascii=False, indent=1), encoding="utf-8")
print(len(brushes), "brushes,", len(list(tiles.glob("*.png"))), "tiles")
