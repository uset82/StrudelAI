"""Build the small browser sample bank from pinned CC0 recordings.

Run from the repository with Python 3 and ffmpeg on PATH.
"""

from array import array
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
import math
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from urllib.request import urlretrieve
import wave


ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "public" / "studio-sounds" / "rock-v1"
MANIFEST = ROOT / "src" / "lib" / "audio" / "studioSamples.json"
REPOS = {
    "drums": ("big-rusty-drums", "f07ce00df34a46b6b08375be56fe116cf15782bc"),
    "bass": ("growlybass", "4f483268fc66b5a6d5781d421c0d11b8d08d3fc6"),
    "guitar": ("shinyguitar", "57243cca85277dbcc120ce17c6178032f93c80f3"),
}
ROOTS = {
    "bass": ("db2", "e2", "gb2", "a2", "c3", "eb3", "gb3", "a3", "c4"),
    "guitar": ("e2", "gb2", "a2", "c3", "eb3", "gb3", "a3", "c4"),
}
DRUM_RECORDINGS = {
    "kick": "kick_24/kick/kick/k",
    "snare": "snare_14/center/top/sn_center",
    "hat": "hihat_14/cl/cl/ht_cl",
}
# One fixed correction per instrument preserves the dynamic differences
# between velocity layers and repeated takes.
LEVEL_TRIM_DB = {"kick": 10, "snare": 14, "hat": 3, "bass": -3, "guitar": -3}


def sample_entries():
    for instrument, recording in DRUM_RECORDINGS.items():
        for band, layer in (("soft", 2), ("accent", 4)):
            for take in (1, 2):
                yield {
                    "id": f"aether_rock_{instrument}",
                    "file": f"{instrument}-{band}-{take}.wav",
                    "source": "drums",
                    "sourcePath": f"Samples/{recording}_vl{layer}_rr{take}.flac",
                    "root": None,
                    "velocityBand": band,
                    "take": take,
                    "articulation": "closed" if instrument == "hat" else "hit",
                }

    for instrument, notes in ROOTS.items():
        for note in notes:
            for band, bass_layer, guitar_layer in (("soft", "p", 2), ("accent", "f", 3)):
                source_path = (
                    f"sustain/{note}_{bass_layer}_rr1.wav" if instrument == "bass"
                    else f"Samples/electric/{note}_vl{guitar_layer}_rr1_2.wav"
                )
                yield {
                    "id": f"aether_rock_{instrument}",
                    "file": f"{instrument}-{note}-{band}.wav",
                    "source": instrument,
                    "sourcePath": source_path,
                    # Growlybass maps these files an octave up in its SFZ.
                    # The Web Audio bank uses the measured sounding octave.
                    "root": note[:-1] + str(int(note[-1]) - 1) if instrument == "bass" else note,
                    "velocityBand": band,
                    "take": 1,
                    "articulation": "electric pickup sustain",
                }


def read_pcm(file_path, start=None, duration=None):
    with wave.open(str(file_path), "rb") as recording:
        sample_rate = recording.getframerate()
        if recording.getsampwidth() != 2 or sample_rate != 44100:
            raise ValueError(f"Invalid browser WAV format for {file_path.name}.")
        if start:
            recording.setpos(round(start * sample_rate))
        frames = recording.getnframes() if duration is None else round(duration * sample_rate)
        pcm = array("h", recording.readframes(frames))
    if sys.byteorder == "big":
        pcm.byteswap()
    return pcm


def root_frequency(note):
    octaves = {"c": 0, "db": 1, "e": 4, "eb": 3, "gb": 6, "a": 9}
    midi = (int(note[-1]) + 1) * 12 + octaves[note[:-1]]
    return 440 * 2 ** ((midi - 69) / 12)


def measured_frequency(pcm, expected):
    sample_rate = 44100
    window = pcm[: round(0.16 * sample_rate)]
    energy = sum(sample * sample for sample in window)
    first_lag = round(sample_rate / (expected * 1.08))
    last_lag = round(sample_rate / (expected * 0.92))

    def correlation(lag):
        shifted = pcm[lag:lag + len(window)]
        cross = sum(a * b for a, b in zip(window, shifted))
        return cross / math.sqrt(energy * sum(sample * sample for sample in shifted))

    best_lag = max(range(first_lag, last_lag + 1), key=correlation)
    if correlation(best_lag) < 0.7:
        raise ValueError(f"Could not verify a stable pitch near {expected:.1f} Hz.")
    return sample_rate / best_lag


def pack(entry):
    name, revision = REPOS[entry["source"]]
    source_url = f"https://raw.githubusercontent.com/sfzinstruments/karoryfer.{name}/{revision}/{entry['sourcePath']}"
    level_trim = LEVEL_TRIM_DB[entry["id"].removeprefix("aether_rock_")]
    with TemporaryDirectory(prefix="aether-sample-") as temp:
        raw = Path(temp) / Path(entry["sourcePath"]).name
        urlretrieve(source_url, raw)
        normalize_format = ["-ar", "44100", "-map_metadata", "-1", "-c:a", "pcm_s16le", "-fflags", "+bitexact"]
        # Retain the attacks and original relative levels. Shorten the tails of
        # pitched samples, which are used for short riff notes in this bank.
        filters = [f"volume={level_trim}dB"]
        source_frequency = None
        if entry["root"]:
            scan = Path(temp) / "scan.wav"
            subprocess.run(
                ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", str(raw),
                 "-ac", "1", *normalize_format, "-t", "0.5", str(scan)],
                check=True,
            )
            expected = root_frequency(entry["root"])
            source_frequency = measured_frequency(read_pcm(scan, 0.10, 0.32), expected)
            corrected_rate = round(44100 * expected / source_frequency)
            filters.insert(0, f"aresample=44100,asetrate={corrected_rate},aresample=44100")
            filters.append("afade=t=out:st=0.77:d=0.05")
            normalize_format += ["-t", "0.82"]
        normalize_format += ["-af", ",".join(filters)]
        packed = ASSETS / entry["file"]
        subprocess.run(
            ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", str(raw), *normalize_format, str(packed)],
            check=True,
        )
    return {
        **entry,
        "sourceUrl": source_url,
        "levelTrimDb": level_trim,
        "sourceFrequencyHz": round(source_frequency, 2) if source_frequency else None,
        "sha256": sha256(packed.read_bytes()).hexdigest(),
        "bytes": packed.stat().st_size,
    }


def main():
    ASSETS.mkdir(parents=True, exist_ok=True)
    MANIFEST.parent.mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(max_workers=6) as executor:
        entries = list(executor.map(pack, sample_entries()))
    manifest = {
        "version": "rock-v1",
        "license": "CC0-1.0",
        "licenseSource": "https://shop.karoryfer.com/pages/free-samples",
        "baseUrl": "/studio-sounds/rock-v1/",
        "samples": entries,
    }
    MANIFEST.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(f"Packaged {len(entries)} samples ({sum(entry['bytes'] for entry in entries):,} bytes).")
    verify()


def verify():
    manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
    groups = defaultdict(list)
    expected = list(sample_entries())
    if len(expected) != len(manifest["samples"]):
        raise ValueError("The manifest is missing a sample or contains an extra one.")
    for planned, entry in zip(expected, manifest["samples"]):
        file_path = ASSETS / entry["file"]
        data = file_path.read_bytes()
        if any(entry[key] != value for key, value in planned.items()):
            raise ValueError(f"Unexpected layer, articulation, or source for {file_path.name}.")
        if len(data) != entry["bytes"] or sha256(data).hexdigest() != entry["sha256"]:
            raise ValueError(f"Asset bytes do not match the manifest for {file_path.name}.")
        pcm = read_pcm(file_path)
        peak = max(map(abs, pcm))
        if not 164 <= peak < 32767:
            raise ValueError(f"Silent or clipped audio in {file_path.name}.")
        if entry["root"]:
            target = root_frequency(entry["root"])
            measured = measured_frequency(read_pcm(file_path, 0.10, 0.32), target)
            cents = 1200 * math.log2(measured / target)
            if abs(cents) > 12:
                raise ValueError(f"{file_path.name} is {cents:.1f} cents from its manifest root.")
        groups[(entry["id"], entry["root"])].append(entry["sha256"])
    for role_and_root, hashes in groups.items():
        if len(set(hashes)) != len(hashes):
            raise ValueError(f"Repeated audio in the alternate layers for {role_and_root}.")
    print(f"Verified {len(expected)} assets, including file integrity, PCM peaks, pitched roots, and distinct layers.")


if __name__ == "__main__":
    if sys.argv[1:] == ["--verify"]:
        verify()
    else:
        main()
