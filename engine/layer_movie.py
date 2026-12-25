"""Timelapse with the drawing on the left and its layer list on the right.

Only the folder in progress is open and the layer being drawn is highlighted.
Panel measurements are given for a frame 2160 pixels high and scaled from there.
"""

import itertools
import math
import os
import subprocess
import sys
import tempfile
from collections import defaultdict
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import skia
from brush import centerline
from drawing import Drawing
from export import _changes_at_lift
from ink_timeline import pen_previews
from render import Renderer, union
from video import ffmpeg, shrink

H = 2160
PANEL = 1080
HEADER, GROUP, ROW, DEPTH = 136, 125, 164, 48
INTRO, OUTRO = 1, 3
MODES = {
    "normal": "通常",
    "multiply": "乗算",
    "screen": "スクリーン",
    "overlay": "オーバーレイ",
    "soft_light": "ソフトライト",
    "hard_light": "ハードライト",
    "linear_dodge": "加算（発光）",
    "linear_burn": "焼き込み（リニア）",
    "color_dodge": "覆い焼きカラー",
    "color_burn": "焼き込みカラー",
    "darken": "比較（暗）",
    "lighten": "比較（明）",
    "darker_color": "カラー比較（暗）",
    "lighter_color": "カラー比較（明）",
    "vivid_light": "ビビッドライト",
    "linear_light": "リニアライト",
    "pin_light": "ピンライト",
    "hard_mix": "ハードミックス",
    "difference": "差の絶対値",
    "exclusion": "除外",
    "subtract": "減算",
    "divide": "除算",
    "hue": "色相",
    "saturation": "彩度",
    "color": "カラー",
    "luminosity": "輝度",
}


def without_guides(drawing):
    """Drop underlays and boundaries that never become visible."""
    shown, inks, masks = {}, set(), set()
    for e in drawing.events:
        if e["op"] == "layer":
            shown[e["layer"]] = e["visible"]
            masks.update(filter(None, [e.get("mask_from"), *e.get("mask_exclude", ())]))
        elif e["op"] == "set" and e.get("visible"):
            shown[e["layer"]] = True
        elif e["op"] == "paint" or e["op"] == "merge" and e["source"] in inks:
            inks.add(e["layer"])
    hidden = {name for name, visible in shown.items() if not visible or name not in inks}
    # Keep empty bases that other layers are placed around, only without a row. The
    # shape of a hidden layer still counts where another one takes its mask from it.
    drawing.events = [
        {**e, "visible": False} if e["op"] in ("layer", "set") and e["layer"] in hidden else e
        for e in drawing.events
        if e["op"] in ("layer", "set", "stage", "move", "merge") or e.get("layer") not in hidden - masks
    ]
    return hidden


# ---- pictograms and text


def color(value):
    return 0xFF000000 | int(value, 16)


def solid(value):
    return skia.Paint(AntiAlias=True, Color=color(value))


def box(canvas, x, y, w, h, value, radius=0):
    rect = skia.Rect.MakeXYWH(x, y, w, h)
    if radius:
        canvas.drawRoundRect(rect, radius, radius, solid(value))
    else:
        canvas.drawRect(rect, solid(value))


@lru_cache(None)
def outline(data):
    return centerline({"path": data})


def shape(canvas, x, y, data, value, width=0, turn=0):
    paint = solid(value)
    if width:
        paint.setStyle(skia.Paint.kStroke_Style)
        paint.setStrokeCap(skia.Paint.kRound_Cap)
        paint.setStrokeJoin(skia.Paint.kRound_Join)
        paint.setStrokeWidth(width)
    canvas.save()
    canvas.translate(x, y)
    canvas.rotate(turn)
    canvas.drawPath(outline(data), paint)
    canvas.restore()


def rule(canvas, x, y, u, v, value="262626", width=2.5):
    paint = solid(value)
    paint.setStrokeWidth(width)
    canvas.drawLine(x, y, u, v, paint)


@lru_cache(None)
def font(size, bold):
    style = skia.FontStyle.Bold() if bold else skia.FontStyle.Normal()
    face = None
    for name in ("Hiragino Sans", "Yu Gothic UI", "Meiryo", "Noto Sans CJK JP", "Noto Sans JP", "IPAexGothic"):
        face = skia.Typeface.MakeFromName(name, style)
        if face and face.unicharToGlyph(ord("髪")):
            break
    result = skia.Font(face or skia.Typeface.MakeDefault(), size)
    result.setSubpixel(True)
    result.setEdging(skia.Font.Edging.kAntiAlias)
    return result


def text(canvas, value, x, y, size, tone="F3F3F3", bold=False, right=False, limit=0):
    face = font(size, bold)
    if limit and face.measureText(value) > limit:
        face = font(max(24, int(size * limit / face.measureText(value))), bold)
    canvas.drawString(value, x - (face.measureText(value) if right else 0), y, face, solid(tone))


@lru_cache(None)
def checker():
    surface = skia.Surface(132, 116)
    canvas = surface.getCanvas()
    canvas.clear(color("E9E9E9"))
    for i in range(11):
        for j in range(10):
            if (i + j) % 2 == 0:
                box(canvas, i * 12, j * 12, 12, 12, "C5C5C5")
    return surface.makeImageSnapshot()


def eye(canvas, x, y):
    shape(canvas, x, y, "M-25 0Q-15 -16 0 -16Q15 -16 25 0Q15 16 0 16Q-15 16 -25 0Z", "E6E6E6")
    canvas.drawCircle(x, y, 12, solid("313131"))
    canvas.drawCircle(x, y, 6, solid("E6E6E6"))


def chevron(canvas, x, y, down):
    shape(canvas, x, y, "M-13 -6L0 7L13 -6", "E9E9E9", 4.5, 0 if down else -90)


def folder_icon(canvas, x, y, opened):
    shape(canvas, x, y, "M-32 19V-20Q-32 -25 -27 -25H-8L2 -16H26Q31 -16 31 -11V19Q31 23 26 23H-28Q-32 23 -32 19Z", "A7AEBA" if opened else "D4D6DA")
    if opened:
        shape(canvas, x, y, "M-31 19L-24 -6Q-23 -10 -19 -10H34Q38 -10 37 -6L30 20Q29 24 25 24H-27Q-32 24 -31 19Z", "E9EBEF")


SMOOTH = skia.SamplingOptions(skia.FilterMode.kLinear, skia.MipmapMode.kLinear)


def fit(canvas, image, x, y, w, h, src=None, paint=None):
    src = src or skia.Rect.MakeWH(image.width(), image.height())
    k = min(w / src.width(), h / src.height())
    a, b = k * src.width(), k * src.height()
    canvas.drawImageRect(image, src, skia.Rect.MakeXYWH(x + (w - a) / 2, y + (h - b) / 2, a, b), SMOOTH, paint)


# ---- time


@dataclass
class Step:
    index: int
    end: int
    layer: str
    stage: str
    chapter: str
    on_mask: bool
    lift: bool
    frames: int = 0
    start: int = 0


def plan(events, folders, total, fps, hidden=()):
    """Give every group of strokes some time, with less per stroke where it is dense."""
    names = {}
    for e in events:
        if e["op"] == "merge":
            names[e["source"]] = e["layer"]

    def current(name):
        while name in names:
            name = names[name]
        return name

    steps, stage = [], ""
    for i, e in enumerate(events):
        if e["op"] == "stage":
            stage = e["name"]
        if e["op"] not in ("paint", "soften") or e["layer"] in hidden:
            continue
        # Removing a little paint reads best together with the stroke before it.
        if e.get("erase") and not e.get("on_mask") and steps:
            steps[-1].end = i + 1
            continue
        # The list shows the finished layers, so parts light up where they end.
        layer = current(e["layer"])
        path = folders.get(layer, ())
        steps.append(Step(i, i + 1, layer, stage, path[0] if path else stage or "作画", bool(e.get("on_mask")), _changes_at_lift(e)))
    if not steps:
        raise SystemExit("まだ描かれた線がありません")
    runs = [list(group) for _, group in itertools.groupby(steps, lambda s: (s.stage, s.layer))]
    values = [math.sqrt(len(run)) + (1.6 if run[0].chapter == "線画" else 2.4) for run in runs]
    result, start = [], INTRO * fps
    for run, value in zip(runs, values, strict=True):
        frames = max(round(fps * 0.3), round(total * value / sum(values)))
        shown = min(frames, len(run))
        for j in range(shown):
            step = run[(j + 1) * len(run) // shown - 1]
            step.frames = round((j + 1) * frames / shown) - round(j * frames / shown)
            step.start = start
            step.lift = step.lift and step.frames >= 3
            start += step.frames
            result.append(step)
    return result, start + OUTRO * fps


# ---- layer list


@dataclass(frozen=True)
class Entry:
    name: str
    folder: tuple
    clip: bool
    mask: bool


class Panel:
    def __init__(self, drawing, hidden):
        final = Renderer(drawing, min(1, 160 / max(drawing.width, drawing.height))).advance()
        self.items = [
            Entry(layer.name, layer.folder, bool(layer.clip), layer.mask_surface is not None)
            for layer in reversed(list(final.stack()))
            if layer.name not in hidden
        ]
        self.lookup = {item.name: item for item in self.items}
        # What each folder holds, from front to back: names of layers and paths of folders.
        self.inside = defaultdict(list)
        self.members = defaultdict(list)
        for item in self.items:
            for depth in range(len(item.folder)):
                key = item.folder[: depth + 1]
                if key not in self.inside[key[:-1]]:
                    self.inside[key[:-1]].append(key)
            self.inside[item.folder].append(item.name)
            self.members[item.folder].append(item)
        self.layouts = {key: self.layout(key) for key in self.members}
        # A mask is white where paint shows.
        self.white = skia.Paint(ColorFilter=skia.ColorFilters.Matrix([0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0]))

    def entry(self, name):
        return self.lookup.get(name) or Entry(name, (), False, False)

    def layout(self, branch):
        """Open the folder in progress and fill the rest with closed neighbors."""
        up = [branch[:depth] for depth in range(1, len(branch) + 1)]
        layers = self.members[branch]
        room = H - HEADER - len(up) * GROUP
        if len(layers) * ROW > room:
            top = HEADER + len(up) * GROUP
            return {"scroll": True, "top": [("group", key, True) for key in up], "layers": layers, "room": room, "y": top}
        above, below = [], []
        for key in up:
            siblings = self.inside[key[:-1]]
            at = siblings.index(key)
            above += siblings[:at]
            below = siblings[at + 1 :] + below
        if not branch:
            below = [key for key in self.inside[()] if isinstance(key, tuple)]

        def nearest(entries, limit):
            """As many of the first entries as fit, and the height that they take."""
            chosen, taken = [], 0
            for entry in entries:
                height = GROUP if isinstance(entry, tuple) else ROW
                if taken + height > limit:
                    break
                chosen.append(entry)
                taken += height
            return chosen, taken

        spare = room - len(layers) * ROW
        after, taken = nearest(below, spare - nearest(above[::-1], spare / 2)[1])
        before, _ = nearest(above[::-1], spare - taken)
        shown = {*up, *before, *after, *(item.name for item in layers)}
        rows = []

        def walk(parent):
            for entry in self.inside[parent]:
                if entry not in shown:
                    continue
                if isinstance(entry, str):
                    rows.append(("paint", self.lookup[entry], False))
                    continue
                rows.append(("group", entry, entry in up))
                if entry == branch:
                    rows.extend(("paint", item, False) for item in layers)
                elif entry in up:
                    walk(entry)

        walk(())
        return {"scroll": False, "rows": rows}

    def target(self, name, now):
        """Scroll only when the selected layer reaches the edge of the list."""
        item = self.entry(name)
        layout = self.layouts.get(item.folder)
        if not layout or not layout["scroll"] or item not in layout["layers"]:
            return 0.0
        y = layout["layers"].index(item) * ROW
        room = layout["room"]
        most = len(layout["layers"]) * ROW - room
        if now is None:
            now = y - room * 0.55
        elif y - now < ROW * 0.6:
            now = y - room * 0.62
        elif y + ROW - now > room - ROW * 0.6:
            now = y - room * 0.30
        return float(min(max(now, 0), most))

    def rows(self, name, scroll):
        layout = self.layouts.get(self.entry(name).folder) or {"scroll": False, "rows": []}
        y = HEADER
        for kind, item, opened in layout.get("rows") or layout.get("top", []):
            height = GROUP if kind == "group" else ROW
            yield y, height, kind, item, opened, None
            y += height
        if layout["scroll"]:
            for k, item in enumerate(layout["layers"]):
                top = layout["y"] + k * ROW - scroll
                if top + ROW > layout["y"] and top < H:
                    yield top, ROW, "paint", item, False, layout["y"]

    def draw(self, canvas, name, renderer, extents, on_mask, scroll):
        box(canvas, 0, 0, PANEL, H, "343434")
        box(canvas, 0, 0, PANEL, HEADER, "373737")
        now = renderer.layers.get(name)
        for x, w in ((27, 436), (PANEL - 275, 246)):
            box(canvas, x, 22, w, 90, "222222", 10)
            box(canvas, x + 3, 25, w - 6, 84, "4A4A4A", 8)
            chevron(canvas, x + w - 39, 66, True)
        text(canvas, MODES.get(now.mode, now.mode) if now else "通常", 58, 84, 48, limit=330)
        text(canvas, "不透明度", 515, 84, 47, "EFEFEF")
        text(canvas, f"{round((now.opacity if now else 1) * 100)}%", PANEL - 101, 85, 51, right=True)
        for y, h, kind, item, opened, clip in self.rows(name, scroll):
            canvas.save()
            canvas.clipRect(skia.Rect.MakeLTRB(0, clip or HEADER, PANEL, H))
            self._row(canvas, y, h, kind, item, opened, name, renderer, extents, on_mask)
            canvas.restore()
        layout = self.layouts.get(self.entry(name).folder)
        if layout and layout["scroll"]:
            length = len(layout["layers"]) * ROW
            h = layout["room"] ** 2 / length
            top = layout["y"] + 6 + scroll * (layout["room"] - h) / (length - layout["room"])
            box(canvas, PANEL - 15, top, 9, h - 12, "7A7D83", 4.5)
        rule(canvas, 0, HEADER - 2, PANEL, HEADER - 2, "202020", 4)
        rule(canvas, 0, 0, 0, H, "202020", 4)

    def _row(self, canvas, y, h, kind, item, opened, name, renderer, extents, on_mask):
        middle = y + h / 2
        active = kind == "paint" and item.name == name
        box(canvas, 0, y, PANEL, h, "4D6784" if active else "3C3C3C" if kind == "group" else "343434")
        rule(canvas, 0, y + h - 1, PANEL, y + h - 1)
        rule(canvas, 94, y, 94, y + h)
        if kind == "group":
            x = 141 + DEPTH * (len(item) - 1)
            chevron(canvas, x, middle, opened)
            folder_icon(canvas, x + 73, middle, opened)
            text(canvas, item[-1], x + 143, middle + 19, 54, "F3F3F3" if opened else "D9DBDE", opened, limit=PANEL - x - 165)
            eye(canvas, 47, middle)
            return
        layer = renderer.layers.get(item.name)
        x = 128 + DEPTH * len(item.folder)
        if layer is not None and layer.visible:
            eye(canvas, 47, middle)
        if item.clip:
            shape(canvas, x - 27, middle, "M-10 -15V3Q-10 8 -5 8H15M6 -1L15 8L6 17", "E1E1E1", 4)
        if active and not on_mask:
            box(canvas, x - 7, middle - 65, 146, 130, "FFFFFF", 4)
        box(canvas, x - 3, middle - 61, 138, 122, "171717")
        canvas.drawImage(checker(), x, middle - 58)
        if layer is not None:
            a, b = extents.get(item.name, layer.bounds), layer.bounds
            src = skia.Rect.MakeLTRB(max(a[0], b[0]) - b[0], max(a[1], b[1]) - b[1], min(a[2], b[2]) - b[0], min(a[3], b[3]) - b[1])
            if not src.isEmpty():
                # Fine lines vanish at this size, so lay them down several times.
                for _ in range(4 if "線画" in item.folder and not item.clip else 1):
                    fit(canvas, layer.image(), x + 3, middle - 55, 126, 110, src)
        x += 132
        if item.mask:
            x += 23
            if active and on_mask:
                box(canvas, x - 7, middle - 65, 146, 130, "FFFFFF", 4)
            box(canvas, x - 3, middle - 61, 138, 122, "171717")
            box(canvas, x, middle - 58, 132, 116, "090909")
            if layer is not None and layer.mask_surface is not None:
                fit(canvas, layer.mask_surface.makeImageSnapshot(), x + 2, middle - 56, 128, 112, paint=self.white)
            x += 132
        text(canvas, item.name, x + 34, middle + 20, 55, "F3F3F3" if layer is not None else "AFB0B4", active, limit=PANEL - x - 72)
        if active:
            box(canvas, 0, y + 1, 7, h - 2, "A4D6FF")


# ---- frames


class Movie:
    def __init__(self, source, seconds, height, fps):
        self.drawing = Drawing.load(source)
        self.fps = fps
        self.hidden = without_guides(self.drawing)
        events = self.drawing.events
        ratio = self.drawing.width / self.drawing.height
        # Leave a margin beside very tall or very wide drawings.
        self.left = round(H * min(max(ratio, 0.6), 1.6))
        self.unit = height / H
        self.width = round((self.left + PANEL) * self.unit / 2) * 2
        self.height = round(height / 2) * 2
        self.panel = Panel(self.drawing, self.hidden)
        folders = {item.name: item.folder for item in self.panel.items}
        drawing_time = max(fps, round((seconds - INTRO - OUTRO) * fps))
        self.steps, self.length = plan(events, folders, drawing_time, fps, self.hidden)
        self.scale = min(self.left * self.unit / self.drawing.width, self.height / self.drawing.height)
        self.renderer = self._renderer()
        self.renderer.pen_previews = pen_previews(events, self.renderer.scale)
        self.extents = {}
        for i, e in enumerate(events):
            if e["op"] == "paint" and not e.get("erase") and self.renderer.paths[i][1]:
                self.extents[e["layer"]] = union(self.extents.get(e["layer"]), self.renderer.paths[i][1])
        self.surface = skia.Surface(self.width, self.height)
        self.shots = list(self._schedule())
        self.length = sum(count for count, *_ in self.shots)

    def _renderer(self):
        return Renderer(self.drawing, self.scale, hidden=self.hidden)

    def _schedule(self):
        first, last = self.steps[0].layer, self.steps[-1].layer
        yield INTRO * self.fps, "open", None, self.panel.target(first, None)
        here = scroll = None
        for step in self.steps:
            branch = self.panel.entry(step.layer).folder
            old = scroll if branch == here else None
            new = self.panel.target(step.layer, old)
            left = step.frames
            if step.lift:
                yield 1, "lift", step, new if old is None else old
                left -= 1
            if old is not None and abs(new - old) > 1:
                count = min(left, 9)
                for k in range(1, count + 1):
                    t = k / count
                    yield 1, "draw", step, old + (new - old) * t * t * (3 - 2 * t)
                left -= count
            if left > 0:
                yield left, "draw", step, new
            here, scroll = branch, new
        yield OUTRO * self.fps, "close", None, self.panel.target(last, scroll)

    def _place(self, canvas, image):
        x = (self.left * self.unit - image.width()) / 2
        y = (self.height - image.height()) / 2
        canvas.drawImage(image, round(x), round(y))

    def frame(self, kind, step, scroll):
        canvas = self.surface.getCanvas()
        canvas.clear(skia.ColorWHITE)
        name = step.layer if step else self.steps[0 if kind == "open" else -1].layer
        renderer = self.renderer
        if kind == "open":
            renderer = self._renderer().advance()
            image = renderer.snapshot()
        elif kind == "close":
            image = renderer.advance().snapshot()
        else:
            end = step.index if kind == "lift" else step.end
            if renderer.cursor < end:
                renderer.advance(end)
            image = renderer.in_progress(1) if kind == "lift" else renderer.snapshot()
        self._place(canvas, image)
        canvas.save()
        canvas.translate(self.width - PANEL * self.unit, 0)
        canvas.scale(self.unit, self.unit)
        self.panel.draw(canvas, name, renderer, self.extents, bool(step and step.on_mask), scroll)
        canvas.restore()
        return self.surface.makeImageSnapshot()

    def chapters(self):
        marks = [("完成図", 0)]
        for step in self.steps:
            if marks[-1][0] != step.chapter:
                marks.append((step.chapter, step.start))
        return [*marks, ("完成", self.length - OUTRO * self.fps)]

    def encode(self, start, end, target):
        """Encode the frames in a range. Parts are joined without encoding again."""
        command = ffmpeg(
            *("-f", "rawvideo", "-pix_fmt", "rgba", "-s", f"{self.width}x{self.height}"),
            *("-r", self.fps, "-i", "pipe:0", "-an"),
            *("-vf", "scale=in_range=full:out_range=tv:out_color_matrix=bt709,format=yuv420p"),
            *("-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"),
            *("-c:v", "libx264", "-threads", 2, "-preset", "veryfast", "-crf", 17, "-g", self.fps * 3),
            *("-video_track_timescale", 15360, target),
        )
        command.remove("-nostdin")
        at = written = 0
        with subprocess.Popen(command, stdin=subprocess.PIPE) as process:
            for count, kind, step, scroll in self.shots:
                low, high = max(at, start), min(at + count, end)
                at += count
                if high <= low:
                    continue
                data = self.frame(kind, step, scroll).toarray(colorType=skia.ColorType.kRGBA_8888_ColorType).tobytes()
                for _ in range(high - low):
                    process.stdin.write(data)
                written += high - low
                print(f"#{written}", flush=True)
            process.stdin.close()
        if process.returncode:
            raise SystemExit("動画を書き出せませんでした")


def _worker():
    import fastpath

    fastpath.install()
    source, seconds, height, fps, start, end, target = sys.argv[2:]
    Movie(source, float(seconds), int(height), int(fps)).encode(int(start), int(end), Path(target))


def run(args, progress):
    movie = Movie(args.source, args.seconds, args.height, args.fps)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    if args.still:
        wanted = sorted(min(movie.length - 1, round(t * args.fps)) for t in args.still)
        at = 0
        for count, kind, step, scroll in movie.shots:
            for frame in [f for f in wanted if at <= f < at + count]:
                target = args.out.with_name(f"{args.out.stem}-{frame:05d}.png")
                movie.frame(kind, step, scroll).save(str(target), skia.kPNG)
                print(target)
            at += count
        return
    jobs = args.jobs or max(1, min(4, (os.cpu_count() or 2) // 2))
    if movie.length < 300:
        jobs = 1
    cuts = [round(movie.length * k / jobs) for k in range(jobs + 1)]
    with tempfile.TemporaryDirectory(dir=args.out.parent, prefix=".movie-") as folder:
        folder = Path(folder)
        parts = [folder / f"{k}.mp4" for k in range(jobs)]
        workers = [
            subprocess.Popen(
                [sys.executable, "-B", __file__, "--worker", args.source, *map(str, (args.seconds, args.height, args.fps, a, b)), part],
                stdout=subprocess.PIPE,
                text=True,
                env={**os.environ, "PYTHONPATH": os.pathsep.join(sys.path)},
            )
            for a, b, part in zip(cuts, cuts[1:], parts)
        ]
        _follow(workers, movie.length, progress)
        listing = folder / "parts.txt"
        listing.write_text("".join(f"file '{p.name}'\n" for p in parts), encoding="utf-8")
        meta = folder / "chapters.txt"
        lines = [";FFMETADATA1"]
        marks = movie.chapters()
        for (name, start), end in zip(marks, [f for _, f in marks[1:]] + [movie.length]):
            title = "".join("\\" + c if c in "=;#\\" else c for c in name)
            lines += ["[CHAPTER]", f"TIMEBASE=1/{args.fps}", f"START={start}", f"END={end}", f"title={title}"]
        meta.write_text("\n".join(lines) + "\n", encoding="utf-8")
        joined = folder / "movie.mp4"
        subprocess.run(
            ffmpeg("-f", "concat", "-safe", 0, "-i", listing, "-f", "ffmetadata", "-i", meta, "-map", "0:v:0", "-map_metadata", 1, "-map_chapters", 1, "-c", "copy", "-movflags", "+faststart", joined),
            check=True,
        )
        if args.max_mb:
            progress(0.97, "容量を調整しています")
            shrink(joined, args.max_mb)
        joined.replace(args.out)
    progress(1)
    print(f"{args.out} {movie.width}x{movie.height} {movie.length / args.fps:.1f}秒")


def _follow(workers, total, progress):
    import threading

    done = [0] * len(workers)

    def read(k):
        for line in workers[k].stdout:
            if line.startswith("#"):
                done[k] = int(line[1:])
                progress(0.95 * sum(done) / total)

    threads = [threading.Thread(target=read, args=(k,), daemon=True) for k in range(len(workers))]
    for thread in threads:
        thread.start()
    codes = [worker.wait() for worker in workers]
    for thread in threads:
        thread.join()
    if any(codes):
        raise SystemExit("動画を書き出せませんでした")


if __name__ == "__main__" and sys.argv[1:2] == ["--worker"]:
    _worker()
