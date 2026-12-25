"""Keep strokes drawn by the person when an agent rebuilds the drawing.

Every event made in the app carries `hand_id`. An agent may continue from a
history that already contains some of them, so only the missing ones are added.
The app follows the same rules in src/engine/compose.ts.
"""

import json
from pathlib import Path

FALLBACK = "手描き"


def _layer(name):
    return {
        "op": "layer",
        "layer": name,
        "clip": None,
        "folder": FALLBACK,
        "below": None,
        "mode": "normal",
        "opacity": 1,
        "visible": True,
        "hand_id": f"fallback:{name}",
    }


def _paths(folder):
    return ["/".join(folder[: i + 1]) for i in range(len(folder))]


def tears(order):
    """How often a folder starts again after it had ended. Zero when all are whole."""
    seen, open_now, count = set(), [], 0
    for _, folder in order:
        now = _paths(folder)
        for path in now:
            if path not in open_now and path in seen:
                count += 1
            seen.add(path)
        open_now = now
    return count


def placed(order, item, below):
    """Put a base layer below its anchor, or at the end of its folder like the renderer."""
    at = next((i for i, (name, _) in enumerate(order) if below is not None and name == below), None)
    if at is None:
        at = len(order)
        folder = item[1]
        for depth in range(len(folder), 0, -1):
            matches = [i for i, (_, other) in enumerate(order) if other[:depth] == folder[:depth]]
            if matches:
                at = matches[-1] + 1
                break
    return [*order[:at], item, *order[at:]]


def _split(folder):
    return folder.split("/") if folder else []


def strip(events, gone):
    """Leave out what the person has taken back since the agent saw it.

    A layer stays as long as something else in the record needs it.
    """

    def away(e):
        return e.get("hand_id") in gone

    needed, pens = set(), set()
    for e in events:
        if away(e):
            pens.add(e.get("pen_id"))
        elif e["op"] == "layer":
            needed.update((e["clip"], e["below"], e.get("mask_from"), *e.get("mask_exclude", ())))
        elif e["op"] != "stage":
            needed.update((e["layer"], e.get("below"), e.get("source"), *(c["front"] for c in e.get("contacts", ()))))
    pens.discard(None)
    kept = [e for e in events if not away(e) or e["op"] == "layer" and e["layer"] in needed]
    return [
        {**e, "trims": [c for c in e["trims"] if c["back"] not in pens]} if any(c["back"] in pens for c in e.get("trims", ())) else e
        for e in kept
    ]


def up_to_date(events, hand, gone):
    """Bring the agent's events up to date with what the person did since the agent saw the page.

    What they took back stays away, and layers keep their new names.
    """
    left = strip(events, gone)
    mine = {e["hand_id"]: e["layer"] for e in hand if e["op"] == "layer"}
    taken = {e["layer"] for e in left if e["op"] == "layer"}
    names = {}
    for e in left:
        name = mine.get(e.get("hand_id")) if e["op"] == "layer" else None
        if name is not None and name not in taken:
            names[e["layer"]] = name
    return [_relabeled(e, names) for e in left] if names else left


def _relabeled(e, names):
    """The event with the new names of layers, wherever it mentions one."""
    e = {**e, **{key: names.get(e[key], e[key]) for key in ("layer", "clip", "below", "mask_from", "source") if key in e}}
    if "mask_exclude" in e:
        e["mask_exclude"] = [names.get(name, name) for name in e["mask_exclude"]]
    for key, field in (("trims", "layer"), ("contacts", "front")):
        if key in e:
            e[key] = [{**c, field: names.get(c[field], c[field])} if field in c else c for c in e[key]]
    return e


def merge(events, hand):
    """Return the agent's events followed by the person's remaining events."""
    have = {e["hand_id"]: e for e in events if e.get("hand_id")}
    result = list(events)
    layers = {}
    merged = {}
    order = []

    def found(name):
        return next((b for b in order if b[0] == name), None)

    for e in result:
        if e["op"] == "layer":
            layers[e["layer"]] = e["clip"]
            if e["clip"] is None:
                order = placed(order, (e["layer"], _split(e.get("folder"))), e["below"])
        elif e["op"] == "merge":
            merged[e["source"]] = e["layer"]
            layers.pop(e["source"], None)
            order = [b for b in order if b[0] != e["source"]]
        elif e["op"] == "move" and found(e["layer"]):
            item = found(e["layer"])
            order = placed([b for b in order if b is not item], item, e["below"])

    def current(name):
        while name in merged:
            name = merged[name]
        return name

    def base(name):
        """Only base layers can hold clipped layers or anchor the stacking order."""
        name = current(name)
        return name if layers.get(name, 0) is None else None

    for e in hand:
        theirs = have.get(e["hand_id"])
        if theirs:
            # The new name of the layer was not free, so the agent's record still has the one before.
            if e["op"] == theirs["op"] == "layer" and e["layer"] != theirs["layer"]:
                merged[e["layer"]] = theirs["layer"]
            continue
        name = current(e.get("layer"))
        if e["op"] == "layer":
            if name in layers:
                continue
            clip, below = base(e["clip"]), base(e["below"])
            if clip is None:
                item = name, _split(e.get("folder"))
                # The agent may have sorted its layers into other folders since.
                if below is not None and tears(placed(order, item, below)) > tears(order):
                    below = None
                order = placed(order, item, below)
            e = {**e, "clip": clip, "below": below}
            layers[name] = clip
        elif e["op"] != "stage" and name not in layers:
            if e["op"] != "paint" or e.get("on_mask") or e.get("erase"):
                continue
            name = FALLBACK
            if name not in layers:
                result.append(_layer(name))
                layers[name] = None
                order = placed(order, (name, [FALLBACK]), None)
        if e["op"] == "move":
            item = found(name)
            if item is None:
                continue
            below = base(e["below"])
            after = placed([b for b in order if b is not item], item, below)
            if tears(after) > tears(order):
                continue
            order = after
            e = {**e, "below": below}
        result.append({**e, "layer": name} if "layer" in e else e)
    return result


def attach(art, project):
    """Add the person's strokes to a Drawing in memory."""
    from drawing import Layer

    file = Path(project) / ".studio/hand.json"
    if not file.exists():
        return art
    hand = json.loads(file.read_text(encoding="utf-8"))
    if (hand["width"], hand["height"]) != (art.width, art.height):
        return art
    made = {e["hand_id"]: e["layer"] for e in art.events if e["op"] == "layer" and e.get("hand_id")}
    art.events = up_to_date(art.events, hand["events"], set(hand.get("gone", ())))
    now = {e["hand_id"]: e["layer"] for e in art.events if e["op"] == "layer" and e.get("hand_id")}
    for key, name in made.items():
        layer = art._layers.pop(name, None)
        if layer is None or key not in now:
            art._bases.discard(layer)
            continue
        layer.name = now[key]
        art._layers[layer.name] = layer
    before = len(art.events)
    art.events = merge(art.events, hand["events"])
    for event in art.events[before:]:
        if event["op"] != "layer":
            continue
        layer = Layer(art, event["layer"], folder=event.get("folder"), clip=event["clip"])
        art._layers[event["layer"]] = layer
        if event["clip"] is None:
            art._bases.add(layer)
    return art
