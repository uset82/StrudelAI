import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createBrowserStudioControl } from './src/lib/studio/browser-studio-control';
import { CODE_STEMS, routeCodeMixerSource } from './src/lib/studio/codeMixerRouting';
import { browserPairingScopes, resolveBrowserPairingRelay } from './src/lib/studio/browser-pairing-relay';
import type { CodeMixerStrip } from './src/lib/audio/codePlaybackMixer';
import type { StudioTrack } from './src/lib/studio/commands';

const original = 'stack(\n // Drums\n s("bd*4"),\n // Bass\n note("a2 ~").s("sine"),\n)';
const ttl = () => Date.now() + 10000;
function fixture() {
    const doc = { id: 'p1', source: original, bpm: 120 };
    const strips = Object.fromEntries(CODE_STEMS.map(s => [s, { volume: 1, muted: false, solo: false }])) as Record<StudioTrack, CodeMixerStrip>;
    const control = createBrowserStudioControl(() => ({
        read: () => doc, write: source => { doc.source = source; },
        strips: () => strips, setStrips: changes => { Object.assign(strips, changes); },
    }));
    const project = control.snapshot().project;
    const drum = { requestId: 'r1', baseRevision: project.revision, source: 's("hh*8")', trackId: 'drums' as const, expiresAt: ttl() };
    return { control, doc, strips, drum };
}

test('hosted direct control requires an explicit checkbox and never grants local relay edit or transport', () => {
    const local = resolveBrowserPairingRelay(false, undefined);
    const hosted = resolveBrowserPairingRelay(false, undefined, 'enabled');
    assert.deepEqual(browserPairingScopes(local, false, false, false, true), ['read']);
    assert.deepEqual(browserPairingScopes(hosted), ['read']);
    assert.deepEqual(browserPairingScopes(hosted, false, false, false, true), ['read', 'draft', 'control']);
});
test('multi-track writes group inserted and existing stems and preserve exact formatting on undo', () => {
    const { control, doc } = fixture();
    const edited = control.receive({ requestId: 'b', baseRevision: 0, expiresAt: ttl(), kind: 'multi_track', edits: [
        { trackId: 'bass', source: 'note("e2")' }, { trackId: 'melody', source: 'note("c5")' },
    ] }, () => true);
    assert.equal(edited.ack.status, 'applied');
    assert.deepEqual(routeCodeMixerSource(doc.source).stems, ['melody', 'drums', 'bass']);
    assert.equal(control.snapshot().project.tracks.drums, 's("bd*4")');
    assert.ok(edited.undo?.());
    assert.equal(doc.source, original);
});
test('an intervening edit to a different stem is preserved while a conflicting change needs review', () => {
    const { control, doc, drum } = fixture();
    doc.source = original.replace('a2 ~', 'f2 e2');
    assert.equal(control.receive(drum, () => true).ack.status, 'applied');
    assert.ok(doc.source.includes('f2 e2'));
    const next = { ...drum, baseRevision: control.snapshot().project.revision, source: 's("sd")' };
    doc.source = doc.source.replace('hh*8', 'hh*3');
    const result = control.receive(next, () => true);
    assert.equal(result.ack.status, 'staged');
    assert.ok(doc.source.includes('hh*3'));
    assert.ok(result.review?.apply());
    assert.ok(doc.source.includes('s("sd")'));
    assert.ok(result.review?.undo?.());
    assert.ok(doc.source.includes('hh*3'));
});
test('a pending review cannot apply after revoke, expiry, manual re-edit or document switch', () => {
    const { control, doc, drum } = fixture();
    doc.source = original.replace('bd*4', 'sd*2');
    let allowed = true;
    const pending = control.receive(drum, () => allowed);
    allowed = false;
    assert.equal(pending.review?.apply(), false);
    allowed = true;
    doc.id = 'another document';
    assert.equal(pending.review?.apply(), false);
    assert.equal(control.isOpen(), false);
    doc.id = 'p1';
    doc.source += '\n';
    assert.equal(pending.review?.apply(), false);
    assert.equal(control.receive({ ...drum, expiresAt: 0 }, () => true).ack.status, 'rejected');
});
test('a range edit uses the exact original offsets and invalid music or unlabelled manual code stays untouched', () => {
    const { control, doc, drum } = fixture();
    const base = control.snapshot().project;
    const start = base.tracks.drums.indexOf('bd');
    const range = control.receive({ requestId: 'r', kind: 'range', baseRevision: base.revision, trackId: 'drums',
        start, end: start+2, expected: 'bd', replacement: 'sd', expiresAt: ttl() }, () => true);
    assert.equal(range.ack.status, 'applied');
    assert.equal(control.snapshot().project.tracks.drums, 's("sd*4")');
    const bad = control.receive({ ...drum, source: 'fetch("outside")', baseRevision: control.snapshot().project.revision }, () => true);
    assert.equal(bad.ack.status, 'rejected');
    doc.source = 'note("a4")';
    const loose = control.receive({ ...drum, baseRevision: control.snapshot().project.revision }, () => true);
    assert.equal(loose.ack.status, 'rejected');
    assert.equal(doc.source, 'note("a4")');
});
test('mixer change updates the actual strips in one batch, preserves the score and refuses stale undo', () => {
    const { control, strips, doc } = fixture();
    const plan = { requestId: 'm', kind: 'mixer' as const, expiresAt: ttl(), plan: { version: 1 as const,
        baseRevision: control.snapshot().mixer.revision, operations: [
            { type: 'set_gain' as const, trackId: 'bass' as const, gain: .3 },
            { type: 'set_solo' as const, trackId: 'bass' as const, solo: true },
            { type: 'set_mute' as const, trackId: 'drums' as const, muted: true },
        ] } };
    const result = control.receive(plan, () => true);
    assert.equal(result.ack.status, 'applied');
    assert.equal(strips.bass.volume, .3); assert.ok(strips.bass.solo); assert.ok(strips.drums.muted);
    assert.equal(doc.source, original);
    assert.equal(control.receive(plan, () => true).ack.status, 'rejected');
    strips.bass = { ...strips.bass, volume: .8 };
    assert.equal(result.undo?.(), false);
});
