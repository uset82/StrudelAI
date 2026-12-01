// Test for the DJ deck primitives: dual waveform bar, EQ kill / FX cluster,
// pre-listen badge and the mobile crossfader dock.

import assert from 'node:assert/strict';
import Module from 'node:module';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// Next.js bundles CSS modules; stub every `.css` import with an identity proxy
// so the components can render under plain tsx + react-dom/server.
const moduleHook = Module as unknown as {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
};
const cssProxy: Record<string, unknown> = new Proxy(
  {},
  {
    get: (_target, prop) => (typeof prop === 'symbol' ? undefined : prop),
  },
);
const cssModuleStub = { __esModule: true, default: cssProxy };
const originalLoad = moduleHook._load;
moduleHook._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request.endsWith('.css')) return cssModuleStub;
  return originalLoad.call(this, request, parent, isMain);
};

const noop = () => {};
const count = (haystack: string, needle: string) => haystack.split(needle).length - 1;

async function main() {
  // ── DjDualWaveformBar ───────────────────────────────────────────────
  const { DjDualWaveformBar } = await import('./src/components/DjDualWaveformBar');
  const dualHtml = renderToStaticMarkup(
    React.createElement(DjDualWaveformBar, {
      deckA: {
        deckId: 'A',
        trackName: 'Kick Loop',
        bpm: 128,
        peaks: Array.from({ length: 100 }, (_, index) => (index % 2 === 0 ? 1 : 0.5)),
        progress: 0.375,
        isPlaying: true,
      },
      deckB: {
        deckId: 'B',
        trackName: 'Bassline',
        bpm: null,
        peaks: [0.5],
        progress: 0,
        isPlaying: false,
      },
      phaseOffsetMs: 12.5,
      onSeek: noop,
    }),
  );
  assert.match(dualHtml, /role="group" aria-label="Dual deck waveforms"/);
  assert.match(dualHtml, /data-deck="A"/);
  assert.match(dualHtml, /data-deck="B"/);
  assert.match(dualHtml, /DECK A/);
  assert.match(dualHtml, /DECK B/);
  assert.match(dualHtml, /Kick Loop/);
  assert.match(dualHtml, /Bassline/);
  assert.match(dualHtml, /128 BPM/);
  assert.match(dualHtml, /— BPM/);
  assert.match(dualHtml, /Playing/);
  assert.match(dualHtml, /Paused/);
  assert.match(dualHtml, /\+12\.5 ms/);
  assert.match(dualHtml, /aria-label="Deck A waveform, Kick Loop, 38% playing"/);
  assert.match(dualHtml, /aria-label="Deck B waveform, Bassline, 0% paused"/);
  assert.match(dualHtml, /style="left:37\.5%"/);
  assert.match(dualHtml, /style="transform:scaleX\(0\.375\)"/);
  assert.match(dualHtml, /style="height:100%"/);
  assert.match(dualHtml, /style="height:50%"/);
  assert.match(dualHtml, />38%</);
  assert.equal(count(dualHtml, 'class="waveformPeak"'), 73);
  assert.equal(count(dualHtml, 'data-playing="true"'), 1);

  const negativeOffsetHtml = renderToStaticMarkup(
    React.createElement(DjDualWaveformBar, {
      deckA: { deckId: 'A', trackName: '', bpm: 127.5, peaks: [], progress: 1.4, isPlaying: false },
      deckB: { deckId: 'B', trackName: 'Dub', bpm: Number.NaN, peaks: [], progress: -0.2, isPlaying: false },
      phaseOffsetMs: -8,
      onSeek: noop,
    }),
  );
  assert.match(negativeOffsetHtml, /−8\.0 ms/);
  assert.match(negativeOffsetHtml, /127\.5 BPM/);
  assert.match(negativeOffsetHtml, /No track loaded/);
  assert.match(negativeOffsetHtml, /style="left:100%"/);
  assert.match(negativeOffsetHtml, /style="left:0%"/);
  assert.match(negativeOffsetHtml, /— BPM/);

  const missingOffsetHtml = renderToStaticMarkup(
    React.createElement(DjDualWaveformBar, {
      deckA: { deckId: 'A', trackName: 'A', bpm: 120, peaks: [], progress: 0, isPlaying: false },
      deckB: { deckId: 'B', trackName: 'B', bpm: 120, peaks: [], progress: 0, isPlaying: false },
    }),
  );
  assert.match(missingOffsetHtml, /Phase<\/span><strong>—<\/strong>/);
  assert.doesNotMatch(missingOffsetHtml, /data-playing="true"/);

  // ── DjEqKillCluster ─────────────────────────────────────────────────
  const { DjEqKillCluster } = await import('./src/components/DjEqKillCluster');
  const eqHtml = renderToStaticMarkup(
    React.createElement(DjEqKillCluster, {
      deckId: 'B',
      killLow: true,
      killMid: false,
      killHigh: false,
      activeFx: ['echo', 'roll'],
      onToggleKill: noop,
      onToggleFx: noop,
    }),
  );
  assert.match(eqHtml, /aria-label="Deck B EQ kill and FX"/);
  assert.match(eqHtml, /aria-label="Deck B EQ kill"/);
  assert.match(eqHtml, /aria-label="Deck B FX"/);
  assert.match(eqHtml, /aria-label="Restore low band on deck B"/);
  assert.match(eqHtml, /aria-label="Kill mid band on deck B"/);
  assert.match(eqHtml, /aria-label="Kill high band on deck B"/);
  assert.match(eqHtml, /aria-label="Disable Echo on deck B"/);
  assert.match(eqHtml, /aria-label="Enable Reverb on deck B"/);
  assert.match(eqHtml, /aria-label="Disable Roll on deck B"/);
  assert.match(eqHtml, />Low</);
  assert.match(eqHtml, />Mid</);
  assert.match(eqHtml, />High</);
  assert.match(eqHtml, />Echo</);
  assert.match(eqHtml, />Reverb</);
  assert.match(eqHtml, />Flanger</);
  assert.match(eqHtml, />Roll</);
  assert.match(eqHtml, /data-killed="true"/);
  assert.equal(count(eqHtml, 'data-active="true"'), 2);
  assert.equal(count(eqHtml, 'aria-pressed="true"'), 3);
  assert.equal(count(eqHtml, 'aria-pressed="false"'), 4);

  // ── DjPreListenBadge ────────────────────────────────────────────────
  const { DjPreListenBadge, formatPreListenDuration } = await import(
    './src/components/DjPreListenBadge'
  );
  assert.equal(formatPreListenDuration(undefined), '00:00.000');
  assert.equal(formatPreListenDuration(0), '00:00.000');
  assert.equal(formatPreListenDuration(-1), '00:00.000');
  assert.equal(formatPreListenDuration(65.432), '01:05.432');
  assert.equal(formatPreListenDuration(59.9995), '01:00.000');

  const previewHtml = renderToStaticMarkup(
    React.createElement(DjPreListenBadge, {
      label: 'CUE PREVIEW',
      durationSec: 65.432,
      peakDbfs: -6.5,
      integratedLufs: -14.2,
      isPlayingPreview: true,
      splitCueActive: true,
      onTogglePreview: noop,
      onApplyLive: noop,
    }),
  );
  assert.match(previewHtml, /aria-label="Pre-listen monitor"/);
  assert.match(previewHtml, /CUE PREVIEW/);
  assert.match(previewHtml, /01:05\.432/);
  assert.match(previewHtml, /-6\.5 dBFS/);
  assert.match(previewHtml, /-14\.2 LUFS/);
  assert.match(previewHtml, /Split cue/);
  assert.match(previewHtml, /data-previewing="true"/);
  assert.match(previewHtml, /data-split-cue="true"/);
  assert.match(previewHtml, /aria-pressed="true"/);
  assert.match(previewHtml, /aria-label="Stop pre-listen preview"/);
  assert.match(previewHtml, />Stop</);
  assert.match(previewHtml, /Apply live/);

  const idleHtml = renderToStaticMarkup(
    React.createElement(DjPreListenBadge, {
      label: 'HEADPHONE',
      isPlayingPreview: false,
      onTogglePreview: noop,
    }),
  );
  assert.match(idleHtml, /HEADPHONE/);
  assert.match(idleHtml, /00:00\.000/);
  assert.match(idleHtml, /— dBFS/);
  assert.match(idleHtml, /— LUFS/);
  assert.match(idleHtml, /aria-label="Start pre-listen preview"/);
  assert.match(idleHtml, />Preview</);
  assert.doesNotMatch(idleHtml, /Apply live/);
  assert.doesNotMatch(idleHtml, /Split cue/);
  assert.doesNotMatch(idleHtml, /data-previewing/);
  assert.doesNotMatch(idleHtml, /data-split-cue/);

  // ── DjMobileCrossfaderDock ─────────────────────────────────────────
  const { DjMobileCrossfaderDock } = await import(
    './src/components/DjMobileCrossfaderDock'
  );
  const dockHtml = renderToStaticMarkup(
    React.createElement(DjMobileCrossfaderDock, {
      crossfader: 0.25,
      deckAPlaying: true,
      deckBPlaying: false,
      cueDeck: 'B',
      chatOpen: true,
      onCrossfaderChange: noop,
      onTogglePlay: noop,
      onToggleCue: noop,
      onToggleChat: noop,
    }),
  );
  assert.match(dockHtml, /role="group" aria-label="Mobile DJ dock"/);
  assert.match(dockHtml, /aria-label="Pause deck A"/);
  assert.match(dockHtml, /aria-label="Play deck B"/);
  assert.match(dockHtml, /aria-label="Cue deck A"/);
  assert.match(dockHtml, /aria-label="Cue deck B"/);
  assert.match(dockHtml, /type="range"/);
  assert.match(dockHtml, /min="-1"/);
  assert.match(dockHtml, /max="1"/);
  assert.match(dockHtml, /step="0\.01"/);
  assert.match(dockHtml, /value="0\.25"/);
  assert.match(dockHtml, /aria-label="Crossfader"/);
  assert.match(dockHtml, /aria-valuetext="B 25%"/);
  assert.match(dockHtml, />B 25%</);
  assert.match(dockHtml, /aria-pressed="true">Chat</);
  assert.equal(count(dockHtml, 'data-playing="true"'), 2);
  assert.equal(count(dockHtml, 'data-cue-active="true"'), 1);

  const centeredHtml = renderToStaticMarkup(
    React.createElement(DjMobileCrossfaderDock, {
      crossfader: 0,
      deckAPlaying: false,
      deckBPlaying: false,
      cueDeck: null,
      onCrossfaderChange: noop,
      onTogglePlay: noop,
      onToggleCue: noop,
    }),
  );
  assert.match(centeredHtml, /value="0"/);
  assert.match(centeredHtml, /aria-valuetext="CENTER"/);
  assert.match(centeredHtml, /data-centered="true"/);
  assert.doesNotMatch(centeredHtml, /data-playing="true"/);
  assert.doesNotMatch(centeredHtml, /data-cue-active/);
  assert.doesNotMatch(centeredHtml, />Chat</);

  const clampedHtml = renderToStaticMarkup(
    React.createElement(DjMobileCrossfaderDock, {
      crossfader: 5,
      deckAPlaying: false,
      deckBPlaying: true,
      cueDeck: 'A',
      onCrossfaderChange: noop,
      onTogglePlay: noop,
      onToggleCue: noop,
    }),
  );
  assert.match(clampedHtml, /value="1"/);
  assert.match(clampedHtml, /aria-valuetext="B 100%"/);

  const negativeHtml = renderToStaticMarkup(
    React.createElement(DjMobileCrossfaderDock, {
      crossfader: Number.NaN,
      deckAPlaying: false,
      deckBPlaying: false,
      cueDeck: null,
      onCrossfaderChange: noop,
      onTogglePlay: noop,
      onToggleCue: noop,
    }),
  );
  assert.match(negativeHtml, /value="0"/);

  console.log('All DJ primitives assertions passed.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
