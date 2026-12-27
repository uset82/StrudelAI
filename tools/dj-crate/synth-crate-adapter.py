#!/usr/bin/env python3
"""DJ4.25 — Pre-show synthesised-loop import hooks for the DJ crate.

Clean, offline, operator-driven hooks for AudioCraft, ACE-Step, Stable Audio Tools and YuE.
Every hook records provenance and the *separate* code and model-weight licence terms audited in
docs/design/dj-crate-open-source-audit.md. Nothing here downloads weights, accepts a licence,
or touches the network. Generated loops are NEVER eligible for a timed/ranked benchmark run:

  * passing --live, or running with AETHER_LIVE_BENCH=1 / AETHER_TIMED_RUN=1, is refused (exit 4);
  * every provenance record says `timedRunEligible: false`;
  * `src/lib/dj/crateManifest.ts` refuses to freeze such a track for `purpose: "ranked"`.

Usage:
  python tools/dj-crate/synth-crate-adapter.py --list-engines
  python tools/dj-crate/synth-crate-adapter.py --engine audiocraft --prompt "warm analog pad loop" --bpm 124 --bars 4 --out scratch/preshow --dry-run
  python tools/dj-crate/synth-crate-adapter.py --engine ace-step --import-wav path/to/loop.wav --title "Night Pad" --out scratch/preshow --prompt "..." --model "ace-step-v1.5"
  python tools/dj-crate/synth-crate-adapter.py --engine stable-audio-tools --generate --prompt "..." --out scratch/preshow

Exit codes: 0 ok, 2 input error, 3 engine unavailable / not configured, 4 live or timed run blocked.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import unicodedata
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

TOOL_VERSION = "dj4-synth-adapter-1.0.0"
LIVE_ENV_KEYS = ("AETHER_LIVE_BENCH", "AETHER_TIMED_RUN", "DJ4_LIVE_BENCH", "DJ4_TIMED_RUN")
TRUTHY = {"1", "true", "yes", "on"}

ENGINES: dict[str, dict[str, Any]] = {
    "audiocraft": {
        "name": "AudioCraft (MusicGen / EnCodec)",
        "repo": "https://github.com/facebookresearch/audiocraft",
        "pinnedVersion": "PyPI audiocraft 1.3.0 (audited 2026-12-27)",
        "codeLicense": "MIT",
        "weightsLicense": "CC-BY-NC-4.0",
        "commercialUse": "Non-commercial only (weights are CC-BY-NC 4.0).",
        "attribution": "AudioCraft, Meta Platforms, Inc. — code MIT; model weights CC-BY-NC 4.0 (LICENSE_weights).",
        "importProbe": "audiocraft",
        "defaultModel": "facebook/musicgen-small",
        "hook": "python-api",
        "installHint": "Install audiocraft into a local Python env and fetch MusicGen weights yourself; this adapter never downloads weights.",
        "assetUseRestriction": "Pre-show only. Do not submit generated audio to a timed/ranked round or redistribute the weights.",
    },
    "ace-step": {
        "name": "ACE-Step",
        "repo": "https://github.com/ace-step/ACE-Step",
        "pinnedVersion": "code push 2026-12-14; v1.5 weights card ACE-Music/Ace-Step1.5 (HF license: mit), audited 2026-12-27",
        "codeLicense": "Apache-2.0",
        "weightsLicense": "MIT (declared on the HF weight card; no standalone LICENSE file in the weights repo was found)",
        "commercialUse": "HF card states generated music may be used commercially; confirm the weights card before release.",
        "attribution": "ACE-Step authors — code Apache-2.0; weights per HF card (MIT).",
        "importProbe": "acestep",
        "defaultModel": "acestep-v15-turbo",
        "hook": "command-template",
        "commandEnv": "DJ4_PRESHOW_CMD_ACE_STEP",
        "commandTemplate": "{cmd} --prompt {prompt} --output {output} --model {model} --duration {seconds}",
        "installHint": "Set DJ4_PRESHOW_CMD_ACE_STEP to the operator's local ACE-Step CLI command (e.g. 'uv run acestep'). Weights are fetched by the operator, not this adapter.",
        "assetUseRestriction": "Pre-show only; record engine, model and card licence in provenance. Not eligible for timed/ranked rounds.",
    },
    "stable-audio-tools": {
        "name": "Stable Audio Tools (Stable Audio Open family)",
        "repo": "https://github.com/Stability-AI/stable-audio-tools",
        "pinnedVersion": "PyPI stable-audio-tools 0.0.20; weights stabilityai/stable-audio-open-1.0 / open-small (gated), audited 2026-12-27",
        "codeLicense": "MIT",
        "weightsLicense": "Stability AI Community License (HF gated; free non-commercial; commercial under USD 1M annual revenue; Enterprise above)",
        "commercialUse": "Subject to the Stability AI Community License; operator must review https://stability.ai/license before commercial release.",
        "attribution": "Stability AI — code MIT; weights under the Stability AI Community License.",
        "importProbe": "stable_audio_tools",
        "defaultModel": "stabilityai/stable-audio-open-1.0",
        "hook": "python-api",
        "installHint": "Install stable-audio-tools locally and accept the gated model licence yourself on Hugging Face; this adapter never accepts licences or downloads gated weights.",
        "assetUseRestriction": "Pre-show only; gated weights are never downloaded or redistributed by this adapter; outputs follow Stability terms.",
    },
    "yue": {
        "name": "YuE (YuE2 / YuE-v1)",
        "repo": "https://github.com/multimodal-art-projection/YuE",
        "pinnedVersion": "release yue2-v0.1.6 (2026-09-09); YuE-v1 branch preserved, audited 2026-12-27",
        "codeLicense": "Apache-2.0",
        "weightsLicense": "YuE2 weights: CC-BY-NC-4.0 with additional creator permission (non-commercial; commercial by contact). YuE-v1 weights: Apache-2.0",
        "commercialUse": "YuE2: non-commercial only unless a commercial licence is obtained from the authors. YuE-v1 weights are Apache-2.0.",
        "attribution": "YuE authors — code/skill/docs Apache-2.0; YuE2 weights CC-BY-NC 4.0 + additional creator permission.",
        "importProbe": "yue",
        "defaultModel": "YuE2",
        "hook": "command-template",
        "commandEnv": "DJ4_PRESHOW_CMD_YUE",
        "commandTemplate": "{cmd} --prompt {prompt} --output {output} --model {model} --duration {seconds}",
        "installHint": "Set DJ4_PRESHOW_CMD_YUE to the operator's local YuE CLI command. Default to YuE-v1 weights if the output must be commercial.",
        "assetUseRestriction": "Pre-show only; YuE2 outputs are non-commercial; record which branch/model generated the asset. Not eligible for timed/ranked rounds.",
    },
}


class AdapterError(Exception):
    def __init__(self, code: str, message: str, exit_code: int = 2):
        super().__init__(message)
        self.code = code
        self.message = message
        self.exit_code = exit_code


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def sanitize_display_text(raw: Any, max_length: int = 120) -> str:
    """Same inert-display rules as crateManifest.ts (kept small here; the TS module is authoritative)."""
    text = raw if isinstance(raw, str) else ("" if raw is None else str(raw))
    text = unicodedata.normalize("NFKC", text)
    text = re.sub("[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u202a-\u202f\u2060-\u206f\ufeff]", " ", text)
    text = re.sub(r"<\||\|>|\{\{|\}\}|```|<!--|-->", " ", text)
    text = re.sub(r"[`<>]", " ", text)
    text = re.sub(r"\b(?:system|assistant|user|developer|instruction|prompt)\s*:", " ", text, flags=re.I)
    text = re.sub(r"\s+", " ", text).strip()
    if len(text) > max_length:
        text = text[: max_length - 1].rstrip() + "…"
    return text or "Untitled"


def slugify(title: str) -> str:
    ascii_text = unicodedata.normalize("NFKD", title).encode("ascii", "ignore").decode("ascii").lower()
    return re.sub(r"[^a-z0-9]+", "-", ascii_text).strip("-")[:48] or "preshow-loop"


def assert_preshow_allowed(argv_live: bool, env: dict[str, str] | None = None) -> None:
    """Hard guard: pre-show adapters are strictly disabled during timed live benchmark runs."""
    environment = os.environ if env is None else env
    if argv_live:
        raise AdapterError("live_run_blocked", "Pre-show synthesis adapters are disabled for timed/ranked live runs (--live was passed).", 4)
    for key in LIVE_ENV_KEYS:
        if str(environment.get(key, "")).strip().lower() in TRUTHY:
            raise AdapterError("live_run_blocked", f"Pre-show synthesis adapters are disabled for timed/ranked live runs ({key} is set).", 4)


def engine_installed(engine_id: str) -> bool:
    probe = ENGINES[engine_id].get("importProbe")
    if not probe:
        return False
    try:
        return importlib.util.find_spec(probe) is not None
    except Exception:
        return False


def engine_public_view(engine_id: str) -> dict[str, Any]:
    spec = ENGINES[engine_id]
    installed = engine_installed(engine_id)
    template_ready = bool(spec.get("commandEnv") and os.environ.get(str(spec["commandEnv"]), "").strip())
    return {
        "id": engine_id,
        "name": spec["name"],
        "repo": spec["repo"],
        "pinnedVersion": spec["pinnedVersion"],
        "codeLicense": spec["codeLicense"],
        "weightsLicense": spec["weightsLicense"],
        "commercialUse": spec["commercialUse"],
        "attribution": spec["attribution"],
        "hook": spec["hook"],
        "installedLocally": installed or template_ready,
        "installHint": spec["installHint"],
        "timedRunEligible": False,
        "assetUseRestriction": spec["assetUseRestriction"],
    }


def provenance_record(engine_id: str, *, prompt: str, model: str, assignment: str, output: dict[str, Any] | None = None, extra: dict[str, Any] | None = None) -> dict[str, Any]:
    spec = ENGINES[engine_id]
    record: dict[str, Any] = {
        "schemaVersion": 1,
        "tool": "tools/dj-crate/synth-crate-adapter.py",
        "toolVersion": TOOL_VERSION,
        "engine": engine_id,
        "engineName": spec["name"],
        "model": model,
        "promptDigest": hashlib.sha256(prompt.encode("utf-8")).hexdigest(),
        "promptChars": len(prompt),
        "assignment": assignment,
        "origin": f"preshow-adapter:{engine_id}",
        "timedRunEligible": False,
        "liveBenchmarkDisabled": True,
        "codeLicense": spec["codeLicense"],
        "weightsLicense": spec["weightsLicense"],
        "commercialUse": spec["commercialUse"],
        "attribution": spec["attribution"],
        "weightsDownloadedByAdapter": False,
        "licenseAcceptedByAdapter": False,
        "networkUsedByAdapter": False,
        "upstreamVersion": spec["pinnedVersion"],
        "createdAt": now_iso(),
    }
    if output:
        record["output"] = output
    if extra:
        record["extra"] = extra
    return record


def build_python_hook_code(engine_id: str, prompt: str, output_wav: Path, model: str, seconds: float) -> str:
    """Return a minimal in-process generation script for the Python-API engines.

    The script is only ever executed after the operator has installed the upstream package and
    fetched weights; it writes one WAV file and nothing else. It does not download weights beyond
    what the upstream library itself does when the operator chooses a model.
    """
    out_literal = json.dumps(str(output_wav))
    prompt_literal = json.dumps(prompt)
    model_literal = json.dumps(model)
    if engine_id == "audiocraft":
        return "\n".join([
            "import json",
            "from audiocraft.models import MusicGen",
            "from audiocraft.data.audio import audio_write",
            f"model = MusicGen.get_pretrained({model_literal})",
            f"model.set_generation_params(duration={float(seconds)})",
            f"wav = model.generate([{prompt_literal}])",
            f"audio_write({json.dumps(str(output_wav.with_suffix('')))}, wav[0].cpu(), model.sample_rate, strategy='loudness', loudness_compressor=True)",
        ])
    if engine_id == "stable-audio-tools":
        return "\n".join([
            "import torch, torchaudio",
            "from stable_audio_tools import get_pretrained_model",
            "from stable_audio_tools.inference.generation import generate_diffusion_cond",
            f"model, model_config = get_pretrained_model({model_literal})",
            "sample_rate = model_config['sample_rate']",
            "sample_size = model_config['sample_size']",
            "device = 'cuda' if torch.cuda.is_available() else 'cpu'",
            "model = model.to(device)",
            f"conditioning = [{{'prompt': {prompt_literal}, 'seconds_start': 0, 'seconds_total': float({float(seconds)})}}]",
            "output = generate_diffusion_cond(model, steps=100, conditioning=conditioning, sample_size=sample_size, sampler_type='pingpong', device=device)",
            f"torchaudio.save({out_literal}, output.detach().cpu()[0], sample_rate)",
        ])
    raise AdapterError("unsupported_hook", f"{engine_id} has no in-process Python hook; use the configured command template.", 3)


def plan_generation(engine_id: str, *, prompt: str, model: str, seconds: float, out_wav: Path) -> dict[str, Any]:
    spec = ENGINES[engine_id]
    if spec["hook"] == "python-api":
        return {
            "hook": "python-api",
            "installedLocally": engine_installed(engine_id),
            "argv": [sys.executable, "-c", "<inline " + engine_id + " hook; see adapter source>"],
            "output": str(out_wav),
            "note": "The hook runs only with --generate after the operator installs the library and weights.",
        }
    env_key = str(spec.get("commandEnv", ""))
    template = os.environ.get(env_key, "").strip()
    rendered = None
    if template:
        rendered = template.format(
            cmd=template,
            prompt=prompt,
            output=str(out_wav),
            model=model,
            seconds=str(seconds),
        )
    return {
        "hook": "command-template",
        "commandEnv": env_key,
        "configured": bool(template),
        "command": rendered,
        "output": str(out_wav),
        "note": f"Set {env_key} to the operator's local {spec['name']} CLI; this adapter never downloads weights.",
    }


def generate_loop(engine_id: str, *, prompt: str, model: str, seconds: float, out_wav: Path) -> dict[str, Any]:
    """Run the operator-installed engine hook (offline pre-show only; live guard enforced by caller)."""
    spec = ENGINES[engine_id]
    out_wav.parent.mkdir(parents=True, exist_ok=True)
    if spec["hook"] == "python-api":
        if not engine_installed(engine_id):
            raise AdapterError("engine_not_installed", f"{spec['name']} is not installed in this Python environment. {spec['installHint']}", 3)
        code = build_python_hook_code(engine_id, prompt, out_wav, model, seconds)
        completed = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=1800, check=False)
        if completed.returncode != 0:
            tail = (completed.stderr or completed.stdout or "").strip().splitlines()[-4:]
            raise AdapterError("engine_failed", f"{spec['name']} hook exited {completed.returncode}: {' | '.join(tail)}", 3)
    else:
        env_key = str(spec.get("commandEnv", ""))
        template = os.environ.get(env_key, "").strip()
        if not template:
            raise AdapterError("command_not_configured", f"Set {env_key} to the operator's local {spec['name']} CLI command. {spec['installHint']}", 3)
        rendered = template.format(cmd=template, prompt=prompt, output=str(out_wav), model=model, seconds=str(seconds))
        import shlex
        completed = subprocess.run(shlex.split(rendered, posix=(os.name != "nt")), capture_output=True, text=True, timeout=3600, check=False)
        if completed.returncode != 0:
            tail = (completed.stderr or completed.stdout or "").strip().splitlines()[-4:]
            raise AdapterError("engine_failed", f"{spec['name']} command exited {completed.returncode}: {' | '.join(tail)}", 3)
    if not out_wav.is_file() or out_wav.stat().st_size < 44:
        raise AdapterError("engine_no_output", f"{spec['name']} finished without producing {out_wav.name}.", 3)
    return {"file": out_wav.name, "sha256": sha256_file(out_wav), "bytes": out_wav.stat().st_size}


def import_loop(engine_id: str, *, source_wav: Path, out_dir: Path, title: str, prompt: str, model: str, bpm: float | None, bars: int | None, key: str | None, notes: str | None) -> dict[str, Any]:
    """Hook an already-generated pre-show loop into a crate spec fragment with provenance."""
    if not source_wav.is_file():
        raise AdapterError("import_missing", f"Generated loop not found: {source_wav.name}")
    with open(source_wav, "rb") as handle:
        header = handle.read(12)
    if len(header) < 12 or header[:4] not in (b"RIFF", b"RF64") or header[8:12] != b"WAVE":
        raise AdapterError("import_not_wav", "The pre-show loop must be a WAV file (RIFF/WAVE).")
    clean_title = sanitize_display_text(title, 120)
    clean_artist = "Pre-show generated (" + engine_id + ")"
    out_dir.mkdir(parents=True, exist_ok=True)
    target = out_dir / "preshow" / f"{slugify(clean_title)}.wav"
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source_wav, target)
    output = {"file": target.relative_to(out_dir).as_posix(), "sha256": sha256_file(target), "bytes": target.stat().st_size}
    record = provenance_record(engine_id, prompt=prompt, model=model, assignment="import", output=output, extra={
        "title": clean_title,
        "bpm": bpm,
        "bars": bars,
        "key": key,
        "notes": sanitize_display_text(notes or "", 300),
        "operatorAssertion": "The operator confirms this WAV was generated offline with the named engine and model and accepts its licence terms.",
    })
    (out_dir / "preshow-provenance.json").write_text(json.dumps(record, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    track_entry: dict[str, Any] = {
        "sourceWav": output["file"],
        "title": clean_title,
        "artist": clean_artist,
        "provenance": {
            "origin": f"preshow-adapter:{engine_id}",
            "timedRunEligible": False,
            "generator": f"synth-crate-adapter.py:{engine_id}",
            "engine": f"{engine_id}:{model}",
            "notes": f"Pre-show generated loop; {ENGINES[engine_id]['weightsLicense']}",
        },
        "permission": {"musicianShared": True, "note": "Operator chose to import this pre-show generated loop; not for timed/ranked rounds."},
        "tags": ["preshow-generated", engine_id],
    }
    if bpm is not None:
        track_entry["declaredBpm"] = bpm
    if key:
        track_entry["overrides"] = {"key": key}
    spec_fragment = {
        "crateId": slugify(clean_title) + "-preshow",
        "title": clean_title + " (pre-show imported loop)",
        "license": {"id": "OPERATOR-RECORDED", "name": "See preshow-provenance.json (engine weight licence applies)"},
        "tracks": [track_entry],
    }
    (out_dir / "preshow-crate-fragment.json").write_text(json.dumps(spec_fragment, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return {
        "ok": True,
        "engine": engine_id,
        "timedRunEligible": False,
        "imported": output,
        "provenance": "preshow-provenance.json",
        "crateSpecFragment": "preshow-crate-fragment.json",
        "licenseNotice": ENGINES[engine_id]["weightsLicense"],
        "note": "Pass the fragment's sourceWav to tools/dj-crate/prepare-crate.py --spec. Freezing this track for a ranked/timed round is refused (timedRunEligible:false).",
    }


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="DJ4 pre-show synthesised-loop adapter (offline; disabled in timed runs).")
    parser.add_argument("--list-engines", action="store_true")
    parser.add_argument("--engine", choices=tuple(ENGINES.keys()))
    parser.add_argument("--prompt", default="")
    parser.add_argument("--model")
    parser.add_argument("--bpm", type=float)
    parser.add_argument("--bars", type=int)
    parser.add_argument("--key")
    parser.add_argument("--duration", type=float, default=8.0)
    parser.add_argument("--out", type=Path)
    parser.add_argument("--title")
    parser.add_argument("--notes")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--generate", action="store_true")
    parser.add_argument("--import-wav", type=Path)
    parser.add_argument("--live", action="store_true", help="Declare that this is a timed live benchmark run (always refused).")
    return parser.parse_args(argv)


def main(argv: list[str]) -> int:
    args = parse_args(argv)
    try:
        if args.list_engines:
            print(json.dumps({"schemaVersion": 1, "toolVersion": TOOL_VERSION, "liveGuard": {"envKeys": list(LIVE_ENV_KEYS), "refusesLive": True}, "engines": [engine_public_view(engine_id) for engine_id in ENGINES]}, indent=2, ensure_ascii=False))
            return 0
        if not args.engine:
            raise AdapterError("missing_engine", "Choose --engine or --list-engines.")
        # The timer guard is checked before every mode, including --dry-run and --import-wav.
        assert_preshow_allowed(args.live)
        spec = ENGINES[args.engine]
        model = args.model or str(spec["defaultModel"])
        if args.import_wav is not None:
            if args.out is None or not args.title:
                raise AdapterError("missing_args", "--import-wav needs --title and --out.")
            result = import_loop(
                args.engine, source_wav=args.import_wav, out_dir=args.out, title=args.title,
                prompt=args.prompt, model=model, bpm=args.bpm, bars=args.bars, key=args.key, notes=args.notes,
            )
            print(json.dumps(result, indent=2, ensure_ascii=False))
            return 0
        if args.out is None:
            raise AdapterError("missing_out", "Choose --out <dir>.")
        out_wav = args.out / "preshow" / f"{slugify(args.prompt or 'preshow-loop')}.wav"
        if args.generate and not args.dry_run:
            assert_preshow_allowed(False)
            output = generate_loop(args.engine, prompt=args.prompt, model=model, seconds=args.duration, out_wav=out_wav)
            record = provenance_record(args.engine, prompt=args.prompt, model=model, assignment="generate", output={"file": out_wav.relative_to(args.out).as_posix(), **output})
            args.out.mkdir(parents=True, exist_ok=True)
            (args.out / "preshow-provenance.json").write_text(json.dumps(record, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
            print(json.dumps({"ok": True, "engine": args.engine, "timedRunEligible": False, "output": record["output"], "provenance": "preshow-provenance.json", "licenseNotice": spec["weightsLicense"]}, indent=2, ensure_ascii=False))
            return 0
        plan = {
            "ok": True,
            "dryRun": True,
            "engine": args.engine,
            "timedRunEligible": False,
            "liveBenchmarkDisabled": True,
            "plan": plan_generation(args.engine, prompt=args.prompt, model=model, seconds=args.duration, out_wav=out_wav),
            "provenancePreview": provenance_record(args.engine, prompt=args.prompt, model=model, assignment="plan"),
            "license": {
                "code": spec["codeLicense"],
                "weights": spec["weightsLicense"],
                "commercialUse": spec["commercialUse"],
                "attribution": spec["attribution"],
            },
            "notice": "Pre-show only. Never enabled inside a timed/ranked benchmark run; imported loops are marked timedRunEligible:false and refused by the frozen-round start check.",
        }
        print(json.dumps(plan, indent=2, ensure_ascii=False))
        return 0
    except AdapterError as exc:
        print(json.dumps({"ok": False, "error": {"code": exc.code, "message": exc.message}}, ensure_ascii=False), file=sys.stderr)
        return exc.exit_code


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
