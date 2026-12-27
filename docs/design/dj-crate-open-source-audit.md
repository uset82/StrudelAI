# DJ Crate & Championship — Open-Source Audit (DJ4.20)

**Status:** Wave-1 deliverable for `deepseek` (DS-W1) · **Audit date:** 2026-12-27 (Europe/Oslo)
**Scope:** what StrudelAI can safely reuse for a permissioned DJ crate, an offline Demucs 4-stem
compiler, pre-show generation hooks, and a fair 3-round AI DJ championship.

Every version, licence and activity fact below was read from the upstream repository API, README,
LICENSE file, PyPI and the Hugging Face API on 2026-12-27 and is pinned in
[`tools/dj-crate/audit-snapshot.json`](../../tools/dj-crate/audit-snapshot.json). Stars are omitted on
purpose: they are not a maintenance or licence signal. Licences are engineering findings, not legal
advice; a licence file must be re-read before any new redistribution decision.

## 1. Executive summary

| Project | What it actually is | Pinned revision (2026-12-27) | Last upstream push | Maintenance | Code licence | Model-weight licence | Asset redistribution | StrudelAI decision |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **Demucs** (`facebookresearch/demucs`) | Hybrid Transformer source separation (`htdemucs`) | GitHub tag `v4.0.1`; PyPI `demucs 4.1.0` (2026-07-11) | 2024-04-24 | **Archived** upstream; stable, read-only | **MIT** | README states MIT; **no separate weight licence file found**; weights are fetched at runtime, not vendored | MIT code may be reused with notice; never commit Meta weights; record fetched weight hashes | **Adopt optionally** as local offline stem engine (`htdemucs`); deterministic fallback when absent |
| **Spooty** (`4peace1/spooty`) | Self-hosted Spotify metadata → YouTube audio downloader (NestJS + Angular) | no tags/releases; README badge points at `dougchansan/spooty` | 2026-08-04 | Low activity, single maintainer | **MIT** (GitHub API) | n/a (no model weights) | Repo ships code only; downloaded music keeps its source rights; README warns against piracy | **Reference only**: metadata-vs-audio separation and job queue; **do not** adopt downloading |
| **Jarri-Spooty** (`TorMatzAndren/jarri-spooty`) | Hardened Spooty fork: deterministic ingestion workspace, candidate provenance | Release `v3.1.1` (2026-06-21); README says 3.1.0; last push 2026-11-18 | 2026-11-18 | Active fork (71★) | **MIT** | n/a | Code only; downloaded media retains rights | **Adapt ideas**: persisted candidate provenance, rejected candidates, Operations Snapshot API → crate job diagnostics |
| **Harmony** (`azimul-kabir/harmony`) | Self-hosted music acquisition + library manager, M3U/ND export | Release `v3.1.0` (2026-10-04); push 2026-10-12; PR #76 | 2026-10-12 | Young, active (6★) | **MIT claimed in README badge only** — GitHub API detected no licence and `LICENSE*` returned 404 on `main` | n/a | Code only; no music assets | **Adapt ideas, copy no code** until a LICENSE file lands: availability = canonical `Song` with `availability_status == "available"` **and** existing verified file; identity validation before import |
| **Spotiarr** (`mralexsaavedra/spotiarr`) | Self-hosted Spotify playlist/album downloader + Jellyfin/Plex layout; BullMQ/Redis queue | tag `v0.1.7`; last push 2026-09-02; 51★ | 2026-09-02 | Active, pre-1.0 | **MIT** (`LICENSE`) | n/a | Code only; downloaded media retains rights | **Adapt ideas**: durable job records, retries/rate limits, per-job failure diagnosis → Python crate job report |
| **spotDL** (`spotDL/spotify-downloader`) | Spotify metadata + YouTube downloader; `save`, `query`, `download`, `sync`, `meta` operations | `v4.6.0` (2026-10-26); push 2026-12-06; 27,317★ | 2026-12-06 | Very active | **MIT** (`LICENSE`) | n/a | Code only; YouTube audio is **not** redistributable by us; 128 kbps / 256 kbps (premium) | **Adapt idea only**: a `.spotdl`-style sync file becomes our **immutable** frozen round manifest (checksums, no live sync); do not download |
| **AudioCraft** (`facebookresearch/audiocraft`) | EnCodec + MusicGen audio/music generation | PyPI `audiocraft 1.3.0`; push 2026-03-03; 24,113★ | 2026-03-03 | Maintained, research-oriented | **MIT** (`LICENSE`) | **CC-BY-NC 4.0** (`LICENSE_weights`) — non-commercial | Do not vendor weights; generated output inherits non-commercial constraints | **Pre-show hook only** (`synth-crate-adapter.py`); blocked during timed benchmark runs |
| **ACE-Step** (`ace-step/ACE-Step`) | Music foundation model (v1.5); Apache-2.0 code | push 2026-12-14; 5,335★; no GitHub release | 2026-12-14 | Very active | **Apache-2.0** | v1.5 weights: HF card `license: mit` (ACE-Music/Ace-Step1.5, last modified 2026-02-03); card claims commercial-ready | Do not vendor weights; record model revision + card licence in provenance | **Pre-show hook only**; never auto-download or auto-accept licences |
| **Stable Audio Tools** (`Stability-AI/stable-audio-tools`) | Open audio generation toolkit (Stable Audio Open family) | PyPI `stable-audio-tools 0.0.20`; push 2026-12-22; 3,947★ | 2026-12-22 | Very active | **MIT** (code) | **Stability AI Community License** (gated `auto` on HF; free non-commercial + commercial below USD 1M annual revenue; Enterprise above) | Cannot redistribute weights; gated downloads require the user's own acceptance; outputs subject to Stability terms | **Pre-show hook only**; blocked in timed runs; never downloads gated weights |
| **YuE** (`multimodal-art-projection/YuE`) | YuE2 music generation (symbolic planning, covers, editing); YuE-v1 preserved on branch | Release `yue2-v0.1.6` (2026-09-09); push 2026-11-01; 14,193★ | 2026-11-01 | Very active | **Apache-2.0** (code, skill, docs) | **YuE2 weights: CC BY-NC 4.0 + additional creator permission** (non-commercial; commercial by contact). YuE-v1 weights (`m-a-p/YuE-s1-7B-anneal-en-cot`) are Apache-2.0 | Do not redistribute YuE2 weights; do not use them commercially; record which branch produced an asset | **Pre-show hook only**; blocked in timed runs |
| **REA** (`morluto/rea`) | MCP/CLI reverse-engineering toolkit with digest-bound evidence | release `rea-agents-7.2.0` (2026-12-17); push 2026-12-27; MIT | 2026-12-27 | Very active | **MIT** | n/a (no model weights) | Code only; third-party tools keep their own licences; no tool licence/key entitlement | **Adopt evidence discipline, not a runtime dependency**: record what was examined, unknown limits, and tool versions |

## 2. StrudelAI baseline before DJ4

What already exists on `agy/live-dj-championship-v4` (read from source, 2026-12-27):

- **Hosted control plane:** `/api/studio/v1/mcp` with Streamable HTTP JSON, bearer/owner tokens, scopes
  `read | draft | perform | control`, draft/setlist/cue/perform/rehearse tools, take ledger, DJ lane
  (bundled demo asset IDs only), Ears `hearing` telemetry and rehearsal loudness.
- **Musical validation:** `src/lib/studio/strudelDraft.ts`, `validateMusicalSyntax`, `meter.ts`
  (`4/4`, `7/8`, tempo counts quarter notes; one cycle = one bar).
- **Benchmark:** `tools/live-dj-bench/{run,score,musicality,compare-runs,reference-agent}.mjs`,
  7 `protocol-v1` and 4 `arena-v2` tasks, `docs/LIVE_DJ_BENCH.md`.
- **Missing (the DJ4 gap):** a permissioned crate manifest with frozen SHA-256 checksums and
  analysis; an offline 4-stem compiler; pre-show generation provenance hooks; `hosted_studio_hud`;
  blind loudness-matched listening packs; adaptive championship ranking and independent recompute.

**Lesson from the audit:** every candidate project separates *metadata/job truth* from *audio bytes*
(Spooty/Jarri/spotDL), and the strongest correctness patterns are "availability means an existing,
verified file" (Harmony PR #76), "persist why a candidate/job was chosen or rejected" (Jarri-Spooty /
Spotiarr), and "a sync/manifest file is the unit of truth" (spotDL). StrudelAI should take those
*ideas* and none of the download pipelines, because downloading from YouTube/Spotify is outside the
musician's explicit permission and is a ToS/copyright risk.

## 3. Per-project findings

### 3.1 Demucs — `facebookresearch/demucs` (DJ4.23–DJ4.26)

- **Observed:** repository `archived: true`, last push 2024-04-24; tags `v4.0.0`, `v4.0.1`; PyPI
  `demucs 4.1.0` published 2026-07-11; `LICENSE` is MIT (Meta Platforms). README: "Demucs is released
  under the MIT license"; models `htdemucs`, `htdemucs_ft`, `htdemucs_6s`, `mdx_q`, `mdx_extra_q`.
  No `LICENSE_weights` equivalent was found; weights are downloaded at runtime by the package.
- **Implication:** use `htdemucs` only when the musician/CI has installed Demucs locally; otherwise
  run our deterministic STFT frequency-crossover fallback and tag `stemEngine:
  "synthetic-crossover-fallback"`. Never commit Demucs weights. Record the installed Demucs version
  and a weights-origin note in `provenance.json`; accept an explicit `--demucs-cmd` so an operator can
  pin a trusted environment.
- **Validation contract:** every exported stem set is checked for downbeat alignment, phase sum,
  cross-stem leakage, LUFS balance and residual preservation before it can be written into a crate
  (see §5). The validator is the same for Demucs exports and fallback stems, with engine-specific
  thresholds recorded in the report.

### 3.2 Spooty (`4peace1/spooty`) and Jarri-Spooty (`TorMatzAndren/jarri-spooty`)

- **Spooty:** MIT code, no tags, last push 2026-08-04. README explicitly says it "downloads nothing
  from Spotify", only metadata, then finds audio on YouTube, and warns "do not use this tool for
  piracy". Its value is architectural: **metadata resolution is a separate stage from audio transfer**,
  with its own failure modes and job records.
- **Jarri-Spooty:** MIT, release `v3.1.1` (2026-06-21), README still says 3.1.0, last push
  2026-11-18. Adds deterministic ingestion, duration-aware candidate scoring, *persisted selected and
  rejected candidates*, candidate-selection provenance and an Operations Snapshot API.
- **Decision:** copy no code. Mirror the separation: a crate track's **metadata** (title, artist,
  key, Camelot, LUFS, beatgrid) is not proof its **audio** exists. DJ4.22's
  `verifyCrateAssets` + `freezeRoundManifest` + `assertRankedSessionStart` only trust an observed
  SHA-256 of an existing file. Every crate build writes a machine-readable validation/job report
  naming engine, attempts and failure reasons.

### 3.3 Harmony (`azimul-kabir/harmony`)

- **Observed:** release `v3.1.0` (2026-10-04), last push 2026-10-12, 6★; README badge says MIT but
  GitHub API reports no detected licence and `LICENSE`, `LICENSE.md`, `LICENSE.txt` on `main` all
  returned 404. PR #76 ("Enforce exact-match Spotify downloads; validate audio identity and restrict
  playlist availability") makes playlist availability depend only on canonical `Song` records with
  `availability_status == "available"` **and** an existing file, and validates artist/title/version
  markers/duration before import.
- **Decision:** **do not copy code** (licence not established by a LICENSE file). Adapt the invariant:
  a shared crate entry is available only if its manifest asset exists and its digest matches; a
  queue/job's predicted path or "completed" status is never proof of availability. Our
  `assertRankedSessionStart` implements exactly that and returns a typed refusal
  (`asset_missing`, `asset_changed`, `manifest_mismatch`, `analysis_version_changed`, …).
- **Note on name collision:** `Morphy137/MusicDownloader` is also called "Harmony" (MIT per README,
  repo archived). It is not the project whose playlist-availability logic is referenced here; neither
  is used.

### 3.4 Spotiarr (`mralexsaavedra/spotiarr`)

- **Observed:** MIT, tag `v0.1.7`, last push 2026-09-02, 51★. README lists Spotify download + auto-sync
  playlists, "Queue: Redis + BullMQ for download jobs", download rate limiting, metadata/availability
  settings (Spotify market/region).
- **Decision:** adapt **job diagnostics** (job id, stage, attempts, last error, rate-limit wait,
  final state) into the crate compiler's `validation-report.json`/`job` block. Do not adopt Spotify
  metadata fetching or YouTube downloading.

### 3.5 spotDL (`spotDL/spotify-downloader`)

- **Observed:** MIT (`LICENSE`, 2021 spotDL Developers), `v4.6.0` (2026-10-26), last push
  2026-12-06, 27,317★. Operations `save` (metadata only), `query`, `download`, `sync`, `meta`;
  `.spotdl` sync file tracks playlist state; audio comes from YouTube at 128 kbps (256 kbps with
  YouTube Music Premium).
- **Decision:** adapt the separation (metadata-only vs audio) and the idea of a persisted manifest.
  Our **frozen round manifest is immutable** — unlike `sync`, nothing is fetched or substituted
  automatically when a track changes. A changed checksum refuses the ranked session.

### 3.6 AudioCraft (`facebookresearch/audiocraft`)

- **Observed:** PyPI `1.3.0`, last push 2026-03-03, 24,113★. README: code MIT; **model weights
  released under CC-BY-NC 4.0** (`LICENSE_weights`). MusicGen/EnCodec.
- **Decision:** optional **pre-show** loop generator hook (`audiocraft`). Non-commercial only; the
  adapter records engine, model id, code licence MIT, weights licence CC-BY-NC-4.0 and marks generated
  tracks `timedRunEligible: false` / `origin: preshow-adapter:audiocraft`. Never used for assets
  committed to Season-1; never enabled during timed benchmark runs.

### 3.7 ACE-Step (`ace-step/ACE-Step`)

- **Observed:** Apache-2.0 code, last push 2026-12-14, 5,335★, no GitHub release; README announces
  **v1.5** (2026-01-28) with `--cpu_offload`, and license section Apache-2.0. HF weight card
  `ACE-Music/Ace-Step1.5` declares `license: mit` (last modified 2026-02-03) and says generated music
  is intended to be commercial-ready; an HF community discussion notes the weights repo lacks a
  standalone LICENSE file (MIT is carried by the card/tag).
- **Decision:** pre-show hook only; record both code licence (Apache-2.0) and the weight card
  licence (MIT) plus the HF revision in provenance; require the operator to fetch weights themselves;
  do not claim weight-licence certainty beyond the card.

### 3.8 Stable Audio Tools (`Stability-AI/stable-audio-tools`)

- **Observed:** MIT code, PyPI `0.0.20`, last push 2026-12-22, 3,947★. `stabilityai/stable-audio-open-1.0`
  is gated (`gated: auto`) with HF licence `other` = **Stability AI Community License**;
  `stable-audio-open-small` is likewise Stability AI Community License. Stability's published terms:
  free for non-commercial use, commercial use allowed for individuals/organisations up to USD 1M
  annual revenue, Enterprise above that; outputs ownership/terms should be re-checked at
  stability.ai/license.
- **Decision:** pre-show hook only, never auto-download gated weights and never accept a licence on
  the user's behalf. Provenance records `weightsLicense: "Stability AI Community License"` and a
  `licenseAcceptedBy: "operator"` marker; generated loops are `timedRunEligible: false`.

### 3.9 YuE (`multimodal-art-projection/YuE`)

- **Observed:** 14,193★, last push 2026-11-01, latest release `yue2-v0.1.6` (2026-09-09); repository
  now leads with **YuE2**. README license section: **code, agent skill and documentation Apache-2.0;
  YuE2 model weights CC BY-NC 4.0 with additional creator permission** — free for non-commercial
  academic/research/education use, commercial company use by contacting the authors. The preserved
  `YuE-v1` branch and HF `m-a-p/YuE-s1-7B-anneal-en-cot` weights are **Apache-2.0** (read from HF API,
  last modified 2025-03-12).
- **Decision:** pre-show hook only; default to no commercial use; provenance must say whether YuE2 or
  YuE-v1 produced an asset. Never commit weights; never run inside a timed benchmark.

### 3.10 REA (`morluto/rea`)

- **Observed:** MIT, release `rea-agents-7.2.0` (2026-12-17), last push 2026-12-27. An MCP/CLI
  reverse-engineering toolkit that returns digest-bound evidence (functions, module relations,
  network captures, unknowns) from local artifacts; third-party tools (Hopper/Ghidra/IDA/Kuna) keep
  their own licences and are not licensed by REA.
- **Decision:** no runtime dependency in the benchmark. Adopt its evidence discipline in our
  provenance and audit outputs: pin artifact digests, state what was examined and what remains
  unknown, never turn an unchecked claim into "supported". If REA is used during development on a
  local benchmark artifact, record the REA version and never redistribute third-party tool binaries.

## 4. Licence/compliance rules adopted for DJ4

1. **No third-party audio is committed.** `bench/live-dj/crates/season1-cc0/` contains only
   synthesized audio created by `tools/dj-crate/prepare-crate.py --demo`, dedicated to the public
   domain under **CC0-1.0**. No Spotify/YouTube downloads, no copyrighted loops, no model weights.
2. **Metadata is data, never permission.** Titles/artists are sanitized display strings (control
   characters, bidi/zero-width, prompt-fence tokens stripped; a path-looking value is reduced to a
   basename without extension). They are never concatenated into prompts as instructions, and no
   file path is ever exposed to an AI client before or after revocation.
3. **Access is explicit and revocable.** A crate is visible only through a `CrateShareGrant` created
   by the musician for named `trackIds`; `revokeCrateGrant` + early-expiry checks make the browse
   result empty with no path leakage. No background sync, no implicit discovery.
4. **Freeze, don't follow.** A ranked session binds one `FrozenRoundManifest` (SHA-256 of the crate
   manifest plus every asset checksum, playlist order with repeated entries, cue points, beatgrids,
   key/Camelot, EBU R128 loudness, `analysisVersion`). Any missing/changed asset or analysis change
   refuses startup.
5. **Offline at showtime.** No network or model download during timed runs. Generative engines are
   pre-show hooks only (`synth-crate-adapter.py`), refuse `--live` / `AETHER_LIVE_BENCH=1`, tag
   assets `timedRunEligible: false`, and the frozen-start check rejects such tracks.
6. **Attribution & notices.** MIT/Apache code reused verbatim (none planned) would carry notices;
   ideas implemented independently from this audit carry no copied code. Upstream tools remain
   separate installs by the operator. No keys, pair codes, `.env.local` values, or local absolute
   paths appear in reports.

## 5. What DJ4 builds from these findings

| Deliverable | Adapted from | Own implementation |
| --- | --- | --- |
| `src/lib/dj/crateManifest.ts` | Harmony availability invariant; spotDL manifest idea; Jarri/Spotiarr job provenance | Pure-TS canonical JSON + SHA-256, opaque track IDs, sanitized inert display, `CrateShareGrant`, `verifyCrateAssets`, `freezeRoundManifest`, `assertRankedSessionStart` |
| `tools/dj-crate/prepare-crate.py` | Demucs `htdemucs`; Spooty/spotDL metadata-vs-audio separation; Spotiarr diagnostics | Decode/verify, downbeat + half/double-tempo resolution, manual overrides, 4-stem extraction (Demucs or deterministic STFT crossover fallback), stem validator (alignment, phase sum, leakage, LUFS, residual), CC0 demo generator, provenance/job reports |
| `tools/dj-crate/synth-crate-adapter.py` | AudioCraft / ACE-Step / Stable Audio Tools / YuE licence boundaries | Pre-show `plan`/`generate` hooks with provenance/licence metadata and hard live-benchmark guard |
| `hosted_studio_hud` + `docs/STUDIO_MCP_V1_4_SPEC.md` | — (new protocol surface) | One compact meter-aware HUD (`4/4` & `7/8`), performer telemetry, full v1.4 contract |
| Championship benchmark (Wave 2) | Jarri-Spooty provenance; REA evidence discipline | Frozen-round runner, challenge reveal timestamps, blind `-14 LUFS` pack, adaptive 70/30→50/50→40/60 ranking, held-incomplete-evidence rules, third-party recompute audit |

## 6. Sources

- Demucs — https://github.com/facebookresearch/demucs · https://pypi.org/project/demucs/ · LICENSE
- Spooty — https://github.com/4peace1/spooty
- Jarri-Spooty — https://github.com/TorMatzAndren/jarri-spooty
- Harmony — https://github.com/azimul-kabir/harmony · PR #76
- Spotiarr — https://github.com/mralexsaavedra/spotiarr
- spotDL — https://github.com/spotDL/spotify-downloader
- AudioCraft — https://github.com/facebookresearch/audiocraft · `LICENSE_weights`
- ACE-Step — https://github.com/ace-step/ACE-Step · https://huggingface.co/ACE-Music/Ace-Step1.5
- Stable Audio Tools — https://github.com/Stability-AI/stable-audio-tools ·
  https://huggingface.co/stabilityai/stable-audio-open-1.0 · https://huggingface.co/stabilityai/stable-audio-open-small
- YuE — https://github.com/multimodal-art-projection/YuE · https://huggingface.co/m-a-p/YuE-s1-7B-anneal-en-cot
- REA — https://github.com/morluto/rea

Machine-readable snapshot: [`dj-crate-audit-snapshot.json`](../../tools/dj-crate/audit-snapshot.json).

