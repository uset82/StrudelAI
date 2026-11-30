"""Shared ffmpeg/ffprobe discovery and loudness/silence helpers for audio-listening."""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
from pathlib import Path


def _windows_candidate_dirs() -> list[Path]:
    if os.name != "nt":
        return []
    dirs: list[Path] = []
    local_app = os.environ.get("LOCALAPPDATA")
    user_profile = os.environ.get("USERPROFILE")
    if local_app:
        winget_root = Path(local_app) / "Microsoft" / "WinGet" / "Packages"
        if winget_root.is_dir():
            for pkg in sorted(winget_root.glob("Gyan.FFmpeg*"), reverse=True):
                for bin_dir in sorted(pkg.glob("ffmpeg-*/bin"), reverse=True):
                    dirs.append(bin_dir)
                if (pkg / "bin").is_dir():
                    dirs.append(pkg / "bin")
        dirs.append(Path(local_app) / "Microsoft" / "WinGet" / "Links")
    if user_profile:
        dirs.append(Path(user_profile) / "scoop" / "shims")
    dirs.extend([
        Path(r"C:\ffmpeg\bin"),
        Path(r"C:\ProgramData\chocolatey\bin"),
        Path(r"C:\Program Files\ffmpeg\bin"),
    ])
    return dirs


def find_binary(name: str) -> str | None:
    """Locate ffmpeg/ffprobe on PATH or common Windows package directories."""
    found = shutil.which(name)
    if found:
        return found
    exe = f"{name}.exe" if os.name == "nt" else name
    for d in _windows_candidate_dirs():
        candidate = d / exe
        if candidate.is_file():
            return str(candidate)
    return None


def require_binary(name: str) -> str:
    found = find_binary(name)
    if not found:
        sys.exit(
            f"error: {name} not found on PATH or common install locations. "
            "Install ffmpeg (e.g. `winget install Gyan.FFmpeg`)."
        )
    return found


def detect_volume_stats(path: Path, ffmpeg_bin: str | None = None) -> tuple[float | None, float | None]:
    """Return (mean_volume_db, max_volume_db) via ffmpeg volumedetect."""
    ffmpeg = ffmpeg_bin or require_binary("ffmpeg")
    p = subprocess.run(
        [ffmpeg, "-hide_banner", "-nostats", "-i", str(path), "-af", "volumedetect", "-f", "null", "-"],
        capture_output=True,
        text=True,
    )
    mean_m = re.search(r"mean_volume:\s*(-?[\d.]+) dB", p.stderr)
    max_m = re.search(r"max_volume:\s*(-?[\d.]+) dB", p.stderr)
    mean_db = float(mean_m.group(1)) if mean_m else None
    max_db = float(max_m.group(1)) if max_m else None
    return mean_db, max_db


def is_digital_silence(max_db: float | None, integrated_lufs: float | None = None) -> bool:
    """True when the file contains no audible signal."""
    if max_db is not None and max_db <= -80.0:
        return True
    if integrated_lufs is not None and integrated_lufs <= -69.5 and (max_db is None or max_db <= -65.0):
        return True
    return False
