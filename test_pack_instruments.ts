import assert from 'node:assert/strict';
import test from 'node:test';
import { browserUrl, getAllCuratedDrumSampleBanks } from './src/lib/audio/githubDrumCatalog';
import { readTuning, takeFor, takesOf } from './src/lib/audio/packInstruments';
import { PACK_TUNING } from './src/lib/audio/packTuning';
import { packSoundTakes } from './src/lib/audio/soundPackCatalog';

const tuning = readTuning(PACK_TUNING);
const bankOf = (name: string) => Object.fromEntries([...tuning.get(name)!.keys()].map(note => [note, [`${name}/${note}.wav`]]));

test('Every measured instrument is a pack sound with a usable range', () => {
    assert.ok(tuning.size > 70);
    for (const [name, takes] of tuning) {
        assert.ok(packSoundTakes(name), name);
        const measured = [...takes.values()];
        assert.ok(measured.length >= 4, `${name} has ${measured.length} recordings`);
        measured.forEach(({ pitch, gain, begin }, i) => {
            assert.ok(pitch > 11 && pitch < 121 && gain > 0.3 && gain < 250 && begin >= 0 && begin < 0.5, `${name}: ${pitch} ${gain} ${begin}`);
            assert.ok(!i || pitch > measured[i - 1].pitch, `${name} goes up from low to high`);
        });
    }
});

test('A note plays the closest recording, shifted from what it really sounds like to what is written', () => {
    const takes = takesOf(bankOf('kalimba5'), tuning.get('kalimba5'))!;
    const c4 = takeFor(takes, { note: 'c4' });
    assert.equal(c4.url, 'kalimba5/C3.wav', 'The file called C3 sounds like C4');
    assert.ok(Math.abs(c4.shift) < 0.2);
    assert.deepEqual(takeFor(takes, { note: 60 }), c4);
    assert.deepEqual(takeFor(takes, { note: '60' }), c4);
    assert.ok(Math.abs(takeFor(takes, { freq: 440 }).pitch + takeFor(takes, { freq: 440 }).shift - 69) < 1e-9);
    assert.equal(takeFor(takes, { note: 'c7' }).url, 'kalimba5/F4.wav', 'Above the range: the highest one, faster');
});

test('No recording comes from an address that Chrome refuses', () => {
    const raw = 'https://raw.githubusercontent.com/sgossner/VCSL/master/';
    assert.equal(browserUrl(raw + 'Grand%20Piano%2C%20Kawai/C3.wav'), 'https://cdn.jsdelivr.net/gh/sgossner/VCSL@master/Grand%20Piano%2C%20Kawai/C3.wav');
    assert.equal(browserUrl(raw + 'Marimba/C3.wav'), raw + 'Marimba/C3.wav');
    for (const { token, urls } of getAllCuratedDrumSampleBanks()) for (const url of urls) {
        assert.ok(!/raw\.githubusercontent.*(,|%2C)/i.test(url), `${token}: ${url}`);
    }
});

test('Without a note it plays C3, or the nearest note the instrument has', () => {
    assert.equal(takeFor(takesOf(bankOf('steinway'), tuning.get('steinway'))!, {}).url, 'steinway/C3.wav');
    assert.equal(takeFor(takesOf(bankOf('xylophone_hard_ff'), tuning.get('xylophone_hard_ff'))!, {}).url, 'xylophone_hard_ff/G3.wav');
});

test('Sounds that were never measured play the usual way', () => {
    assert.equal(takesOf(['bongo1.wav', 'bongo2.wav'], undefined), null);
    assert.equal(takesOf({ C3: ['new.wav'] }, undefined), null);
    assert.equal(takesOf({ X1: ['new.wav'] }, tuning.get('kalimba5')), null, 'The pack changed its files');
});
