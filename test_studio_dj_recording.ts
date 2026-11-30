import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import { runInNewContext } from 'node:vm';
import demos from './src/lib/dj/demo-tracks.json';
import { readListeningKit, verifyListeningKit } from './tools/check-dj-listening-kit.mjs';
import { getDjDownload } from './src/lib/dj/downloadCatalog';
import {
    DJ_MIX_MAX_PCM_BYTES, DJ_MIX_MAX_SECONDS, djMixFrameLimit, djMixPcmToWav,
    getDjRecordingBlocker, startDjMixRecording,
    type DjRecordingAsset,
} from './src/lib/dj/mixRecording';

const cc0Assets: DjRecordingAsset[] = demos.map(({ id, title, artist, sourcePage }, index) => ({
    id, title, deck: index ? 'B' : 'A', origin: { kind: 'cc0-demo', artist, sourcePage, license: 'CC0-1.0' },
}));

test('archived DJ listening kit: verify the saved phrase and emulated control, not the short meter take', async () => {
    const kit = await readListeningKit();
    const report = verifyListeningKit(kit);
    assert.equal(report.phrase.frames, kit.metrics.recordedPhrase.capturedFrames);
    assert.equal(report.cueOnly.peak, 0, 'the archived control has exact digital silence');
    assert.equal(report.physicalHeadphones, 'not_tested');
    assert.equal(report.musicalDownbeats, 'not_tested');
});

test('archived DJ listening kit: reject damaged or mismatched evidence', async () => {
    const kit = await readListeningKit();
    const wrongTake = structuredClone(kit.metrics);
    wrongTake.recordedPhrase.capturedFrames = kit.metrics.capturedFrames;
    assert.throws(() => verifyListeningKit({ ...kit, metrics: wrongTake }), /recorded phrase \/ master frames/);
    const wrongCredits = structuredClone(kit.cue);
    wrongCredits.assets.reverse();
    assert.throws(() => verifyListeningKit({ ...kit, cue: wrongCredits }), /demo source order/);
    const badCue = structuredClone(kit.cue);
    badCue.marks.at(-1).offsetSeconds = badCue.durationSeconds + 1;
    assert.throws(() => verifyListeningKit({ ...kit, cue: badCue }), /outside recording/);
    assert.throws(() => verifyListeningKit({ ...kit, mix: kit.mix.subarray(0, -4) }), /RIFF length/);
    const leak = Buffer.from(kit.control);
    leak.writeInt16LE(-4, leak.length - 2); // last sample of the right channel; just above -80 dBFS
    assert.throws(() => verifyListeningKit({ ...kit, control: leak }), /cue-only master exceeds/);
});
const local: DjRecordingAsset = {
    id: 'local-1', title: 'An owned file', deck: 'B', origin: { kind: 'local', permission: 'user-confirmed-mix' },
};
const barkTunesId = 'barktunes-reboot-option-switch';
const catalogRecording: DjRecordingAsset = {
    id: 'local-2', title: 'different-name.mp3', deck: 'A',
    origin: {
        ...{ artist: 'Untrusted attribution', sourcePage: 'https://example.invalid/audio' },
        kind: 'local', permission: 'user-confirmed-mix', catalogId: barkTunesId,
    },
};

test('recording and export require separate permission for all local sources', () => {
    assert.equal(getDjRecordingBlocker(cc0Assets, false), null);
    assert.equal(getDjRecordingBlocker([cc0Assets[0], local], true), null);
    assert.match(getDjRecordingBlocker([cc0Assets[0], local], false) ?? '', /permission to record and export/);
    assert.ok(getDjRecordingBlocker([], true));
    assert.ok(getDjRecordingBlocker([...cc0Assets, local], true));
    assert.ok(getDjRecordingBlocker([{ ...cc0Assets[0], id: 'unknown' }], true), 'A forged demo ID is not authorized.');
});

test('a local catalog assignment never grants recording rights or accepts unknown credits', () => {
    assert.ok(getDjDownload(barkTunesId));
    assert.match(getDjRecordingBlocker([catalogRecording], false) ?? '', /permission to record and export/);
    assert.equal(getDjRecordingBlocker([catalogRecording], true), null);
    for (const catalogId of ['not-in-catalog', '', '__proto__']) {
        const forged: DjRecordingAsset = { ...catalogRecording, origin: { kind: 'local', permission: 'user-confirmed-mix', catalogId } };
        assert.match(getDjRecordingBlocker([forged], true) ?? '', /catalog credit is unavailable/);
    }
    const unattested = { ...catalogRecording, origin: { kind: 'local', catalogId: barkTunesId } };
    assert.ok(getDjRecordingBlocker([unattested as DjRecordingAsset], true), 'A valid source ID cannot replace local mix permission.');
});

test('limit bounds actual bytes at 44.1, 48 and 192 kHz', () => {
    assert.equal(djMixFrameLimit(44100), 44100 * DJ_MIX_MAX_SECONDS);
    assert.equal(djMixFrameLimit(48000), 48000 * DJ_MIX_MAX_SECONDS);
    assert.equal(djMixFrameLimit(192000) * 4, DJ_MIX_MAX_PCM_BYTES);
    assert.throws(() => djMixFrameLimit(8000, DJ_MIX_MAX_SECONDS + 1), /recording limit/);
    assert.throws(() => djMixFrameLimit(Infinity), /sample rate/);
});

function readWave(wav: ArrayBuffer) {
    const header = new DataView(wav);
    assert.equal(Buffer.from(wav).toString('ascii', 0, 4), 'RIFF');
    assert.equal(Buffer.from(wav).toString('ascii', 8, 12), 'WAVE');
    assert.equal(Buffer.from(wav).toString('ascii', 36, 40), 'data');
    assert.equal(header.getUint32(4, true), wav.byteLength - 8);
    assert.equal(header.getUint16(20, true), 1);
    assert.equal(header.getUint16(22, true), 2);
    assert.equal(header.getUint16(34, true), 16);
    const dataSize = header.getUint32(40, true);
    assert.equal(dataSize + 44, wav.byteLength);
    return {
        sampleRate: header.getUint32(24, true),
        frames: dataSize / 4,
        sample: (frame: number, channel: number) => header.getInt16(44 + frame * 4 + channel * 2, true),
    };
}

test('WAV writer preserves PCM bytes and refuses partial buffers', () => {
    const bytes = new ArrayBuffer(8);
    const view = new DataView(bytes);
    view.setInt16(0, 24000, true);
    view.setInt16(6, -1234, true);
    const wave = readWave(djMixPcmToWav([bytes.slice(0, 4), bytes.slice(4)], 2, 48000));
    assert.equal(wave.frames, 2);
    assert.equal(wave.sampleRate, 48000);
    assert.equal(wave.sample(0, 0), 24000);
    assert.equal(wave.sample(1, 1), -1234);
    assert.throws(() => djMixPcmToWav([bytes], 3, 48000), /incomplete/);
    assert.throws(() => djMixPcmToWav([], 0, 48000), /empty/);
});

// Run the shipping processor's audio quanta deterministically. Connects and
// processor messages are simulated here; browser playback is a separate check.
const workletSource = readFileSync(new URL('./public/worklets/dj-mix-recording.js', import.meta.url), 'utf8');
class TestPort {
    peer?: TestPort;
    closed = false;
    onmessage: ((event: { data: unknown }) => void) | null = null;
    postMessage(data: unknown, transfer: ArrayBuffer[] = []) {
        const message = structuredClone(data, { transfer });
        if (!this.closed && this.peer && !this.peer.closed) this.peer.onmessage?.({ data: message });
    }
    close() { this.closed = true; }
}
class TestAudioNode {
    connections = new Set<unknown>();
    connect(target: unknown) { this.connections.add(target); }
    disconnect(target?: unknown) {
        if (target) this.connections.delete(target);
        else this.connections.clear();
    }
}
class TestContext extends EventTarget {
    state = 'running';
    currentTime = 0;
    destination = new TestAudioNode();
    readonly gain = { ...new TestAudioNode(), gain: { value: 1 }, connect: () => {}, disconnect: () => {} };
    requests: string[] = [];
    audioWorklet = { addModule: async (path: string) => { this.requests.push(path); } };
    node?: TestAudioWorkletNode;
    constructor(readonly sampleRate: number) { super(); }
    createGain() { return this.gain; }
}
type TestWorklet = { process: (inputs: Float32Array[][], outputs: Float32Array[][]) => boolean };
class TestAudioWorkletNode extends TestAudioNode {
    readonly port = new TestPort();
    readonly sandbox: { currentFrame: number };
    processor!: TestWorklet;
    onprocessorerror: null | (() => void) = null;
    constructor(private context: TestContext, name: string, options: AudioWorkletNodeOptions) {
        super();
        const processorPort = new TestPort();
        this.port.peer = processorPort;
        processorPort.peer = this.port;
        const sandbox = {
            currentFrame: Math.round(context.currentTime * context.sampleRate),
            registerProcessor: (id: string, Factory: new (options: AudioWorkletNodeOptions) => TestWorklet) => {
                assert.equal(id, name);
                this.processor = new Factory(options);
            },
            AudioWorkletProcessor: class { readonly port = processorPort; },
        };
        this.sandbox = sandbox;
        runInNewContext(workletSource, sandbox);
        context.node = this;
    }
    feed(left: number, right: number, frames = 128) {
        const output = new Float32Array(frames);
        const result = this.processor.process(
            [[new Float32Array(frames).fill(left), new Float32Array(frames).fill(right)]],
            [[output]],
        );
        assert.ok(output.every((sample) => sample === 0), 'The recording tap itself must remain silent.');
        this.sandbox.currentFrame += frames;
        this.context.currentTime = this.sandbox.currentFrame / this.context.sampleRate;
        return result;
    }
}

const originalNode = Object.getOwnPropertyDescriptor(globalThis, 'AudioWorkletNode');
Object.defineProperty(globalThis, 'AudioWorkletNode', { value: TestAudioWorkletNode, configurable: true });
after(() => {
    if (originalNode) Object.defineProperty(globalThis, 'AudioWorkletNode', originalNode);
    else Reflect.deleteProperty(globalThis, 'AudioWorkletNode');
});

function fixture(sampleRate = 48000) {
    const context = new TestContext(sampleRate);
    const rawSource = Object.assign(new TestAudioNode(), { context });
    const source = rawSource as unknown as AudioNode;
    const begin = (maxSeconds = 0.25, signal?: AbortSignal) => startDjMixRecording({
        source, assets: cc0Assets, confirmLocalRecordExport: false, maxSeconds, signal,
    });
    return { context, rawSource, begin };
}

test('worklet captures the supplied stereo master and exports observed-clock cue times', async () => {
    const { context, rawSource, begin } = fixture();
    const recorder = await begin();
    const node = context.node;
    assert.ok(node);
    assert.equal(context.gain.gain.value, 0);
    assert.equal(recorder.state, 'recording');
    recorder.mark({ type: 'play', deck: 'A', assetId: cc0Assets[0].id, trackOffsetSeconds: 8 });
    for (let i = 0; i < 24; i++) assert.ok(node.feed(0.25, -0.5));
    recorder.mark({ type: 'crossfade', value: 0.5 });
    recorder.mark({ type: 'cue', deck: 'B', assetId: 'not-authorized' });
    for (let i = 0; i < 8; i++) assert.ok(node.feed(0.5, -0.25));
    const { wav, cueSheet } = await recorder.stop();
    assert.equal(recorder.state, 'done');
    assert.equal(rawSource.connections.size, 0);
    assert.ok(node.port.closed);
    const wave = readWave(wav);
    assert.equal(wave.sampleRate, 48000);
    assert.equal(wave.frames, 4096 - 2400, 'Start at the requested sample frame.');
    assert.equal(wave.sample(0, 0), 8192);
    assert.equal(wave.sample(0, 1), -16384);
    assert.equal(wave.sample(wave.frames - 1, 0), 16384);
    assert.equal(wave.sample(wave.frames - 1, 1), -8192);
    assert.equal(cueSheet.frames, wave.frames);
    assert.equal(cueSheet.stopReason, 'user');
    assert.equal(cueSheet.assets[0].license, 'CC0-1.0');
    assert.equal(cueSheet.assets[0].sourcePage, demos[0].sourcePage);
    assert.equal(cueSheet.assets[1].deck, 'B');
    assert.deepEqual(cueSheet.marks.map(({ type, offsetSeconds }) => [type, offsetSeconds]), [
        ['play', 0], ['crossfade', (3072 - 2400) / 48000],
    ]);
    assert.equal(cueSheet.marks[0].trackOffsetSeconds, 8);
});

test('cue sheet exports the catalog credit and change notice without attributing unrelated files', async () => {
    const entry = getDjDownload(barkTunesId);
    assert.ok(entry);
    const { context, rawSource } = fixture();
    const recorder = await startDjMixRecording({
        source: rawSource as unknown as AudioNode, assets: [catalogRecording, local], confirmLocalRecordExport: true, maxSeconds: 0.25,
    });
    const node = context.node;
    assert.ok(node);
    recorder.mark({ type: 'play', deck: 'A', assetId: catalogRecording.id });
    for (let i = 0; i < 24; i++) assert.ok(node.feed(0.25, -0.5));
    const { cueSheet } = await recorder.stop();
    assert.deepEqual(cueSheet.assets, [
        {
            id: catalogRecording.id, deck: 'A', source: 'local', permission: 'user-confirmed-record-export',
            catalogId: entry.id, title: entry.title, artist: entry.artist, sourcePage: entry.sourcePage,
            license: 'CC-BY-4.0', licenseUrl: entry.licenseUrl,
            changes: 'Recorded as part of a DJ mix; timing, levels, or effects may differ from the original.',
        },
        { id: local.id, title: local.title, deck: 'B', source: 'local', permission: 'user-confirmed-record-export' },
    ]);
    assert.equal(cueSheet.marks[0].assetId, catalogRecording.id, 'Cue events still use the session asset ID.');
});

test('rapid crossfade cue deduplication keeps newly reached endpoints', async () => {
    const { context, begin } = fixture();
    const recorder = await begin();
    const node = context.node;
    assert.ok(node);
    for (let i = 0; i < 24; i++) assert.ok(node.feed(0.25, -0.5));
    for (const value of [0.99, 0.995, 1, 1, -0.99, -1, -1]) {
        recorder.mark({ type: 'crossfade', value });
        assert.ok(node.feed(0.25, -0.5));
    }
    const { cueSheet } = await recorder.stop();
    assert.deepEqual(cueSheet.marks.map(({ value }) => value), [0.99, 1, -0.99, -1]);
});

test('automatic limit spans multiple blocks and cancellation yields no result', async () => {
    const { context, rawSource, begin } = fixture(44100);
    const recorder = await begin();
    const node = context.node;
    assert.ok(node);
    let keepGoing = true;
    for (let i = 0; i < 150 && keepGoing; i++) keepGoing = node.feed(0.7, -0.2);
    assert.equal(keepGoing, false);
    const { wav, cueSheet } = await recorder.finished;
    assert.equal(cueSheet.stopReason, 'limit');
    assert.equal(readWave(wav).frames, 11025);
    assert.equal(recorder.maxDurationSeconds, 0.25);

    const controller = new AbortController();
    const second = await begin(0.25, controller.signal);
    context.node?.feed(0.25, 0.25, 10_650);
    assert.equal(second.state, 'recording');
    controller.abort();
    await assert.rejects(second.finished, { name: 'AbortError' });
    assert.equal(second.state, 'cancelled');
    assert.equal(rawSource.connections.size, 0);
    assert.equal(context.requests.length, 1, 'Register the processor only once per context.');
});

test('denied sources and a cancelled module load never open an audio tap', async () => {
    const { context, rawSource, begin } = fixture();
    await assert.rejects(startDjMixRecording({
        source: rawSource as unknown as AudioNode, assets: [local], confirmLocalRecordExport: false,
    }), /permission to record and export/);
    assert.equal(context.requests.length, 0);

    const controller = new AbortController();
    context.audioWorklet.addModule = () => new Promise<void>(() => {});
    const starting = begin(0.25, controller.signal);
    controller.abort();
    await assert.rejects(starting, { name: 'AbortError' });
    assert.equal(context.node, undefined);
    assert.equal(rawSource.connections.size, 0);
});
