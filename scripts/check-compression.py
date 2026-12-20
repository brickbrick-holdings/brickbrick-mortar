"""Run from the Mortar root after building the release compare example.

This is a QA tool. FFmpeg is the external reference and verifier only.
Pass --existing to measure an earlier run without overwriting any fixture.
"""
import argparse
import re
import subprocess as sp
import time
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument("directory", type=Path)
parser.add_argument("--camera", type=Path, help="At least 10 seconds of video")
parser.add_argument("--camera-rgb", type=Path, help="300 frames of 1920x1080 RGB24")
parser.add_argument("--existing", action="store_true")
parser.add_argument("--ffmpeg", default="ffmpeg")
args = parser.parse_args()
out = args.directory
ff = args.ffmpeg
exe = Path("crates/target/release/examples/compare")
filters = "scale=out_color_matrix=bt709,format=yuv420p"
failures = []


def require(condition, message):
    if not condition:
        failures.append(message)


def compare(label, source, height, count, reference, encoders, sound=None):
    width = height * 16 // 9
    assert source.stat().st_size == count * width * height * 3
    raw = ["-f", "rawvideo", "-pixel_format", "rgb24", "-video_size",
           f"{width}x{height}", "-framerate", "30", "-i", source]
    if not args.existing:
        audio = ["-f", "f32le", "-ar", "48000", "-ac", "2", "-i", sound] if sound else []
        start = time.monotonic()
        sp.run([ff, "-v", "error", "-n", *raw, *audio, "-vf", filters,
                "-c:v", "libx264", "-crf", "22", "-preset", "veryfast",
                "-c:a", "aac", reference], check=True)
        print(label, "x264 fps", round(count / (time.monotonic() - start), 2))
    baseline = reference.stat().st_size
    for dest in [*encoders, reference]:
        dec = sp.run([ff, "-v", "warning", "-xerror", "-i", dest, "-f", "null", "-"],
                     capture_output=True, check=True)
        if dec.stderr:
            raise RuntimeError(dec.stderr.decode())
        metrics = sp.run([ff, "-hide_banner", "-i", dest, *raw, "-lavfi",
                          f"[1:v]{filters},split[a][b];[0:v]setpts=PTS-STARTPTS,split[c][d];"
                          "[c][a]psnr=shortest=1[p];[d][b]ssim=shortest=1[s]",
                          "-map", "[p]", "-map", "[s]", "-an", "-f", "null", "-"],
                         capture_output=True, text=True, check=True)
        psnr = float(re.search(r"average:([\d.]+|inf)", metrics.stderr)[1])
        ssim = float(re.search(r"All:([\d.]+)", metrics.stderr)[1])
        size = dest.stat().st_size
        print(dest.name, size, "bytes PSNR", psnr, "SSIM", ssim,
              "x264 ratio", round(size / baseline, 3))
        if dest == reference:
            continue
        data = dest.read_bytes()
        require(data.index(b"moov") < data.index(b"mdat"), dest.name + " fast start")
        if label == "camera":
            require(size <= min(15000000, 1.15 * baseline), "camera size")
            require(ssim >= .965, "camera structural similarity")
        elif dest.name.startswith("portable"):
            bound, ratio = (250000, 3) if height == 1080 else (350000, 3.5)
            require(size <= min(bound, ratio * baseline), dest.name + " size")
            require(psnr >= 38 and ssim >= .96, dest.name + " fidelity")
        elif height == 1080:
            require(psnr >= 40, dest.name + " OS PSNR")
            require(size <= min(200000, 2.5 * baseline), dest.name + " OS size")


if not args.existing:
    out.mkdir(parents=True, exist_ok=False)
    run = sp.run([exe, out], check=True, capture_output=True, text=True)
    print(run.stdout)
    for h, target in [(1080, 35), (2160, 14)]:
        fps = float(re.search(rf"portable {h}p \d+ frames ([\d.]+) fps", run.stdout)[1])
        require(fps >= target, f"{h}p speed")
for h, count in [(1080, 45), (2160, 12)]:
    compare("synthetic", out / f"reference-{h}.rgb", h, count, out / f"comparison-{h}.mp4",
            [out / f"{name}-{h}.mp4" for name in ["portable", "system"]],
            out / f"reference-{h}.pcm")

if args.camera or args.camera_rgb:
    rgb = args.camera_rgb or out / "camera.rgb"
    if not args.existing:
        if not args.camera_rgb:
            sp.run([ff, "-v", "error", "-n", "-i", args.camera, "-vf", "fps=30,scale=1920:1080",
                    "-frames:v", "300", "-pix_fmt", "rgb24", "-f", "rawvideo", rgb], check=True)
        with rgb.open("rb") as fd:
            cam = sp.run([exe, out, "--real"], stdin=fd, check=True, capture_output=True, text=True)
            print(cam.stdout)
            require(float(re.search(r"camera ([\d.]+) fps", cam.stdout)[1]) >= 18, "camera speed")
    compare("camera", rgb, 1080, 300, out / "reference-camera.mp4", [out / "camera.mp4"])
else:
    print("Camera gate not evaluated")
if failures:
    raise SystemExit("Failed gates: " + ", ".join(failures))
