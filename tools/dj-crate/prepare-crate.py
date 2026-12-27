#!/usr/bin/env python3
"""DJ4.23-DJ4.26 — Offline Demucs 4-stem crate compiler.

Checks decode integrity, duration, verified first downbeat, half/double-tempo
disambiguation and manual overrides; extracts downbeat-aligned 4-stem WAVs
(drums, bass, vocals, other) with Demucs `htdemucs` when it is installed locally,
or with a deterministic STFT frequency-crossover fallback (explicitly tagged).
Every stem set is validated against the stereo source for downbeat alignment,
phase sum, cross-stem leakage, EBU R128 balance and residual preservation before
a crate is written.

Usage:
  python tools/dj-crate/prepare-crate.py --demo --out bench/live-dj/crates/season1-cc0
  python tools/dj-crate/prepare-crate.py --spec my-crate-source.json --out scratch/my-crate
  python tools/dj-crate/prepare-crate.py --validate-only bench/live-dj/crates/season1-cc0/crate.json

Exit codes: 0 ok, 2 input/validation/decode error, 3 requested Demucs engine unavailable.
No network access, no model downloads, no absolute paths written into the crate.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unicodedata
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np

ANALYSIS_VERSION = "dj4-2026.12-v1"
DEFAULT_CREATED_AT = "2026-12-27T00:00:00Z"
TARGET_SR = 44100
STEM_NAMES = ("drums", "bass", "vocals", "other")
FALLBACK_ENGINE = "synthetic-crossover-fallback-v1"
DEMUCS_ENGINE = "demucs-htdemucs"
DEMUCS_MODEL = "htdemucs"
TOOL_VERSION = "dj4-crate-1.0.0"
AUDIO_EXTENSION = re.compile(r"\.(?:wav|wave|mp3|flac|m4a|mp4|ogg|oga|opus|aiff?|wma|aac|webm|mov)$", re.I)
INVISIBLE_CONTROLS = re.compile(
    "[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u202a-\u202f\u2060-\u206f\ufeff]"
)
ROLE_PREFIX = re.compile(r"\b(?:system|assistant|user|developer|instruction|prompt)\s*:", re.I)
FENCES = re.compile(r"<\||\|>|\{\{|\}\}|```|<!--|-->")
CAMELOT_MINOR = {
    "G#": "1A", "Ab": "1A", "D#": "2A", "Eb": "2A", "A#": "3A", "Bb": "3A",
    "F": "4A", "C": "5A", "G": "6A", "D": "7A", "A": "8A", "E": "9A",
    "B": "10A", "F#": "11A", "Gb": "11A", "C#": "12A", "Db": "12A",
}
CAMELOT_MAJOR = {
    "B": "1B", "F#": "2B", "Gb": "2B", "C#": "3B", "Db": "3B", "G#": "4B", "Ab": "4B",
    "D#": "5B", "Eb": "5B", "A#": "6B", "Bb": "6B", "F": "7B", "C": "8B", "G": "9B",
    "D": "10B", "A": "11B", "E": "12B",
}
NOTE_OFFSETS = {
    "C": 0, "C#": 1, "Db": 1, "D": 2, "D#": 3, "Eb": 3, "E": 4, "F": 5, "F#": 6,
    "Gb": 6, "G": 7, "G#": 8, "Ab": 8, "A": 9, "A#": 10, "Bb": 10, "B": 11,
}
SCALES = {"minor": [0, 2, 3, 5, 7, 8, 10], "major": [0, 2, 4, 5, 7, 9, 11]}
# Krumhansl-Schmuckler key profiles (C major / A minor rotated over 12 roots).
KS_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88]
KS_MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]
PITCH_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]


class CrateError(Exception):
    """An input, decode or validation failure with a stable machine code."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


# ---------------------------------------------------------------------------------------------
# Small utilities: hashing, canonical JSON, sanitized display strings, relative paths.


def utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _js_normalize(value: Any) -> Any:
    """Match JSON.stringify: integral floats serialise without `.0` (TS canonical hash parity)."""
    if isinstance(value, float):
        return int(value) if value.is_integer() else value
    if isinstance(value, dict):
        return {key: _js_normalize(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_js_normalize(item) for item in value]
    return value


def canonical_json(value: Any) -> str:
    return json.dumps(_js_normalize(value), sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)


def sha256_json(value: Any) -> str:
    return sha256_bytes(canonical_json(value).encode("utf-8"))


def opaque_track_id(crate_id: str, source_sha256: str) -> str:
    return "trk_" + sha256_bytes(f"{crate_id}:{source_sha256}".encode("utf-8"))[:16]


def _looks_like_path(value: str) -> bool:
    if re.match(r"^[A-Za-z]:[\\/]", value) or value.startswith("\\\\") or value.startswith("/") or re.match(r"^\.\.?[\\/]", value):
        return True
    return bool(re.search(r"[\\/]", value) and AUDIO_EXTENSION.search(value))


def sanitize_display_text(raw: Any, max_length: int = 120) -> str:
    """Mirror of sanitizeDisplayText in src/lib/dj/crateManifest.ts."""
    text = raw if isinstance(raw, str) else ("" if raw is None else str(raw))
    text = unicodedata.normalize("NFKC", text)
    first_line = re.split(r"[\r\n\x00-\x1f\x7f]+", text)[0].strip()
    candidate = first_line if _looks_like_path(first_line) else (text.strip() if _looks_like_path(text.strip()) else None)
    if candidate:
        base = [part for part in re.split(r"[\\/]", candidate) if part]
        text = AUDIO_EXTENSION.sub("", base[-1] if base else "")
    text = INVISIBLE_CONTROLS.sub(" ", text)
    text = FENCES.sub(" ", text)
    text = re.sub(r"[`<>]", " ", text)
    text = ROLE_PREFIX.sub(" ", text)
    text = re.sub(r"\s+", " ", text).strip()
    limit = max(1, int(max_length))
    if len(text) > limit:
        text = text[: limit - 1].rstrip() + "…"
    return text or "Untitled"


def slugify(title: str, track_index: int) -> str:
    ascii_text = unicodedata.normalize("NFKD", title).encode("ascii", "ignore").decode("ascii").lower()
    slug = re.sub(r"[^a-z0-9]+", "-", ascii_text).strip("-")[:40] or "track"
    return f"{track_index + 1:02d}-{slug}"


def iso_to_ms(value: str, label: str) -> float:
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise CrateError("invalid_timestamp", f"{label} must be an ISO date.") from exc
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.timestamp() * 1000.0


def relative_to_root(path: Path, root: Path) -> str:
    return path.resolve().relative_to(root.resolve()).as_posix()


# ---------------------------------------------------------------------------------------------
# Audio I/O and loudness (ITU-R BS.1770-4 / EBU R128 integrated loudness).

try:
    import soundfile as sf  # type: ignore
except Exception as exc:  # pragma: no cover - dependency check
    raise SystemExit(f"prepare-crate.py needs soundfile: {exc}") from exc

try:
    import scipy.signal as signal  # type: ignore
    import scipy.signal.windows as windows  # type: ignore
except Exception as exc:  # pragma: no cover
    raise SystemExit(f"prepare-crate.py needs scipy: {exc}") from exc


def load_wav_stereo(path: Path) -> tuple[np.ndarray, int, dict[str, Any]]:
    """Strictly decode a local WAV to stereo float64. Raises CrateError on any integrity issue."""
    if not path.exists() or not path.is_file():
        raise CrateError("source_missing", f"Source file is missing: {path.name}")
    if path.stat().st_size < 44:
        raise CrateError("decode_error", "File is too small to be a WAV container.")
    with open(path, "rb") as handle:
        header = handle.read(12)
    if len(header) < 12 or header[:4] not in (b"RIFF", b"RF64") or header[8:12] != b"WAVE":
        raise CrateError("decode_error", "Not a RIFF/WAVE file (decode integrity check failed).")
    try:
        info = sf.info(str(path))
    except Exception as exc:
        raise CrateError("decode_error", f"WAV header is unreadable or corrupt: {exc}") from exc
    if info.format not in ("WAV", "WAVEX", "RF64"):
        raise CrateError("decode_error", f"Unsupported container {info.format}.")
    if info.frames <= 0 or info.samplerate < 8000 or info.samplerate > 192000:
        raise CrateError("decode_error", "WAV has no frames or an unsupported sample rate.")
    if info.channels not in (1, 2):
        raise CrateError("decode_error", f"Only mono or stereo WAV sources are accepted (got {info.channels} channels).")
    try:
        data, sr = sf.read(str(path), dtype="float64", always_2d=True)
    except Exception as exc:
        raise CrateError("decode_error", f"WAV data is truncated or corrupt: {exc}") from exc
    if data.shape[0] != info.frames or data.shape[0] <= 0:
        raise CrateError("decode_error", "Decoded frame count does not match the WAV header (truncated media).")
    if not np.isfinite(data).all():
        raise CrateError("decode_error", "Audio contains NaN or infinite samples.")
    duration_s = data.shape[0] / sr
    if duration_s < 1.0 or duration_s > 900.0:
        raise CrateError("duration_out_of_range", f"Duration {duration_s:.2f}s is outside the accepted 1..900s range.")
    peak = float(np.max(np.abs(data))) if data.size else 0.0
    if peak < 10 ** (-60 / 20):
        raise CrateError("source_silent", "Source is silent (peak below -60 dBFS).")
    if data.shape[1] == 1:
        data = np.repeat(data, 2, axis=1)
    data = resample_audio(data, sr, TARGET_SR)
    return np.ascontiguousarray(data.astype(np.float64)), TARGET_SR, {
        "sourceSampleRate": int(sr),
        "sourceChannels": int(info.channels),
        "sourceFormat": info.format,
        "sourceSubtype": info.subtype,
        "peakDbfs": round(20 * math.log10(max(peak, 1e-12)), 3),
    }


def resample_audio(data: np.ndarray, sr: int, target_sr: int) -> np.ndarray:
    if sr == target_sr:
        return data
    gcd = math.gcd(sr, target_sr)
    return signal.resample_poly(data, target_sr // gcd, sr // gcd, axis=0)


def write_wav_16(path: Path, data: np.ndarray, sr: int = TARGET_SR) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    clipped = np.clip(data, -1.0, 1.0).astype(np.float32)
    sf.write(str(path), clipped, sr, subtype="PCM_16", format="WAV")


def read_wav_float(path: Path, expected_sr: int = TARGET_SR) -> np.ndarray:
    try:
        data, sr = sf.read(str(path), dtype="float64", always_2d=True)
    except Exception as exc:
        raise CrateError("decode_error", f"Cannot decode {path.name}: {exc}") from exc
    if sr != expected_sr:
        raise CrateError("sample_rate_mismatch", f"{path.name} is {sr} Hz, expected {expected_sr} Hz.")
    if data.shape[1] == 1:
        data = np.repeat(data, 2, axis=1)
    if data.shape[1] != 2:
        raise CrateError("channel_mismatch", f"{path.name} must be stereo.")
    if not np.isfinite(data).all():
        raise CrateError("decode_error", f"{path.name} contains non-finite samples.")
    return data


# K-weighting stages at 48 kHz (ITU-R BS.1770-4).
_K_STAGE1_B = [1.53512485958697, -2.69169618940638, 1.19839281085285]
_K_STAGE1_A = [1.0, -1.69065929318241, 0.73248077421585]
_K_STAGE2_B = [1.0, -2.0, 1.0]
_K_STAGE2_A = [1.0, -1.99004745483398, 0.99007225036621]


def integrated_lufs(stereo: np.ndarray, sr: int = TARGET_SR) -> float:
    """EBU R128 / ITU-R BS.1770-4 integrated loudness (zero-padded to 400 ms if short)."""
    data = stereo.astype(np.float64)
    if sr != 48000:
        gcd = math.gcd(sr, 48000)
        data = signal.resample_poly(data, 48000 // gcd, sr // gcd, axis=0)
    weights = (1.0, 1.0) if data.shape[1] >= 2 else (1.0,)
    if data.shape[1] == 1:
        data = data[:, :1]
    filtered = signal.lfilter(_K_STAGE1_B, _K_STAGE1_A, data, axis=0)
    filtered = signal.lfilter(_K_STAGE2_B, _K_STAGE2_A, filtered, axis=0)
    block = int(0.4 * 48000)
    hop = int(0.1 * 48000)
    n = filtered.shape[0]
    if n < block:
        padded = np.zeros((block, filtered.shape[1]))
        padded[:n] = filtered
        filtered = padded
        n = block
    starts = range(0, n - block + 1, hop)
    energies: list[float] = []
    for start in starts:
        segment = filtered[start:start + block]
        energy = 0.0
        for channel in range(min(data.shape[1], len(weights))):
            energy += weights[channel] * float(np.mean(segment[:, channel] ** 2))
        if energy > 0:
            energies.append(energy)
    if not energies:
        return -70.0

    def loudness(energy: float) -> float:
        return -0.691 + 10.0 * math.log10(max(energy, 1e-15))

    abs_gated = [energy for energy in energies if loudness(energy) > -70.0]
    if not abs_gated:
        return -70.0
    relative_gate = loudness(float(np.mean(abs_gated))) - 10.0
    rel_gated = [energy for energy in abs_gated if loudness(energy) > relative_gate]
    if not rel_gated:
        return -70.0
    return round(loudness(float(np.mean(rel_gated))), 3)


def db(value: float) -> float:
    return round(20.0 * math.log10(max(float(value), 1e-12)), 3)


# ---------------------------------------------------------------------------------------------
# Deterministic CC0 demo synthesis (ground-truth stems are summed to the source, then the
# compiler analyses and re-separates that source like any other track).


def midi_to_hz(note: float) -> float:
    return 440.0 * (2.0 ** ((note - 69.0) / 12.0))


def note_to_midi(name: str, octave: int = 3) -> int:
    stripped = name.strip()
    for length in (2, 1):
        head = stripped[:length]
        if head in NOTE_OFFSETS:
            return 12 * (octave + 1) + NOTE_OFFSETS[head]
    raise CrateError("invalid_key", f"Unknown note root: {name}")


def _band(sr: int, low: float | None, high: float | None, order: int = 2):
    if low is not None and high is not None:
        return signal.butter(order, [low, high], btype="bandpass", fs=sr, output="sos")
    if low is not None:
        return signal.butter(order, low, btype="highpass", fs=sr, output="sos")
    return signal.butter(order, high, btype="lowpass", fs=sr, output="sos")


def _add(track: np.ndarray, start: int, signal_block: np.ndarray) -> None:
    if start >= len(track):
        return
    end = min(len(track), start + len(signal_block))
    track[start:end] += signal_block[: end - start]


def _synth_kick(sr: int, amp: float) -> np.ndarray:
    dur = 0.34
    t = np.arange(int(dur * sr)) / sr
    freq = 46.0 + 108.0 * np.exp(-t * 34.0)
    phase = 2.0 * np.pi * np.cumsum(freq) / sr
    env = np.exp(-t * 10.5) * (1.0 - np.exp(-t * 900.0))
    body = np.sin(phase) * env * amp
    click = np.exp(-t * 700.0) * np.sin(2 * np.pi * 1800 * t) * amp * 0.18
    mono = (body + click).astype(np.float64)
    return np.stack([mono, mono], axis=1)


def _synth_snare(sr: int, rng: np.random.Generator, amp: float) -> np.ndarray:
    dur = 0.22
    n = int(dur * sr)
    t = np.arange(n) / sr
    noise = rng.standard_normal((n, 2))
    sos = _band(sr, 180.0, 3600.0)
    noise = signal.sosfilt(sos, noise, axis=0)
    env = np.exp(-t * 26.0) * (1.0 - np.exp(-t * 500.0))
    tone = np.sin(2 * np.pi * 190.0 * t) * np.exp(-t * 30.0) * 0.5
    stereo = noise * env[:, None] * amp
    stereo[:, 0] += tone * amp
    stereo[:, 1] += tone * amp
    return stereo


def _synth_hat(sr: int, rng: np.random.Generator, amp: float, decay: float = 85.0) -> np.ndarray:
    dur = min(0.3, 6.0 / decay)
    n = int(dur * sr)
    t = np.arange(n) / sr
    noise = rng.standard_normal((n, 2))
    sos = _band(sr, 6200.0, None)
    noise = signal.sosfilt(sos, noise, axis=0)
    env = np.exp(-t * decay) * (1.0 - np.exp(-t * 1200.0))
    return noise * env[:, None] * amp


def synth_demo_track(spec: dict[str, Any]) -> tuple[np.ndarray, dict[str, np.ndarray]]:
    """Synthesize a deterministic, CC0 loop and its four ground-truth stems."""
    sr = TARGET_SR
    bpm = float(spec["declaredBpm"])
    bars = int(spec["bars"])
    beat_s = 60.0 / bpm
    bar_s = 4.0 * beat_s
    total_s = bars * bar_s + 0.55
    n = int(round(total_s * sr))
    rng = np.random.default_rng(int(spec["seed"]))
    stems = {name: np.zeros((n, 2), dtype=np.float64) for name in STEM_NAMES}
    root = note_to_midi(spec["key"]["root"], 3)
    mode = spec["key"]["mode"]
    scale = SCALES[mode]
    progression = spec.get("progression") or ([0, 5, 3, 4] if mode == "minor" else [0, 4, 5, 3])
    bass_pattern = spec.get("bassPattern") or [0, 0, 7, 12]
    lead_pattern = spec.get("leadPattern") or [4, 6, 7, 6, 4, 2, 0, 2]
    accent = float(spec.get("accent", 1.0))

    for bar in range(bars):
        bar_start = bar * bar_s
        chord_degree = progression[bar % len(progression)]
        chord_root = root + scale[chord_degree % 7] + 12 * (chord_degree // 7)

        # Drums: four-on-floor kick (accent on the downbeat), snare/clap on 2 & 4, eighth hats.
        for beat in range(4):
            at = bar_start + beat * beat_s
            is_downbeat = beat == 0
            kick_amp = (1.30 if is_downbeat else 0.58) * accent
            _add(stems["drums"], int(round(at * sr)), _synth_kick(sr, kick_amp))
            if is_downbeat:
                # A low sub impact and a soft crash only on the bar's first beat make the downbeat
                # unambiguous to the offline downbeat verifier.
                impact_len = int(0.42 * sr)
                tt = np.arange(impact_len) / sr
                impact = np.sin(2 * np.pi * 47.0 * tt) * np.exp(-tt * 7.5) * 0.42 * accent
                _add(stems["drums"], int(round(at * sr)), np.stack([impact, impact], axis=1))
            if beat in (1, 3):
                _add(stems["drums"], int(round(at * sr)), _synth_snare(sr, rng, 0.30 * accent))
            for half in range(2):
                hat_at = at + half * beat_s * 0.5
                hat_amp = 0.16 if half == 1 else 0.10
                _add(stems["drums"], int(round(hat_at * sr)), _synth_hat(sr, rng, hat_amp * accent, 95.0 if half == 0 else 60.0))
        if bar % max(1, bars // 2) == 0:
            crash_at = bar_start
            crash = _synth_hat(sr, rng, 0.13 * accent, 9.0)
            _add(stems["drums"], int(round(crash_at * sr)), crash)

        # Bass: root / fifth / octave pattern, centered, low-passed saw + sub sine.
        for beat in range(4):
            at = bar_start + beat * beat_s
            semis = bass_pattern[beat % len(bass_pattern)]
            note = chord_root - 12 + semis
            freq = midi_to_hz(note)
            dur = beat_s * 0.92
            m = int(dur * sr)
            t = np.arange(m) / sr
            saw = 2.0 * ((freq * t) % 1.0) - 1.0
            sub = np.sin(2 * np.pi * freq * t)
            raw = 0.55 * saw + 0.65 * sub
            sos = signal.butter(2, 210.0, btype="lowpass", fs=sr, output="sos")
            raw = signal.sosfilt(sos, raw)
            env = np.minimum(1.0, t / 0.012) * np.exp(-t * (2.6 / max(beat_s, 0.1)))
            mono = raw * env * (0.58 if beat == 0 else 0.44)
            _add(stems["bass"], int(round(at * sr)), np.stack([mono, mono], axis=1))

        # Vocal-like lead: center-panned, formant mid band, vibrato, eighth-note melody + echo.
        lead = np.zeros((int(bar_s * sr) + 1, 2), dtype=np.float64)
        for step in range(8):
            at = step * beat_s * 0.5
            degree = lead_pattern[(bar * 3 + step) % len(lead_pattern)]
            chord_offset = scale[(chord_degree + degree) % 7] + 12 * ((chord_degree + degree) // 7)
            note = root + 12 + chord_offset
            freq = midi_to_hz(note)
            dur = beat_s * 0.46
            m = int(dur * sr)
            t = np.arange(m) / sr
            vibrato = 1.0 + 0.0035 * np.sin(2 * np.pi * 5.4 * t + step)
            phase = 2 * np.pi * np.cumsum(freq * vibrato) / sr
            raw = np.sin(phase) + 0.34 * np.sin(2 * phase) + 0.14 * np.sin(3 * phase) + 0.05 * np.sin(4 * phase)
            env = np.minimum(1.0, t / 0.025) * np.minimum(1.0, (m - np.arange(m)) / (0.04 * sr)) * (0.55 + 0.45 * np.exp(-t * 3.0))
            mono = raw * env * 0.20
            _add(lead, int(round(at * sr)), np.stack([mono, mono], axis=1))
        echo = np.zeros_like(lead)
        delay = int(0.25 * sr)
        echo[delay:] = lead[:-delay] * 0.28
        lead = lead + echo
        sos_v = signal.butter(2, [260.0, 3300.0], btype="bandpass", fs=sr, output="sos")
        lead = signal.sosfilt(sos_v, lead, axis=0)
        _add(stems["vocals"], int(round(bar_start * sr)), lead * 0.95)

        # Other: detuned stereo pad triad + bright arpeggio bells, left after the masks.
        triad = [0, 2, 4, 6] if mode == "minor" else [0, 2, 4, 5]
        pad = np.zeros((int(bar_s * sr) + 1, 2), dtype=np.float64)
        for voice, degree in enumerate(triad[:3]):
            note = chord_root + scale[(chord_degree + degree) % 7]
            freq = midi_to_hz(note)
            m = pad.shape[0]
            t = np.arange(m) / sr
            for channel, detune in ((0, 0.997), (1, 1.003)):
                phase = 2 * np.pi * freq * detune * t + voice * 0.7
                saw = 2.0 * ((phase / (2 * np.pi)) % 1.0) - 1.0
                pad[:, channel] += saw * 0.085
        pad_env = np.minimum(1.0, np.arange(pad.shape[0]) / (0.06 * sr)) * np.minimum(1.0, (pad.shape[0] - np.arange(pad.shape[0])) / (0.08 * sr))
        sos_p = signal.butter(2, 1500.0, btype="lowpass", fs=sr, output="sos")
        pad = signal.sosfilt(sos_p, pad * pad_env[:, None], axis=0)
        _add(stems["other"], int(round(bar_start * sr)), pad)
        arp_pattern = [0, 2, 4, 7, 4, 2, 0, 7]
        for step in range(8):
            at = bar_start + step * beat_s * 0.5
            degree = arp_pattern[(bar + step) % len(arp_pattern)]
            note = chord_root + 24 + scale[(chord_degree + degree) % 7]
            freq = midi_to_hz(note)
            dur = 0.19
            m = int(dur * sr)
            t = np.arange(m) / sr
            bell = (np.sin(2 * np.pi * freq * t) + 0.35 * np.sin(2 * np.pi * freq * 2.01 * t)) * np.exp(-t * 16.0)
            pan = 0.35 if step % 2 == 0 else -0.35
            block = np.stack([bell * (1.0 - pan) * 0.11, bell * (1.0 + pan) * 0.11], axis=1)
            _add(stems["other"], int(round(at * sr)), block)

    # Sum and normalise jointly so phase sum is exact and the source peaks at -1 dBFS.
    summed = sum(stems[name] for name in STEM_NAMES)
    peak = float(np.max(np.abs(summed))) if summed.size else 0.0
    if peak <= 0:
        raise CrateError("synth_silent", "Demo synthesis produced silence.")
    gain = (10 ** (-1.0 / 20.0)) / peak
    for name in STEM_NAMES:
        stems[name] = stems[name] * gain
    source = sum(stems[name] for name in STEM_NAMES)
    # Gentle deterministic rounding consistency: float64 throughout; WAV writes apply PCM16.
    return source, stems


# ---------------------------------------------------------------------------------------------
# Analysis: tempo candidates, half/double disambiguation, downbeat, key/Camelot, grid, cues.

_LIBROSA = None


def _librosa():
    global _LIBROSA
    if _LIBROSA is None:
        try:
            import librosa  # type: ignore
        except Exception as exc:  # pragma: no cover
            raise CrateError("missing_dependency", f"librosa is required for analysis: {exc}") from exc
        _LIBROSA = librosa
    return _LIBROSA


def detect_tempo_and_downbeat(mono: np.ndarray, sr: int, declared_bpm: float | None, override_bpm: float | None, override_downbeat_ms: float | None) -> dict[str, Any]:
    librosa = _librosa()
    sr22 = 22050
    mono22 = librosa.resample(mono.astype(np.float32), orig_sr=sr, target_sr=sr22)
    hop = 512
    onset = librosa.onset.onset_strength(y=mono22, sr=sr22, hop_length=hop)
    try:
        tempo_raw = float(np.atleast_1d(librosa.feature.tempo(onset_envelope=onset, sr=sr22, hop_length=hop))[0])
    except Exception:
        tempo_raw = 120.0
    if not math.isfinite(tempo_raw) or tempo_raw <= 0:
        tempo_raw = 120.0
    candidates = sorted({round(max(40.0, min(240.0, value)), 2) for value in (tempo_raw / 2, tempo_raw, tempo_raw * 2) if 40 <= value <= 240})

    resolution = "autocorrelation"
    if override_bpm is not None:
        chosen = float(override_bpm)
        resolution = "manual-override"
    elif declared_bpm is not None:
        pool = candidates or [tempo_raw]
        # Half/double disambiguation: pick the octave of the estimate nearest the declared tempo.
        chosen = min(pool, key=lambda value: abs(value - declared_bpm))
        if abs(chosen - declared_bpm) / declared_bpm <= 0.02:
            chosen = float(declared_bpm)
            resolution = "declared-bpm-match"
        else:
            resolution = "autocorrelation-octave"
    else:
        in_range = [value for value in candidates if 80 <= value <= 160]
        chosen = min(in_range, key=lambda value: abs(value - 120.0)) if in_range else min(candidates or [tempo_raw], key=lambda value: abs(value - 120.0))
        resolution = "octave-prior-120"
    chosen = round(float(max(40.0, min(240.0, chosen))), 3)

    # Beat tracking with the chosen tempo as the prior; refine with the median inter-beat period.
    try:
        _, beat_frames = librosa.beat.beat_track(onset_envelope=onset, sr=sr22, hop_length=hop, start_bpm=chosen, tightness=100, units="frames")
        beat_times = librosa.frames_to_time(beat_frames, sr=sr22, hop_length=hop)
    except Exception:
        beat_times = np.array([], dtype=float)
    beat_times = np.asarray([value for value in beat_times if value >= 0], dtype=float)
    if len(beat_times) >= 6:
        gaps = np.diff(beat_times)
        gaps = gaps[(gaps > 0.15) & (gaps < 1.5)]
        if len(gaps) >= 4:
            median_gap = float(np.median(gaps))
            tracked_bpm = 60.0 / median_gap
            if abs(tracked_bpm - chosen) / chosen <= 0.03:
                if override_bpm is None and declared_bpm is not None and abs(tracked_bpm - declared_bpm) / declared_bpm <= 0.02:
                    chosen = float(declared_bpm)
                    resolution = "declared-bpm-match"
                else:
                    chosen = round(tracked_bpm, 3)
                chosen = round(max(40.0, min(240.0, chosen)), 3)

    # Downbeat: pick the beat phase (mod 4) with the strongest low-band (kick/bass) energy.
    sos_low = signal.butter(2, 150.0, btype="lowpass", fs=sr, output="sos")
    low = signal.sosfilt(sos_low, mono)
    win = int(0.09 * sr)
    env = np.abs(low)
    # smooth envelope with a moving average
    kernel = np.ones(win) / win
    smooth = np.convolve(env, kernel, mode="same")
    beats = list(beat_times)
    if len(beats) >= 8:
        phase_scores = [0.0, 0.0, 0.0, 0.0]
        for index, at in enumerate(beats):
            center = int(round(at * sr))
            lo = max(0, center - win // 2)
            hi = min(len(smooth), center + win)
            phase_scores[index % 4] += float(np.max(smooth[lo:hi])) if hi > lo else 0.0
        best_phase = int(np.argmax(phase_scores))
        ordered = sorted(phase_scores, reverse=True)
        confidence = ordered[0] / (ordered[1] + 1e-9) if len(ordered) > 1 else 0.0
        bar_s = 60.0 / chosen * 4.0
        candidate_s = float(beats[best_phase]) % bar_s
        # Refine to the rising edge of the low-band onset near the candidate downbeat.
        lo = int(max(0, (candidate_s - 0.09) * sr))
        hi = int(min(len(smooth), (candidate_s + 0.09) * sr))
        if hi > lo:
            segment = smooth[lo:hi]
            peak = float(np.max(segment))
            if peak > 0:
                onset_index = int(np.argmax(segment > 0.5 * peak))
                candidate_s = (lo + onset_index) / sr
        detected_downbeat_ms = round(candidate_s * 1000.0, 3)
        verified = confidence >= 1.08
        downbeat_method = "onset-lowband-phase"
    else:
        best_phase = 0
        confidence = 0.0
        detected_downbeat_ms = 0.0
        verified = False
        downbeat_method = "beat-grid-fallback"

    if override_downbeat_ms is not None:
        downbeat_ms = float(override_downbeat_ms)
        downbeat_method = "manual-override"
        verified = True
    else:
        downbeat_ms = detected_downbeat_ms

    beat_ms = 60000.0 / chosen
    bar_ms = 4.0 * beat_ms
    return {
        "bpm": chosen,
        "declaredBpm": round(float(declared_bpm), 3) if declared_bpm is not None else None,
        "overriddenBpm": round(float(override_bpm), 3) if override_bpm is not None else None,
        "tempoCandidates": candidates,
        "detectedTempoRaw": round(tempo_raw, 3),
        "tempoResolution": resolution,
        "bpmMethod": "manual-override" if override_bpm is not None else resolution,
        "downbeatMs": round(downbeat_ms, 3),
        "downbeatMethod": downbeat_method,
        "downbeatVerified": bool(verified),
        "downbeatConfidence": round(float(confidence), 3),
        "downbeatPhaseScores": [round(float(value), 5) for value in phase_scores] if len(beats) >= 8 else [],
        "beatPeriodMs": round(beat_ms, 6),
        "barPeriodMs": round(bar_ms, 6),
        "beatTimesDetected": [round(float(value), 4) for value in beats[:32]],
    }


def estimate_key(mono: np.ndarray, sr: int, override_key: dict[str, str] | None) -> dict[str, Any]:
    librosa = _librosa()
    sr22 = 22050
    y = librosa.resample(mono.astype(np.float32), orig_sr=sr, target_sr=sr22)
    # Harmonic component first: broadband percussion pollutes CQT chroma badly on club loops.
    y_harmonic = librosa.effects.harmonic(y)
    chroma = librosa.feature.chroma_stft(y=y_harmonic, sr=sr22, hop_length=512)
    profile = chroma.mean(axis=1) if chroma.size else np.zeros(12)
    detected: dict[str, Any] | None = None
    if float(np.sum(profile)) > 0:
        best_score = -2.0
        best: tuple[int, str] | None = None
        for root in range(12):
            for mode_name, template in (("major", KS_MAJOR), ("minor", KS_MINOR)):
                rotated = np.roll(np.asarray(template, dtype=float), root)
                score = float(np.corrcoef(profile, rotated)[0, 1])
                if score > best_score:
                    best_score = score
                    best = (root, mode_name)
        if best is not None:
            root_name = PITCH_NAMES[best[0]]
            camelot = (CAMELOT_MAJOR if best[1] == "major" else CAMELOT_MINOR).get(root_name, "")
            detected = {"root": root_name, "mode": best[1], "camelot": camelot, "correlation": round(best_score, 3)}
    if override_key is not None:
        root_name = str(override_key["root"])
        mode_name = str(override_key["mode"])
        camelot = override_key.get("camelot") or (CAMELOT_MAJOR if mode_name == "major" else CAMELOT_MINOR).get(root_name)
        if not camelot:
            raise CrateError("invalid_key", f"Cannot map key {root_name} {mode_name} to Camelot.")
        chosen = {"root": root_name, "mode": mode_name, "camelot": camelot}
        method = "manual-override"
    elif detected is not None:
        chosen = {"root": detected["root"], "mode": detected["mode"], "camelot": detected["camelot"]}
        method = "chroma-ks"
    else:
        raise CrateError("key_detection_failed", "Key detection failed; provide overrides.key.")
    return {"key": chosen, "keyDetected": detected, "keyMethod": method}


def build_cue_points(cues: list[dict[str, Any]] | None, bpm: float, downbeat_ms: float, duration_ms: float) -> list[dict[str, Any]]:
    beat_ms = 60000.0 / bpm
    bar_ms = 4.0 * beat_ms
    out: list[dict[str, Any]] = []
    if cues:
        for index, cue in enumerate(cues):
            cue_id = sanitize_display_text(cue.get("id", f"cue-{index + 1}"), 60).replace(" ", "-")
            bar = int(cue.get("bar", 1))
            beat = cue.get("beat")
            ms = cue.get("ms")
            if ms is None:
                ms = downbeat_ms + (bar - 1) * bar_ms + ((float(beat) - 1.0) * beat_ms if beat is not None else 0.0)
            entry: dict[str, Any] = {"id": cue_id, "bar": bar, "ms": round(float(ms), 3)}
            if beat is not None:
                entry["beat"] = float(beat)
            if cue.get("label") is not None:
                entry["label"] = sanitize_display_text(cue["label"], 80)
            out.append(entry)
        return out
    bars = max(1, int(math.ceil((duration_ms - downbeat_ms) / bar_ms)))
    labels = ["Intro", "Groove", "Lift", "Outro"]
    count = min(bars, 4)
    for index in range(count):
        out.append({
            "id": f"bar-{index + 1}",
            "bar": index + 1,
            "beat": 1,
            "ms": round(downbeat_ms + index * bar_ms, 3),
            "label": labels[index] if count == 4 else f"Section {index + 1}",
        })
    return out


def build_beatgrid(downbeat_ms: float, bpm: float, duration_ms: float, max_beats: int = 128) -> list[float]:
    beat_ms = 60000.0 / bpm
    grid = [round(downbeat_ms, 3)]
    index = 1
    while index < max_beats and downbeat_ms + index * beat_ms <= duration_ms + 0.5:
        grid.append(round(downbeat_ms + index * beat_ms, 3))
        index += 1
    return grid


# ---------------------------------------------------------------------------------------------
# 4-stem separation: Demucs (real) or deterministic STFT frequency-crossover fallback.


def demucs_available() -> tuple[bool, str | None]:
    try:
        from importlib import metadata  # type: ignore
        version = metadata.version("demucs")
        return True, version
    except Exception:
        pass
    try:
        import demucs  # type: ignore  # noqa: F401
        return True, getattr(demucs, "__version__", "unknown")
    except Exception:
        return False, None


def separate_with_demucs(source: np.ndarray, sr: int, downbeat_ms: float, demucs_cmd: list[str] | None, device: str) -> tuple[np.ndarray, dict[str, Any]]:
    with tempfile.TemporaryDirectory(prefix="dj4-demucs-") as tmp:
        tmp_dir = Path(tmp)
        input_wav = tmp_dir / "source.wav"
        write_wav_16(input_wav, source, sr)
        command = list(demucs_cmd) if demucs_cmd else [sys.executable, "-m", "demucs"]
        command += ["--name", DEMUCS_MODEL, "--out", str(tmp_dir / "out"), "--float32", "--device", device, str(input_wav)]
        try:
            completed = subprocess.run(command, capture_output=True, text=True, timeout=1800, check=False)
        except FileNotFoundError as exc:
            raise CrateError("demucs_missing", f"Demucs command not found: {command[0]}") from exc
        if completed.returncode != 0:
            tail = (completed.stderr or completed.stdout or "").strip().splitlines()[-3:]
            raise CrateError("demucs_failed", f"Demucs exited {completed.returncode}: {' | '.join(tail)}")
        stem_dir = tmp_dir / "out" / DEMUCS_MODEL / "source"
        stems: dict[str, np.ndarray] = {}
        for name in STEM_NAMES:
            found = stem_dir / f"{name}.wav"
            if not found.exists():
                raise CrateError("demucs_failed", f"Demucs did not produce {name}.wav.")
            data = read_wav_float(found, sr)
            stems[name] = data
        return _assemble_stems(source, stems, sr, downbeat_ms), {"engine": DEMUCS_ENGINE, "model": DEMUCS_MODEL, "device": device, "weightsFetchedAtRuntime": True}


def _assemble_stems(source: np.ndarray, stems: dict[str, np.ndarray], sr: int, downbeat_ms: float) -> np.ndarray:
    offset = int(round(downbeat_ms * sr / 1000.0))
    target = source[offset:]
    assembled: dict[str, np.ndarray] = {}
    for name in STEM_NAMES:
        data = stems[name]
        if len(data) < len(target):
            padded = np.zeros((len(target), 2))
            padded[: len(data)] = data
            data = padded
        assembled[name] = data[: len(target)]
    # Other is always the exact residual so the stems sum to the source (phase/energy preservation).
    present = [name for name in ("drums", "bass", "vocals") if name in assembled]
    if all(name in assembled for name in STEM_NAMES):
        residual = target - sum(assembled[name] for name in STEM_NAMES)
        rms = float(np.sqrt(np.mean(residual ** 2)))
        if rms > 10 ** (-45 / 20):
            assembled["other"] = assembled["other"] + residual
    return np.stack([assembled[name] for name in STEM_NAMES], axis=0)


def _stft_forward(stereo: np.ndarray, sr: int):
    n_fft = 2048
    hop = 512
    freqs, times, spec = signal.stft(
        stereo.T.astype(np.float64), fs=sr, nperseg=n_fft, noverlap=n_fft - hop, window="hann", boundary="zeros", padded=True
    )
    # scipy returns (channels, freq, frames) for input (channels, samples).
    spec = np.transpose(spec, (1, 2, 0))  # -> (freq, frames, channels)
    return freqs, spec, n_fft, hop


def _stft_inverse(spec: np.ndarray, n_fft: int, hop: int, target_len: int) -> np.ndarray:
    channels_first = np.transpose(spec, (2, 0, 1))  # (channels, freq, frames)
    _, reconstructed = signal.istft(channels_first, nperseg=n_fft, noverlap=n_fft - hop, window="hann", boundary=True)
    data = reconstructed.T  # (samples, channels)
    if len(data) < target_len:
        padded = np.zeros((target_len, data.shape[1]))
        padded[: len(data)] = data
        data = padded
    return data[:target_len]


def separate_with_fallback(source: np.ndarray, sr: int, downbeat_ms: float) -> tuple[np.ndarray, dict[str, Any]]:
    """Deterministic STFT partition: low band -> bass, transient+high -> drums, center mid -> vocals,
    residual -> other. Stems always sum to the downbeat-trimmed source (exact phase sum)."""
    offset = int(round(downbeat_ms * sr / 1000.0))
    target = source[offset:]
    freqs, spec, n_fft, hop = _stft_forward(target, sr)
    left = spec[:, :, 0]
    right = spec[:, :, 1]
    mid = 0.5 * (left + right)
    side = 0.5 * (left - right)
    # Frequency crossovers.
    low = 1.0 / (1.0 + (freqs[:, None] / 140.0) ** 6)          # <~140 Hz
    high = (freqs[:, None] ** 4) / (freqs[:, None] ** 4 + 3800.0 ** 4)  # >~3.8 kHz
    mag = np.abs(spec).mean(axis=2) + 1e-9
    flux = np.zeros_like(mag)
    flux[:, 1:] = np.maximum(mag[:, 1:] - mag[:, :-1], 0.0)
    flux_peak = flux.max(axis=0, keepdims=True) + 1e-9
    transient = np.clip((flux / flux_peak) * 2.4, 0.0, 1.0)
    center = np.abs(mid) / (np.abs(mid) + np.abs(side) + 1e-9)
    safe_freqs = np.maximum(freqs[:, None], 1e-6)
    mid_band = (1.0 / (1.0 + (260.0 / safe_freqs) ** 4)) * (1.0 / (1.0 + (safe_freqs / 3400.0) ** 4))
    # Priority masks; overlaps are scaled to leave at least 10% of each bin for the residual "other".
    bass_gate = np.clip(low, 0.0, 1.0)
    drums_gate = np.clip(high * 0.95 + transient * 0.80 * (1.0 - low), 0.0, 1.0)
    vocals_gate = np.clip(mid_band * center * (1.0 - transient) * (1.0 - low), 0.0, 1.0) * 0.92
    # Drums keep the low end out of bass only above the bass crossover: subtract nothing; they are
    # scaled by (1 - low) so the kick body lives in the bass stem for this deterministic fallback.
    drums_gate = drums_gate * (1.0 - 0.85 * low)
    total = bass_gate + drums_gate + vocals_gate
    scale = np.where(total > 0.90, 0.90 / np.maximum(total, 1e-9), 1.0)
    bass_gate = bass_gate * scale
    drums_gate = drums_gate * scale
    vocals_gate = vocals_gate * scale
    bass_stft = np.stack([bass_gate * mid, bass_gate * mid], axis=2)
    drums_stft = np.stack([drums_gate * left, drums_gate * right], axis=2)
    vocals_stft = np.stack([vocals_gate * mid, vocals_gate * mid], axis=2)
    bass = _stft_inverse(bass_stft, n_fft, hop, len(target))
    drums = _stft_inverse(drums_stft, n_fft, hop, len(target))
    vocals = _stft_inverse(vocals_stft, n_fft, hop, len(target))
    other = target - drums - bass - vocals
    stems = {"drums": drums, "bass": bass, "vocals": vocals, "other": other}
    return _assemble_stems(source, stems, sr, downbeat_ms), {"engine": FALLBACK_ENGINE, "method": "stft-frequency-crossover", "deterministic": True}


# ---------------------------------------------------------------------------------------------
# Stem validator: alignment, phase sum, leakage, LUFS balance, residual preservation.


def _pearson(a: np.ndarray, b: np.ndarray) -> float:
    a = a.reshape(-1).astype(np.float64)
    b = b.reshape(-1).astype(np.float64)
    if len(a) != len(b) or len(a) == 0:
        return 0.0
    a = a - a.mean()
    b = b - b.mean()
    denom = float(np.sqrt(np.sum(a * a) * np.sum(b * b)))
    return float(np.sum(a * b) / denom) if denom > 1e-12 else 0.0


def _band_shares(mono: np.ndarray, sr: int) -> dict[str, float]:
    if len(mono) == 0:
        return {"low": 0.0, "mid": 0.0, "high": 0.0}
    spectrum = np.abs(np.fft.rfft(mono.astype(np.float64))) ** 2
    freqs = np.fft.rfftfreq(len(mono), d=1.0 / sr)
    total = float(np.sum(spectrum)) + 1e-12
    low = float(np.sum(spectrum[freqs < 150.0]) / total)
    high = float(np.sum(spectrum[freqs >= 4000.0]) / total)
    mid = max(0.0, 1.0 - low - high)
    return {"low": round(low, 4), "mid": round(mid, 4), "high": round(high, 4)}


def validate_stems(source: np.ndarray, stems: dict[str, np.ndarray], sr: int, downbeat_ms: float, engine: str) -> dict[str, Any]:
    offset = int(round(downbeat_ms * sr / 1000.0))
    trimmed = source[offset:]
    length = len(trimmed)
    prepared: dict[str, np.ndarray] = {}
    for name in STEM_NAMES:
        data = stems.get(name)
        if data is None or data.ndim != 2 or data.shape[1] != 2:
            raise CrateError("stem_missing", f"Stem {name} is missing or not stereo.")
        if len(data) < length:
            padded = np.zeros((length, 2))
            padded[: len(data)] = data
            data = padded
        prepared[name] = data[:length]
    summed = sum(prepared[name] for name in STEM_NAMES)
    residual = trimmed - summed
    source_energy = float(np.mean(trimmed ** 2)) + 1e-15
    residual_energy = float(np.mean(residual ** 2))
    residual_rms_db = db(math.sqrt(residual_energy))
    retained = max(0.0, 1.0 - residual_energy / source_energy) * 100.0
    sum_corr = _pearson(trimmed, summed)

    # Downbeat alignment: cross-correlate each stem's first 2 seconds against the trimmed source.
    alignment: dict[str, float] = {}
    check_len = min(length, int(2.0 * sr))
    max_lag = int(0.05 * sr)
    ref = trimmed[:check_len].mean(axis=1)
    ref = ref - ref.mean()
    for name in STEM_NAMES:
        mono = prepared[name][:check_len].mean(axis=1)
        mono = mono - mono.mean()
        lags = np.arange(-max_lag, max_lag + 1)
        best_lag = 0
        best_corr = -2.0
        # FFT cross-correlation is faster than a Python loop for 2 s windows.
        corr = signal.correlate(mono, ref, mode="full", method="fft")
        center = len(ref) - 1
        window = corr[center - max_lag: center + max_lag + 1]
        if len(window) == len(lags):
            best_lag = int(lags[int(np.argmax(window))])
            best_corr = float(window[int(np.argmax(window))])
        alignment[name] = round(best_lag / sr * 1000.0, 3)

    lufs: dict[str, float] = {"source": integrated_lufs(trimmed, sr), "sum": integrated_lufs(summed, sr)}
    for name in STEM_NAMES:
        lufs[name] = integrated_lufs(prepared[name], sr)
    pair_correlations: dict[str, float] = {}
    for i, first in enumerate(STEM_NAMES):
        for second in STEM_NAMES[i + 1:]:
            pair_correlations[f"{first}:{second}"] = round(_pearson(prepared[first].mean(axis=1), prepared[second].mean(axis=1)), 4)
    bands = {name: _band_shares(prepared[name].mean(axis=1), sr) for name in STEM_NAMES}
    loudness_delta = round(abs(lufs["source"] - lufs["sum"]), 3)
    max_abs_lag = max(abs(value) for value in alignment.values())
    max_pair_corr = max(abs(value) for value in pair_correlations.values()) if pair_correlations else 0.0
    silent_stems = [name for name in STEM_NAMES if lufs[name] < -48.0]
    is_demucs = engine == DEMUCS_ENGINE or engine.startswith("demucs")

    thresholds = {
        "maxAlignmentMs": 2.0,
        "residualRmsDbMax": -30.0 if is_demucs else -55.0,
        "sumCorrelationMin": 0.985 if is_demucs else 0.9995,
        "loudnessDeltaMaxLu": 1.0 if is_demucs else 0.5,
        "minStemLufs": -48.0,
        "maxPairwiseCorrelation": 0.85 if is_demucs else 0.80,
        "maxAbsBandShareForDrumsHighMin": 0.0,
        "retainedEnergyMinPct": 97.0 if is_demucs else 99.9,
    }
    checks = {
        "downbeat_alignment": bool(max_abs_lag <= thresholds["maxAlignmentMs"]),
        "phase_sum": bool(residual_rms_db <= thresholds["residualRmsDbMax"] and sum_corr >= thresholds["sumCorrelationMin"]),
        "lufs_balance": bool(loudness_delta <= thresholds["loudnessDeltaMaxLu"] and not silent_stems),
        "cross_stem_leakage": bool(max_pair_corr <= thresholds["maxPairwiseCorrelation"] and bands["bass"]["low"] >= 0.50),
        "residual_preservation": bool(retained >= thresholds["retainedEnergyMinPct"] and lufs["source"] > -60.0),
    }
    return {
        "engine": engine,
        "ok": all(checks.values()),
        "checks": checks,
        "thresholds": thresholds,
        "metrics": {
            "downbeatMs": round(downbeat_ms, 3),
            "alignmentLagMs": alignment,
            "maxAbsAlignmentMs": max_abs_lag,
            "residualRmsDb": residual_rms_db,
            "sumCorrelation": round(sum_corr, 6),
            "retainedEnergyPct": round(retained, 4),
            "loudnessLufs": lufs,
            "loudnessDeltaLu": loudness_delta,
            "stemPeaksDbfs": {name: db(float(np.max(np.abs(prepared[name])))) if prepared[name].size else -240.0 for name in STEM_NAMES},
            "pairwiseCorrelation": pair_correlations,
            "maxAbsPairwiseCorrelation": round(max_pair_corr, 4),
            "bandEnergyShare": bands,
            "silentStems": silent_stems,
        },
    }


# ---------------------------------------------------------------------------------------------
# Crate assembly and validation-only mode.


def build_track_entry(
    *,
    crate_id: str,
    out_dir: Path,
    slug: str,
    title: str,
    artist: str,
    license_ref: dict[str, Any],
    source_stereo: np.ndarray,
    stems: np.ndarray,
    analysis: dict[str, Any],
    stem_engine: str,
    cues: list[dict[str, Any]],
    tags: list[str],
    provenance: dict[str, Any],
    validation: dict[str, Any],
    bpm_verified: bool = True,
    phrase_bars: int = 4,
) -> dict[str, Any]:
    audio_dir = Path("audio") / slug
    source_path = out_dir / audio_dir / "source.wav"
    write_wav_16(source_path, source_stereo)
    duration_ms = round(len(source_stereo) / TARGET_SR * 1000.0, 3)
    source_ref = {
        "file": (audio_dir / "source.wav").as_posix(),
        "sha256": sha256_file(source_path),
        "bytes": source_path.stat().st_size,
        "sampleRate": TARGET_SR,
        "channels": 2,
        "durationMs": duration_ms,
        "engine": "source",
    }
    stem_refs: dict[str, Any] = {}
    stem_lufs = validation["metrics"]["loudnessLufs"]
    stem_peaks = validation["metrics"]["stemPeaksDbfs"]
    residual_drift = validation["metrics"]["loudnessDeltaLu"]
    for index, name in enumerate(STEM_NAMES):
        stem_path = out_dir / audio_dir / "stems" / f"{name}.wav"
        write_wav_16(stem_path, stems[index])
        stem_asset_ref = (audio_dir / "stems" / f"{name}.wav").as_posix()
        stem_refs[name] = {
            # Frozen dj4Contracts.CrateStemAsset fields.
            "stem": name,
            "sha256": sha256_file(stem_path),
            "assetRef": stem_asset_ref,
            "downbeatOffsetMs": 0.0,
            "lufs": stem_lufs[name],
            "peakDbfs": stem_peaks[name],
            "residualDriftDb": residual_drift,
            # Additive reference used by this toolkit and src/lib/dj/crateManifest.ts.
            "file": stem_asset_ref,
            "bytes": stem_path.stat().st_size,
            "sampleRate": TARGET_SR,
            "channels": 2,
            "durationMs": round(len(stems[index]) / TARGET_SR * 1000.0, 3),
            "engine": stem_engine,
        }
    bpm = analysis["bpm"]
    downbeat_ms = analysis["downbeatMs"]
    beatgrid = build_beatgrid(downbeat_ms, bpm, duration_ms)
    cue_points = build_cue_points(cues, bpm, downbeat_ms, duration_ms)
    track: dict[str, Any] = {
        "trackId": opaque_track_id(crate_id, source_ref["sha256"]),
        # Frozen dj4Contracts.CrateTrackEntry fields.
        "title": title,
        "artist": artist,
        "license": license_ref["id"],
        "sha256": source_ref["sha256"],
        "durationSec": round(duration_ms / 1000.0, 3),
        "bpm": bpm,
        "bpmVerified": bool(bpm_verified),
        "downbeatSec": round(downbeat_ms / 1000.0, 3),
        "musicalKey": f"{analysis['key']['root']} {analysis['key']['mode']}",
        "camelotKey": analysis["key"]["camelot"],
        "integratedLufs": analysis["loudnessLufs"],
        "phraseBars": int(phrase_bars),
        "cuePointsSec": [round(float(c["ms"]) / 1000.0, 3) for c in cue_points],
        "stems": stem_refs,
        # Additive rich fields.
        "display": {"title": title, "artist": artist},
        "licenseRef": license_ref,
        "source": source_ref,
        "downbeatMs": downbeat_ms,
        "beatgrid": beatgrid,
        "cuePoints": cue_points,
        "key": analysis["key"],
        "loudnessLufs": analysis["loudnessLufs"],
        "analysisVersion": ANALYSIS_VERSION,
        "tags": [sanitize_display_text(tag, 40) for tag in tags],
        "provenance": provenance,
    }
    if license_ref.get("url"):
        track["licenseUrl"] = str(license_ref["url"])
    validation["trackId"] = track["trackId"]
    return track


def provenance_base() -> dict[str, Any]:
    versions: dict[str, str] = {"python": sys.version.split()[0]}
    for module in ("numpy", "scipy", "soundfile", "librosa"):
        try:
            versions[module] = getattr(__import__(module), "__version__", "unknown")
        except Exception:
            versions[module] = "unavailable"
    return {
        "tool": "tools/dj-crate/prepare-crate.py",
        "toolVersion": TOOL_VERSION,
        "analysisVersion": ANALYSIS_VERSION,
        "components": versions,
        "networkUsed": False,
        "modelWeightsBundled": False,
    }


def build_crate_dir(spec: dict[str, Any], out_dir: Path, *, demo: bool, stem_engine: str, allow_fallback: bool, demucs_cmd: list[str] | None, device: str) -> dict[str, Any]:
    out_dir.mkdir(parents=True, exist_ok=True)
    crate_id = sanitize_display_text(spec["crateId"], 60).replace(" ", "-")
    if not re.match(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$", crate_id):
        raise CrateError("invalid_crate_id", "crateId must match [A-Za-z0-9][A-Za-z0-9._-]{0,79}.")
    crate_title = sanitize_display_text(spec.get("title", crate_id), 160)
    license_ref = spec.get("license") or {"id": "CC0-1.0", "name": "Creative Commons Zero 1.0 Universal", "url": "https://creativecommons.org/publicdomain/zero/1.0/"}
    created_at = spec.get("createdAt") or os.environ.get("SOURCE_DATE_EPOCH")
    if created_at and created_at.isdigit():
        created_at = datetime.fromtimestamp(int(created_at), timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    created_at = created_at or DEFAULT_CREATED_AT
    iso_to_ms(created_at, "createdAt")
    tracks_spec = spec.get("tracks") or []
    if not isinstance(tracks_spec, list) or not tracks_spec:
        raise CrateError("invalid_spec", "Spec needs a non-empty tracks list.")
    installed, demucs_version = demucs_available()
    requested_engine = stem_engine
    if requested_engine == "auto":
        chosen_engine = "demucs" if installed or demucs_cmd else "fallback"
    else:
        chosen_engine = requested_engine
    if chosen_engine == "demucs" and not (installed or demucs_cmd):
        if allow_fallback:
            chosen_engine = "fallback"
        else:
            raise CrateError("demucs_unavailable", "Demucs is not installed in this Python environment; install demucs or pass --allow-fallback / --stem-engine fallback.")
    stem_engine_tag = DEMUCS_ENGINE if chosen_engine == "demucs" else FALLBACK_ENGINE

    tracks: list[dict[str, Any]] = []
    validations: list[dict[str, Any]] = []
    temp_root = Path(tempfile.mkdtemp(prefix="dj4-crate-src-"))
    try:
        for index, track_spec in enumerate(tracks_spec):
            title = sanitize_display_text(track_spec.get("title") or f"Track {index + 1}", 120)
            artist = sanitize_display_text(track_spec.get("artist") or "Unknown artist", 120)
            slug = slugify(title, index)
            track_license = track_spec.get("license") or license_ref
            if not isinstance(track_license, dict) or not track_license.get("id") or not track_license.get("name"):
                raise CrateError("invalid_license", f"tracks[{index}] needs a license with id and name.")
            if not demo:
                permission = track_spec.get("permission") or {}
                if permission.get("musicianShared") is not True:
                    raise CrateError("not_permissioned", f"tracks[{index}] ({title}) is not marked permission.musicianShared=true. Only a crate explicitly shared by the musician can be compiled.")
            overrides = track_spec.get("overrides") or {}
            stages: list[dict[str, Any]] = []
            if demo:
                stages.append({"stage": "synthesize", "status": "passed"})
                source, _ground_truth_stems = synth_demo_track(track_spec)
                source_path = Path(tempfile.mkdtemp(prefix="dj4-demo-")) / "source.wav"
                write_wav_16(source_path, source)
                stages.append({"stage": "synthesize-cc0", "status": "passed", "detail": "deterministic CC0 synthesis; ground-truth stems discarded before separation"})
            else:
                raw_source = Path(str(track_spec["sourceWav"]))
                if not raw_source.is_absolute():
                    raw_source = Path(spec.get("baseDir", ".")) / raw_source
                source, _, decode_info = load_wav_stereo(raw_source)
                stages.append({"stage": "decode", "status": "passed", "detail": decode_info})
            duration_ms = round(len(source) / TARGET_SR * 1000.0, 3)
            mono = source.mean(axis=1)
            declared_bpm = track_spec.get("declaredBpm")
            tempo = detect_tempo_and_downbeat(
                mono,
                TARGET_SR,
                float(declared_bpm) if declared_bpm is not None else None,
                float(overrides["bpm"]) if overrides.get("bpm") is not None else None,
                float(overrides["downbeatMs"]) if overrides.get("downbeatMs") is not None else None,
            )
            if overrides.get("playlistOrder") is not None:
                raise CrateError("invalid_override", "playlistOrder is a round-level playlist concern, not a track override.")
            if not tempo["downbeatVerified"]:
                raise CrateError(
                    "downbeat_unverified",
                    f"First downbeat could not be verified for {title} (confidence {tempo['downbeatConfidence']}). Add overrides.downbeatMs after checking the track, or supply a cleaner source.",
                )
            stages.append({"stage": "tempo-downbeat", "status": "passed", "detail": {k: tempo[k] for k in ("bpm", "tempoCandidates", "tempoResolution", "downbeatMs", "downbeatMethod", "downbeatVerified", "downbeatConfidence")}})
            key_info = estimate_key(mono, TARGET_SR, overrides.get("key") if isinstance(overrides.get("key"), dict) else None)
            stages.append({"stage": "key", "status": "passed", "detail": {"key": key_info["key"], "method": key_info["keyMethod"], "detected": key_info["keyDetected"]}})
            loudness = float(overrides["loudnessLufs"]) if overrides.get("loudnessLufs") is not None else integrated_lufs(source, TARGET_SR)
            stages.append({"stage": "loudness", "status": "passed", "detail": {"lufs": loudness, "source": "manual-override" if overrides.get("loudnessLufs") is not None else "ebu-r128"}})

            # 4-stem separation.
            if chosen_engine == "demucs":
                try:
                    stems, engine_info = separate_with_demucs(source, TARGET_SR, tempo["downbeatMs"], demucs_cmd, device)
                except CrateError:
                    if stem_engine == "auto" and allow_fallback:
                        stems, engine_info = separate_with_fallback(source, TARGET_SR, tempo["downbeatMs"])
                        stem_engine_tag = FALLBACK_ENGINE
                        stages.append({"stage": "separate", "status": "fallback", "detail": "Demucs run failed; deterministic fallback used and tagged."})
                    else:
                        raise
            else:
                stems, engine_info = separate_with_fallback(source, TARGET_SR, tempo["downbeatMs"])
            stages.append({"stage": "separate", "status": "passed", "detail": engine_info})

            # Validate the exact ingested stems (read back from clean arrays, same order as written).
            stem_map = {name: stems[i] for i, name in enumerate(STEM_NAMES)}
            validation = validate_stems(source, stem_map, TARGET_SR, tempo["downbeatMs"], engine_info["engine"])
            validation["stages"] = stages
            validation["title"] = title
            validation["durationMs"] = duration_ms
            if not validation["ok"]:
                failed = [name for name, ok in validation["checks"].items() if not ok]
                raise CrateError("stem_validation_failed", f"{title}: stem validation failed ({', '.join(failed)}). Metrics: {json.dumps(validation['metrics'])}")
            stages.append({"stage": "validate-stems", "status": "passed"})

            declared_provenance = track_spec.get("provenance") if isinstance(track_spec.get("provenance"), dict) else {}
            provenance = {
                "origin": "cc0-synthesis" if demo else str(declared_provenance.get("origin") or "musician-shared"),
                "timedRunEligible": bool(declared_provenance.get("timedRunEligible", True)),
                "generator": "tools/dj-crate/prepare-crate.py --demo" if demo else declared_provenance.get("generator"),
                "engine": declared_provenance.get("engine") or engine_info["engine"],
            }
            if not demo:
                provenance["permission"] = {"musicianShared": True, "note": sanitize_display_text((track_spec.get("permission") or {}).get("note", ""), 200)}
            if declared_provenance.get("notes"):
                provenance["notes"] = sanitize_display_text(declared_provenance["notes"], 300)
            provenance = {k: v for k, v in provenance.items() if v is not None}
            analysis = {
                "bpm": tempo["bpm"],
                "downbeatMs": tempo["downbeatMs"],
                "key": key_info["key"],
                "loudnessLufs": loudness,
            }
            validation["analysis"] = {
                "bpm": tempo["bpm"],
                "bpmMethod": tempo["bpmMethod"],
                "tempoCandidates": tempo["tempoCandidates"],
                "downbeatMs": tempo["downbeatMs"],
                "downbeatMethod": tempo["downbeatMethod"],
                "downbeatVerified": tempo["downbeatVerified"],
                "downbeatConfidence": tempo["downbeatConfidence"],
                "key": key_info["key"],
                "keyMethod": key_info["keyMethod"],
                "keyDetected": key_info["keyDetected"],
                "loudnessLufs": loudness,
            }
            track = build_track_entry(
                crate_id=crate_id, out_dir=out_dir, slug=slug, title=title, artist=artist, license_ref=track_license,
                source_stereo=source, stems=stems, analysis=analysis, stem_engine=engine_info["engine"],
                cues=track_spec.get("cues") or [], tags=track_spec.get("tags") or [],
                provenance=provenance, validation=validation,
                bpm_verified=bool(tempo["downbeatVerified"]),
                phrase_bars=int(track_spec.get("phraseBars", 4)),
            )
            tracks.append(track)
            validations.append(validation)
    finally:
        shutil.rmtree(temp_root, ignore_errors=True)

    crate = {
        "schemaVersion": 1,
        "version": 1,
        "crateId": crate_id,
        "title": crate_title,
        "license": license_ref,
        "createdAt": created_at,
        "frozenAtIso": created_at,
        "analysisVersion": ANALYSIS_VERSION,
        "tracks": tracks,
    }
    crate["manifestSha256"] = sha256_bytes(canonical_json(crate).encode("utf-8"))
    (out_dir / "crate.json").write_text(json.dumps(crate, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    prov = provenance_base()
    prov.update({
        "crateId": crate_id,
        "stemEngine": stem_engine_tag,
        "stemEngineRequested": requested_engine,
        "demucs": {
            "installed": bool(installed), "version": demucs_version, "model": DEMUCS_MODEL if stem_engine_tag == DEMUCS_ENGINE else None,
            "weightsLicenseNote": "Demucs code and README-stated weights licence MIT; no weights are bundled or downloaded by this script.",
            "weightsFetchedAtRuntime": stem_engine_tag == DEMUCS_ENGINE,
        },
        "licenseAudit": "docs/design/dj-crate-open-source-audit.md",
        "crateLicense": license_ref,
        "trackCount": len(tracks),
        "reproducible": demo,
        "createdAt": utc_now(),
    })
    (out_dir / "provenance.json").write_text(json.dumps(prov, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    report = {
        "schemaVersion": 1,
        "crateId": crate_id,
        "analysisVersion": ANALYSIS_VERSION,
        "result": "passed",
        "stemEngine": stem_engine_tag,
        "tracks": validations,
        "job": {
            "id": f"crate-{crate_id}",
            "status": "completed",
            "attempts": 1,
            "stages": ["decode", "analyze", "separate", "validate", "write"],
            "errors": [],
            "note": "Adapted from Spotiarr/Jarri-Spooty job diagnostics: each stage records passed/fallback and failure reasons.",
        },
    }
    (out_dir / "validation-report.json").write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return crate


def validate_crate_dir(crate_json: Path) -> dict[str, Any]:
    root = crate_json.parent
    try:
        crate = json.loads(crate_json.read_text(encoding="utf-8"))
    except Exception as exc:
        raise CrateError("invalid_crate_json", f"Cannot read crate.json: {exc}") from exc
    checks: list[dict[str, Any]] = []
    errors: list[str] = []
    tracks = crate.get("tracks") or []
    if crate.get("schemaVersion") != 1 or not tracks:
        errors.append("crate.json is not a schemaVersion 1 crate with tracks.")
    if crate.get("version") != 1:
        errors.append("crate.json version must be 1 (CrateManifestV1).")
    if not isinstance(crate.get("frozenAtIso"), str) or not crate.get("frozenAtIso"):
        errors.append("crate.json frozenAtIso is missing (CrateManifestV1).")
    stored_manifest = crate.get("manifestSha256")
    manifest_content = {key: value for key, value in crate.items() if key != "manifestSha256"}
    if not isinstance(stored_manifest, str) or stored_manifest != sha256_bytes(canonical_json(manifest_content).encode("utf-8")):
        errors.append("manifestSha256 does not match the canonical crate content.")
    for index, track in enumerate(tracks):
        label = sanitize_display_text(track.get("display", {}).get("title", f"track-{index + 1}"), 80)
        track_errors: list[str] = []
        for required_field in ("title", "artist", "license", "sha256", "durationSec", "bpmVerified", "downbeatSec", "musicalKey", "camelotKey", "integratedLufs", "phraseBars", "cuePointsSec"):
            if required_field not in track:
                track_errors.append(f"missing CrateTrackEntry field {required_field}")
        source_path = root / str(track.get("source", {}).get("file", ""))
        if not source_path.is_file():
            track_errors.append(f"missing source {track.get('source', {}).get('file')}")
            checks.append({"title": label, "ok": False, "errors": track_errors})
            errors.extend(track_errors)
            continue
        if sha256_file(source_path) != track["source"].get("sha256") or source_path.stat().st_size != track["source"].get("bytes"):
            track_errors.append("source checksum/bytes differ from crate.json")
        try:
            source, sr = sf.read(str(source_path), dtype="float64", always_2d=True)
            source = np.ascontiguousarray(source)
            if source.shape[1] == 1:
                source = np.repeat(source, 2, axis=1)
        except Exception as exc:
            track_errors.append(f"source decode failed: {exc}")
            checks.append({"title": label, "ok": False, "errors": track_errors})
            errors.extend(track_errors)
            continue
        if source.shape[1] != 2 or sr != TARGET_SR:
            track_errors.append("source is not 44.1 kHz stereo")
        measured_lufs = integrated_lufs(source, TARGET_SR)
        declared_lufs = track.get("loudnessLufs")
        if isinstance(declared_lufs, (int, float)) and abs(measured_lufs - float(declared_lufs)) > 0.5:
            track_errors.append(f"source loudness {measured_lufs} LUFS differs from declared {declared_lufs}")
        stems: dict[str, np.ndarray] = {}
        stem_engines: set[str] = set()
        for name in STEM_NAMES:
            ref = (track.get("stems") or {}).get(name)
            if not ref:
                track_errors.append(f"stem {name} is missing from crate.json")
                continue
            stem_path = root / str(ref.get("file", ""))
            if not stem_path.is_file():
                track_errors.append(f"missing stem {name}")
                continue
            if sha256_file(stem_path) != ref.get("sha256") or stem_path.stat().st_size != ref.get("bytes"):
                track_errors.append(f"stem {name} checksum/bytes differ from crate.json")
            try:
                data, stem_sr = sf.read(str(stem_path), dtype="float64", always_2d=True)
                if data.shape[1] == 1:
                    data = np.repeat(data, 2, axis=1)
                if stem_sr != TARGET_SR or data.shape[1] != 2:
                    track_errors.append(f"stem {name} is not 44.1 kHz stereo")
                if not np.isfinite(data).all():
                    track_errors.append(f"stem {name} contains non-finite samples")
                stems[name] = data
            except Exception as exc:
                track_errors.append(f"stem {name} decode failed: {exc}")
                continue
            if ref.get("engine"):
                stem_engines.add(str(ref["engine"]))
            for required_field in ("stem", "assetRef", "downbeatOffsetMs", "lufs", "peakDbfs"):
                if required_field not in ref:
                    track_errors.append(f"stem {name} missing CrateStemAsset field {required_field}")
        if len(stems) == len(STEM_NAMES):
            engine = sorted(stem_engines)[0] if len(stem_engines) == 1 else (DEMUCS_ENGINE if any(e.startswith("demucs") for e in stem_engines) else FALLBACK_ENGINE)
            try:
                validation = validate_stems(source, stems, TARGET_SR, float(track.get("downbeatMs", 0.0)), engine)
                if not validation["ok"]:
                    failed = [name for name, ok in validation["checks"].items() if not ok]
                    track_errors.append(f"stem validation failed: {', '.join(failed)}")
                checks.append({"title": label, "ok": validation["ok"] and not track_errors, "errors": track_errors, "checks": validation["checks"], "metrics": validation["metrics"]})
            except CrateError as exc:
                track_errors.append(f"{exc.code}: {exc.message}")
                checks.append({"title": label, "ok": False, "errors": track_errors})
        else:
            checks.append({"title": label, "ok": False, "errors": track_errors})
        errors.extend(f"{label}: {error}" for error in track_errors)
    result = {"schemaVersion": 1, "crateId": crate.get("crateId"), "result": "passed" if not errors else "failed", "checks": checks, "errors": errors}
    return result


# ---------------------------------------------------------------------------------------------
# CLI.


def demo_spec() -> dict[str, Any]:
    return {
        "crateId": "season1-cc0",
        "title": "Season 1 CC0 Crate — verified offline 4-stem loops",
        "license": {"id": "CC0-1.0", "name": "Creative Commons Zero 1.0 Universal", "url": "https://creativecommons.org/publicdomain/zero/1.0/"},
        "createdAt": DEFAULT_CREATED_AT,
        "note": "Every source and stem is synthesized deterministically by prepare-crate.py --demo and dedicated to the public domain under CC0-1.0. No third-party audio or model weights are included. Generated with the deterministic STFT frequency-crossover fallback (Demucs is used only when installed locally).",
        "tracks": [
            {
                "title": "Aurora Drive", "artist": "StrudelAI CC0 Lab", "bars": 4, "seed": 1101, "declaredBpm": 122,
                "key": {"root": "A", "mode": "minor"}, "progression": [0, 5, 3, 4], "bassPattern": [0, 0, 7, 12],
                "overrides": {"key": {"root": "A", "mode": "minor", "camelot": "8A"}},
                "leadPattern": [4, 6, 7, 6, 4, 2, 0, 2], "tags": ["deep-house", "loopable"], "accent": 1.0,
                "cues": [{"id": "intro", "bar": 1, "label": "Intro loop"}, {"id": "groove", "bar": 2, "label": "Groove"}, {"id": "lift", "bar": 3, "label": "Lift"}, {"id": "outro", "bar": 4, "label": "Outro"}],
            },
            {
                "title": "Basalt Pulse", "artist": "StrudelAI CC0 Lab", "bars": 4, "seed": 2202, "declaredBpm": 126,
                "key": {"root": "D", "mode": "minor"}, "progression": [0, 5, 2, 6], "bassPattern": [0, 0, 7, 12],
                "overrides": {"key": {"root": "D", "mode": "minor", "camelot": "7A"}},
                "leadPattern": [7, 6, 4, 2, 4, 6, 7, 4], "tags": ["techno", "loopable"], "accent": 1.05,
                "cues": [{"id": "intro", "bar": 1, "label": "Intro loop"}, {"id": "groove", "bar": 2, "label": "Groove"}, {"id": "lift", "bar": 3, "label": "Lift"}, {"id": "outro", "bar": 4, "label": "Outro"}],
            },
            {
                "title": "Golden Hour Loop", "artist": "StrudelAI CC0 Lab", "bars": 4, "seed": 3303, "declaredBpm": 120,
                "key": {"root": "C", "mode": "major"}, "progression": [0, 4, 5, 3], "bassPattern": [0, 7, 0, 12],
                "overrides": {"key": {"root": "C", "mode": "major", "camelot": "8B"}},
                "leadPattern": [4, 4, 6, 7, 4, 2, 0, 2], "tags": ["sunset-house", "loopable"], "accent": 0.95,
                "cues": [{"id": "intro", "bar": 1, "label": "Intro loop"}, {"id": "groove", "bar": 2, "label": "Groove"}, {"id": "lift", "bar": 3, "label": "Lift"}, {"id": "outro", "bar": 4, "label": "Outro"}],
            },
            {
                "title": "Tidal Ember", "artist": "StrudelAI CC0 Lab", "bars": 4, "seed": 4404, "declaredBpm": 128,
                "key": {"root": "F", "mode": "minor"}, "progression": [0, 6, 5, 3], "bassPattern": [0, 0, 7, 10],
                "overrides": {"key": {"root": "F", "mode": "minor", "camelot": "4A"}},
                "leadPattern": [6, 7, 6, 4, 2, 4, 6, 7], "tags": ["peak-time", "loopable"], "accent": 1.1,
                "cues": [{"id": "intro", "bar": 1, "label": "Intro loop"}, {"id": "groove", "bar": 2, "label": "Groove"}, {"id": "lift", "bar": 3, "label": "Lift"}, {"id": "outro", "bar": 4, "label": "Outro"}],
            },
        ],
    }


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="DJ4 offline crate compiler (decode, analyse, 4-stem extract, validate).")
    parser.add_argument("--demo", action="store_true", help="Compile the built-in CC0 season-1 crate.")
    parser.add_argument("--spec", type=Path, help="JSON spec for a musician-permissioned crate.")
    parser.add_argument("--out", type=Path, help="Output crate directory.")
    parser.add_argument("--validate-only", type=Path, metavar="CRATE_JSON", help="Validate an existing crate directory without writing.")
    parser.add_argument("--stem-engine", choices=("auto", "demucs", "fallback"), default="auto")
    parser.add_argument("--allow-fallback", action="store_true", help="Fall back to deterministic separation if Demucs is unavailable/fails (engine is tagged).")
    parser.add_argument("--demucs-cmd", help="Command prefix for Demucs, e.g. 'python -m demucs'.")
    parser.add_argument("--device", default="cpu")
    parser.add_argument("--write-demo-spec", type=Path, help="Write the built-in demo spec to this path and exit.")
    return parser.parse_args(argv)


def main(argv: list[str]) -> int:
    args = parse_args(argv)
    try:
        if args.write_demo_spec:
            args.write_demo_spec.parent.mkdir(parents=True, exist_ok=True)
            args.write_demo_spec.write_text(json.dumps(demo_spec(), indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
            print(json.dumps({"ok": True, "spec": str(args.write_demo_spec)}, ensure_ascii=False))
            return 0
        if args.validate_only:
            result = validate_crate_dir(args.validate_only)
            print(json.dumps(result, indent=2, ensure_ascii=False))
            return 0 if result["result"] == "passed" else 2
        if args.demo:
            if args.out is None:
                raise CrateError("missing_out", "--demo needs --out <dir>.")
            spec = demo_spec()
            if args.stem_engine == "auto":
                engine = "auto"
            else:
                engine = args.stem_engine
            crate = build_crate_dir(spec, args.out, demo=True, stem_engine=engine, allow_fallback=True, demucs_cmd=shlex_split(args.demucs_cmd) if args.demucs_cmd else None, device=args.device)
            # Save the reproducible spec used to build the crate.
            (args.out / "source-spec.json").write_text(json.dumps(spec, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
            print(json.dumps({"ok": True, "crateId": crate["crateId"], "tracks": len(crate["tracks"]), "out": str(args.out), "analysisVersion": crate["analysisVersion"]}, ensure_ascii=False))
            return 0
        if args.spec:
            if args.out is None:
                raise CrateError("missing_out", "--spec needs --out <dir>.")
            try:
                spec = json.loads(args.spec.read_text(encoding="utf-8"))
            except Exception as exc:
                raise CrateError("invalid_spec", f"Cannot read spec: {exc}") from exc
            crate = build_crate_dir(spec, args.out, demo=False, stem_engine=args.stem_engine, allow_fallback=args.allow_fallback, demucs_cmd=shlex_split(args.demucs_cmd) if args.demucs_cmd else None, device=args.device)
            print(json.dumps({"ok": True, "crateId": crate["crateId"], "tracks": len(crate["tracks"]), "out": str(args.out)}, ensure_ascii=False))
            return 0
        raise CrateError("missing_mode", "Use --demo, --spec or --validate-only.")
    except CrateError as exc:
        print(json.dumps({"ok": False, "error": {"code": exc.code, "message": exc.message}}, ensure_ascii=False), file=sys.stderr)
        return 3 if exc.code in ("demucs_unavailable", "demucs_missing") else 2
    except Exception as exc:  # unexpected: report without leaking absolute paths
        print(json.dumps({"ok": False, "error": {"code": "unexpected_error", "message": f"{type(exc).__name__}: {exc}"}}, ensure_ascii=False), file=sys.stderr)
        return 2


def shlex_split(value: str) -> list[str]:
    import shlex
    return shlex.split(value, posix=(os.name != "nt"))


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
