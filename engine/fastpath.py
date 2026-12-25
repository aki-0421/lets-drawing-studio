"""Speed up the skill's renderer without changing a pixel.

Two costs dominate long histories. Each textured stroke builds the same shader
again, and each cut repaints every stroke of its layer even when nobody looks at
the pixels before the next cut. Keep the shaders, and repaint once on demand.
"""

import brush
import pigment
from render import Renderer, centerline, stroke_path, union

_shaders = {}
_textured = pigment.textured


def textured(shader, tip, event):
    color = event["color"]
    if not isinstance(color, str):
        return _textured(shader, tip, event)
    key = color, tip, event.get("seed", 0), event.get("grain_scale", 1), event.get("angle")
    if key not in _shaders:
        if len(_shaders) > 4096:
            _shaders.clear()
        _shaders[key] = _textured(shader, tip, event)
    return _shaders[key]


_apply = Renderer._apply
_snapshot = Renderer.snapshot
_in_progress = Renderer.in_progress
_soften = Renderer._soften
_advance = Renderer.advance


def _trim(self, cuts):
    late = self.__dict__.setdefault("_late", set())
    for cut in cuts:
        index = self.pen_indices[cut["back"]]
        original = self.drawing.events[index]
        path = brush.skia.Path()
        for interval in cut["pieces"]:
            part = {**original, **interval}
            path.addPath(stroke_path(part, centerline(part)))
        _, box = self.paths[index]
        self.paths[index] = path, box
        self.dirty = union(self.dirty, box)
        late.add(self.destination[index])
    if self.__dict__.get("_merging"):
        # A merge copies the pixels right away, so its cuts cannot wait.
        _settle(self, self.cursor)


def _settle(self, applied):
    """Repaint cut layers as of the last applied event, which the previews need."""
    late = self.__dict__.get("_late")
    if not late:
        return
    self._late = set()
    cursor, self.cursor = self.cursor, applied
    for name in late:
        layer = self.layers.get(name)
        if layer is None:
            continue
        layer.surface.getCanvas().clear(0)
        layer.masked = None
        for index in self.painted.get(name, ()):
            event = self.drawing.events[index]
            if not event.get("on_mask"):
                self._paint(layer, index, event)
    self.cursor = cursor


def apply(self, index, event):
    needs_pixels = event["op"] in ("merge", "soften", "move") or event.get("mask_from")
    if needs_pixels:
        _settle(self, max(0, index - 1))
    self._merging = event["op"] == "merge"
    _apply(self, index, event)
    self._merging = False


def advance(self, end=None):
    _advance(self, end)
    _settle(self, max(0, self.cursor - 1))
    return self


def in_progress(self, progress):
    _settle(self, max(0, self.cursor - 1))
    return _in_progress(self, progress)


def install():
    brush.textured = textured
    Renderer._trim = _trim
    Renderer._apply = apply
    Renderer.advance = advance
    Renderer.in_progress = in_progress
