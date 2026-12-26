# Aether Sonic rock sample bank

The recordings in `rock-v1` were released by Karoryfer Samples under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). The [publisher’s licensing statement](https://shop.karoryfer.com/pages/free-samples) confirms the CC0 release.

- Big Rusty Drums supplies a close-mic kick, top-mic snare, and closed hi-hat. [Pinned source](https://github.com/sfzinstruments/karoryfer.big-rusty-drums/tree/f07ce00df34a46b6b08375be56fe116cf15782bc)
- Growlybass supplies sustained electric bass samples. [Pinned source](https://github.com/sfzinstruments/karoryfer.growlybass/tree/4f483268fc66b5a6d5781d421c0d11b8d08d3fc6)
- Shinyguitar supplies clean electric pickup recordings. [Pinned source](https://github.com/sfzinstruments/karoryfer.shinyguitar/tree/57243cca85277dbcc120ce17c6178032f93c80f3)

The browser files are 44.1 kHz PCM WAV. A fixed level trim per instrument preserves attacks and relative loudness across its takes and velocity bands. The pack measures pitched samples against their sounding roots, corrects small tuning offsets, and limits them to 820 ms with a short fade at the end for riff playback. Growlybass WAV filenames label notes one octave above their sounding pitch. The catalog records the sounding root with the source path, original measured frequency, articulation, velocity band, alternate take, level trim, and SHA-256.

Run `python scripts/package-studio-samples.py` with ffmpeg on PATH to rebuild, or add `--verify` to verify the existing pack without downloading. The app serves these files from the same origin. It fetches a bank only when playback uses it.

## Instruments downloaded while you play

`src/lib/audio/instrumentCatalog.ts` lists these. The browser fetches a recording the first time a score uses it, and a synth covers until it arrives.

- **Fluid R3 GM** by Frank Wen, [MIT licence](https://github.com/Truly-Free-Inc/hub-studio/releases/tag/pack-fluidr3-gm-v3.1): almost every `gm_…` instrument and its everyday name.
- **GeneralUser GS** by S. Christian Collins, [GeneralUser GS licence 2.0](https://github.com/surikov/webaudiofontdata/blob/master/sf2/GeneralUserGS_LICENSE.txt): `gm_tremolo_strings`, `gm_synth_strings_2` and `gm_tinkle_bell`.
- **Salamander Grand Piano** by Alexander Holm, [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/): `piano`, from [dough-samples](https://github.com/felixroos/dough-samples).

[WebAudioFont](https://github.com/surikov/webaudiofontdata) converted the first two. Run `node tools/measure-instruments.mjs` to measure their tuning and loudness again.

## Drum breaks

`breaks-v1` holds four loops of two bars. They are original patterns, played by `node tools/render-breaks.mjs` on the kick, snare and hi-hat of `rock-v1`, so they are CC0 like those recordings. No existing record was sampled.

The wavetables (`wt_…`) and console sounds (`z_…`) have no files: the browser works them out.

## Audition

For manual audition, paste one of the expressions exported by `STUDIO_SOUND_DEMOS` into the studio code editor and select Run.

## Orchestra pack

[VCSL](https://github.com/sgossner/VCSL) by Versilian Studios, CC0: percussion, winds, harps, organs, pianos and mallets, listed in `src/lib/audio/soundPackCatalog.ts`.

`src/lib/audio/packTuning.ts` holds the real note, level and start of every pitched recording, because the file names are an octave low and the levels differ by up to 75 dB. Run `node tools/measure-pack-instruments.mjs` to measure them again. Chrome refuses GitHub's answer for paths with a comma in them, so those files come through jsDelivr.
