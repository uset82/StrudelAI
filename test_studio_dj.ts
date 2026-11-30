import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DJDownloadCatalog } from './src/components/DJDownloadCatalog';
import demoTracks from './src/lib/dj/demo-tracks.json';
import {
    DJ_DOWNLOAD_HOSTS, DJ_DOWNLOAD_LICENSES, describeDjDownloadCatalog, getDjDownload, isDjDownloadCatalogRequest, listDjDownloads,
} from './src/lib/dj/downloadCatalog';
import {
    DJ_FILE_DECODE_SAMPLE_RATE, DJ_LIBRARY_MAX_BYTES, DJ_MAX_FILE_BYTES, djPcmBytes, djWaveformPeaks, hasDjAudioFileSignature,
    validateDjDecodedAudio, validateDjLocalFile,
} from './src/lib/dj/media';
import { createStudioProject, dispatchStudioCommand } from './src/lib/studio/commands';

test('both CC0 recordings are pinned, complete browser-sized MP3 files', () => {
    assert.deepEqual(demoTracks.map(track => track.title), ['Extended', 'Drama']);
    assert.deepEqual(demoTracks.map(track => track.bpm), [120, 130]);
    for (const track of demoTracks) {
        assert.equal(track.license, 'CC0-1.0');
        assert.equal(track.licenseUrl, 'https://creativecommons.org/publicdomain/zero/1.0/');
        assert.equal(new URL(track.sourcePage).hostname, 'opengameart.org');
        assert.match(track.sourceFile, /^https:\/\/opengameart\.org\/sites\/default\/files\/[25]_[a-z]+\.wav$/);
        assert.match(track.sourceSha256, /^[a-f0-9]{64}$/);
        assert.match(track.path, /^\/dj-demo\/[a-z]+\.mp3$/);
        const bytes = readFileSync(resolve('public', '.' + track.path));
        assert.equal(bytes.byteLength, track.bytes);
        assert(bytes.byteLength > 1_000_000 && bytes.byteLength < 8_000_000);
        assert(hasDjAudioFileSignature(bytes.subarray(0, 12)));
        assert.equal(createHash('sha256').update(bytes).digest('hex'), track.sha256);
    }
});

test('curated artist pages expose metadata only and every pair fits the stereo deck budget', () => {
    const tracks = listDjDownloads();
    for (const country of ['Japan', 'United States']) assert.ok(tracks.some((track) => track.country === country), country);
    assert.ok(tracks.every(({ country }) => country.trim().length > 0), 'Every entry states a country or "Not stated".');
    assert.equal(new Set(tracks.map(({ id }) => id)).size, tracks.length);
    assert.equal(new Set(tracks.map(({ sourcePage }) => sourcePage)).size, tracks.length);
    const allowedHosts: readonly string[] = DJ_DOWNLOAD_HOSTS;
    for (const track of tracks) {
        const source = new URL(track.sourcePage);
        assert.equal(source.protocol, 'https:');
        assert.ok(allowedHosts.includes(source.hostname) && !source.username && !source.password);
        assert.doesNotMatch(source.pathname, /\.(mp3|wav|flac)$/i, 'Catalog links open artist pages, not audio files.');
        assert.equal(track.licenseUrl, DJ_DOWNLOAD_LICENSES[track.license]);
        assert.notStrictEqual(getDjDownload(track.id), getDjDownload(track.id));
        const pcm = { duration: track.durationSeconds, numberOfChannels: 2, length: track.durationSeconds * DJ_FILE_DECODE_SAMPLE_RATE };
        for (const other of tracks) {
            assert.equal(validateDjDecodedAudio(pcm, djPcmBytes({ length: other.durationSeconds * DJ_FILE_DECODE_SAMPLE_RATE, numberOfChannels: 2 })), null);
        }
    }
    assert.equal(getDjDownload('https://example.invalid/music'), undefined);
    const project = createStudioProject({ bass: 'private bass pattern' });
    const reply = dispatchStudioCommand(project, 'dj_list_downloads', {});
    assert.ok(reply.ok);
    assert.strictEqual(reply.project, project);
    assert.deepEqual(reply.result, describeDjDownloadCatalog());
    assert.doesNotMatch(JSON.stringify(reply.result), /private bass pattern|audioUrl|sourceFile/);
    assert.equal(dispatchStudioCommand(project, 'dj_list_downloads', { url: 'https://example.invalid' }).ok, false);
    assert.equal(dispatchStudioCommand(project, 'dj_plan_set', { decks: { A: tracks[0].id, B: tracks[1].id }, transition: { from: 'A', bars: 8 } }).ok, false);
});

test('DJ download discovery is an explicit chat command, separate from set plans and music prompts', () => {
    for (const command of ['/dj downloads', '/DJ Catalog', 'dj downloads']) assert.equal(isDjDownloadCatalogRequest(command), true);
    for (const prompt of ['/dj list', '/dj {"decks":{}}', '/dj downloads https://example.invalid', 'make a house track', 'https://youtu.be/test']) {
        assert.equal(isDjDownloadCatalogRequest(prompt), false);
    }
});

test('the DJ catalog UI links to artist pages without embedding or preloading media', () => {
    const catalog = listDjDownloads();
    const markup = renderToStaticMarkup(createElement(DJDownloadCatalog, { selectedId: catalog[0].id, onSelect() {}, disabled: true }));
    assert.match(markup, /<summary[^>]*>Find downloadable music/);
    assert.ok(markup.includes('Next file credit: ' + catalog[0].title));
    assert.match(markup, /<select[^>]*disabled/);
    assert.equal([...markup.matchAll(/target="_blank" rel="noopener noreferrer"/g)].length, catalog.length * 2);
    assert.doesNotMatch(markup, /<(?:audio|video|iframe|script|link)\b/i);
});

test('local uploads require a rights acknowledgement and plausible bounded audio', () => {
    const file = { name: 'Drums.WAV', type: 'audio/wav', size: 1024 };
    assert.match(validateDjLocalFile(file, false) ?? '', /permission/);
    assert.equal(validateDjLocalFile(file, true), null);
    assert.match(validateDjLocalFile({ ...file, size: 0 }, true) ?? '', /empty/);
    assert.match(validateDjLocalFile({ ...file, size: DJ_MAX_FILE_BYTES + 1 }, true) ?? '', /50 MiB/);
    assert.match(validateDjLocalFile({ ...file, type: 'text/html' }, true) ?? '', /supported audio/);
    assert.match(validateDjLocalFile({ ...file, name: 'youtube.url', type: '' }, true) ?? '', /supported audio/);
    assert.equal(hasDjAudioFileSignature(Buffer.from('RIFF\x00\x00\x00\x00WAVE')), true);
    assert.equal(hasDjAudioFileSignature(Buffer.from('RIFF\x00\x00\x00\x00WEBP')), false);
    assert.equal(hasDjAudioFileSignature(Buffer.from('fLaC\x00\x00\x00\x00\x00\x00\x00\x00')), true);
    assert.equal(hasDjAudioFileSignature(Buffer.from('https://youtu.be')), false);
    assert.equal(hasDjAudioFileSignature(Buffer.from('ID3')), false);
});

test('decoded audio is checked against per-file and total library budgets', () => {
    const stereo = { length: 44_100 * 60, duration: 60, numberOfChannels: 2 };
    assert.equal(djPcmBytes(stereo), 44_100 * 60 * 8);
    assert.equal(validateDjDecodedAudio(stereo, 0), null);
    assert.match(validateDjDecodedAudio({ ...stereo, duration: 601 }, 0) ?? '', /10 minutes/);
    assert.match(validateDjDecodedAudio({ ...stereo, numberOfChannels: 4 }, 0) ?? '', /mono or stereo/);
    assert.match(validateDjDecodedAudio({ ...stereo, length: 44_100 * 600, duration: 600 }, 0) ?? '', /too large/);
    assert.match(validateDjDecodedAudio(stereo, DJ_LIBRARY_MAX_BYTES) ?? '', /out of audio memory/);
});

test('waveform reports decoded stereo peaks, including anti-phase and silence', () => {
    const samples = [new Float32Array([0, 0, 0.5, -0.5, 0.25, 0, 0.125]), new Float32Array([0, 0, -0.5, 0.5, 0, 0.75, 0.1])];
    const buffer = { length: 7, numberOfChannels: 2, getChannelData: (channel: number) => samples[channel] };
    assert.deepEqual(djWaveformPeaks(buffer, 3), [0, 0.5, 0.75]);
    assert.deepEqual(djWaveformPeaks(buffer, 1), [0.75]);
    assert.equal(djWaveformPeaks(buffer).length, 7);
});
