import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { DRUM_VOICE_ROWS, countVoices, drumTickPath, drumVoiceFor, drumVoiceOf } from './src/lib/studio/arrangeClipRows';

/** ZC-01/ZC-02 presentation contract for the Arrange view. No DOM, no audio. */

test('ZC-01 · assigned drum samples land on their own row', () => {
    assert.equal(drumVoiceOf('bd'), 'kick');
    assert.equal(drumVoiceOf('aether_rock_kick:2'), 'kick');
    assert.equal(drumVoiceOf('sd'), 'snare');
    assert.equal(drumVoiceOf('aether_rock_snare:1'), 'snare');
    assert.equal(drumVoiceOf('cp'), 'snare');
    assert.equal(drumVoiceOf('hh'), 'hat');
    assert.equal(drumVoiceOf('oh:3'), 'hat');
    assert.equal(drumVoiceOf('aether_rock_hat'), 'hat');
    assert.equal(drumVoiceOf('tom'), 'fill');
    assert.equal(drumVoiceOf('lt:1'), 'fill');
    assert.equal(drumVoiceOf('shaker'), 'hat');
});

test('ZC-01 · unknown or missing samples fall back to the other row', () => {
    assert.equal(drumVoiceOf(undefined), 'other');
    assert.equal(drumVoiceOf(null), 'other');
    assert.equal(drumVoiceOf(''), 'other');
    assert.equal(drumVoiceOf('vibra'), 'other');
});

test('ZC-01 · the row order is a drum staff and each row is distinct', () => {
    assert.deepEqual(Object.keys(DRUM_VOICE_ROWS), ['fill', 'hat', 'other', 'snare', 'kick']);
    const ys = Object.values(DRUM_VOICE_ROWS);
    assert.equal(new Set(ys).size, ys.length);
    assert.deepEqual([...ys].sort((a, b) => a - b), ys, 'rows run top to bottom');
});

test('ZC-01 · ticks keep their voice row and never join rows', () => {
    const marks = [
        { begin: 0, voice: 'kick' as const },
        { begin: 0, voice: 'hat' as const },
        { begin: 0.5, voice: 'snare' as const },
        { begin: 1, voice: 'kick' as const },
    ];
    const path = drumTickPath(marks, 40);
    const segments = path.split('M').filter(Boolean).map(segment => segment.trim());
    assert.equal(segments.length, 4);
    for (const [index, segment] of segments.entries()) {
        assert.match(segment, new RegExp(` ${DRUM_VOICE_ROWS[marks[index].voice]}v-3$`));
    }
    assert.equal(segments[0].trim(), `${(0 * 40 + 1).toFixed(2)} ${DRUM_VOICE_ROWS.kick}v-3`);
    assert.equal(segments[3].trim(), `${(1 * 40 + 1).toFixed(2)} ${DRUM_VOICE_ROWS.kick}v-3`);
});

test('ZC-01 · a denser pattern increases the count without moving existing hits', () => {
    const sparse = [{ begin: 0, voice: 'kick' as const }];
    const dense = [
        { begin: 0, voice: 'kick' as const },
        { begin: 0.25, voice: 'kick' as const },
        { begin: 0.5, voice: 'snare' as const },
    ];
    const sparsePath = drumTickPath(sparse, 40);
    assert.ok(drumTickPath(dense, 40).startsWith(sparsePath), 'the shared first hit is unchanged');
    assert.deepEqual(countVoices(dense), { fill: 0, hat: 0, other: 0, snare: 1, kick: 2 });
});

test('ZC-01 · the preview exposes voices, the update flash and reduced motion', () => {
    const preview = readFileSync(new URL('./src/components/ArrangementClipPreview.tsx', import.meta.url), 'utf8');
    assert.match(preview, /drumTickPath/);
    assert.match(preview, /data-voices=/);
    assert.match(preview, /data-updated=/);
    const css = readFileSync(new URL('./src/components/playlist.css', import.meta.url), 'utf8');
    assert.match(css, /\.playlist-clip-row-guide/);
    assert.match(css, /@keyframes playlist-clip-flash/);
    assert.match(css, /prefers-reduced-motion: reduce\) \{ \.playlist-clip-events\[data-updated\] \{ animation: none; \} \}/);
});

test('ZC-02 · the mixer prints dB, a filter badge and a PAT/SONG drift pill', () => {
    const view = readFileSync(new URL('./src/components/ArrangementView.tsx', import.meta.url), 'utf8');
    // dB readout, unchanged, stays next to the fader.
    assert.match(view, /20 \* Math\.log10\(lane\.volume\)/);
    // Filter badge only when a lane actually has a filter, with its cutoff.
    assert.match(view, /lane\.fx\?\.filter && <span className="playlist-strip-filter"/);
    assert.match(view, /\{lane\.fx\.filter\.type\.toUpperCase\(\)\} \{Math\.round\(lane\.fx\.filter\.cutoff\)\} Hz/);
    // Drift pill appears only when the two clocks differ, and states both.
    assert.match(view, /sessionState\.bpm !== arrangement\.bpm/);
    assert.match(view, /PAT \{sessionState\.bpm\} · SONG \{arrangement\.bpm\} BPM/);
    assert.match(view, /role="status"/);
});

test('ZC-01 · synth-based drum clips fall back to the register, samples still win', () => {
    // The built-in drum genomes are note-based; register carries the role.
    assert.equal(drumVoiceFor('triangle', 36), 'kick');
    assert.equal(drumVoiceFor('triangle', 48), 'snare');
    assert.equal(drumVoiceFor('pink', 72), 'hat');
    assert.equal(drumVoiceFor('triangle', 44), 'kick');
    assert.equal(drumVoiceFor('triangle', 64), 'snare');
    assert.equal(drumVoiceFor('triangle', 65), 'hat');
    // An explicit kit sample beats the register guess.
    assert.equal(drumVoiceFor('sd', 40), 'snare');
    assert.equal(drumVoiceFor('oh', 30), 'hat');
    // Nothing known at all.
    assert.equal(drumVoiceFor('triangle', undefined), 'other');
});

test('ZC-03 · the card reports work done and offers tempo only on a real difference', () => {
    const card = readFileSync(new URL('./src/components/ArrangeChatCard.tsx', import.meta.url), 'utf8');
    // Summary comes from the applied patch, tempo only when recommended !== current.
    assert.match(card, /recommended !== report\.currentBpm/);
    assert.match(card, /Arrange updated/);
    assert.match(card, /\{clipCount\} \{clipCount === 1 \? 'clip' : 'clips'\}/);
    // Undo, Apply and Dismiss are three separate actions.
    assert.match(card, /aria-label="Undo the Arrange change"/);
    assert.match(card, /aria-label=\{`Apply \$\{tempo\} BPM`\}/);
    assert.match(card, /aria-label="Dismiss the tempo suggestion"/);
    const css = readFileSync(new URL('./src/components/ArrangeChatCard.module.css', import.meta.url), 'utf8');
    for (const button of ['undo', 'apply', 'dismiss']) {
        const block = new RegExp(`\.${button}[^{]*\{([^}]*)\}`).exec(css)?.[1] ?? '';
        assert.match(block, /min-height:\s*44px/, `${button} has a 44 px target`);
    }
    assert.match(css, /prefers-reduced-motion/);
});

test('ZC-04 · the dock exposes the card slot and the shell registers the bridge', () => {
    const dock = readFileSync(new URL('./src/components/StudioChatDock.tsx', import.meta.url), 'utf8');
    assert.match(dock, /arrangeCard\?: ReactNode/);
    assert.match(dock, /data-arrange-card/);
    const shell = readFileSync(new URL('./src/components/SonicInterface.tsx', import.meta.url), 'utf8');
    assert.match(shell, /registerArrangementBridge\(\{/);
    assert.match(shell, /readContext: \(\) => \(\{ arrangement: playlistRef\.current/);
    // One commit is one Undo step that restores arrangement and session.
    assert.match(shell, /restore: \(\) => \{/);
    assert.match(shell, /restoreSonicStateSnapshot\(previousState\)/);
    // Applying a tempo moves the SONG clock and keeps playing state.
    assert.match(shell, /commitRecommendedTempo: bpm =>/);
    assert.match(shell, /updatePlaylist\(\{ \.\.\.before, bpm \}\)/);
});
