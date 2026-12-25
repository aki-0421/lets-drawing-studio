"""Checks for the commands agents use. Run with `pnpm test:engine`."""

import io
import json
import math
import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
SKILL = ROOT / "skills/lets-drawing"
FIXTURES = ROOT / "tests/fixtures"

# As in the app. Windows would write in the character set of its language.
os.environ["PYTHONIOENCODING"] = "utf-8"


def run(*args, project, **kwargs):
    env = {**os.environ, "STUDIO_PROJECT": str(project), "STUDIO_SKILL": str(SKILL)}
    return subprocess.run([sys.executable, "-B", str(ROOT / "engine/studio.py"), *map(str, args)], cwd=project, env=env, capture_output=True, encoding="utf-8", **kwargs)


def content(name, data):
    """What a file shows. Its color profile notes when it was made, which differs between two runs."""
    if name.endswith(".png"):
        image = Image.open(io.BytesIO(data))
        return image.mode, image.size, image.tobytes()
    return re.sub(rb"(?s).{12}(?=acsp)", bytes(12), data)


RENDER = """
import sys
sys.path[:0] = [{engine!r}, {scripts!r}]
import numpy as np
from drawing import Drawing
from render import Renderer
if sys.argv[1] == "fast":
    import fastpath
    fastpath.install()
r = Renderer(Drawing.load(sys.argv[2]))
frames = []
for i in range(len(r.drawing.events)):
    frames.append(np.asarray(r.advance(i + 1).preview()).copy())
np.save(sys.argv[3], np.stack(frames))
"""


class Engine(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.project = Path(self.folder.name).resolve()
        self.addCleanup(self.folder.cleanup)

    def test_the_fast_path_changes_no_pixel_at_any_step(self):
        import numpy as np

        code = RENDER.format(engine=str(ROOT / "engine"), scripts=str(SKILL / "scripts"))
        for name in ("cuts", "merges", "masks", "layers"):
            jobs = [
                subprocess.Popen([sys.executable, "-B", "-c", code, mode, str(FIXTURES / f"{name}.json"), str(self.project / f"{mode}.npy")])
                for mode in ("slow", "fast")
            ]
            self.assertEqual([job.wait() for job in jobs], [0, 0])
            slow, fast = (np.load(self.project / f"{mode}.npy") for mode in ("slow", "fast"))
            self.assertTrue((slow == fast).all(), name)

    def recipe(self):
        (self.project / "art.py").write_text(
            "from drawing import Drawing\n"
            "art = Drawing(300, 400)\n"
            "art.stage('線画')\n"
            "ink = art.layer('線', folder='線画')\n"
            "ink.stroke('M40,40C90,10 160,80 240,60', '#222222', 6)\n",
            encoding="utf-8",
        )

    def test_every_command_of_the_skill_gives_the_same_result(self):
        """The app speeds up and extends the skill. What agents ask for must not notice."""
        from concurrent.futures import ThreadPoolExecutor

        def bow(y):
            return [[40 + 20 * i, round(y - 25 * math.sin(math.pi * i / 10), 1)] for i in range(11)]

        plan = {
            "rough": "line.png", "pages": {"w": "points/points.json"}, "stage": "線画", "defaults": {"layer": "輪郭", "folder": "線画/形", "color": "#222222", "line_role": "outline"},
            "strokes": [
                {"id": "a", "priority": "new", "points": bow(60)},
                {"id": "b", "priority": "new", "layer": "内側", "points": bow(200)},
            ],
        }
        art = (
            "from drawing import Drawing\n"
            "art = Drawing(300, 400)\n"
            "art.stage('線画')\n"
            "ink = art.layer('線', folder='線画/形')\n"
            "ink.stroke('M40,60C90,30 160,40 240,60', '#222222', 6)\n"
            "ink.stroke('M60,200C110,170 160,190 220,230', '#222222', 6)\n"
            "base = art.layer('地色', folder='ベタ/形', below=ink)\n"
            "base.fill('M40,60C90,30 160,40 240,60L220,230C160,190 110,170 60,200Z', '#ffe4dc')\n"
            "shade = art.layer('影', folder='影/形', below=ink, mask_from=base, mode='multiply')\n"
            "shade.fill('M150,40H260V240H150Z', '#da8793')\n"
            "art.layer('走り書き', folder='資料').stroke('M40,320C110,300 160,300 220,330', '#222222', 6)\n"
        )
        commands = [
            ["info", "art.py", "--layers"],
            ["preview", "art.py", "-o", "review/a.png", "--paper", "#ffffff"],
            ["preview", "art.py", "-o", "review/b.png", "--crop", "20", "20", "120", "90", "--zoom", "2"],
            ["export", "art.py", "-o", "final/art"],
            ["timelapse", "art.py", "-o", "review/a.mp4", "--fps", "12", "--seconds", "1", "--hide-guides"],
            ["flat-guide", "review/a.png", "-o", "line.png"],
            ["suggest", "line.png", "-o", "points"],
            ["batch", "plan.json", "-o", "ink/a"],
            ["merge", "ink/a/ink.json", "--from", "内側", "--into", "輪郭", "--priority", "new", "-o", "ink/one.json"],
            ["stroke-check", "ink/a/ink.json", "-o", "review/order"],
            ["stroke-check", "art.py", "--ink", "走り書き", "-o", "review/ink"],
            ["cleanup", "art.py", "--ink", "線", "-o", "review/clean"],
            ["ink-check", "ink/a/ink.json", "--rough", "line.png", "-o", "review/contour"],
            ["paint-check", "art.py", "-o", "review/paint"],
            ["pose-refs", "--settings", "review/a.png", "--poses", "review/b.png", "--prompt"],
            ["brushes", "--only", "g_pen", "pencil", "-o", "review/brushes.png"],
        ]

        def work(through_app):
            place = self.project / ("app" if through_app else "skill")
            place.mkdir()
            (place / "art.py").write_text(art, encoding="utf-8")
            (place / "plan.json").write_text(json.dumps(plan), encoding="utf-8")
            told = []
            for command in commands:
                if through_app:
                    result = run(*command, project=place)
                else:
                    result = subprocess.run([sys.executable, "-B", str(SKILL / "scripts/main.py"), *command], cwd=place, capture_output=True, encoding="utf-8")
                # In JSON, the backslashes of Windows are doubled.
                words = result.stdout.replace(json.dumps(str(place))[1:-1], "").replace(str(place), "")
                told.append((command, result.returncode, words, result.stderr[-600:]))
            files = {p.relative_to(place).as_posix(): p.read_bytes() for p in place.rglob("*") if p.is_file() and ".studio" not in p.parts}
            return told, files

        with ThreadPoolExecutor(2) as pool:
            (told, made), (told_in_app, made_in_app) = pool.map(work, (False, True))
        for (command, code, words, error), (_, code_in_app, words_in_app, error_in_app) in zip(told, told_in_app):
            self.assertEqual((code, words), (code_in_app, words_in_app), f"{command}\n{error}\n{error_in_app}")
        self.assertEqual(made.keys(), made_in_app.keys())
        self.assertEqual([name for name in made if not name.endswith(".mp4") and content(name, made[name]) != content(name, made_in_app[name])], [])
        # Commands that fail in both ways would prove nothing.
        failed = [(command[0], error) for command, code, _, error in told if code and command[0] not in ("stroke-check", "cleanup", "ink-check")]
        self.assertEqual(failed, [])

    def test_a_recipe_appears_on_the_canvas(self):
        self.recipe()
        result = run("preview", "art.py", "-o", "review/a.png", project=self.project)
        self.assertEqual(result.returncode, 0, result.stderr)
        pointer = json.loads((self.project / ".studio/live.json").read_text(encoding="utf-8"))
        shown = json.loads((self.project / pointer["path"]).read_text(encoding="utf-8"))
        self.assertEqual([e["op"] for e in shown["events"]], ["stage", "layer", "paint"])

    def test_strokes_by_hand_survive_a_new_recipe(self):
        self.recipe()
        hand = {
            "version": 1, "width": 300, "height": 400,
            "events": [
                {"op": "layer", "layer": "手描き 1", "clip": None, "folder": "手描き", "below": None, "mode": "normal", "opacity": 1, "visible": True, "hand_id": "a"},
                {"op": "paint", "layer": "手描き 1", "path": "M10,300C20,300 30,310 60,320", "width": 5, "pressure": None, "color": "#ff0000", "opacity": 1, "blur": 0, "erase": False, "hand_id": "b"},
            ],
        }
        file = self.project / ".studio/hand.json"
        file.parent.mkdir()
        file.write_text(json.dumps(hand), encoding="utf-8")
        result = run("export", "art.py", "-o", "final/art", project=self.project)
        self.assertEqual(result.returncode, 0, result.stderr)
        art = json.loads((self.project / "final/art.json").read_text(encoding="utf-8"))
        self.assertEqual([e.get("hand_id") for e in art["events"]], [None, None, None, "a", "b"])

    def hand(self, *events):
        file = self.project / ".studio/hand.json"
        file.parent.mkdir(exist_ok=True)
        file.write_text(json.dumps({"version": 1, "width": 300, "height": 400, "events": list(events)}), encoding="utf-8")

    def test_a_fill_by_hand_on_a_line_layer_does_not_stop_the_export(self):
        self.recipe()
        self.hand({"op": "paint", "layer": "線", "path": "M10,10H60V60H10Z", "color": "#ffcc00", "opacity": 1, "blur": 0, "erase": False, "hand_id": "f"})
        result = run("export", "art.py", "-o", "final/art", project=self.project)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((self.project / "final/art.psd").exists())
        with (self.project / "art.py").open("a", encoding="utf-8") as file:
            file.write("ink.fill('M100,100H160V160H100Z', '#222222')\n")
        self.assertNotEqual(run("export", "art.py", "-o", "final/art", project=self.project).returncode, 0)

    def test_a_layer_by_hand_never_splits_a_folder(self):
        (self.project / "art.py").write_text(
            "from drawing import Drawing\n"
            "art = Drawing(300, 400)\n"
            "art.stage('線画')\n"
            "back = art.layer('後髪', folder='線画/頭部/髪')\n"
            "back.stroke('M40,40C90,10 160,80 240,60', '#222222', 6)\n"
            "front = art.layer('前髪', folder='線画/頭部/髪')\n"
            "front.stroke('M40,90C90,60 160,130 240,110', '#222222', 6)\n",
            encoding="utf-8",
        )
        self.hand(
            {"op": "layer", "layer": "手描き 1", "clip": None, "folder": "線画/髪", "below": "前髪", "mode": "normal", "opacity": 1, "visible": True, "hand_id": "a"},
            {"op": "paint", "layer": "手描き 1", "path": "M10,300C20,300 30,310 60,320", "width": 5, "pressure": None, "color": "#ff0000", "opacity": 1, "blur": 0, "erase": False, "hand_id": "b"},
        )
        result = run("export", "art.py", "-o", "final/art", project=self.project)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_files_are_saved_with_layers(self):
        from psd_tools import PSDImage

        source = FIXTURES / "layers.json"
        result = run("save", source, "--png", "out/a.png", "--paper", "#ffffff", "--psd", "out/a.psd", "--json", "out/a.json", project=self.project)
        self.assertEqual(result.returncode, 0, result.stderr)
        names = [layer.name for layer in PSDImage.open(self.project / "out/a.psd")]
        self.assertIn("線画", names)
        self.assertLess(names.index("ベタ"), names.index("線画"))
        self.assertTrue((self.project / "out/a.png").stat().st_size > 1000)

    def test_movies_respect_the_size_limit(self):
        result = run("movie", FIXTURES / "layers.json", "-o", "out/a.mp4", "--seconds", "6", "--height", "360", "--max-mb", "0.2", project=self.project)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertLessEqual((self.project / "out/a.mp4").stat().st_size, 200_000)
        self.assertEqual([p.name for p in (self.project / "out").iterdir()], ["a.mp4"])

    def test_the_movie_points_at_the_layers_that_remain(self):
        def layer(name):
            return {"op": "layer", "layer": name, "clip": None, "folder": "線画", "below": None, "mode": "normal", "opacity": 1, "visible": True}

        def stroke(name):
            return {"op": "paint", "layer": name, "path": "M10,30C20,30 30,31 60,32", "width": 5, "pressure": None, "color": "#222222", "opacity": 1, "blur": 0, "erase": False, "pen_id": name}

        # Parts are often merged into a layer that has no strokes of its own yet.
        events = [layer("髪"), layer("前髪"), stroke("前髪"), {"op": "merge", "source": "前髪", "layer": "髪", "priority": "new"}]
        file = self.project / "empty-target.json"
        file.write_text(json.dumps({"version": 1, "width": 100, "height": 100, "events": events}), encoding="utf-8")
        code = (
            "import json, sys\n"
            f"sys.path[:0] = [{str(ROOT / 'engine')!r}, {str(SKILL / 'scripts')!r}]\n"
            "from layer_movie import Movie\n"
            "for source in sys.argv[1:]:\n"
            "    movie = Movie(source, 6, 360, 30)\n"
            "    print(json.dumps([sorted({s.layer for s in movie.steps}), sorted(movie.panel.lookup)]))\n"
        )
        result = subprocess.run([sys.executable, "-B", "-c", code, str(FIXTURES / "merges.json"), str(file)], capture_output=True, encoding="utf-8")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual([json.loads(line) for line in result.stdout.splitlines()], [[["中"], ["中"]], [["髪"], ["髪"]]])

    def test_the_movie_keeps_the_shape_of_hidden_masks(self):
        def layer(name, **more):
            return {"op": "layer", "layer": name, "clip": None, "folder": "影", "below": None, "mode": "normal", "opacity": 1, "visible": True, **more}

        def fill(name, path, color):
            return {"op": "paint", "layer": name, "path": path, "color": color, "opacity": 1, "blur": 0, "erase": False}

        events = [
            layer("範囲", visible=False), fill("範囲", "M20,20H80V80H20Z", "#ffffff"),
            layer("影", mask_from="範囲"), fill("影", "M0,0H100V100H0Z", "#da8793"),
        ]
        file = self.project / "mask.json"
        file.write_text(json.dumps({"version": 1, "width": 100, "height": 100, "events": events}), encoding="utf-8")
        code = (
            "import json, sys\n"
            f"sys.path[:0] = [{str(ROOT / 'engine')!r}, {str(SKILL / 'scripts')!r}]\n"
            "import fastpath; fastpath.install()\n"
            "import numpy as np\n"
            "from layer_movie import Movie\n"
            "movie = Movie(sys.argv[1], 6, 360, 30)\n"
            "a = np.asarray(movie.renderer.advance().preview())\n"
            "h, w = a.shape[:2]\n"
            "print(json.dumps([sorted({s.layer for s in movie.steps}), int(a[h // 2, w // 2, 3]), int(a[h // 20, w // 20, 3])]))\n"
        )
        result = subprocess.run([sys.executable, "-B", "-c", code, str(file)], capture_output=True, encoding="utf-8")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), [["影"], 255, 0])

    def test_the_movie_lists_layers_by_hand_where_they_lie(self):
        def layer(name, below=None, **more):
            return {"op": "layer", "layer": name, "clip": None, "below": below, "mode": "normal", "opacity": 1, "visible": True, **more}

        def stroke(name):
            return {"op": "paint", "layer": name, "path": "M10,30C20,30 30,31 60,32", "width": 5, "pressure": None, "color": "#222222", "opacity": 1, "blur": 0, "erase": False}

        events = [
            layer("手描き 1"), stroke("手描き 1"), layer("前髪", folder="線画/髪"), stroke("前髪"),
            layer("メモ"), stroke("メモ"), layer("地色", below="手描き 1", folder="ベタ"), stroke("地色"),
        ]
        file = self.project / "mixed.json"
        file.write_text(json.dumps({"version": 1, "width": 100, "height": 100, "events": events}), encoding="utf-8")
        code = (
            "import json, sys\n"
            f"sys.path[:0] = [{str(ROOT / 'engine')!r}, {str(SKILL / 'scripts')!r}]\n"
            "from layer_movie import Movie\n"
            "for branch, layout in Movie(sys.argv[1], 6, 360, 30).panel.layouts.items():\n"
            "    print(json.dumps(['/'.join(branch), [item[-1] if kind == 'group' else item.name for kind, item, _ in layout['rows']]]))\n"
        )
        result = subprocess.run([sys.executable, "-B", "-c", code, str(file)], capture_output=True, encoding="utf-8")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(dict(json.loads(line) for line in result.stdout.splitlines()), {
            "": ["メモ", "線画", "手描き 1", "ベタ"],
            "線画/髪": ["メモ", "線画", "髪", "前髪", "手描き 1", "ベタ"],
            "ベタ": ["メモ", "線画", "手描き 1", "ベタ", "地色"],
        })

    def test_images_are_only_ordered_when_the_whole_list_is_right(self):
        jobs = self.project / "jobs.json"
        inbox = self.project / ".studio/requests"
        jobs.write_text(json.dumps([{"prompt": "a", "output": "concept/A.png"}, {"prompt": "b", "output": "../B.png"}]), encoding="utf-8")
        self.assertNotEqual(run("image", "--jobs", jobs, project=self.project).returncode, 0)
        self.assertEqual(list(inbox.glob("*")), [])

    @unittest.skipIf(os.name == "nt", "Windows ends processes without a word")
    def test_a_stopped_command_takes_its_orders_back(self):
        import time

        env = {**os.environ, "STUDIO_PROJECT": str(self.project), "STUDIO_SKILL": str(SKILL)}
        command = [sys.executable, "-B", str(ROOT / "engine/studio.py"), "image", "--prompt", "りんご", "-o", "concept/A.png"]
        inbox = self.project / ".studio/requests"
        process = subprocess.Popen(command, cwd=self.project, env=env)
        for _ in range(100):
            if list(inbox.glob("[!.]*.json")):
                break
            time.sleep(0.05)
        self.assertEqual(len(list(inbox.glob("[!.]*.json"))), 1)
        process.terminate()
        process.wait(timeout=10)
        self.assertEqual(list(inbox.glob("*.json")), [])

    def test_images_come_from_the_app(self):
        (self.project / ".studio").mkdir()
        (self.project / ".studio/project.json").write_text('{"canvas": {"width": 3200, "height": 2400}}', encoding="utf-8")
        env = {**os.environ, "STUDIO_PROJECT": str(self.project), "STUDIO_SKILL": str(SKILL)}
        command = [sys.executable, "-B", str(ROOT / "engine/studio.py"), "image", "--prompt", "りんご", "-o", "concept/A.png"]
        process = subprocess.Popen(command, cwd=self.project, env=env, stdout=subprocess.PIPE, encoding="utf-8")
        inbox = self.project / ".studio/requests"
        import time

        for _ in range(100):
            found = [p for p in inbox.glob("*.json") if not p.name.endswith(".done.json")]
            if found:
                break
            time.sleep(0.05)
        request = json.loads(found[0].read_text(encoding="utf-8"))
        self.assertEqual((request["prompt"], Path(request["output"]).name), ("りんご", "A.png"))
        self.assertEqual(request["size"], [3200, 2400])
        (inbox / f"{request['id']}.done.json").write_text('{"ok": true}', encoding="utf-8")
        self.assertIn("concept/A.png", process.communicate(timeout=10)[0])
        self.assertEqual(process.returncode, 0)
        outside = run("image", "--prompt", "x", "-o", "/tmp/x.png", project=self.project)
        self.assertNotEqual(outside.returncode, 0)


if __name__ == "__main__":
    unittest.main()
