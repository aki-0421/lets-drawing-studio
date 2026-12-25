"""Command line used by agents working inside the app.

`drawing <command>` runs the lets-drawing skill and shows its result on the
canvas of the app. A few extra commands connect to the app itself.
"""

import argparse
import json
import os
import signal
import sys
import time
import uuid
from pathlib import Path

HERE = Path(__file__).resolve().parent
PROJECT = Path(os.environ.get("STUDIO_PROJECT") or Path.cwd()).resolve()
STUDIO = PROJECT / ".studio"


def _skill():
    candidates = [
        os.environ.get("STUDIO_SKILL"),
        PROJECT / ".claude/skills/lets-drawing",
        PROJECT / ".agents/skills/lets-drawing",
        HERE.parent / "skill/lets-drawing",
        HERE.parent / "skills/lets-drawing",
    ]
    for path in candidates:
        if path and (Path(path) / "scripts/main.py").exists():
            return Path(path)
    raise SystemExit("lets-drawing スキルが見つかりません")


sys.path[:0] = [str(HERE), str(_skill() / "scripts")]


def replace(tmp, file):
    """Windows refuses this while someone reads the old file, which is over in a moment."""
    for left in reversed(range(20)):
        try:
            return tmp.replace(file)
        except PermissionError:
            if not left:
                raise
            time.sleep(0.025)


def write_json(file, data):
    """Replace the file in one step because the app may be reading it."""
    file.parent.mkdir(parents=True, exist_ok=True)
    tmp = file.with_name(f".{file.name}.{uuid.uuid4().hex[:8]}")
    tmp.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    replace(tmp, file)


def relative(path):
    path = Path(path).resolve()
    return path.relative_to(PROJECT).as_posix() if path.is_relative_to(PROJECT) else str(path)


def publish(source, art=None):
    """Tell the app which history to show. Recipes are saved as a history first."""
    if art is not None:
        target = STUDIO / "live/current.json"
        target.parent.mkdir(parents=True, exist_ok=True)
        tmp = target.with_name(f".{uuid.uuid4().hex[:8]}.json")
        art.save(tmp)
        replace(tmp, target)
        path = target
    else:
        path = Path(source)
    write_json(
        STUDIO / "live.json",
        {"path": relative(path), "source": relative(source), "time": time.time()},
    )


def progress(value, text=None):
    if os.environ.get("STUDIO_PROGRESS"):
        print("@" + json.dumps({"progress": round(value, 4), "text": text}, ensure_ascii=False), flush=True)


def canvas_size():
    """The page of this artwork, so that roughs get its proportions."""
    try:
        canvas = json.loads((STUDIO / "project.json").read_text(encoding="utf-8"))["canvas"]
        return [int(canvas["width"]), int(canvas["height"])]
    except (OSError, ValueError, KeyError, TypeError):
        return None


def wanted_size(value):
    """Agents write sizes as "1024x1536" or as a list. Anything else means the page."""
    parts = value.lower().replace("×", "x").split("x") if isinstance(value, str) else value
    try:
        width, height = (int(p) for p in parts)
        return [width, height] if width > 0 and height > 0 else canvas_size()
    except (TypeError, ValueError):
        return canvas_size()


def request_images(args):
    """Ask the app to draw rough references with the service chosen by the person."""
    if args.jobs:
        jobs = json.loads(args.jobs.read_text(encoding="utf-8"))
        root = args.jobs.resolve().parent if args.relative_to_jobs else Path.cwd()
    else:
        if not args.out:
            raise SystemExit("-o で保存先を指定してください")
        prompt = args.prompt or args.prompt_file.read_text(encoding="utf-8")
        jobs = [{"prompt": prompt, "references": args.ref, "output": args.out}]
        root = Path.cwd()
    # Every image costs time and money, so ask only once the whole list is right.
    orders = {}
    for job in jobs:
        prompt = job.get("prompt") or (root / job["prompt_file"]).read_text(encoding="utf-8")
        refs = [str((root / p).resolve(strict=True)) for p in job.get("references", [])]
        out = (root / job["output"]).resolve()
        if not out.is_relative_to(PROJECT):
            raise SystemExit("保存先は作品フォルダの中にしてください")
        key = uuid.uuid4().hex
        orders[key] = {"id": key, "kind": "image", "prompt": prompt, "references": refs, "output": str(out), "size": wanted_size(job.get("size"))}
    inbox = STUDIO / "requests"
    waiting = {key: Path(order["output"]) for key, order in orders.items()}
    failed = False
    # A command that is stopped must not leave the app drawing for nobody.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(1))
    try:
        for key, order in orders.items():
            waiting[key].parent.mkdir(parents=True, exist_ok=True)
            write_json(inbox / f"{key}.json", order)
        deadline = time.monotonic() + args.timeout
        while waiting and time.monotonic() < deadline:
            for key, out in list(waiting.items()):
                answer = inbox / f"{key}.done.json"
                if not answer.exists():
                    continue
                result = json.loads(answer.read_text(encoding="utf-8"))
                answer.unlink()
                del waiting[key]
                if result.get("ok"):
                    print(f"{relative(out)} を保存しました", flush=True)
                else:
                    failed = True
                    print(f"{relative(out)} を作れませんでした: {result.get('error')}", file=sys.stderr, flush=True)
            time.sleep(0.4)
        for out in waiting.values():
            failed = True
            print(f"{relative(out)}: アプリから返事がありません", file=sys.stderr)
    finally:
        for key in waiting:
            (inbox / f"{key}.json").unlink(missing_ok=True)
    if failed:
        raise SystemExit(1)


def register_rough(args):
    file = PROJECT / "concept/roughs.json"
    rows = json.loads(file.read_text(encoding="utf-8")) if file.exists() else []
    row = {"id": args.id, "title": args.title, "note": args.note, "image": relative(args.image)}
    if not args.image.exists():
        raise SystemExit(f"{args.image} がありません")
    rows = [r for r in rows if r["id"] != args.id] + [row]
    write_json(file, sorted(rows, key=lambda r: r["id"]))
    print(f"案 {args.id} を画面に出しました")


def show(args):
    if args.source.suffix == ".json":
        head = args.source.read_bytes()[:200]
        if b'"events"' not in head and b'"width"' not in head:
            raise SystemExit("筆順の記録ではありません")
        publish(args.source)
    else:
        import main as skill

        publish(args.source, skill.read_source(args.source))
    print("画面を更新しました")


def fit(args):
    """Resize a rough to the exact canvas, extending its paper instead of cutting."""
    from PIL import Image

    width, height = args.size
    with Image.open(args.source) as source:
        image = source.convert("RGBA")
    scale = min(width / image.width, height / image.height)
    size = max(1, round(image.width * scale)), max(1, round(image.height * scale))
    image = image.resize(size, Image.Resampling.LANCZOS)
    paper = image.getpixel((0, 0)) if image.getpixel((0, 0))[3] == 255 else (255, 255, 255, 255)
    page = Image.new("RGBA", (width, height), paper)
    page.alpha_composite(image, ((width - size[0]) // 2, (height - size[1]) // 2))
    args.out.parent.mkdir(parents=True, exist_ok=True)
    page.convert("RGB").save(args.out)
    print(f"{relative(args.out)} {width}x{height}")


def save(args):
    """Write the chosen files from one rendering of the drawing."""
    import fastpath

    fastpath.install()
    from drawing import Drawing
    from export import SRGB, save_psd
    from PIL import Image
    from render import Renderer

    art = Drawing.load(args.source)
    renderer = Renderer(art)
    steps = max(1, len(art.events) // 40)
    for end in range(0, len(art.events), steps):
        renderer.advance(end)
        progress(0.8 * end / len(art.events))
    renderer.advance()
    if args.png:
        args.png.parent.mkdir(parents=True, exist_ok=True)
        image = renderer.preview()
        if args.paper:
            page = Image.new("RGBA", image.size, args.paper)
            image = Image.alpha_composite(page, image).convert("RGB")
        image.save(args.png, icc_profile=SRGB)
    progress(0.85)
    if args.psd:
        args.psd.parent.mkdir(parents=True, exist_ok=True)
        save_psd(renderer, args.psd)
    if args.json:
        args.json.parent.mkdir(parents=True, exist_ok=True)
        art.save(args.json)
    progress(1)


def run_python(argv):
    """Run a script written for this artwork with the skill's modules at hand."""
    import runpy

    import fastpath

    fastpath.install()
    usage = "使い方: drawing python <ファイル.py> [引数]（drawing python -c '…' と drawing python - も使えます）"
    if not argv:
        raise SystemExit(usage)
    if argv[0] in ("-h", "--help"):
        print(usage)
        return
    if argv[0] in ("-c", "-"):
        code = argv[1] if argv[0] == "-c" else sys.stdin.read()
        sys.argv = [argv[0], *argv[2 if argv[0] == "-c" else 1 :]]
        sys.path.insert(0, str(Path.cwd()))
        exec(compile(code, "<drawing>", "exec"), {"__name__": "__main__"})
        return
    script = Path(argv[0]).resolve()
    sys.argv = [str(script), *argv[1:]]
    sys.path.insert(0, str(script.parent))
    runpy.run_path(str(script), run_name="__main__")


def shrink_video(args):
    from video import shrink

    shrink(args.source, args.max_mb)


def movie(args):
    import fastpath

    fastpath.install()
    import layer_movie

    layer_movie.run(args, progress)


def run_skill(argv):
    """Run a command of the skill, then show what it drew."""
    import fastpath

    fastpath.install()
    import export
    import main as skill
    from hand import attach

    command = argv[0] if argv else ""
    read = skill.read_source

    def read_source(path):
        art = read(path)
        if path.suffix == ".py":
            attach(art, PROJECT)
            publish(path, art)
        return art

    skill.read_source = read_source

    # The checks of line work are for the agent. What the person drew stays as it is.
    inspect = skill.stroke_check.inspect

    def without_hand(art, *more, **options):
        report, steps = inspect(art, *more, **options)
        issues = [i for i in report["issues"] if not art.events[i["event"]].get("hand_id")]
        counts = type(report["counts"])(r for i in issues for r in i["reasons"])
        return {**report, "issues": issues, "counts": counts, "passed": bool(steps) and not issues}, steps

    skill.stroke_check.inspect = without_hand

    if command == "timelapse":
        playback = export.playback

        def reported(renderer, offsets):
            done = 0
            for image, count in playback(renderer, offsets):
                done += count
                progress(done / max(1, len(offsets)))
                yield image, count

        export.playback = reported

    draw = skill.batch.batch

    def batch(args):
        draw(args)
        publish(args.out / "ink.json")

    skill.batch.batch = batch
    sys.argv = ["drawing", *argv]
    skill.main()


EXTRA = """アプリだけの機能:
  python    スキルのモジュールを使って Python を実行する
  show      描いたもの（.py か筆順の .json）を画面に出す
  image     ラフの画像を頼む（--prompt-file、--ref、-o、--jobs）
  rough     できた案を画面に並べる（A concept/A.png --title … --note …）
  fit       画像を完成サイズの紙に合わせる（--size 幅 高さ -o …）
  save      1回の描画で PNG、PSD、JSON を書き出す
  movie     レイヤー一覧つきのタイムラプスを作る
  shrink    動画を指定の大きさ（MB）以下にする

スキルの機能:
"""


def main():
    if sys.argv[1:2] == ["python"]:
        return run_python(sys.argv[2:])
    if sys.argv[1:] in ([], ["-h"], ["--help"]):
        print(EXTRA, flush=True)
        return run_skill(["--help"])
    extra = {"show", "image", "rough", "movie", "fit", "shrink", "save"}
    if len(sys.argv) > 1 and sys.argv[1] in extra:
        parser = argparse.ArgumentParser(prog="drawing", description=__doc__)
        sub = parser.add_subparsers(dest="command", required=True)
        cmd = sub.add_parser("show", help="show a recipe or a history on the canvas")
        cmd.add_argument("source", type=Path)
        cmd.set_defaults(run=show)
        cmd = sub.add_parser("image", help="generate rough references with the chosen service")
        cmd.add_argument("--prompt")
        cmd.add_argument("--prompt-file", type=Path)
        cmd.add_argument("--ref", action="append", default=[], help="reference image, repeatable")
        cmd.add_argument("-o", "--out")
        cmd.add_argument("--jobs", type=Path, help="JSON list of prompt_file, references and output")
        cmd.add_argument("--relative-to-jobs", action="store_true")
        cmd.add_argument("--timeout", type=float, default=1500)
        cmd.set_defaults(run=request_images)
        cmd = sub.add_parser("rough", help="offer a finished idea to the person")
        cmd.add_argument("id")
        cmd.add_argument("image", type=Path)
        cmd.add_argument("--title", required=True)
        cmd.add_argument("--note", default="")
        cmd.set_defaults(run=register_rough)
        cmd = sub.add_parser("fit", help="place an image on a page of the exact size")
        cmd.add_argument("source", type=Path)
        cmd.add_argument("-o", "--out", type=Path, required=True)
        cmd.add_argument("--size", type=int, nargs=2, required=True, metavar=("W", "H"))
        cmd.set_defaults(run=fit)
        cmd = sub.add_parser("save", help="write an image, a PSD or the history")
        cmd.add_argument("source", type=Path)
        cmd.add_argument("--png", type=Path)
        cmd.add_argument("--paper", help="fill the background of the PNG")
        cmd.add_argument("--psd", type=Path)
        cmd.add_argument("--json", type=Path)
        cmd.set_defaults(run=save)
        cmd = sub.add_parser("shrink", help="encode a movie again below a file size")
        cmd.add_argument("source", type=Path)
        cmd.add_argument("--max-mb", type=float, required=True)
        cmd.set_defaults(run=shrink_video)
        cmd = sub.add_parser("movie", help="timelapse with the layer list beside the drawing")
        cmd.add_argument("source", type=Path)
        cmd.add_argument("-o", "--out", type=Path, required=True)
        cmd.add_argument("--seconds", type=float, default=60)
        cmd.add_argument("--height", type=int, default=2160)
        cmd.add_argument("--fps", type=int, default=30)
        cmd.add_argument("--max-mb", type=float)
        cmd.add_argument("--still", type=float, action="append", help="save one frame instead")
        cmd.add_argument("--jobs", type=int, default=0)
        cmd.set_defaults(run=movie)
        args = parser.parse_args()
        return args.run(args)
    run_skill(sys.argv[1:])


if __name__ == "__main__":
    main()
