import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as audio from 'superdough';
import { acquireDjStrudelRouting, DJ_STRUDEL_ORBITS } from './src/lib/dj/strudelRouting';

// Trace the actual patched SuperDough controller with deterministic AudioNode
// stand-ins. Browser PCM tests separately verify the signal is audible.
class NodeStub {
    readonly connections: NodeStub[] = [];
    channelCount = 2;
    maxChannelCount = 2;
    constructor(readonly context: ContextStub) {}
    connect(node: NodeStub) { this.connections.push(node); return node; }
    disconnect() { this.connections.length = 0; }
}
class ContextStub {
    currentTime = 0;
    destination = new NodeStub(this);
}

test('reserved DJ orbits attach lazily only to their leased buses, survive reset, and never fall back to studio audio', async () => {
    Object.assign(globalThis, {
        AudioContext: ContextStub, GainNode: NodeStub, ChannelMergerNode: NodeStub,
        ChannelSplitterNode: NodeStub, StereoPannerNode: NodeStub,
    });
    const { A, B } = DJ_STRUDEL_ORBITS;
    const context = audio.getAudioContext() as ContextStub;
    const normal = 11;
    const a = new NodeStub(context);
    const b = new NodeStub(context);
    const other = new NodeStub(new ContextStub());
    const acquire = (left = a, right = b) => acquireDjStrudelRouting({
        A: left as unknown as AudioNode,
        B: right as unknown as AudioNode,
    });
    const orbitOutput = (id: number) => audio.getStudioOrbitOutput(id) as NodeStub | null;
    const trigger = (orbit: number) => audio.superdough({ s: '~', orbit }, 1, 0.125);
    const getNode = (id: number) => {
        const node = orbitOutput(id);
        assert.ok(node, `Expected orbit ${id}`);
        return node;
    };
    assert.throws(() => acquire(a, a), /separate channel buses/);
    assert.throws(() => acquire(a, other), /shared Strudel audio context/);
    await trigger(A);
    const preexisting = getNode(A);
    assert.deepEqual(preexisting.connections, [], 'An unleased DJ orbit must be silent.');
    const release = acquire();
    assert.throws(() => acquire(), /already in use/);
    assert.equal(orbitOutput(A), null, 'Remove pre-lease schedules or tails.');
    for (const id of [A, B, normal]) await trigger(id);
    const firstA = getNode(A);
    const firstB = getNode(B);
    const normalNode = getNode(normal);
    const studio = audio.getStudioAudioOutput() as NodeStub;
    assert.deepEqual(firstA.connections, [a]);
    assert.deepEqual(firstB.connections, [b]);
    assert.equal(normalNode.connections.length, 1);
    assert.notEqual(normalNode.connections[0], a);
    assert.notEqual(normalNode.connections[0], b);
    assert.deepEqual(studio.connections, [context.destination]);

    audio.resetGlobalEffects();
    assert.deepEqual(firstA.connections, []);
    assert.deepEqual(firstB.connections, []);
    assert.deepEqual(normalNode.connections, []);
    assert.equal(orbitOutput(A), null);
    await trigger(A);
    const newA = getNode(A);
    assert.deepEqual(newA.connections, [a], 'Lazy recreation must honor the active lease.');
    release();
    assert.deepEqual(newA.connections, []);
    assert.equal(orbitOutput(A), null);
    await trigger(A);
    assert.deepEqual(getNode(A).connections, [], 'Late events must not fall back to the global master.');
    const release2 = acquire();
    release(); // An outdated disposal must not detach the new lease.
    await trigger(B);
    assert.deepEqual(getNode(B).connections, [b]);
    release2();
});
