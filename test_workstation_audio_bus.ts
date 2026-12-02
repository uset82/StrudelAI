import assert from 'node:assert/strict';
import test from 'node:test';
import {
    buildWorkstationPlaybackCode,
    checkWorkstationCodeSandbox,
} from './src/lib/audio/workstationMasterBus';
import {
    DEFAULT_WORKSTATION_KNOBS,
    DEFAULT_WORKSTATION_TRACKS,
    effectiveWorkstationBpm,
    knobToDelaySend,
    knobToFilterHz,
    knobToLevelGain,
    knobToResonanceQ,
    knobToReverbSend,
    knobToRoomSize,
    useWorkstationStore,
} from './src/store/useWorkstationStore';

test('workstation knob DSP mappings stay monotonic, finite, and within studio headroom', () => {
    assert.equal(knobToFilterHz(0), 80);
    assert.equal(knobToFilterHz(1), 18000);
    assert.ok(knobToFilterHz(0.5) > 800 && knobToFilterHz(0.5) < 1600, 'Midpoint filter cutoff should be logarithmic (~1.2 kHz)');

    assert.equal(knobToResonanceQ(0), 0.7);
    assert.equal(knobToResonanceQ(1), 16);
    assert.ok(knobToResonanceQ(0.5) > 2 && knobToResonanceQ(0.5) < 8);

    assert.equal(knobToLevelGain(0), 0);
    assert.ok(knobToLevelGain(0.78) > 0.85 && knobToLevelGain(0.78) <= 1.05);
    assert.equal(knobToLevelGain(1), 1.25);

    assert.equal(knobToDelaySend(0), 0);
    assert.equal(knobToDelaySend(1), 0.75);
    assert.equal(knobToReverbSend(1), 0.85);
    assert.equal(knobToRoomSize(0), 0.1);
    assert.equal(knobToRoomSize(1), 0.95);

    assert.equal(effectiveWorkstationBpm(100, 0), 100);
    assert.equal(effectiveWorkstationBpm(100, 0.08), 108);
    assert.equal(effectiveWorkstationBpm(100, -0.08), 92);
});

test('workstation sandbox blocks unsafe JS identifiers while allowing clean Strudel code', () => {
    assert.equal(checkWorkstationCodeSandbox('stack(s("bd sd"), note("c2 g1"))').ok, true);
    assert.equal(checkWorkstationCodeSandbox('window.alert(1)').ok, false);
    assert.equal(checkWorkstationCodeSandbox('fetch("/api/secret")').ok, false);
    assert.equal(checkWorkstationCodeSandbox('process.env.OPENROUTER_API_KEY').ok, false);
    assert.equal(checkWorkstationCodeSandbox('eval("1+1")').ok, false);
});

test('buildWorkstationPlaybackCode routes active 5-stem tracks to Superdough orbits 11..15 and respects mute/solo & FX macros', () => {
    const baseFlags = { drums: false, bass: false, melody: false, voice: false, fx: false };

    const full = buildWorkstationPlaybackCode({
        code: '',
        tracks: DEFAULT_WORKSTATION_TRACKS,
        useTracks: true,
        knobs: { ...DEFAULT_WORKSTATION_KNOBS, delay: 0.4, reverb: 0.5, room: 0.6 },
        pitchRatio: 0.04,
        stemMuted: { ...baseFlags, bass: true },
        stemSolo: { ...baseFlags },
    });

    assert.equal(full.ok, true);
    if (!full.ok) return;
    assert.match(full.code, /\.orbit\(11\)/, 'Drums must route to orbit 11');
    assert.doesNotMatch(full.code, /\.orbit\(12\)/, 'Muted bass stem must be omitted');
    assert.match(full.code, /\.orbit\(13\)/, 'Melody must route to orbit 13');
    assert.match(full.code, /\.delay\(0\.30\)/, 'Delay macro must apply delay send');
    assert.match(full.code, /\.room\(0\.42\)\.size\(0\.61\)/, 'Reverb & room macros must apply');
    assert.match(full.code, /\.speed\(1\.040\)/, 'Pitch fader must modulate speed');
});

test('useWorkstationStore clamps BPM, snaps pitch detent, toggles stems, and resets cleanly', () => {
    const store = useWorkstationStore.getState();
    store.resetControls();

    store.setBpm(999);
    assert.equal(useWorkstationStore.getState().bpm, 240);
    store.setBpm(10);
    assert.equal(useWorkstationStore.getState().bpm, 40);

    // Center detent snap inside ±0.004
    store.setPitchRatio(0.002);
    assert.equal(useWorkstationStore.getState().pitchRatio, 0);
    store.setPitchRatio(0.06);
    assert.equal(useWorkstationStore.getState().pitchRatio, 0.06);

    store.toggleStemMute('drums');
    assert.equal(useWorkstationStore.getState().stemMuted.drums, true);
    store.setKnob('filter', 0.35);
    assert.equal(useWorkstationStore.getState().knobs.filter, 0.35);

    store.resetControls();
    assert.equal(useWorkstationStore.getState().stemMuted.drums, false);
    assert.equal(useWorkstationStore.getState().pitchRatio, 0);
    assert.equal(useWorkstationStore.getState().knobs.filter, DEFAULT_WORKSTATION_KNOBS.filter);
});
