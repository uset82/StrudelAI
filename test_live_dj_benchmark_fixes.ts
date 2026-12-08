import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { isStudioHome, studioHomeUrl } from './src/lib/studio/viewLink';
import { extractReferencedSampleTokens } from './src/lib/audio/studioSampleLoader';
import { normalizePanForSuperdough } from './src/lib/strudel/engine';
import { spanishMusicCommand } from './src/lib/music/multilingualChat';

test('DJB-017: #studio=home routes to Studio Home and normalizes cleanly', () => {
    assert.equal(isStudioHome(new URL('https://strudelai.party/#studio=home')), true);
    assert.equal(isStudioHome(new URL('https://strudelai.party/?room=dj-1#studio=home')), true);
    assert.equal(isStudioHome(new URL('https://strudelai.party/#home')), true);
    assert.equal(isStudioHome(new URL('https://strudelai.party/#studio=code')), false);
    assert.equal(studioHomeUrl(new URL('https://strudelai.party/?room=dj-1#studio=home')).hash, '#home');
    assert.equal(studioHomeUrl(new URL('https://strudelai.party/#studio=home')).hash, '');
});

test('DJB-011: normalizePanForSuperdough maps legacy [-1, 0) bipolar pan cleanly into [0, 1] and clamps overflow', () => {
    assert.equal(normalizePanForSuperdough(0.5), 0.5);
    assert.equal(normalizePanForSuperdough(0), 0);
    assert.equal(normalizePanForSuperdough(1), 1);
    assert.equal(normalizePanForSuperdough(-1), 0);
    assert.equal(normalizePanForSuperdough(-0.5), 0.25);
    assert.equal(normalizePanForSuperdough(-0.25), 0.375);
    assert.equal(normalizePanForSuperdough(-2), 0);
    assert.equal(normalizePanForSuperdough(1.5), 1);
    assert.equal(normalizePanForSuperdough(Number.NaN), 0.5);
});

test('DJB-010: extractReferencedSampleTokens finds drum & percussion sample tokens across cues', () => {
    const tokens = extractReferencedSampleTokens(`
        stack(
            s("RolandTR909_bd*4"),
            s("~ RolandTR909_cp ~ [RolandTR909_rim:1 ~]"),
            note("a1 c2").s("sawtooth"),
            s("vcsl_conga:2 vcsl_bongo ~")
        )
    `);
    assert.ok(tokens.includes('rolandtr909_bd'));
    assert.ok(tokens.includes('rolandtr909_cp'));
    assert.ok(tokens.includes('rolandtr909_rim'));
    assert.ok(tokens.includes('vcsl_conga'));
    assert.ok(tokens.includes('vcsl_bongo'));
    assert.ok(tokens.includes('sawtooth'));
});

test('DJB-015: spanishMusicCommand ignores commentary/opinion requests while keeping real music commands', () => {
    assert.equal(spanishMusicCommand('haz un comentario corto en español sobre este drop'), undefined);
    assert.equal(spanishMusicCommand('hazme una breve opinión sobre el bajo'), undefined);
    assert.equal(spanishMusicCommand('haz un resumen del mix'), undefined);
    assert.ok(spanishMusicCommand('hazme un ritmo de salsa peruana'));
    assert.ok(spanishMusicCommand('toca una cumbia a 100 bpm'));
});

test('DJB-001 / DJB-002: live-cli help advertises positional URLs and all subcommands', () => {
    const out = execFileSync(process.execPath, ['tools/studio-hosted/live-cli.mjs', 'help'], {
        encoding: 'utf8',
    });
    assert.match(out, /doctor \[url\]/);
    assert.match(out, /serve-remote \[url\]/);
    assert.match(out, /--room <id>/);
    assert.match(out, /setlist-propose/);
    assert.match(out, /slot-fill/);
    assert.match(out, /perform /);
    assert.match(out, /take-control/);
});
