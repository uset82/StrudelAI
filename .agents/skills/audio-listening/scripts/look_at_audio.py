#!/usr/bin/env python3
"""
look_at_audio.py — Render audio as waveform + spectrogram PNGs and compute EBU R128
loudness locally. No API key, no network, zero hallucinations.

Adapted from uset82/claude-audio-listening-skill with:
  - Automatic Windows ffmpeg/ffprobe discovery (PATH, WinGet, Scoop, Chocolatey)
  - Digital silence detection so silent controls report "silent" instead of "brick"
  - Optional --json output for reproducible QA checks

Usage:
  python look_at_audio.py track.wav
  python look_at_audio.py track.wav --outdir scratch/looks/
  python look_at_audio.py "scratch/*.wav" --metrics-only
  python look_at_audio.py track.wav --spectrum-mode separate --zoom 0:15
  python look_at_audio.py track.wav --metrics-only --json
"""

from __future__ import annotations

import argparse
import glob
import json
import re
import subprocess
import sys
from pathlib import Path

from _ffmpeg_env import detect_volume_stats, is_digital_silence, require_binary

AUDIO_EXTS = {".mp3", ".wav", ".m4a", ".flac", ".ogg", ".opus", ".aac", ".aiff", ".webm"}


def run(cmd: list[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(cmd, capture_output=True, text=True)


def duration_of(path: Path, ffprobe: str) -> float:
    p = run([ffprobe, "-v", "error", "-show_entries", "format=duration",
             "-of", "default=nw=1:nk=1", str(path)])
    try:
        return float(p.stdout.strip())
    except ValueError:
        return 0.0


def sample_rate_of(path: Path, ffprobe: str) -> int | None:
    p = run([ffprobe, "-v", "error", "-select_streams", "a:0",
             "-show_entries", "stream=sample_rate",
             "-of", "default=nw=1:nk=1", str(path)])
    try:
        return int(p.stdout.split()[0])
    except (ValueError, IndexError):
        return None


def loudness(path: Path, ffmpeg: str) -> dict[str, float | None]:
    """Integrated loudness, loudness range, true peak. EBU R128.

    Note: `-v error` suppresses ffmpeg's ebur128 summary block; keep `-hide_banner -nostats`.
    """
    p = run([ffmpeg, "-hide_banner", "-nostats", "-i", str(path),
             "-filter_complex", "ebur128=peak=true", "-f", "null", "-"])
    text = p.stderr
    out: dict[str, float | None] = {"I": None, "LRA": None, "TP": None}

    m = re.search(r"Integrated loudness:\s*\n\s*I:\s*(-?[\d.]+) LUFS", text)
    if m:
        out["I"] = float(m.group(1))
    m = re.search(r"Loudness range:\s*\n\s*LRA:\s*(-?[\d.]+) LU", text)
    if m:
        out["LRA"] = float(m.group(1))
    m = re.search(r"True peak:\s*\n\s*Peak:\s*(-?[\d.]+) dBFS", text)
    if m:
        out["TP"] = float(m.group(1))
    return out


def _mean_db(path: Path, afilter: str, ffmpeg: str) -> float | None:
    p = run([ffmpeg, "-hide_banner", "-nostats", "-i", str(path),
             "-af", afilter, "-f", "null", "-"])
    m = re.search(r"mean_volume:\s*(-?[\d.]+) dB", p.stderr)
    return float(m.group(1)) if m else None


def _steep_hp(freq: int, stages: int = 4) -> str:
    return ",".join([f"highpass=f={freq}:poles=2"] * stages)


def spectral_ceiling(path: Path, ffmpeg: str, ffprobe: str) -> float | None:
    """Energy above 19 kHz relative to full mix in dB (steep 4x2-pole highpass)."""
    sr = sample_rate_of(path, ffprobe)
    if sr is not None and sr < 40000:
        return None
    full = _mean_db(path, "volumedetect", ffmpeg)
    hi = _mean_db(path, _steep_hp(19000) + ",volumedetect", ffmpeg)
    if full is None or hi is None:
        return None
    return hi - full


def spectrogram(path: Path, out: Path, size: str, mode: str,
                zoom: str | None, ffmpeg: str) -> Path:
    pre = ["-ss", zoom.split(":")[0], "-to", zoom.split(":")[1]] if zoom else []
    lav = f"showspectrumpic=s={size}:mode={mode}:legend=1:scale=log:color=viridis"
    p = run([ffmpeg, "-v", "error", *pre, "-i", str(path),
             "-lavfi", lav, "-y", str(out)])
    if p.returncode != 0:
        sys.exit(f"spectrogram failed:\n{p.stderr}")
    return out


def waveform(path: Path, out: Path, size: str, color: str,
             zoom: str | None, ffmpeg: str) -> Path:
    pre = ["-ss", zoom.split(":")[0], "-to", zoom.split(":")[1]] if zoom else []
    p = run([ffmpeg, "-v", "error", *pre, "-i", str(path),
             "-filter_complex", f"showwavespic=s={size}:colors={color}",
             "-frames:v", "1", "-y", str(out)])
    if p.returncode != 0:
        sys.exit(f"waveform failed:\n{p.stderr}")
    return out


def read_lra(lra: float | None, silent: bool) -> str:
    if silent:
        return "silent — no audible signal"
    if lra is None:
        return ""
    if lra < 3.0:
        return "brick — nothing plays alone anywhere"
    if lra < 5.0:
        return "flat — texture changes, level doesn't"
    if lra < 7.0:
        return "some contour — likely one sparse passage"
    return "genuinely dynamic — something plays unaccompanied"


def main() -> None:
    ap = argparse.ArgumentParser(
        description="Render audio as waveform/spectrogram PNGs plus EBU R128 loudness numbers."
    )
    ap.add_argument("files", nargs="+", help="audio files (globs ok)")
    ap.add_argument("--outdir", default="looks", help="where PNGs go")
    ap.add_argument("--metrics-only", action="store_true",
                    help="skip images, just print the comparison table")
    ap.add_argument("--json", action="store_true",
                    help="emit machine-readable JSON summary to stdout")
    ap.add_argument("--no-wave", action="store_true", help="skip waveforms")
    ap.add_argument("--no-spectrum", action="store_true", help="skip spectrograms")
    ap.add_argument("--spectrum-size", default="1400x800")
    ap.add_argument("--wave-size", default="1400x400")
    ap.add_argument("--spectrum-mode", default="combined",
                    choices=["combined", "separate"],
                    help="separate = one panel per channel, shows stereo width")
    ap.add_argument("--wave-color", default="cyan")
    ap.add_argument("--zoom", default=None, metavar="START:END",
                    help="render only this window, in seconds (e.g. 0:15)")
    args = ap.parse_args()

    ffmpeg = require_binary("ffmpeg")
    ffprobe = require_binary("ffprobe")

    paths: list[Path] = []
    for pattern in args.files:
        hits = [Path(h) for h in glob.glob(pattern)] or [Path(pattern)]
        for h in hits:
            if h.suffix.lower() in AUDIO_EXTS and h.exists():
                paths.append(h)
    if not paths:
        sys.exit("error: no readable audio files matched.")
    paths.sort()

    outdir = Path(args.outdir)
    if not args.metrics_only:
        outdir.mkdir(parents=True, exist_ok=True)

    rows = []
    made: list[str] = []

    for p in paths:
        dur = duration_of(p, ffprobe)
        ld = loudness(p, ffmpeg)
        mean_db, max_db = detect_volume_stats(p, ffmpeg)
        silent = is_digital_silence(max_db, ld["I"])
        hf = None if silent else spectral_ceiling(p, ffmpeg, ffprobe)
        track_images: list[str] = []

        if not args.metrics_only:
            stem = re.sub(r"[^A-Za-z0-9._-]+", "_", p.stem)[:60]
            if not args.no_spectrum:
                img = str(spectrogram(
                    p, outdir / f"{stem}.spectrum.png",
                    args.spectrum_size, args.spectrum_mode, args.zoom, ffmpeg))
                track_images.append(img)
                made.append(img)
            if not args.no_wave:
                img = str(waveform(
                    p, outdir / f"{stem}.wave.png",
                    args.wave_size, args.wave_color, args.zoom, ffmpeg))
                track_images.append(img)
                made.append(img)

        rows.append({
            "file": str(p),
            "track": p.stem,
            "durationSec": round(dur, 3),
            "integratedLufs": ld["I"],
            "lraLu": ld["LRA"],
            "truePeakDbfs": ld["TP"],
            "maxVolumeDb": max_db,
            "meanVolumeDb": mean_db,
            "above19kRelDb": round(hf, 2) if hf is not None else None,
            "silent": silent,
            "reading": read_lra(ld["LRA"], silent),
            "images": track_images,
        })

    notes: list[str] = []
    for r in rows:
        if r["truePeakDbfs"] is not None and r["truePeakDbfs"] > -0.1:
            notes.append(f"clipping: {r['track']} peaks at {r['truePeakDbfs']:+.1f} dBFS")

    ceil = [r["track"] for r in rows if r["above19kRelDb"] is not None and r["above19kRelDb"] < -48]
    if ceil:
        if len(ceil) == len(rows) and len(rows) > 1:
            notes.append(
                f"likely lossy ceiling on all {len(rows)} tracks "
                "(see >19k column) — confirm on spectrogram"
            )
        else:
            notes.append(
                "likely lossy ceiling: " + ", ".join(ceil[:6])
                + ("  ..." if len(ceil) > 6 else "")
                + " — confirm on spectrogram"
            )

    audible_vals = [
        r["integratedLufs"] for r in rows
        if not r["silent"] and r["integratedLufs"] is not None
    ]
    if len(audible_vals) > 2 and (max(audible_vals) - min(audible_vals)) < 3.0:
        notes.append(
            f"uniform loudness: all {len(audible_vals)} audible tracks within "
            f"{max(audible_vals) - min(audible_vals):.1f} LU"
        )

    if args.json:
        print(json.dumps({"tracks": rows, "flags": notes}, indent=2))
        return

    print()
    print(f"{'track':<44} {'dur':>7} {'I/LUFS':>8} {'LRA':>6} "
          f"{'TP':>6} {'>19k':>6}  reading")
    print("-" * 112)
    for r in rows:
        mm, ss = divmod(int(r["durationSec"]), 60)
        hf_disp = round(r["above19kRelDb"]) if r["above19kRelDb"] is not None else "?"
        print(f"{r['track'][:44]:<44} {mm:>4}:{ss:02d} "
              f"{r['integratedLufs'] if r['integratedLufs'] is not None else '?':>8} "
              f"{r['lraLu'] if r['lraLu'] is not None else '?':>6} "
              f"{r['truePeakDbfs'] if r['truePeakDbfs'] is not None else '?':>6} "
              f"{hf_disp:>6}  "
              f"{r['reading']}")

    print()
    print("\n".join(f"  {n}" for n in notes) if notes else "  (no flags)")

    if made:
        print("\nimages written — view them, don't just trust this table:")
        for m in made:
            print(f"  {m}")
    print()


if __name__ == "__main__":
    main()
