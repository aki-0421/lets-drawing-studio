"""Small helpers around the bundled FFmpeg."""

import subprocess
from pathlib import Path

import imageio_ffmpeg


def ffmpeg(*args, **kwargs):
    return [imageio_ffmpeg.get_ffmpeg_exe(), "-nostdin", "-hide_banner", "-loglevel", "error", "-y", *map(str, args)]


def duration(file):
    reader = imageio_ffmpeg.read_frames(str(file))
    meta = next(reader)
    reader.close()
    return meta["duration"], meta["size"]


def shrink(file, max_mb):
    """Encode again only when the file exceeds the limit of a chat service."""
    file = Path(file)
    limit = max_mb * 1000 * 1000
    if file.stat().st_size <= limit:
        return False
    seconds, (_, height) = duration(file)
    rate = limit * 8 * 0.93 / seconds
    # Detail suffers before size does. Reduce the frame first at low rates.
    target = height
    for edge, floor in ((1440, 5_000_000), (1080, 2_600_000), (720, 1_200_000)):
        if rate < floor:
            target = min(target, edge)
    log = file.with_suffix(".pass")
    small = file.with_name(f".{file.stem}.small.mp4")
    common = ["-i", file, "-an", "-vf", f"scale=-2:{target}", "-c:v", "libx264", "-preset", "medium", "-b:v", int(rate), "-pix_fmt", "yuv420p", "-passlogfile", log]
    try:
        null = "NUL" if __import__("os").name == "nt" else "/dev/null"
        subprocess.run(ffmpeg(*common, "-pass", 1, "-f", "null", null), check=True)
        subprocess.run(ffmpeg(*common, "-pass", 2, "-maxrate", int(rate * 1.5), "-bufsize", int(rate * 2), "-movflags", "+faststart", small), check=True)
        small.replace(file)
    finally:
        small.unlink(missing_ok=True)
        for extra in file.parent.glob(f"{log.name}*"):
            extra.unlink()
    return True
