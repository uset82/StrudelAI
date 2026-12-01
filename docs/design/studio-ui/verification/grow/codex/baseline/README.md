# Grow baseline

Tested commit `1a76510eefff64a90a22c56a78ff2f04bef784f7` in a dedicated production build on port 3136. All captures and fixture edits used room `grow-baseline-1a76510`. The Chrome desktop viewport was 1440×900. The mobile viewport was 390×844 with Chrome touch emulation.

- [x] Captured the mounted Grow surface before playing. The phone opens with the lower part of the plant below the fold. The gesture recording scrolls it into view. [Desktop](grow-1440x900.png) · [Phone](grow-390x844.png)
- [x] Held the D♯ branch, dragged it through 0%, 25%, 50%, 100%, 50% and 0% growth, then released. The measured spectral centroid rose from 383 to 792 Hz on desktop and from 383 to 804 Hz on emulated touch. The main transport stayed disarmed. [Mouse recording](mouse-gesture.webp) · [Touch recording](touch-gesture.webp) · [Mouse audio](garden-held-mouse.flac) · [Touch audio](garden-held-touch.flac)
- [x] Held the branch again, then pressed Escape on desktop or sent a native touch cancellation on mobile. RMS fell from 0.2205 and 0.2198 respectively to zero. Leaving Garden during a separate held preview also produced zero RMS. Both fresh documents opened with zero audio contexts and zero microphone requests. The mobile test completed a deliberate tap before the measured drag to unlock browser audio. [Measurements](garden-held.json) · [Escape audio](garden-cancel-mouse.flac) · [Touch-cancel audio](garden-cancel-touch.flac)
- [x] Typed a four-step bass phrase, applied it to Bass, then selected the Sub clip and pressed Left twice. It moved from bars 9–16 to 7–14. The fixture includes the original typed source, the exported normalized track source and the move command for the starter Playlist. [Room fixture](room-fixture.json) · [Initial project](project-initial.json) · [Applied bass](project-handwritten.json) · [Edited Playlist](playlist-manual-move.png)
- [x] Imported a version-one Garden recipe for bass using seed `baseline-bass`, Wild depth and variant index 8. The Patches form exposed indices 0 through 8. The imported recipe staged a different triangle patch against revision 1. All five applied tracks, the current revision and all four Playlist clip positions matched the pre-import state. [Staged project](project-legacy-staged.json)

## Replay

Use the linked runner from the working tree and point it at an export of the recorded SHA. The capture run reused locally installed dependencies in the isolated build. To create another build from its lockfile, run the following PowerShell commands from the repository root.

```powershell
$runner = (Resolve-Path 'docs/design/studio-ui/verification/grow/codex/baseline/replay.py').Path
$replayRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("strudel-grow-" + [guid]::NewGuid())
$source = Join-Path $replayRoot 'source'
$archive = Join-Path $replayRoot 'source.zip'
$evidence = Join-Path $replayRoot 'evidence'
New-Item -ItemType Directory -Path $source | Out-Null
git archive -o $archive 1a76510eefff64a90a22c56a78ff2f04bef784f7
Expand-Archive -LiteralPath $archive -DestinationPath $source
Push-Location $source
npm.cmd ci
npm.cmd run build
$env:NODE_ENV = 'production'
$env:PORT = '3136'
$server = Start-Process -FilePath 'node.exe' -ArgumentList @('--import','tsx','server.ts') -WorkingDirectory $source -WindowStyle Hidden -PassThru
Pop-Location
python -m pip install playwright Pillow soundfile
python $runner --source $source --out $evidence --origin http://127.0.0.1:3136
Stop-Process -Id $server.Id
```

Start the runner after the isolated server accepts connections. It expects desktop Chrome, Python Playwright and Node.js. The captured runs used `--only room` and `--only audio` independently. Each exited 0. A repeat of the complete runner against the same build also exited 0. The room pass drives the visible controls and downloads actual project snapshots. The audio pass reuses the pinned build’s Web Audio measurement and pointer regression harness, gives each viewport a fresh document in the same room, and records ten mounted frames per gesture sequence. The FLAC files preserve the captured 48 kHz 16-bit samples losslessly. The measurements describe browser output and emulated touch. Physical phone input and loudspeaker volume were outside this baseline.
