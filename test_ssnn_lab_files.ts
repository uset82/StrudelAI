import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createArrangementFromSession, createDefaultArrangement } from './src/lib/arrangement/sessionSync';
import { GENRE_TEMPLATES } from './src/lib/music/genreTemplates';
import { createDefaultSSNNState } from './src/lib/ssnn/engine';
import { createSsnnGenePatch, plantSsnnGeneBranch } from './src/lib/ssnn/genes';
import { createDefaultTracks } from './src/lib/studio/defaultTracks';
import {
    parseSsnnLabPreset, parseSsnnLabSession, writeSsnnLabPreset, writeSsnnLabSession, type SsnnLabSessionSource,
} from './src/lib/studio/ssnnSessionFile';

function sessionFixture(): SsnnLabSessionSource {
    const tracks = createDefaultTracks();
    tracks.drums = { ...tracks.drums, pattern: 'bd ~ sn hh*4', volume: 0.7, fx: { lpf: 0.35, delay: 0.1 } };
    tracks.bass = { ...tracks.bass, pattern: 'expr:note("<c2 g2>").s("triangle").gain(sine.range(.2, .5).slow(2)).add(note(-12))',
        solo: true, fx: { speed: 0.7, pitch: 0.4 } };
    tracks.melody = { ...tracks.melody, pattern: 'expr:note("c4 e4").s("square").sometimes(x => x.pan(.8)).hpf(120)', muted: true };
    const ssnn = { ...createDefaultSSNNState(), activePreset: 9, presetName: 'Pulse and tape', wetDry: 0.9, decay: 0.25,
        isEnabled: true, specListen: true };
    ssnn.columns[1] = { ...ssnn.columns[1], activeEngine: 'tape', gain: 1.2, pan: 0.5 };
    ssnn.columns[2] = { ...ssnn.columns[2], genePatch: plantSsnnGeneBranch(createSsnnGenePatch('pitched', 220), 2, 0.6) };
    const arrangement = createDefaultArrangement();
    arrangement.bpm = 145;
    arrangement.currentBar = 9;
    arrangement.isPlaying = true;
    arrangement.groups[0].lanes[0].fx = { reverb: 0.3, delay: 0.2, filter: { type: 'lpf', cutoff: 1800, q: 2 } };
    return {
        name: 'Tape study', transportMode: 'PAT', arrangement, ssnn,
        state: { bpm: 132, scale: 'F# minor', tracks, isPlaying: true, lastAnalysis: { rms: 0.1, peakFrequency: 123 } },
    };
}

test('session round-trip restores editable tracks, timeline filters and patch settings while stopping transport', () => {
    const source = sessionFixture();
    const session = parseSsnnLabSession(writeSsnnLabSession(source));
    assert.equal(session.name, source.name);
    assert.equal(session.transportMode, source.transportMode);
    assert.deepEqual(session.state.tracks, source.state?.tracks);
    assert.equal(session.state.bpm, 132);
    assert.equal(session.state.scale, 'F# minor');
    assert.equal(session.state.isPlaying, false);
    assert.equal(session.state.lastAnalysis, undefined);
    assert.deepEqual(session.arrangement, { ...source.arrangement, currentBar: 0, isPlaying: false });
    assert.deepEqual(session.ssnn, { ...source.ssnn, isEnabled: false, specListen: false });
    assert.notEqual(session.state.tracks.drums.fx, source.state?.tracks.drums.fx);
});

test('cold sessions save the starter arrangement before a live track has been edited', () => {
    const source = sessionFixture();
    source.state = null;
    const restored = parseSsnnLabSession(writeSsnnLabSession(source));
    assert.deepEqual(restored.state.tracks, createDefaultTracks());
    assert.equal(restored.state.bpm, source.arrangement.bpm);
    assert.deepEqual(restored.arrangement.groups, source.arrangement.groups);
});

test('factory genre tracks and their arranged clips round-trip unchanged', () => {
    for (const [name, template] of Object.entries(GENRE_TEMPLATES)) {
        const tracks = createDefaultTracks();
        for (const trackId of Object.keys(tracks) as (keyof typeof tracks)[]) {
            const pattern = template.tracks[trackId];
            tracks[trackId].pattern = pattern ? 'expr:' + pattern : '';
        }
        const state = { tracks, bpm: 128, scale: 'C minor', isPlaying: false };
        const arrangement = createArrangementFromSession(state, createDefaultArrangement(), 'explicit-sync');
        const restored = parseSsnnLabSession(writeSsnnLabSession({ name, state, arrangement, ssnn: createDefaultSSNNState() }));
        assert.deepEqual(restored.state.tracks, tracks, name);
        assert.deepEqual(restored.arrangement.groups, arrangement.groups, name);
    }
});

test('preset files contain sound settings without runtime flags, and never load as sessions', () => {
    const { ssnn } = sessionFixture();
    const text = writeSsnnLabPreset(ssnn);
    assert.doesNotMatch(text, /isEnabled|specListen/);
    assert.deepEqual(parseSsnnLabPreset(text), { ...ssnn, isEnabled: false, specListen: false });
    assert.throws(() => parseSsnnLabSession(text), /valid StrudelAI session/);
    const forged = JSON.parse(text);
    forged.preset.isEnabled = true;
    assert.throws(() => parseSsnnLabPreset(JSON.stringify(forged)), /invalid settings/);
    delete forged.preset.isEnabled;
    forged.preset.columns[0].gain = 8;
    assert.throws(() => parseSsnnLabPreset(JSON.stringify(forged)), /invalid settings/);
});

test('session rejects malformed geometry and untrusted code before returning any project state', () => {
    const json = writeSsnnLabSession(sessionFixture());
    const broken = JSON.parse(json);
    broken.arrangement.loopEnd = broken.arrangement.totalBars + 1;
    assert.throws(() => parseSsnnLabSession(JSON.stringify(broken)), /invalid playlist or loop/);
    for (const pattern of [
        'expr:document.cookie',
        'expr:s("bd").gain(globalThis.fetch("https://example.org"))',
        's("bd").gain((() => window.alert("run"))())',
        's("bd").sometimes(x => x["constructor"]("return 0")())',
        's(`bd ${window.alert(1)}`)',
    ]) {
        const payload = JSON.parse(json);
        payload.state.tracks.drums.pattern = pattern;
        assert.throws(() => parseSsnnLabSession(JSON.stringify(payload)), /Drums track contains an unsupported Strudel expression/);
    }
    const brokenClip = JSON.parse(json);
    brokenClip.arrangement.groups[0].lanes[0].clips[0].pattern = 's("bd"); alert("bad")';
    assert.throws(() => parseSsnnLabSession(JSON.stringify(brokenClip)), /Vocals lane contains an unsupported Strudel expression/);
});
