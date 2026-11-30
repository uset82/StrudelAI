#!/usr/bin/env python3
"""
describe_audio.py — Route an audio file through an audio-capable OpenRouter model
and print a structured description with audio_tokens reporting and silence guards.

Adapted from uset82/claude-audio-listening-skill and hardened for StrudelAI QA:
  - Defaults to google/gemini-2.5-flash (verified on silence, pure tone, and DJ mix controls)
  - Adds --qa objective music/DJ evaluation prompt
  - Short-circuits on digital silence (via ffmpeg volumedetect) unless --force-relay is set
  - Auto-discovers Windows ffmpeg/ffprobe (PATH, WinGet, Scoop, Chocolatey)
  - Silently discovers OPENROUTER_API_KEY from env, AUDIO_LISTENING_CONFIG, or repo .env.local
  - Never prints raw or partial API keys (--check-key redacts the entire value)
"""

from __future__ import annotations

import argparse
import base64
import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
from pathlib import Path

from _ffmpeg_env import detect_volume_stats, is_digital_silence, require_binary

OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions"
OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models"

# Empirically verified on StrudelAI ground-truth fixtures (silence, 440 Hz sine, DJ crossfade).
DEFAULT_MODEL = "google/gemini-2.5-flash"
CROSS_CHECK_PARTNER = "openai/gpt-audio-mini"

DEFAULT_AUDIO_MODELS = [
    "google/gemini-2.5-flash",
    "openai/gpt-audio-mini",
    "google/gemini-2.5-pro",
    "google/gemini-3-flash-preview",
]
MODELS_ENV = "OPENROUTER_AUDIO_MODELS"
MAX_CHUNK_BYTES = 5 * 1024 * 1024
SAFETY_MARGIN = 0.92
MP3_REENCODE_BITRATE = "192k"
SHRINK_BITRATE = "64k"
MIN_CHUNK_BYTES = 50 * 1024
SUPPORTED_DIRECT = {".mp3"}
SUPPORTED_CONVERT = {".wav", ".flac", ".m4a", ".aac", ".ogg", ".opus", ".webm", ".aiff"}

DEFAULT_PROMPT = """You are listening to a piece of audio. Describe what you actually hear \
accurately and specifically for an engineer who cannot hear the file directly.

Capture, where present:
- Genre, stylistic cues, and instrumentation by timbre (drums, bass, synth/guitar, voice, FX)
- Tempo/groove feel (whether it swings, drives, drags, or sounds mechanical/robotic)
- Harmonic/tonal character (key feel, chords, bass movement, dissonance, clutter)
- Mix balance and production quality (headroom, muddiness, harshness, stereo space)
- Structural movement and transitions with rough timestamps
- Vocals/lyrics only if clearly present; do not invent lyrics or instruments

If the clip is silent or a simple test tone, state that literally in one sentence and do not invent music."""

QA_PROMPT = """You are performing objective audio QA on a studio render or DJ capture.
Be strictly literal. NEVER invent instruments, vocals, transitions, or artifacts you do not clearly hear.
If the audio is silent, answer ONLY: SILENT.
If the audio is a simple test tone or click track, say so plainly.

Otherwise provide a concise structured report with:
1. Chronological timeline (rough timestamps: what enters, changes, or fades out)
2. Genre and musicality assessment (does it match a coherent style, or sound robotic/repetitive/random/cluttered?)
3. Role & mix balance (drums/kick/snare/hats, bass weight vs muddiness, melody/chords clarity, FX)
4. Technical artifacts (clipping, harsh distortion, clicks/pops, dropouts, beat flamming/drift, or none heard)"""

CONFIG_ENV = "AUDIO_LISTENING_CONFIG"
SKILL_ROOT = Path(__file__).resolve().parent.parent


def _repo_root_candidates() -> list[Path]:
    """Walk upward from the skill directory to find a repo-local .env.local if present."""
    candidates: list[Path] = []
    for parent in SKILL_ROOT.parents:
        env_local = parent / ".env.local"
        if env_local.is_file():
            candidates.append(env_local)
            break
    cwd_env_local = Path.cwd() / ".env.local"
    if cwd_env_local.is_file() and cwd_env_local not in candidates:
        candidates.append(cwd_env_local)
    return candidates


def _config_candidates() -> list[Path]:
    paths: list[Path] = []
    explicit = os.environ.get(CONFIG_ENV)
    if explicit:
        paths.append(Path(explicit).expanduser())
    paths += [
        SKILL_ROOT / "config.json",
        SKILL_ROOT / ".env",
        *_repo_root_candidates(),
        Path.home() / ".config" / "audio-listening" / "config.json",
        Path.home() / ".config" / "openrouter" / "key",
    ]
    return paths


def _key_from_file(path: Path) -> str | None:
    try:
        text = path.read_text(encoding="utf-8").strip()
    except OSError:
        return None
    if not text:
        return None
    if text.startswith("{"):
        try:
            data = json.loads(text)
        except json.JSONDecodeError:
            return None
        for k in ("openrouter_api_key", "OPENROUTER_API_KEY", "api_key", "key"):
            if data.get(k):
                return str(data[k]).strip()
        return None
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        if "=" in line:
            name, _, value = line.partition("=")
            if name.strip() in ("OPENROUTER_API_KEY", "openrouter_api_key"):
                cleaned = value.strip().strip('"').strip("'")
                if cleaned:
                    return cleaned
        elif line.startswith("sk-or-"):
            return line
    return None


def resolve_api_key() -> tuple[str, str]:
    """Return (api_key, source_description) without ever logging the key value."""
    env = os.environ.get("OPENROUTER_API_KEY")
    if env and env.strip():
        return env.strip(), "OPENROUTER_API_KEY"
    candidates = _config_candidates()
    for path in candidates:
        key = _key_from_file(path)
        if key:
            return key, str(path)
    searched = "\n".join(f"  - {p}" for p in candidates)
    raise RuntimeError(
        "No OpenRouter API key found.\n"
        f"Looked in $OPENROUTER_API_KEY and:\n{searched}\n"
        "Set OPENROUTER_API_KEY in .env.local or ~/.config/audio-listening/config.json.\n"
        "look_at_audio.py requires no API key and still works offline."
    )


def available_models() -> list[str]:
    configured = os.environ.get(MODELS_ENV, "")
    models = [m.strip() for m in configured.split(",") if m.strip()]
    return models or DEFAULT_AUDIO_MODELS


def _run(cmd: list[str]) -> str:
    try:
        out = subprocess.run(cmd, capture_output=True, text=True, check=True)
        return out.stdout
    except subprocess.CalledProcessError as e:
        sys.exit(f"command failed: {' '.join(cmd)}\n{e.stderr}")
    except FileNotFoundError:
        sys.exit(f"binary not found: {cmd[0]} — install ffmpeg")


def get_duration_seconds(path: Path, ffprobe: str) -> float:
    out = _run([ffprobe, "-v", "error", "-show_entries", "format=duration",
                "-of", "default=noprint_wrappers=1:nokey=1", str(path)])
    return float(out.strip())


def convert_to_mp3(src: Path, dst: Path, ffmpeg: str) -> None:
    _run([ffmpeg, "-y", "-i", str(src), "-vn",
          "-c:a", "libmp3lame", "-b:a", MP3_REENCODE_BITRATE, str(dst)])


def shrink_mp3(src: Path, dst: Path, ffmpeg: str, max_seconds: float | None = None) -> None:
    cmd = [ffmpeg, "-y", "-i", str(src)]
    if max_seconds:
        cmd += ["-t", str(max_seconds)]
    cmd += ["-vn", "-c:a", "libmp3lame", "-b:a", SHRINK_BITRATE,
            "-ac", "1", "-ar", "24000", str(dst)]
    _run(cmd)


def split_mp3(src: Path, chunk_seconds: float, out_dir: Path, ffmpeg: str) -> list[Path]:
    pattern = str(out_dir / "chunk_%03d.mp3")
    _run([
        ffmpeg, "-y", "-i", str(src),
        "-f", "segment",
        "-segment_time", f"{chunk_seconds:.2f}",
        "-c", "copy",
        "-reset_timestamps", "1",
        pattern,
    ])
    keep: list[Path] = []
    for c in sorted(out_dir.glob("chunk_*.mp3")):
        if c.stat().st_size >= MIN_CHUNK_BYTES:
            keep.append(c)
        else:
            print(f"discarding tiny tail chunk {c.name} ({c.stat().st_size} bytes)", file=sys.stderr)
            c.unlink()
    return keep


def plan_chunks(mp3_path: Path, ffmpeg: str, ffprobe: str) -> tuple[list[Path], list[tuple[float, float]], Path | None]:
    size = mp3_path.stat().st_size
    duration = get_duration_seconds(mp3_path, ffprobe)
    if size <= MAX_CHUNK_BYTES:
        return [mp3_path], [(0.0, duration)], None

    bytes_per_sec = size / duration
    target_bytes_per_chunk = MAX_CHUNK_BYTES * SAFETY_MARGIN
    chunk_seconds = target_bytes_per_chunk / bytes_per_sec
    n_chunks = math.ceil(duration / chunk_seconds)
    chunk_seconds = duration / n_chunks

    tmp = Path(tempfile.mkdtemp(prefix="audio_chunks_"))
    chunks = split_mp3(mp3_path, chunk_seconds, tmp, ffmpeg)
    spans = [(i * chunk_seconds, min((i + 1) * chunk_seconds, duration)) for i in range(len(chunks))]
    return chunks, spans, tmp


def describe_chunk(chunk_path: Path, prompt: str, api_key: str, model: str,
                   chunk_label: str | None = None, timeout: int = 180,
                   max_tokens: int = 3000,
                   ignore_providers: list[str] | None = None) -> str:
    with open(chunk_path, "rb") as f:
        b64 = base64.b64encode(f.read()).decode("ascii")

    full_prompt = f"[{chunk_label}]\n\n{prompt}" if chunk_label else prompt
    payload: dict[str, object] = {
        "model": model,
        "max_tokens": max_tokens,
        "messages": [{
            "role": "user",
            "content": [
                {"type": "text", "text": full_prompt},
                {"type": "input_audio", "input_audio": {"data": b64, "format": "mp3"}},
            ],
        }],
    }
    if ignore_providers:
        payload["provider"] = {"ignore": ignore_providers}

    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        OPENROUTER_URL,
        data=body,
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "X-Title": "strudelai-audio-listening",
        },
        method="POST",
    )

    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        err_body = e.read().decode("utf-8", errors="replace")
        return f"_[chunk failed: HTTP {e.code}: {err_body[:300]}]_"
    except urllib.error.URLError as e:
        return f"_[chunk failed: network error: {e}]_"

    usage = data.get("usage") or {}
    audio_tokens = (usage.get("prompt_tokens_details") or {}).get("audio_tokens")
    provider = data.get("provider") or "unknown provider"
    prompt_tokens = usage.get("prompt_tokens")
    via = f"{model} via {provider}"
    if audio_tokens == 0:
        print(
            f"_{via}: provider reported 0 audio tokens (prompt_tokens {prompt_tokens}) "
            "— unverified; verify against look_at_audio.py_",
            file=sys.stderr,
            flush=True,
        )
    elif audio_tokens:
        print(
            f"_{via}: {audio_tokens} audio tokens ingested ({prompt_tokens} prompt tokens)_",
            file=sys.stderr,
            flush=True,
        )

    try:
        content = data["choices"][0]["message"]["content"]
        if not (content or "").strip():
            fr = data["choices"][0].get("finish_reason")
            if fr == "length":
                return (
                    f"_[empty response from {via}: exhausted --max-tokens ({max_tokens}) "
                    "on reasoning. Retry with a higher --max-tokens]_"
                )
            return (
                f"_[empty response from {via} (finish_reason={fr}). Retry or pass "
                f"--ignore-providers '{provider}']_"
            )
        if audio_tokens == 0:
            content = (
                f"> _Unverified: {provider} reported 0 audio tokens. Cross-check against "
                "look_at_audio.py before trusting._\n\n" + content
            )
        return content
    except (KeyError, IndexError, TypeError):
        return f"_[chunk failed: unexpected response shape: {json.dumps(data)[:300]}]_"


def fmt_time(seconds: float) -> str:
    m, s = divmod(int(seconds), 60)
    return f"{m}:{s:02d}"


def live_audio_models() -> list[str]:
    req = urllib.request.Request(
        OPENROUTER_MODELS_URL,
        headers={"User-Agent": "strudelai-audio-listening/1"},
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        data = json.loads(resp.read().decode("utf-8"))["data"]
    priced, unpriced = [], []
    for m in data:
        mods = m.get("architecture", {}).get("input_modalities", []) or []
        if "audio" not in mods:
            continue
        pr = m.get("pricing", {}) or {}
        audio_price = pr.get("input_audio") or pr.get("audio")
        line = (f"{m['id']}  (in {pr.get('prompt')} / out {pr.get('completion')}"
                f" / audio {audio_price})")
        (priced if audio_price else unpriced).append(line)
    out = ["# claims audio input, lists a separate audio rate:"]
    out += sorted(priced)
    out += ["", "# claims audio input, no separate audio rate:"]
    out += sorted(unpriced)
    return out


def check_openrouter_reachable() -> tuple[bool, str]:
    try:
        req = urllib.request.Request(
            OPENROUTER_MODELS_URL,
            headers={"User-Agent": "strudelai-audio-listening-preflight/1"},
        )
        with urllib.request.urlopen(req, timeout=5):
            return True, ""
    except urllib.error.HTTPError:
        return True, ""
    except (urllib.error.URLError, OSError) as e:
        return False, str(e)


def describe_audio(
    audio: Path,
    prompt: str = DEFAULT_PROMPT,
    prompt_suffix: str | None = None,
    model: str = DEFAULT_MODEL,
    preflight: bool = True,
    max_seconds: float | None = None,
    shrink: bool = False,
    cross_check: str | None = None,
    timeout: int = 180,
    max_tokens: int = 3000,
    out_path: Path | None = None,
    ignore_providers: list[str] | None = None,
    force_relay: bool = False,
) -> str:
    if not audio.is_file():
        raise FileNotFoundError(f"file not found: {audio}")

    ffmpeg = require_binary("ffmpeg")
    ffprobe = require_binary("ffprobe")

    if not force_relay:
        mean_db, max_db = detect_volume_stats(audio, ffmpeg)
        if is_digital_silence(max_db):
            dur = get_duration_seconds(audio, ffprobe)
            msg = (
                f"# {audio.name}\n\n"
                f"_total {fmt_time(dur)} · local silence pre-check (max_volume={max_db} dB, mean_volume={mean_db} dB)_\n\n"
                "## description\n\n"
                "SILENT — digital silence detected locally via ffmpeg; OpenRouter relay skipped to prevent confabulation. "
                "Pass `--force-relay` to override.\n"
            )
            if out_path:
                out_path.write_text(msg, encoding="utf-8")
            return msg

    api_key, _source = resolve_api_key()

    if preflight:
        ok, err = check_openrouter_reachable()
        if not ok:
            raise RuntimeError(f"Cannot reach openrouter.ai ({err}). look_at_audio.py still works offline.")

    if prompt_suffix:
        prompt = prompt + "\n\n" + prompt_suffix

    suffix = audio.suffix.lower()
    convert_temp = None
    if suffix in SUPPORTED_DIRECT:
        mp3_path = audio
    elif suffix in SUPPORTED_CONVERT:
        convert_temp = Path(tempfile.mkdtemp(prefix="audio_convert_"))
        mp3_path = convert_temp / (audio.stem + ".mp3")
        print(f"converting {suffix} -> mp3...", file=sys.stderr)
        convert_to_mp3(audio, mp3_path, ffmpeg)
    else:
        supported = sorted(SUPPORTED_DIRECT | SUPPORTED_CONVERT)
        raise ValueError(f"unsupported format {suffix}. supported: {supported}")

    if shrink or max_seconds:
        shrink_temp = Path(tempfile.mkdtemp(prefix="audio_shrink_"))
        small = shrink_temp / (audio.stem + ".small.mp3")
        note = f"shrinking to {SHRINK_BITRATE} mono"
        if max_seconds:
            note += f", first {max_seconds:g}s"
        print(note + "...", file=sys.stderr, flush=True)
        shrink_mp3(mp3_path, small, ffmpeg, max_seconds)
        if convert_temp:
            shutil.rmtree(convert_temp, ignore_errors=True)
        convert_temp = shrink_temp
        mp3_path = small

    chunks, spans, chunk_tmp = plan_chunks(mp3_path, ffmpeg, ffprobe)
    n = len(chunks)
    duration = spans[-1][1] if spans else 0.0
    lines = [
        f"# {audio.name}",
        "",
        f"_total {fmt_time(duration)} · {n} chunk{'s' if n != 1 else ''} "
        f"sent to {model}{' + ' + cross_check if cross_check else ''}_",
        "",
    ]

    def emit(new_lines: list[str]) -> None:
        lines.extend(new_lines)
        if out_path:
            out_path.write_text("\n".join(lines).rstrip() + "\n", encoding="utf-8")

    emit([])
    models = [model] + ([cross_check] if cross_check else [])

    try:
        for i, (chunk, (start, end)) in enumerate(zip(chunks, spans), 1):
            label = f"chunk {i}/{n}, {fmt_time(start)}–{fmt_time(end)}" if n > 1 else None
            emit([f"## {label or 'description'}", ""])
            for mdl in models:
                if len(models) > 1:
                    emit([f"### {mdl}", ""])
                print(f"_calling {mdl}..._", file=sys.stderr, flush=True)
                description = describe_chunk(
                    chunk, prompt, api_key, mdl, label,
                    timeout=timeout, max_tokens=max_tokens,
                    ignore_providers=ignore_providers,
                )
                emit([description.strip(), ""])
    finally:
        if chunk_tmp and chunk_tmp.exists():
            shutil.rmtree(chunk_tmp, ignore_errors=True)
        if convert_temp and convert_temp.exists():
            shutil.rmtree(convert_temp, ignore_errors=True)

    return "\n".join(lines).rstrip() + "\n"


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("audio", type=Path, nargs="?", help="path to audio file")
    ap.add_argument("--model", default=DEFAULT_MODEL,
                    help=f"OpenRouter model id (default: {DEFAULT_MODEL})")
    ap.add_argument("--cross-check", nargs="?", const=CROSS_CHECK_PARTNER,
                    default=None, metavar="MODEL",
                    help=f"also describe with a second model (default partner: {CROSS_CHECK_PARTNER})")
    ap.add_argument("--qa", action="store_true",
                    help="use objective literal Strudel/DJ QA prompt instead of prose prompt")
    ap.add_argument("--force-relay", action="store_true",
                    help="send to OpenRouter even when ffmpeg detects digital silence")
    ap.add_argument("--max-seconds", type=float, default=None,
                    help="only describe the first N seconds")
    ap.add_argument("--shrink", action="store_true",
                    help=f"re-encode to {SHRINK_BITRATE} mono 24kHz before sending")
    ap.add_argument("--out", type=Path, default=None,
                    help="write markdown incrementally to this path")
    ap.add_argument("--timeout", type=int, default=180,
                    help="per-request HTTP timeout in seconds (default: 180)")
    ap.add_argument("--max-tokens", type=int, default=3000,
                    help="cap on reasoning + description per chunk (default: 3000)")
    ap.add_argument("--ignore-providers", default=None, metavar="NAMES",
                    help="comma-separated OpenRouter providers to skip")
    ap.add_argument("--check-key", action="store_true",
                    help="report whether an OpenRouter key is configured (value redacted) and exit")
    ap.add_argument("--list-models", action="store_true",
                    help=f"print configured models from {MODELS_ENV} and exit")
    ap.add_argument("--list-live-models", action="store_true",
                    help="query OpenRouter for live audio-capable models")
    ap.add_argument("--prompt", default=None,
                    help="override the description prompt")
    ap.add_argument("--prompt-suffix", default=None,
                    help="append focus instructions to the selected prompt")
    args = ap.parse_args()

    if args.check_key:
        try:
            _key, source = resolve_api_key()
        except RuntimeError as e:
            sys.exit(str(e))
        print(f"OpenRouter key configured (source: {source}; value redacted)")
        return

    if args.list_models:
        print("\n".join(available_models()))
        return

    if args.list_live_models:
        try:
            print("\n".join(live_audio_models()))
        except Exception as e:
            sys.exit(f"could not query OpenRouter model list: {e}")
        return

    if args.audio is None:
        ap.error("audio is required unless --check-key, --list-models or --list-live-models is used")

    if args.max_tokens < 800:
        print(f"warning: --max-tokens {args.max_tokens} is low; thinking models may truncate below ~800", file=sys.stderr)

    prompt = args.prompt if args.prompt is not None else (QA_PROMPT if args.qa else DEFAULT_PROMPT)

    try:
        print(describe_audio(
            audio=args.audio,
            prompt=prompt,
            prompt_suffix=args.prompt_suffix,
            model=args.model,
            max_seconds=args.max_seconds,
            shrink=args.shrink,
            cross_check=args.cross_check,
            timeout=args.timeout,
            max_tokens=args.max_tokens,
            out_path=args.out,
            ignore_providers=[p.strip() for p in args.ignore_providers.split(",") if p.strip()]
            if args.ignore_providers else None,
            force_relay=args.force_relay,
        ), end="")
    except (FileNotFoundError, RuntimeError, ValueError) as e:
        sys.exit(str(e))


if __name__ == "__main__":
    main()
