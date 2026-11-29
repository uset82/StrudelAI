# Aether Sonic rock sample bank

The recordings in `rock-v1` were released by Karoryfer Samples under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). The [publisher’s licensing statement](https://shop.karoryfer.com/pages/free-samples) confirms the CC0 release.

- Big Rusty Drums supplies a close-mic kick, top-mic snare, and closed hi-hat. [Pinned source](https://github.com/sfzinstruments/karoryfer.big-rusty-drums/tree/f07ce00df34a46b6b08375be56fe116cf15782bc)
- Growlybass supplies sustained electric bass samples. [Pinned source](https://github.com/sfzinstruments/karoryfer.growlybass/tree/4f483268fc66b5a6d5781d421c0d11b8d08d3fc6)
- Shinyguitar supplies clean electric pickup recordings. [Pinned source](https://github.com/sfzinstruments/karoryfer.shinyguitar/tree/57243cca85277dbcc120ce17c6178032f93c80f3)

The browser files are 44.1 kHz PCM WAV. A fixed level trim per instrument preserves attacks and relative loudness across its takes and velocity bands. The pack measures pitched samples against their sounding roots, corrects small tuning offsets, and limits them to 820 ms with a short fade at the end for riff playback. Growlybass WAV filenames label notes one octave above their sounding pitch. The catalog records the sounding root with the source path, original measured frequency, articulation, velocity band, alternate take, level trim, and SHA-256.

Run `python scripts/package-studio-samples.py` with ffmpeg on PATH to rebuild, or add `--verify` to verify the existing pack without downloading. The app serves these files from the same origin. It fetches a bank only when playback uses it.

For manual audition, paste one of the expressions exported by `STUDIO_SOUND_DEMOS` into the studio code editor and select Run.
