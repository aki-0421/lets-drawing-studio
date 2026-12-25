"""Record a small drawing that touches every feature the on-screen renderer mirrors."""

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "skills/lets-drawing/scripts"))

from brush_presets import PRESETS  # noqa: E402
from drawing import MODES, Drawing, linear, radial  # noqa: E402
from render import Renderer  # noqa: E402

out = ROOT / "tests/fixtures"
out.mkdir(parents=True, exist_ok=True)


def finish(art, name):
    art.save(out / f"{name}.json")
    Renderer(art).advance().preview().save(out / f"{name}.png", optimize=True)


# Every brush, thin and broad, with its own default pressure.
art = Drawing(720, 640)
art.stage("筆")
page = art.layer("筆見本", folder="線画/見本")
for i, name in enumerate(PRESETS):
    x, y = (i % 8) * 90, (i // 8) * 105
    page.stroke(f"M{x + 10} {y + 30} C{x + 30} {y - 5} {x + 50} {y + 60} {x + 80} {y + 20}", "#23304a", 4, brush=name)
    page.stroke(f"M{x + 12} {y + 80} C{x + 32} {y + 45} {x + 52} {y + 110} {x + 78} {y + 70}", "#a04a5c", 16, brush=name)
finish(art, "brushes")

# Every blend mode over a gradient, partly on transparent canvas.
art = Drawing(720, 360)
base = art.layer("下地")
base.fill("M20 20H700V300H20Z", linear((20, 0), (700, 0), "#2d4a86", "#e8b27c", "#f7f3ea"))
for i, mode in enumerate(MODES):
    layer = art.layer(mode, mode=mode, opacity=0.7)
    x, y = 24 + (i % 13) * 53, 30 + (i // 13) * 150
    layer.fill(f"M{x} {y}h44v180h-44Z", radial((x + 22, y + 60), 80, "#f3c14b", "#7a2f6acc"))
finish(art, "modes")

# Folders, clipping, copied masks, mask strokes, soft edges, order and visibility.
art = Drawing(420, 420)
art.stage("線画")
ink = art.layer("線", folder="線画/顔")
ink.stroke("M60 80 C140 20 280 30 350 120", "#2a2024", 6)
art.stage("ベタ", weight=2)
face = art.layer("顔", below=ink, folder="ベタ/肌")
face.ellipse(200, 210, 140, 160, "#ffe4dc")
hair = art.layer("髪", below=ink, folder="ベタ/髪")
hair.fill("M60 200 C60 40 340 40 350 200 C300 130 240 120 210 190 C170 120 110 140 60 200Z", "#ed95ab")
stripe = art.layer("柄", clip=hair, mode="multiply", opacity=0.8)
stripe.stroke("M80 60 L330 180", "#8a4a86", 26, brush="soft_round")
trace = art.layer("色線", clip=ink)
trace.stroke("M200 20 L360 120", "#c04848", 40, pressure=[0.2, 1, 0.3])
art.stage("影")
cast = art.layer("落ち影", below=ink, folder="影/肌", mask_from=face, mask_exclude=[hair], mode="multiply", opacity=0.6)
cast.fill("M60 150 H350 V260 C280 210 140 220 60 260Z", "#da8793")
cast.mask("M200 160 L210 270", 30, pressure=[1, 0.6, 0.1])
cast.mask("M90 200 L120 240", 14, reveal=True, opacity=0.7)
cast.soften("M80 250 Q200 200 340 250", 30, sigma=5, pressure=[0.2, 1, 0.4])
glow = art.layer("頬", below=ink, folder="表情", opacity=0.7)
glow.ellipse(130, 280, 36, 20, "#ff9d9d", blur=9)
glow.stroke("M120 285 L142 270", "#c97676", 3, brush="colored_pencil", opacity=0.8, seed=7)
glow.stroke("M250 250 L300 320", "#000", 12, erase=True)
lid = art.layer("上の層")
lid.stroke("M300 300 C340 340 380 330 400 390", "#2f6f8f", 14, brush="pencil", pressure=[0.3, 1, 0.6], grain_scale=1.6)
lid.move(below=face)
glow.set(opacity=0.5, mode="screen")
hidden = art.layer("見えない層")
hidden.wash("#00000088")
hidden.set(visible=False)
finish(art, "layers")

# Cuts and merges are recorded by the inking tools. Write equivalent events by hand.
art = Drawing(360, 240)
back = art.layer("奥", folder="線画")
back.stroke("M20,120C90,20 180,20 330,130", "#1e2a38", 9, brush="g_pen", pressure=None)
art.events[-1].update(pen_id="back", priority="new")
back.stroke("M30,200C120,150 200,220 320,190", "#1e2a38", 7, brush="real_g_pen")
art.events[-1].update(pen_id="other", priority="new")
front = art.layer("手前", folder="線画")
front.stroke("M180,10C170,80 190,160 175,230", "#8a2f3b", 8, brush="real_g_pen")
art.events[-1].update(
    pen_id="front",
    priority="new",
    trims=[{"back": "back", "layer": "奥", "visible": [[0, 0.5]], "pieces": [{"path": "M20,120C55,70 95,45.0 141.25,46.25", "pressure": [1, 0.9, 0.2]}]}],
)
art.events.append({"op": "merge", "source": "手前", "layer": "奥", "priority": "new"})
art._retire("手前")
finish(art, "cuts")
# A merge that cuts strokes of both layers, once from above and once from below.
art = Drawing(360, 240)
low = art.layer("下", folder="線画")
low.stroke("M20,60C120,20 220,90 340,50", "#1e2a38", 12, brush="g_pen", pressure=None)
art.events[-1].update(pen_id="low", priority="new")
mid = art.layer("中", folder="線画")
mid.stroke("M20,120C120,90 220,160 340,120", "#2f6f8f", 12, brush="g_pen", pressure=None)
art.events[-1].update(pen_id="mid", priority="new")
top = art.layer("上", folder="線画")
top.stroke("M20,190C120,150 220,230 340,180", "#8a2f3b", 12, brush="real_g_pen", pressure=None)
art.events[-1].update(pen_id="top", priority="new")


def cut(back, layer, path):
    return {"back": back, "layer": layer, "visible": [[0, 0.5]], "pieces": [{"path": path, "pressure": None}]}


art.events.append({
    "op": "merge", "source": "上", "layer": "中", "priority": "existing",
    "trims": [cut("top", "上", "M20,190C70,170 120,175 170,190"), cut("mid", "中", "M20,120C70,105 120,115 170,130")],
})
art._retire("上")
art.events.append({
    "op": "merge", "source": "下", "layer": "中", "priority": "new",
    "trims": [cut("low", "下", "M20,60C70,40 120,45 170,60")],
})
art._retire("下")
finish(art, "merges")

# The mask of an empty layer hides everything until a part of it is revealed.
art = Drawing(240, 160)
empty = art.layer("空", folder="ベタ")
glow = art.layer("光", folder="光", mask_from=empty)
glow.fill("M20 20H220V140H20Z", "#f3c14b")
art.layer("上の光", folder="光", mask_from=empty).fill("M0 0H240V160H0Z", "#2f6f8f")
glow.mask("M50 80 L190 80", 40, reveal=True)
finish(art, "masks")
print("wrote", sorted(p.name for p in out.iterdir()))
