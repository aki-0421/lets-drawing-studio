"""Pack the Mac app into a disk image whose window explains what to do.

    uv run --no-project --python 3.12 --with-requirements scripts/dmg.txt python scripts/dmg.py App.app Out.dmg

People see this window right after the download, so the steps for the first start
belong here. Without an Apple certificate macOS asks for them once. The layout is
written directly, without the Finder, so it also works on a build server.
"""

import subprocess
import sys
import tempfile
import unicodedata
from pathlib import Path

import dmgbuild
import skia

WIDTH, HEIGHT = 700, 468
# Without the steps for the first start, only the upper part is shown.
SHORT = 262
TITLE_BAR = 28
ICON = 112
APP_AT, FOLDER_AT = (190, 150), (510, 150)
# The way macOS stores names. The Finder ignores the position of any other spelling.
FOLDER = unicodedata.normalize("NFD", "アプリケーション")
INK, SOFT, ACCENT, PAPER = 0xFF1E2024, 0xFF5C6068, 0xFF2C6CB4, 0xFFF0F1F3

DRAG = "左のアイコンを、右のフォルダへドラッグします。"
FIRST_START = [
    "右のフォルダを開き、Lets Drawing Studio をダブルクリックします。\n確認の画面が出たら「完了」を押します。",
    "アップルメニューの「システム設定」で「プライバシーとセキュリティ」を選び、\n下のほうにある「このまま開く」を押します。",
]


def face(weight):
    return skia.FontMgr().matchFamilyStyle("Hiragino Sans", skia.FontStyle(weight, 5, skia.FontStyle.kUpright_Slant))


def window(signed, scale):
    surface = skia.Surface(WIDTH * scale, HEIGHT * scale)
    with surface as canvas:
        canvas.clear(PAPER)
        canvas.scale(scale, scale)
        body, bold = skia.Font(face(400), 14), skia.Font(face(600), 13)

        def step(number, text, y):
            canvas.drawCircle(56, y - 5, 12, skia.Paint(Color=ACCENT, AntiAlias=True))
            digit = str(number)
            canvas.drawString(digit, 56 - bold.measureText(digit) / 2, y - 0.4, bold, skia.Paint(Color=0xFFFFFFFF, AntiAlias=True))
            for row in text.split("\n"):
                canvas.drawString(row, 82, y, body, skia.Paint(Color=INK, AntiAlias=True))
                y += 23
            return y + 13

        step(1, DRAG, 48)
        x, y = (APP_AT[0] + FOLDER_AT[0]) / 2, APP_AT[1]
        arrow = skia.Path()
        arrow.moveTo(x - 34, y).lineTo(x + 34, y).moveTo(x + 16, y - 18).lineTo(x + 34, y).lineTo(x + 16, y + 18)
        canvas.drawPath(arrow, skia.Paint(Color=ACCENT, AntiAlias=True, Style=skia.Paint.kStroke_Style, StrokeWidth=5, StrokeCap=skia.Paint.kRound_Cap, StrokeJoin=skia.Paint.kRound_Join))
        if not signed:
            canvas.drawLine(44, 276, WIDTH - 44, 276, skia.Paint(Color=0x24000000, StrokeWidth=1))
            canvas.drawString("はじめて開くときだけ", 44, 312, skia.Font(face(600), 14), skia.Paint(Color=SOFT, AntiAlias=True))
            y = 350
            for number, text in enumerate(FIRST_START, 2):
                y = step(number, text, y)
    return surface.makeImageSnapshot()


def main(app, out):
    about = subprocess.run(["codesign", "-dvv", app], capture_output=True, text=True).stderr
    signed = "Authority=Developer ID" in about
    out.unlink(missing_ok=True)
    with tempfile.TemporaryDirectory() as folder:
        for scale, name in (1, "window.png"), (2, "window@2x.png"):
            window(signed, scale).save(f"{folder}/{name}", skia.kPNG)
        dmgbuild.build_dmg(
            str(out),
            app.stem,
            settings={
                "files": [str(app)],
                "symlinks": {FOLDER: "/Applications"},
                "icon": str(app / "Contents/Resources/icon.icns"),
                "background": f"{folder}/window.png",
                "window_rect": ((200, 160), (WIDTH, (SHORT if signed else HEIGHT) + TITLE_BAR)),
                "icon_size": ICON,
                "text_size": 13,
                "icon_locations": {app.name: APP_AT, FOLDER: FOLDER_AT},
            },
        )
    print(out)


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve())
