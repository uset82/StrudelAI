# 🎧 DJ Mixer User Guide

A complete guide to using the DJ Mixer in StrudelAI. Learn to mix like a pro!

---

## 📋 Table of Contents
1. [Overview](#overview)
2. [Interface Layout](#interface-layout)
3. [Getting Started](#getting-started)
4. [Step-by-Step Tutorials](#step-by-step-tutorials)
5. [Controls Reference](#controls-reference)
6. [Tips & Tricks](#tips--tricks)

---

## Overview

The DJ Mixer provides a realistic dual-deck mixing experience with:
- **Two independent decks** (A and B) with rotating platters
- **Crossfader** for smooth transitions between decks
- **EQ controls** (Low, Mid, High) per channel
- **Filter knobs** for sweeping effects
- **Tempo** follows the other deck’s effective BPM; **Beat Match** can also align two playing file decks when both beatgrids are set
- **Drum pads** for live performance triggers
- **Track browser** to load different patterns

---

## Interface Layout

```
┌─────────────────────────────────────────────────────────────────┐
│                                                                 │
│   ┌─────────────┐     ┌─────────────┐     ┌─────────────┐      │
│   │   DECK A    │     │   MIXER     │     │   DECK B    │      │
│   │  (Cyan)     │     │   PANEL     │     │  (Magenta)  │      │
│   │             │     │             │     │             │      │
│   │  [PLATTER]  │     │  EQ Knobs   │     │  [PLATTER]  │      │
│   │             │     │  Faders     │     │             │      │
│   │  [PADS]     │     │  Crossfader │     │  [PADS]     │      │
│   │  Tempo      │     │  Browse     │     │  Tempo      │      │
│   │  Sync/Cue   │     │             │     │  Sync/Cue   │      │
│   └─────────────┘     └─────────────┘     └─────────────┘      │
│                                                                 │
└─────────────────────────────────────────────────────────────────┘
```

---

## Getting Started

### Step 1: Open the DJ Mixer
1. Go to http://localhost:3000
2. Click **"Initialize Session"** button
3. Switch to **"DJ"** view using the view selector

### Step 2: Play Your First Track
1. Click **Play** button on Deck A (left side)
2. The platter will start spinning
3. You'll hear the default kick-snare pattern

### Step 3: Add the Second Deck
1. Click **Play** on Deck B (right side)
2. Now both decks are playing!

On **DJ audio sources**, **Load demo decks** selects “Extended” (120 BPM) and “Drama” (130 BPM) by Tricks & Traps without starting playback. These are full [CC0 recordings](https://opengameart.org/content/free-rhythm-game-music-pack-2), served with the app. Their tempos come from the artist; no downbeat has been verified. Press Play on one or both decks when ready.

To use your own recordings, confirm that you have permission to mix the recording, then choose a file or drop one into **DJ audio sources**. The browser keeps it on this device in the current session; the app does not upload it. Choose **Load A** or **Load B** after import. If the browser cannot decode a format, try a local unprotected MP3 or WAV. YouTube and other website links are not deck audio.

### Find music to download and mix

1. In **DJ audio sources**, open **Find downloadable music**. The catalog lists four CC BY 4.0 recordings from [BarkTunes (Japan)](https://barktunes.jp/index.php?lang=en) and [Kevin MacLeod / Incompetech (United States)](https://incompetech.com/music/royalty-free/index.html?isrc=USUAN1400048). In Studio chat, `/dj downloads` lists the same picks.
2. Open the artist page and save the MP3 there. Return to Studio, confirm permission to mix, optionally select the exact track under **Credit for the next file**, then choose or drop the saved file. Studio does not stream or fetch the recording, verify the file's identity, or start playback.
3. Load the imported file on A or B. Use **Suggest beatgrid** or enter your own beatgrid; the artist’s listed BPM is a reference, not a verified grid.

Recording still needs separate permission confirmation for local files. If you selected a matching catalog credit, the exported cue sheet includes the artist, title, source link, license link, and a note about use in a mix. Keep those credits with anything you share under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

The waveform for each recording is derived from its decoded audio. **DJ peak** measures the DJ master in dBFS, including file decks, built-in Strudel patterns, and pads. The master leaves 3 dB of headroom; reduce trim if boosted or layered tracks approach 0 dBFS. A local file's tempo is shown as unknown until you accept a suggestion, edit the grid, or import one.

---

## Step-by-Step Tutorials

### 🎓 Tutorial 1: Basic Crossfade Mix

Learn to smoothly transition between two tracks.

| Step | Action | Result |
|------|--------|--------|
| 1 | Press **Play** on Deck A | Deck A starts playing |
| 2 | Move crossfader to the LEFT (-1) | Only Deck A is audible |
| 3 | Press **Play** on Deck B | Deck B starts (but muted by crossfader) |
| 4 | Slowly move crossfader to CENTER (0) | Both decks blend 50/50 |
| 5 | Continue moving crossfader to RIGHT (+1) | Deck B takes over completely |

**Pro Tip:** Use slow movements for smooth transitions!

---

### 🎓 Tutorial 2: Using the EQ

Shape the sound by boosting or cutting frequencies.

**The 3 EQ Bands:**
- **HI (High)** - Controls treble/cymbals/hi-hats (2500Hz+)
- **MID** - Controls vocals/lead sounds (around 1200Hz)
- **LO (Low)** - Controls bass/kick drums (below 300Hz)

**Exercise: EQ Swap Transition**
| Step | Action | Why |
|------|--------|-----|
| 1 | Play both decks, crossfader center | Both tracks playing |
| 2 | Turn Deck A's **LO** knob to minimum | Removes Deck A's bass |
| 3 | Turn Deck B's **LO** knob to maximum | Deck B's bass dominates |
| 4 | Slowly swap the LO knobs back | Smooth bass transition! |

---

### 🎓 Tutorial 3: Filter Sweeps

Create dramatic sweep effects with the filter knob.

| Position | Effect |
|----------|--------|
| Left (0) | Low-pass filter at 300Hz (muffled, underwater sound) |
| Center (0.5) | No filter (full sound) |
| Right (1) | High-pass filter at 9000Hz (thin, tinny, no bass) |

**Exercise: The Filter Drop**
1. Play Deck A
2. Turn filter knob slowly to the LEFT (low-pass opens up)
3. Quickly snap back to CENTER for dramatic effect!

---

### 🎓 Tutorial 4: Tempo Matching (Beat Matching)

Essential skill for seamless mixing.

| Step | Action |
|------|--------|
| 1 | Note the BPM display on each deck |
| 2 | If Deck B is faster, lower its Tempo fader |
| 3 | If Deck B is slower, raise its Tempo fader |
| 4 | Click **Tempo** on Deck B to follow Deck A’s BPM. This does not match the beat phase. |

**Tempo Range:** 50% to 200% of original speed

To align beat phase as well, choose a file in the library and open **Edit grid**. **Suggest beatgrid** analyzes the first 72 seconds on your device. It reports an estimated BPM and beat offset when confident; it never changes a saved grid automatically. The offset is not a verified musical downbeat, so check it by ear. When estimates are weak, enter BPM and a beat position yourself or use **Import grid** with JSON such as `{"bpm":120,"downbeatSec":0.25}`. Repeat for the second file.

Start both decks, choose **Ref** on the leader, then select **Beat Match**. The follower jumps to the nearest matching beat at the next safe deadline on the browser audio clock. This aligns beat positions; it does not identify phrases or alter key independently from playback speed.

### Prepare a reusable demo set

Open **DJ set drafts** in Studio or the standalone DJ mixer. Select **Prepare demo set**, ask chat with `/dj` and the [set JSON](STUDIO_IDE_GUIDE.md#prepare-a-portable-dj-set-from-chat-or-an-ide), or import an IDE plan. Review which recording goes on each deck and the proposed fade length. **Load planned decks** replaces both stopped decks only after both recordings have been verified. Loading doesn't play, sync, crossfade, cue, or record. If one request fails or you cancel the load, neither deck selection changes. **Download set plan** saves just the assignments and fade settings so you can try the same setup again.

Once the set is loaded, confirm the two grids, start both decks, and use **Beat Match**. Then review the copied settings in **Phrase transition**. Start recording separately if you want a WAV and cue sheet.

### Schedule a phrase transition

1. Prepare two file decks with aligned, complete grids. Leave loops off and make sure both tracks have enough time left.
2. In **Phrase transition**, choose a leader and 4, 8, or 16 bars. **Preview transition** checks the live decks and describes the proposed fade without changing playback. The default is eight bars. You can also ask chat, “Plan an eight-bar transition from Deck A to Deck B,” or paste a proposal from the [IDE tools](STUDIO_IDE_GUIDE.md).
3. Choose **Confirm next bar** only when you're ready. The mixer checks the inputs again and schedules both gain curves on the audio clock. The fade begins at the leader’s next safe bar and goes from the current fader position to the destination deck. If the follower’s bar starts do not line up, the preview calls that out.
4. **Cancel transition** holds the current balance. Moving the crossfader or either channel fader takes over immediately; pausing a deck or changing its timing also cancels. **Stop DJ decks** cancels the schedule and pauses both decks without changing the regular Studio transport.

The fade uses [Web Audio gain automation](https://webaudio.github.io/web-audio-api/#dom-audioparam-setvaluecurveattime). It does not automatically start decks, choose compatible songs, detect phrases, or schedule the built-in Strudel pattern decks. Use the manual crossfader when grids are uncertain or you want a custom transition.

---

### 🎓 Tutorial 5: Using Drum Pads

Trigger one-shot sounds for live performance.

Each deck has 4 pads:

| Pad | Deck A Sound | Deck B Sound |
|-----|--------------|--------------|
| 1 | Kick Drum | Kick 2 |
| 2 | Snare | Snare 2 |
| 3 | Hi-Hat | Hi-Hat 2 |
| 4 | Clap | Clap 2 |

**Exercise: Add Fills**
1. Play Deck A
2. During the loop, tap Pad 1 (kick) rhythmically
3. Add Pad 3 (hi-hat) for extra groove

---

### 🎓 Tutorial 6: Loading Different Tracks

Browse and load different patterns.

| Step | Action |
|------|--------|
| 1 | Turn the **Browse** knob in the mixer section |
| 2 | Display shows "Track 01", "Track 02", etc. |
| 3 | Click **Load A** to load pattern into Deck A |
| 4 | Click **Load B** to load pattern into Deck B |

**Available Patterns:**
- Track 01: Kick-Snare
- Track 02: Hi-Hat
- Track 03: Kick-Clap
- Track 04: Bass

---

### 🎓 Tutorial 7: Beat Match reference

**Ref** chooses the leader for Beat Match. Hot Cue pads mark track positions. For actual headphone preview, connect a separate output, choose it with **Choose headphones**, and play **Test cue**. Confirm that you hear it only in the headphones before enabling **Cue A** or **Cue B**. This previews the playing file before its channel fader and crossfader. It does not include pads or built-in Strudel patterns.

If the browser cannot select or distinguish a separate device, cue is unavailable and stays off; nothing falls back to the speakers. A device change disables cue until you select an output again. This feature uses the browser’s [Audio Output Devices API](https://www.w3.org/TR/audio-output/).

### Record the DJ master

1. Load a file or built-in pattern on either deck. Included CC0 tracks and built-in patterns can be recorded; for local files, separately confirm that you can record and export a mix containing them.
2. Select **Start recording**, play the decks, and use the channel controls and crossfader. Deck source changes are locked until recording stops. The DJ master includes the DJ decks and pads but excludes the headphone cue and the regular Studio output.
3. Select **Stop recording**, then download the **WAV** and **cue sheet**. The cue sheet contains source credits and observed transport/crossfader positions. Recording stays on your device, is capped at two minutes or 24 MiB of stereo PCM, and is discarded if you cancel. A download does not by itself authorize public performance or sharing.

---

## Controls Reference

### Deck Controls
| Control | Function |
|---------|----------|
| **Play/Pause** | Start/stop the deck |
| **Tempo Fader** | Speed adjustment (0.5x to 2x) |
| **Tempo** | Follow the other deck's effective BPM without phase alignment |
| **Beat Match** | Match the follower's BPM and, with two playing file decks and complete grids, schedule phase alignment |
| **Ref** | Prefer this deck for Beat Match |
| **Pads 1-4** | Trigger one-shot sounds |

### Mixer Controls
| Control | Function |
|---------|----------|
| **Trim** | Input gain per channel |
| **HI/MID/LO** | 3-band EQ |
| **Filter** | Low-pass ↔ High-pass |
| **Channel Fader** | Volume per channel |
| **Crossfader** | Balance A ↔ B |
| **Master** | Main output volume |
| **Browse** | Select track number |
| **Load A/B** | Load selected track |

---

## Tips & Tricks

### 🔥 Pro Tips

1. **Use EQ instead of crossfader** for cleaner transitions
2. **Cut the bass first** when mixing in a new track
3. **Small tempo adjustments** are less noticeable than big jumps
4. **Practice with simple patterns** before complex mixes
5. **Listen to the beat** - tap along to feel the rhythm

### ⚡ Keyboard Shortcuts
(If supported by your browser)
- Click platters to **Play/Pause**
- Use mousewheel on knobs for fine control

---

## Troubleshooting

| Issue | Solution |
|-------|----------|
| No sound | Click "Initialize Session" first |
| Deck not playing | Make sure crossfader includes that deck |
| Volume too low | Check Trim, Fader, and Master levels |
| Sounds distorted | Lower the Trim and Master knobs |

---

Happy Mixing! 🎛️🎵
