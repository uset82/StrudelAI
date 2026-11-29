import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getDjCueOutputBlocker, openDjCueOutput, supportsDjCueOutput } from './src/lib/dj/cueOutput';

const output = (deviceId: string, groupId: string) => ({ kind: 'audiooutput' as const, deviceId, groupId });
const mainDevice = output('default', 'speaker-hardware');
const headphoneDevice = output('headphone-id', 'headphone-hardware');
const devices = [mainDevice, headphoneDevice, output('speaker-id', mainDevice.groupId)];

test('cue requires independently identified hardware, not just a second ID', () => {
    assert.equal(getDjCueOutputBlocker(headphoneDevice, devices), null);
    assert.match(getDjCueOutputBlocker(mainDevice, devices) ?? '', /non-default/);
    assert.match(getDjCueOutputBlocker(output('speaker-id', mainDevice.groupId), devices) ?? '', /shares hardware/);
    assert.match(getDjCueOutputBlocker(headphoneDevice, devices, headphoneDevice.deviceId) ?? '', /non-default/);
    assert.match(getDjCueOutputBlocker(headphoneDevice, [headphoneDevice]) ?? '', /could not verify/);
    assert.match(getDjCueOutputBlocker(headphoneDevice, [mainDevice, output(headphoneDevice.deviceId, '')]) ?? '', /could not verify/);
    assert.match(getDjCueOutputBlocker(headphoneDevice, devices, 'unknown-main-id') ?? '', /could not verify/);
    assert.match(getDjCueOutputBlocker(headphoneDevice, [...devices, output('headphone-alias', headphoneDevice.groupId)], 'headphone-alias') ?? '', /shares hardware/);
});

class Node extends EventTarget {
    connections: Node[] = [];
    connect(target: Node) { this.connections.push(target); return target; }
    disconnect() { this.connections = []; }
}
class Gain extends Node {
    gain = { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {} };
}
class Oscillator extends Node {
    frequency = { value: 0 };
    onended: (() => void) | null = null;
    startTime: number | null = null;
    stopTime: number | null = null;
    start(time: number) { this.startTime = time; }
    stop(time?: number) { this.stopTime = time ?? 0; }
}

function withBrowser(run: (fixture: ReturnType<typeof setupBrowser>) => Promise<void>) {
    const fixture = setupBrowser();
    return run(fixture).finally(fixture.restore);
}

function setupBrowser() {
    const trace: string[] = [];
    const streamTrack = Object.assign(new EventTarget(), { stop: () => trace.push('stop-track') });
    const stream = { getTracks: () => [streamTrack] };
    const streamOutput = Object.assign(new Node(), { stream });
    const destination = new Node();
    const oscillator = new Oscillator();
    class Context extends EventTarget {
        currentTime = 9;
        sinkId = '';
        state = 'running';
        destination = destination;
        createGain() { return new Gain(); }
        createMediaStreamDestination() { return streamOutput; }
        createOscillator() { return oscillator; }
    }
    const context = new Context();
    let sink: string | null = null;
    let failSink = false;
    let active = true;
    const userActivation = { get isActive() { return active; } };
    class Audio extends EventTarget {
        get sinkId() { return sink; }
        async setSinkId(id: string) {
            trace.push('set-sink');
            if (failSink) throw new DOMException('No audio output access', 'NotAllowedError');
            sink = id;
        }
        set srcObject(value: typeof stream | null) {
            if (value) assert.equal(sink, headphoneDevice.deviceId, 'The sink must be pinned before attaching PCM.');
            trace.push(value ? 'attach-stream' : 'detach-stream');
        }
        async play() {
            trace.push('play');
            assert.equal(sink, headphoneDevice.deviceId);
        }
        pause() { trace.push('pause'); }
    }
    const element = new Audio();
    const mediaDevices = Object.assign(new EventTarget(), {
        async selectAudioOutput() { trace.push('pick'); return headphoneDevice; },
        async enumerateDevices() { trace.push('enumerate'); return devices; },
    });
    const globals = {
        isSecureContext: true,
        navigator: { mediaDevices, userActivation },
        document: { createElement: () => element },
        HTMLMediaElement: Audio,
        AudioContext: Context,
    };
    const prior = new Map<string, PropertyDescriptor | undefined>();
    for (const [name, value] of Object.entries(globals)) {
        prior.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
        Object.defineProperty(globalThis, name, { value, configurable: true });
    }
    return {
        context,
        contextType: context as unknown as AudioContext,
        streamOutput, destination, oscillator, trace, mediaDevices,
        denySink: () => { failSink = true; },
        expireClick: () => { active = false; },
        restore() {
            for (const [name, descriptor] of prior) {
                if (descriptor) Object.defineProperty(globalThis, name, descriptor);
                else Reflect.deleteProperty(globalThis, name);
            }
        },
    };
}

test('opens from a live click, pins sink before PCM, and stops rather than falling back', () => withBrowser(async ({
    contextType, streamOutput, destination, oscillator, trace, mediaDevices,
}) => {
    assert.equal(supportsDjCueOutput(), true);
    let ready!: (value: AudioContext) => void;
    let lost = 0;
    const opening = openDjCueOutput(new Promise<AudioContext>((resolve) => { ready = resolve; }), undefined, {
        onLost() { lost++; },
    });
    assert.deepEqual(trace, ['pick'], 'The browser picker starts before waiting for audio initialization.');
    ready(contextType);
    const cue = await opening;
    assert.deepEqual(trace, ['pick', 'enumerate', 'set-sink', 'enumerate', 'attach-stream', 'play']);
    assert.ok(cue.active);
    assert.deepEqual((cue.input as unknown as Gain).connections, [streamOutput]);
    assert.notEqual(streamOutput, destination);
    cue.testTone();
    assert.ok(oscillator.startTime !== null && oscillator.stopTime !== null);
    const toneGain = oscillator.connections[0];
    assert.deepEqual(toneGain.connections, [streamOutput]);
    mediaDevices.dispatchEvent(new Event('devicechange'));
    assert.equal(cue.active, false);
    assert.equal(lost, 1);
    assert.deepEqual((cue.input as unknown as Gain).connections, []);
    assert.deepEqual(trace.slice(-3), ['pause', 'detach-stream', 'stop-track']);
    cue.testTone();
    cue.close();
    assert.equal(trace.filter((event) => event === 'stop-track').length, 1);
}));

test('denied sink or stale activation never attaches a stream', () => withBrowser(async ({
    contextType, denySink, expireClick, trace,
}) => {
    denySink();
    await assert.rejects(openDjCueOutput(contextType), /did not grant access/);
    assert.deepEqual(trace, ['pick', 'enumerate', 'set-sink']);
    expireClick();
    await assert.rejects(openDjCueOutput(contextType), /button click/);
    assert.deepEqual(trace, ['pick', 'enumerate', 'set-sink']);
}));

test('abort while the native chooser is open never assigns a sink', () => withBrowser(async ({
    contextType, mediaDevices, trace,
}) => {
    mediaDevices.selectAudioOutput = () => new Promise(() => { trace.push('pending-picker'); });
    const controller = new AbortController();
    const opening = openDjCueOutput(contextType, undefined, { signal: controller.signal });
    controller.abort();
    await assert.rejects(opening, { name: 'AbortError' });
    assert.deepEqual(trace, ['pending-picker']);
}));
