# StrudelAI

**AI-Powered Live Coding Music System** with Voice Control, Synplant Genetic Sound Design, and Professional DJ Tools.

**Live:** [https://strudelai.party/](https://strudelai.party/)

[Install the StrudelAI plugin for ChatGPT or Codex](https://uset82.github.io/StrudelAI/). Each musician signs in and pairs their own studio.

**Browser music workstation** built on [Strudel](https://strudel.cc/) with:
- **Code** (5-track live coding editor)
- **Arrange** (timeline view)
- **Garden** (genetic sound design)
- **DJ** (dual-deck mixer with EQ, filter, pads)
- **SSNN** (neural synth specimen)
- **Voice Lab** (TTS, effects, recording)
- **ChatGPT/Codex plugin** over MCP for AI-driven music creation (with user approval)

**Status:** Beta. Built for live coding festivals, music producers, and creative technologists.

---

## ✨ Features

### Core Features
- **🎤 Voice Control:** Speak natural language commands to create music
- **🤖 AI-Powered:** Uses [DeepSeek V3.1 Nex N1](https://openrouter.ai/nex-agi/deepseek-v3.1-nex-n1:free) (free) via OpenRouter
- **🎹 Live Coding Engine:** Generates Strudel (TidalCycles) patterns in real-time
- **📊 Real-Time Analysis:** FFT spectrum analyzer with frequency band visualization
- **🎚️ Track Layering:** Ableton-style 5-track system (Drums, Bass, Melody, Voice, FX)

### 🎙️ Voice Synthesizer / Voice Lab (NEW)
Browser-native voice processing and synthesis suite:
- **Text-to-Speech (TTS):** Custom presets (Robot, Alien, Cyber-Chant, Deep-Space, Whisper) powered by the Web Speech API.
- **Audio Recording:** Live microphone capture with real-time feedback.
- **Waveform Rendering:** Interactive wave visualizer using WaveSurfer.js.
- **Multi-Effects DSP Chain:** Real-time processing via Tone.js (Pitch Shift, Distortion, BitCrusher, Chorus, Tremolo, Delay, Reverb).
- **Procedural Ambience Layering:** Layer background noise (rain, wind, thunder, space hum, telemetry alerts) using synthesized sound generators.
- **WAV Export & Registering:** Build-to-file exports using Tone.Offline and custom binary WAV encoding, automatically registered into the Strudel audio workspace.
- **AI Commands:** Automatically configure settings, presets, and text using voice/text chat commands.

### 🌱 Synplant Garden (NEW - December 2025)
Grow and evolve sounds using genetic algorithms, inspired by Sonic Charge's Synplant:
- **Genetic Sound Design:** Seeds that grow into unique instrument sounds
- **3-Tab Interface:** Grow / Tweak / DJ modes for different workflows
- **Forest Grid:** 3x3 seed visualization with mutation controls
- **Parent Seed System:** Evolve sounds from a parent seed
- **Garden Shelf:** Save and organize your favorite sound seeds
- **Mutation Depths:** Gentle → Wild → Chaotic → Extreme mutations
- **FX Options:** Filter, Reverb, Delay, and Neuro effects per seed
- **Build-up/Drop Presets:** Riser, Sweep, Tension, Pitch Rise for transitions

### 🎛️ DJ Mixer View (NEW)
Professional dual-deck DJ interface with:
- **Dual Decks (A/B):** Load and mix synthetic or uploaded tracks
- **EQ Controls:** 3-band EQ (Low, Mid, High) per deck
- **Filter Knob:** Resonant filter sweep for DJ transitions
- **Crossfader:** Smooth mixing between decks
- **Pad Performance:** 8 pads per deck with FX (Reverb, Echo, Roll, Filter)
- **Track Library:** Built-in patterns and two CC0 demo recordings
- **Audio Import:** Decode cleared local files and see their waveform and peak level
- **Beatgrid Import:** Supply BPM and downbeat for tracks that do not have a verified grid

### Track drafts and IDE tools
- Edit, test, audition and undo Strudel track changes in chat or Code.
- Discover and run the same track-edit commands with a local CLI or MCP host, then import the staged change for approval in the browser. See the [IDE and chat guide](docs/STUDIO_IDE_GUIDE.md).

### 🧠 MusicGen Integration
- Generate real AI audio samples using Facebook's MusicGen model
- Create drums, bass, melody, and FX with natural language prompts

### 👁️ Frequency Awareness
- AI analyzes current audio to avoid frequency clashing
- Smart layering recommendations

---

## 🚀 Quick Start

### 1. Install Node.js Dependencies

```bash
npm install
```

### 2. Environment Variables

Create a `.env.local` file:

```env
# Optional: cloud model access; local track drafting and tests do not need this
OPENROUTER_API_KEY=your_openrouter_api_key_here

# Optional
GOOGLE_API_KEY=your_gemini_api_key_here
NEXT_PUBLIC_APP_URL=http://localhost:3000
MODEL_NAME=nex-agi/deepseek-v3.1-nex-n1:free
```

### 3. Run Development Server

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000)

---

## 🎮 Usage Guide

### Main Views

The app has multiple views accessible from the navigation:

1. **🎹 Sonic Interface** - Main AI-powered music creation
2. **🌱 Synplant Garden** - Genetic sound design and evolution
3. **🎛️ DJ Mixer** - Professional dual-deck mixing
4. **🎙️ Voice Lab** - Advanced Voice Synthesis & Effects processing
5. **📝 Strudel Code** - Direct code editing with live preview

### Synplant Garden Workflow

1. **Grow Tab:** Watch seeds evolve into sounds
2. **Tweak Tab:** Fine-tune parameters (Attack, Decay, Filter, etc.)
3. **DJ Tab:** Access build-ups, drops, and transition tools
4. Click any seed to hear it, long-press to apply to a track

### DJ Mixer Workflow

1. Load the included CC0 demo recordings or import audio files you have permission to mix. YouTube and other streaming links are not supported deck sources; the Studio does not use a video player, API, or converter to load them.
2. Use EQ and filter to shape each deck
3. Use the crossfader to mix between decks
4. Trigger pads for live effects and sounds

### Voice Lab Workflow

1. **Synthesize/Record:** Select a preset and generate voice using Text-to-Speech, or record live audio using your microphone.
2. **Shape Audio:** Customize Pitch, Distortion, Filter, Delay, and Reverb via the DSP Effects Chain sliders.
3. **Layer Ambience:** Add procedural background layers (e.g. Space Hum, Wind, or Telemetry Alerts) and adjust their mix level.
4. **Export & Integrate:** Export the custom processed clip as a WAV file. It will automatically compile and register into the Strudel runtime, ready to be sequenced using code (e.g. `s("voice")`).

### Voice/Text Commands

**Creating Music:**
- "Start a techno beat at 130 BPM"
- "Add a dark bassline"
- "Create an ethereal melody"
- "Add some atmospheric FX"

**Controlling Playback:**
- "Stop" or "Silence"
- "Clear all tracks"
- "Mute the melody"

---

## Local IDE tools and tests

```sh
npm run --silent studio -- tools list
npm run --silent studio -- test run bass-edit-undo
npm run test:studio-cli
```

Use the [IDE and chat guide](docs/STUDIO_IDE_GUIDE.md) for the browser snapshot round trip and local MCP configuration. The [Studio agent and DJ task plan](docs/STUDIO_AGENT_AND_DJ_TASK_PLAN.md) tracks the larger rollout.

---

## 🧠 MusicGen Setup (Optional - Requires GPU)

### Requirements

- **NVIDIA GPU** with CUDA support (8GB+ VRAM recommended)
- **Python 3.10+**
- **PyTorch with CUDA**

### Installation

```bash
# Create virtual environment
python -m venv .venv
.venv\Scripts\activate  # Windows
# source .venv/bin/activate  # Linux/macOS

# Install PyTorch with CUDA
pip install torch torchaudio --index-url https://download.pytorch.org/whl/cu118

# Install MusicGen dependencies
pip install transformers accelerate flask flask-cors
```

### Running the MusicGen Server

```bash
python tools/musicgen_server.py
```

---

## 🛠️ Tech Stack

### Frontend
- **Next.js 16** - React framework with App Router
- **React 19** - Latest React with concurrent features
- **TypeScript** - Type-safe development
- **Tailwind CSS 4** - Modern utility-first styling
- **Lucide React** - Icon library

### Backend
- **Node.js** - Custom server with Socket.IO
- **Socket.IO** - Real-time WebSocket communication

### AI
- **Google Gemini** - Primary AI model
- **Grok** - Alternative AI (via OpenRouter)
- **MusicGen** - Meta's AI audio generation (optional)

### Audio
- **Strudel** - JavaScript port of TidalCycles
- **Superdough** - Audio synthesis engine
- **Web Audio API** - Browser audio processing

### Validation & Guardrails
- **StrudelCodeAudioValidationAgent** - Multi-skill validation pipeline verifying syntax, scale alignment (target key), instrument intent (valid sample aliases vs. request), sample index limits, and expected vs. analyzed frequency energy (kick, snare, hi-hat).

---

## 📁 Project Structure

```
StrudelAI/
├── src/
│   ├── app/
│   │   ├── api/
│   │   │   ├── agent/route.ts    # AI music generation
│   │   │   └── complete/route.ts # Code autocomplete
│   │   ├── page.tsx              # Main app entry
│   │   └── globals.css           # Global styles
│   ├── components/
│   │   ├── SonicInterface.tsx    # Main AI music UI
│   │   ├── SynplantGarden.tsx    # Genetic sound design
│   │   ├── DJMixerView.tsx       # Dual-deck DJ interface
│   │   ├── VoiceSynthesizer.tsx  # Advanced Voice Lab interface
│   │   ├── StrudelCodeView.tsx   # Live code editor
│   │   ├── SpectrumAnalyzer.tsx  # FFT visualization
│   │   ├── TrackStrip.tsx        # Track controls
│   │   └── ArrangementView.tsx   # Timeline view
│   ├── hooks/
│   │   └── useSonicSocket.ts     # WebSocket + state management
│   ├── lib/
│   │   ├── strudel/engine.ts     # Audio engine with layer system
│   │   ├── studio/              # Validated drafts and shared studio commands
│   │   ├── synplant/genome.ts    # Genetic sound algorithms
│   │   ├── dj/audio-deck.ts      # DJ deck audio processing
│   │   ├── gemini/client.ts      # Gemini AI client
│   │   ├── musicgen/client.ts    # MusicGen AI client
│   │   └── voice-synthesizer/    # Voice DSP, presets & export
│   └── types/
│       └── sonic.ts              # TypeScript interfaces
├── tools/
│   ├── studio-cli.ts             # Local JSON command and test runner
│   ├── studio-mcp.ts             # Local stdio MCP server
│   ├── musicgen_server.py        # AI audio generation server
│   └── musicgen_batch.py         # Batch audio generation
├── server.ts                     # Custom Socket.IO server
├── package.json
└── .env.local                    # API keys (create this)
```

---

## 🔧 Troubleshooting

### "No audio playing"
1. Click the **Play** button to start playback
2. Make sure your browser allows audio autoplay
3. Check browser console for errors

### "Snapshot no longer matches this project"

Export a fresh snapshot in Code, check its revision, and stage the IDE draft again. The import leaves newer edits untouched.

### "Rate limited"
- API rate limits apply. Wait a moment and try again.
- Consider upgrading your API plan for higher limits.

---

## 📜 License

This project is licensed under the [GNU Affero General Public License v3.0 or later (AGPL-3.0-or-later)](LICENSE).

StrudelAI builds on [Strudel](https://strudel.cc/) (`@strudel/core` and companion packages, licensed under `AGPL-3.0-or-later`). As a derivative work, StrudelAI is distributed under the same licence.

---

## 🙏 Credits & Attribution

### Core Framework
- **[Strudel](https://strudel.cc/)** — Live coding music framework (`AGPL-3.0-or-later`)
- **[TidalCycles](https://tidalcycles.org/)** — Original live coding language and community
- **[Synplant](https://soniccharge.com/synplant)** — Inspiration for genetic sound design

### Sample Libraries & Demo Recordings

#### Bundled DJ Demo Tracks (`src/lib/dj/demo-tracks.json`, `public/dj-demo/README.md`)
- **"Extended"** and **"Drama"** by **Tricks & Traps** (*Different Reality*, [OpenGameArt](https://opengameart.org/content/free-rhythm-game-music-pack-2)) — [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)

#### Rock Sample Bank & Drum Breaks (`public/studio-sounds/README.md`)
- **[Karoryfer Samples](https://shop.karoryfer.com/pages/free-samples)** — Big Rusty Drums, Growlybass, Shinyguitar — [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)

#### Orchestra Pack & SSNN Recorded Sources (`public/studio-sounds/README.md`, `public/audio/ssnn/SOURCES.md`)
- **[Versilian Community Sample Library (VCSL)](https://github.com/sgossner/VCSL)** — Kalimba, vibraphone, and orchestral samples — [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)

#### Downloaded Instrument Soundfonts (`public/studio-sounds/README.md`)
- **Fluid R3 GM** by Frank Wen (via [WebAudioFont](https://github.com/surikov/webaudiofontdata)) — MIT
- **GeneralUser GS** by S. Christian Collins — [GeneralUser GS licence 2.0](https://github.com/surikov/webaudiofontdata/blob/master/sf2/GeneralUserGS_LICENSE.txt)
- **Salamander Grand Piano** by Alexander Holm (from [dough-samples](https://github.com/felixroos/dough-samples)) — [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/)

#### Optional Manual DJ Download Catalog (`src/lib/dj/downloadCatalog.ts`)
- **[BarkTunes](https://barktunes.jp/)** (Japan) — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
- **[Incompetech / Kevin MacLeod](https://incompetech.com/)** (United States) — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
- **[OpenGameArt](https://opengameart.org/)** community artists (Fupi, mrpoly, MintoDog, Vitalezzz) — [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)

### Voice Lab Audio DSP (`public/worklets/voice/`)
- **RNNoise** (`@jitsi/rnnoise-wasm`, see `public/worklets/voice/RNNoise-COPYING.txt`)
- **Signalsmith Linear & Signalsmith Stretch** — MIT (see `public/worklets/voice/Signalsmith-Linear-LICENSE.txt` and `Signalsmith-Stretch-LICENSE.txt`)

### AI & Infrastructure
- [Google Gemini](https://ai.google.dev/) — AI language model
- [OpenRouter](https://openrouter.ai/) — AI model gateway
- [Meta MusicGen / Audiocraft](https://github.com/facebookresearch/audiocraft) — Optional local AI audio generation server

### Additional Tools
- Next.js, React, TypeScript, Tailwind CSS
- Tone.js, Web Audio API, Superdough
- Three.js, React Three Fiber
