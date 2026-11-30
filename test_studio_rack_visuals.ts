import assert from 'node:assert/strict';
import Module from 'node:module';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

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

async function main() {
  const {
    deriveRackTrackVisual,
    deriveStudioRackVisuals,
    noteTokenToMidi,
  } = await import('./src/lib/studio/rackVisualAdapter');
  // 1. Note-to-MIDI conversion + transpose
  assert.equal(noteTokenToMidi('c4'), 60);
  assert.equal(noteTokenToMidi('eb2'), 39);
  assert.equal(noteTokenToMidi('g2', 2, 12), 55);
  assert.equal(noteTokenToMidi('~'), null);

  // 2. Four-on-the-floor kick s("bd*4") -> steps 0, 4, 8, 12
  const kickFour = deriveRackTrackVisual('s("bd*4").gain(0.85)', 'drums');
  assert.equal(kickFour.mode, 'steps');
  assert.equal(kickFour.hasMissingSample, false);
  assert.equal(kickFour.isEmpty, false);
  assert.deepEqual(
    kickFour.steps.map((hit, idx) => (hit ? idx : -1)).filter((idx) => idx >= 0),
    [0, 4, 8, 12],
  );

  // 3. Stacked drums stack(s("bd ~ sd ~"), s("hh*8")) -> 8ths + backbeat
  const stackedDrums = deriveRackTrackVisual(
    'stack(s("bd ~ sd ~"), s("hh*8")).gain(0.8)',
    'drums',
  );
  assert.equal(stackedDrums.mode, 'steps');
  assert.equal(stackedDrums.steps[0], true);
  assert.equal(stackedDrums.steps[2], true);
  assert.equal(stackedDrums.steps[8], true);
  assert.equal(stackedDrums.steps[1], false);

  // 4. Euclidean drum pattern s("cp(3,8)")
  const euclid = deriveRackTrackVisual('s("cp(3,8)")', 'drums');
  assert.equal(euclid.mode, 'steps');
  assert.equal(euclid.steps.filter(Boolean).length, 3);

  // 5. Melodic bassline with note(m("c2 ~ eb2 g2")) + .s("sawtooth") -> 'notes' mode (not 'steps')
  const bassNotes = deriveRackTrackVisual(
    'expr:note(m("c2 ~ eb2 g2")).s("sawtooth").lpf(800).gain(0.6)',
    'bass',
  );
  assert.equal(bassNotes.mode, 'notes');
  assert.equal(bassNotes.hasMissingSample, false);
  assert.equal(bassNotes.notes.length, 3);
  assert.deepEqual(
    bassNotes.notes.map((n) => ({ midi: n.midi, start: n.start, duration: n.duration })),
    [
      { midi: 36, start: 0, duration: 4 },
      { midi: 39, start: 8, duration: 4 },
      { midi: 43, start: 12, duration: 4 },
    ],
  );

  // 6. Polyphonic chord inside note("[c4,eb4,g4] ~ [f4,ab4,c5] ~")
  const chords = deriveRackTrackVisual('note("[c4,eb4,g4] ~ [f4,ab4,c5] ~").s("piano")', 'melody');
  assert.equal(chords.mode, 'notes');
  assert.equal(chords.notes.length, 6);
  assert.equal(chords.notes.filter((n) => n.start === 0).length, 3);
  assert.equal(chords.notes.filter((n) => n.start === 8).length, 3);

  // 7. Missing / unknown sample token lights crimson warning (#b84a4a state)
  const missingSample = deriveRackTrackVisual('s("nonexistent_mars_kick*4")', 'drums');
  assert.equal(missingSample.mode, 'steps');
  assert.equal(missingSample.hasMissingSample, true);
  assert.ok(missingSample.missingSampleMessage?.includes('nonexistent_mars_kick'));

  // 8. Local Voice Lab registered sample voice_<name>_<id> is permitted without false warning
  const localVoiceClip = deriveRackTrackVisual('s("voice_take_one_a1b2c3d4")', 'voice');
  assert.equal(localVoiceClip.hasMissingSample, false);

  // 9. Empty / silence fallback respects track default mode
  const emptyDrums = deriveRackTrackVisual('', 'drums');
  assert.equal(emptyDrums.isEmpty, true);
  assert.equal(emptyDrums.mode, 'steps');
  assert.equal(emptyDrums.summary, 'Empty');

  const emptyBass = deriveRackTrackVisual('silence', 'bass');
  assert.equal(emptyBass.isEmpty, true);
  assert.equal(emptyBass.mode, 'notes');

  // 10. Full 5-track derivation helper
  const allVisuals = deriveStudioRackVisuals({
    drums: 's("bd sd bd sd")',
    bass: 'note("c2 g1")',
    melody: 'note("g4 bb4 c5 d5")',
    voice: '',
    fx: 's("pink").lpf(1200)',
  });
  assert.equal(allVisuals.drums.mode, 'steps');
  assert.equal(allVisuals.bass.mode, 'notes');
  assert.equal(allVisuals.melody.mode, 'notes');
  assert.equal(allVisuals.voice.isEmpty, true);
  assert.equal(allVisuals.fx.mode, 'steps');

  // 11. Render StudioChannelRack & StudioLiveMixer static markup contracts
  const { StudioChannelRack, StudioLiveMixer } = await import('./src/components/StudioChannelRack');
  const { createStudioProject } = await import('./src/lib/studio/commands');
  const { createDefaultTracks } = await import('./src/lib/studio/defaultTracks');

  const project = createStudioProject({
    drums: 's("bd ~ sd ~")',
    bass: 'note(m("c2 eb2 g2 bb2")).s("sawtooth")',
    melody: 'note("g4 bb4 c5")',
    voice: 's("missing_vox_sample")',
    fx: 's("pink*4")',
  });

  const noop = () => {};
  const rackHtml = renderToStaticMarkup(
    React.createElement(StudioChannelRack, {
      selectedTrack: 'bass',
      drafts: {
        project,
        latestUndo: null,
        onOpen: noop,
        onCodeChange: noop,
        onControl: noop,
        onMultiControl: noop,
      } as never,
    }),
  );
  assert.match(rackHtml, /aria-label="Track sources"/);
  assert.match(rackHtml, /aria-label="Select Bass source"/);
  assert.match(rackHtml, /Drums 16-step pattern/);
  assert.match(rackHtml, /Bass piano roll \(4 notes\)/);
  assert.match(rackHtml, /data-sample-warning="true"/);
  assert.match(rackHtml, /Edit Bass source/);

  const tracks = createDefaultTracks();
  tracks.bass.fx = { lpf: 0.35, reverb: 0.25 };
  const mixerHtml = renderToStaticMarkup(
    React.createElement(StudioLiveMixer, {
      tracks,
      selectedTrack: 'bass',
      metering: false,
      onMute: noop,
      onSolo: noop,
      onVolumeChange: noop,
      onTrackFx: noop,
    }),
  );
  assert.match(mixerHtml, /aria-label="Live mixer"/);
  assert.match(mixerHtml, /aria-label="Selected and Master peak meters"/);
  assert.match(mixerHtml, /C peak meter — dBFS/);
  assert.match(mixerHtml, /M peak meter — dBFS/);
  assert.match(mixerHtml, /2\/6 active/);
  assert.match(mixerHtml, /aria-label="Bass low-pass"/);
  assert.match(mixerHtml, /aria-label="Bass peak level"/);

  // 12. Render Edison Voice Lab static markup & verify cold idle contracts
  const { VoiceSynthesizer, formatVoiceEdisonDuration } = await import(
    './src/components/VoiceSynthesizer'
  );
  const { DEFAULT_EFFECT_SETTINGS } = await import('./src/lib/voice-synthesizer/types');

  assert.equal(formatVoiceEdisonDuration(undefined), '00:00.000');
  assert.equal(formatVoiceEdisonDuration(65.432), '01:05.432');

  const voiceHtml = renderToStaticMarkup(
    React.createElement(VoiceSynthesizer, {
      active: true,
      presetId: 'neutral',
      effects: DEFAULT_EFFECT_SETTINGS,
      onChoosePreset: noop,
      onChangeEffect: noop,
      presetDrafts: React.createElement('section', { id: 'voice-drafts-mock' }, 'Drafts'),
    }),
  );
  assert.match(voiceHtml, /aria-label="Edison clip info"/);
  assert.match(voiceHtml, /Waveform/);
  assert.match(voiceHtml, /Spectral/);
  assert.match(voiceHtml, /Record Voice/);
  assert.match(voiceHtml, /Import Audio/);
  assert.match(voiceHtml, /aria-label="Waveform overview position"/);
  assert.match(voiceHtml, /aria-label="Waveform zoom"/);
  assert.doesNotMatch(voiceHtml, /Export WAV/);

  console.log('All studio rack, mixer & Edison Voice Lab visual tests passed (12/12).');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
