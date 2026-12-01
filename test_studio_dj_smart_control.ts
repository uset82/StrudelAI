import assert from 'node:assert/strict';
import test from 'node:test';
import { resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createStudioProject, dispatchStudioCommand, STUDIO_TOOLS } from './src/lib/studio/commands';
import { DEFAULT_DJ_SET, dispatchDjSmartAction, parseDjSmartActions, type DjLocalActions } from './src/lib/studio/djChat';
import { djSmartActionSchema, type DjSmartAction } from './src/lib/studio/djSmartMixPlan';
import { createDjBrowserSession, type DjReview, type DjView } from './src/lib/studio/browser-dj-session';
import { createBrowserPerformSession } from './src/lib/studio/browser-perform';
import { STUDIO_QUICK_PROMPTS } from './src/lib/dj/djQuickPrompts';
import { createStudioLiveClient } from './tools/studio-live-client';

const preview = { type: 'dj_listen_preview', target: 'transition', from: 'A', bars: 8, style: 'bass_swap' } as const;
const sync = { type: 'dj_deck_control', deck: 'B', command: 'sync' } as const;
const cut = { type: 'dj_mixer_eq_fx', deck: 'B', killLow: true } as const;
const fade = { type: 'dj_smart_transition', from: 'A', bars: 4, style: 'smooth_blend' } as const;

test('DJ chat parses a preview, a compound sync and EQ edit, and deck-specific moves', () => {
    assert.deepEqual(parseDjSmartActions('listen first to an 8 bar bass swap from A to B'), [preview]);
    assert.deepEqual(parseDjSmartActions('sync deck B and cut low EQ'), [sync, cut]);
    assert.deepEqual(parseDjSmartActions('echo out deck A'), [{ ...fade, style: 'echo_out' }]);
    assert.deepEqual(parseDjSmartActions('spinback deck A'), [{ type: 'dj_deck_control', deck: 'A', command: 'spinback' }]);
    assert.deepEqual(parseDjSmartActions('crossfade to B over 4 bars'), [fade]);
    assert.deepEqual(parseDjSmartActions('crossfade to A over four bars'), [{ ...fade, from: 'B' }]);
    for (const prompt of STUDIO_QUICK_PROMPTS.filter(item => item.mode === 'dj' && item.id !== 'dj-load-demo-set')) {
        assert.ok(parseDjSmartActions(prompt.prompt), prompt.prompt);
    }
    for (const text of ['crossfade to B over 6 bars', 'bass swap from A to A', 'preview spinback deck A', 'use a filter sweep on my synth', 'do not play deck A']) {
        assert.equal(parseDjSmartActions(text), null, text);
    }
});

test('hardware parameters are bounded, typed and strict, including cue, seek and loop arguments', () => {
    const deckCommand = { type: 'dj_deck_control', deck: 'A' };
    for (const action of [preview, cut, fade, { ...cut, low: 0, filter: .5, reverb: 1, roll: true, crossfader: -1 },
        { ...deckCommand, command: 'seek', value: 3.5 }, { ...deckCommand, command: 'hotcue', value: 4 }, { ...deckCommand, command: 'loop', value: 8 }]) {
        assert.ok(djSmartActionSchema.safeParse(action).success);
    }
    for (const action of [{ ...cut, deck: 'C' }, { type: cut.type, deck: 'A' }, { ...cut, low: 80 },
        { ...cut, roll: 'on' }, { ...cut, crossfader: 1.1 }, { ...fade, bars: 32 }, { ...fade, style: 'unknown' },
        { ...preview, bars: 16 }, { ...deckCommand, command: 'hotcue', value: 5 }, { ...deckCommand, command: 'loop', value: 0 },
        { ...deckCommand, command: 'seek' }, { ...deckCommand, command: 'play', value: 2 }, { ...fade, perform: true }]) {
        assert.equal(djSmartActionSchema.safeParse(action).success, false, JSON.stringify(action));
    }
});

test('portable MCP planning is read-only and produces validated DJ chat review and listen commands', () => {
    const project = createStudioProject();
    const original = structuredClone(project);
    for (const tool of ['dj_plan_smart_transition', 'dj_plan_eq_fx']) {
        assert.equal(STUDIO_TOOLS.find(entry => entry.id === tool)?.mutates, false);
    }
    const result = dispatchStudioCommand(project, 'dj_plan_smart_transition', { from: 'B', bars: 16, style: 'bass_swap' });
    assert.ok(result.ok);
    assert.deepEqual(parseDjSmartActions(String(result.result.reviewCommand)), [result.result.plan]);
    assert.deepEqual(parseDjSmartActions(String(result.result.previewCommand)), [{ ...preview, from: 'B' }]);
    assert.equal(result.result.browserApprovalRequired, true);
    assert.equal(result.result.playback, 'not_performed');
    const mixer = dispatchStudioCommand(project, 'dj_plan_eq_fx', { deck: 'B', killLow: true });
    assert.ok(mixer.ok);
    assert.deepEqual(parseDjSmartActions(String(mixer.result.reviewCommand)), [cut]);
    assert.equal(dispatchStudioCommand(project, 'dj_plan_eq_fx', { deck: 'B', play: true }).ok, false);
    assert.deepEqual(project, original);
});

test('a read-only paired stdio client can plan the same previews and deck edits with its existing tools', async () => {
    const client = createStudioLiveClient(crypto.randomUUID(), 'x'.repeat(43), false, async () => {
        throw new Error('Planning attempted to contact the live browser.');
    });
    const transition = await client.run('dj_plan_transition', { from: 'A', bars: 8, style: 'bass_swap' });
    assert.ok(transition.ok);
    assert.deepEqual(parseDjSmartActions(String(transition.result.previewCommand)), [preview]);
    const edits = await client.run('mixer_plan_edit', { dj: { deck: 'B', killLow: true } });
    assert.ok(edits.ok);
    assert.deepEqual(parseDjSmartActions(String(edits.result.reviewCommand)), [cut]);
});

test('a real stdio MCP client discovers both read-only DJ planners and receives their review commands', { timeout: 30000 }, async () => {
    const client = new Client({ name: 'dj-plan-test', version: '1' });
    const transport = new StdioClientTransport({
        command: process.execPath, args: ['--import', 'tsx', resolve('tools/studio-mcp.ts')], stderr: 'pipe',
    });
    try {
        await client.connect(transport);
        const { tools } = await client.listTools();
        for (const [name, args] of [
            ['dj_plan_smart_transition', { from: 'B', bars: 8, style: 'filter_sweep' }],
            ['dj_plan_eq_fx', { deck: 'A', roll: true }],
        ] as const) {
            assert.equal(tools.find(tool => tool.name === name)?.annotations?.readOnlyHint, true);
            const response = await client.callTool({ name, arguments: args });
            assert.equal(response.isError, false);
            const { result } = response.structuredContent as { result: { plan: DjSmartAction; reviewCommand: string } };
            assert.deepEqual(parseDjSmartActions(result.reviewCommand), [result.plan]);
        }
    } finally {
        await client.close();
    }
});

function hardware(view?: DjView) {
    const calls: string[] = [];
    const deck = { assetId: null, bpm: null, bpmSource: null, playing: false };
    const port: DjLocalActions = {
        view: () => view ?? { decks: { A: deck, B: deck }, crossfader: 0, automation: 'idle' },
        run: () => { throw new Error('unexpected legacy action'); }, stop: () => { calls.push('stop'); },
        perform: () => { calls.push('fade'); return true; }, play: () => { calls.push('play'); return true; },
        isAudioUnlocked: () => true, ready: () => true, cancelRemote() {},
    };
    return { port, calls };
}

test('new hardware receives exact intents and pre-listening never calls the live transport', async () => {
    const { port, calls } = hardware();
    const actions: DjSmartAction[] = [];
    port.listenPreview = async action => { actions.push(action); return { ok: true, message: 'Ready', audioUrl: 'blob:preview', peakDbfs: -6 }; };
    port.controlTurntable = action => { actions.push(action); return true; };
    port.setMixerEqFx = action => { actions.push(action); return true; };
    port.runSmartTransition = action => { actions.push(action); return false; };
    const rendered = await dispatchDjSmartAction(port, preview);
    assert.equal(rendered.audioUrl, 'blob:preview');
    assert.equal(rendered.peakDbfs, -6);
    for (const action of [sync, cut]) assert.equal((await dispatchDjSmartAction(port, action)).ok, true);
    assert.equal((await dispatchDjSmartAction(port, fade)).ok, false);
    assert.deepEqual(actions, [preview, sync, cut, fade]);
    assert.deepEqual(calls, []);
});

test('legacy decks only perform equivalent actions, and failed previews never start playback', async () => {
    const { port, calls } = hardware();
    assert.equal((await dispatchDjSmartAction(port, preview)).ok, false);
    assert.equal((await dispatchDjSmartAction(port, { ...fade, style: 'bass_swap' })).ok, false);
    assert.equal((await dispatchDjSmartAction(port, cut)).ok, false);
    assert.equal((await dispatchDjSmartAction(port, { ...sync, command: 'pause' })).ok, false);
    assert.deepEqual(calls, []);
    assert.equal((await dispatchDjSmartAction(port, { ...sync, command: 'play' })).ok, true);
    assert.equal((await dispatchDjSmartAction(port, fade)).ok, true);
    assert.deepEqual(calls, ['play', 'fade']);
});

test('paired telemetry excludes preview URLs and reviewed transitions require a separate perform acknowledgement', () => {
    const { decks } = DEFAULT_DJ_SET;
    const deck = { assetId: decks.A, bpm: 120, bpmSource: 'declared' as const, playing: true, previewUrl: 'blob:private', name: 'local recording' };
    const view: DjView = { decks: { A: deck, B: { ...deck, assetId: decks.B } }, crossfader: 0, automation: 'idle' };
    const { port, calls } = hardware(view);
    const reviews: DjReview[] = [];
    const session = createDjBrowserSession(true, () => port, review => reviews.push(review), () => 0);
    const relay = createBrowserPerformSession({ allowed: true, isAudioUnlocked: () => true, dj: session, execute: () => false, now: () => 0 });
    const snap = session.snapshot();
    assert.deepEqual(Object.keys(snap!.decks.A).sort(), ['assetId', 'bpm', 'bpmSource', 'playing']);
    const command = { type: 'dj', action: 'perform_transition', planRequestId: 'approved' } as const;
    assert.equal(session.check(command), 'plan_not_ready');
    session.receive({ kind: 'dj', requestId: 'approved', expiresAt: 1000, plan: DEFAULT_DJ_SET }, true);
    reviews[0].settle(true);
    relay.acceptSync(relay.beginSync(), { paired: true, command: { requestId: 'raw', ttlMs: 1000, command: { ...command, plan: fade } } });
    assert.equal(relay.hasPendingAck(), false);
    relay.acceptSync(relay.beginSync(), { paired: true, command: { requestId: 'go', ttlMs: 1000, command } });
    const poll = relay.beginSync();
    assert.deepEqual(poll.commandAck, { requestId: 'go', status: 'scheduled' });
    assert.deepEqual(calls, []);
    relay.acceptSync(poll, { paired: true, commandAckResult: { requestId: 'go', accepted: true } });
    assert.deepEqual(calls, ['fade']);
    session.close();
    assert.equal(session.snapshot(), undefined);
});

test('the browser owner can bind a style to exactly one approved set and revoke a pending hardware schedule', async () => {
    for (const ending of ['accept', 'refuse', 'expire', 'revoke', 'change-source', 'stop-pending', 'replace-port'] as const) {
        let now = 0;
        const { decks } = DEFAULT_DJ_SET;
        const deck = { assetId: decks.A, bpm: 120, bpmSource: 'declared' as const, playing: true };
        const view: DjView = { decks: { A: deck, B: { ...deck, assetId: decks.B } }, crossfader: 0, automation: 'idle' };
        const { port, calls } = hardware(view);
        const reviews: DjReview[] = [];
        const activity: string[] = [];
        let currentPort = port;
        const session = createDjBrowserSession(true, () => currentPort, review => reviews.push(review), () => now);
        const relay = createBrowserPerformSession({ allowed: true, isAudioUnlocked: () => true, dj: session, execute: () => false,
            onAction: event => activity.push(event.status), now: () => now });
        const style = { ...fade, bars: 8, style: 'filter_sweep' } as const;
        let finish: () => void = () => assert.fail('missing hardware schedule');
        port.runSmartTransition = (action, canSchedule) => new Promise(resolve => {
            assert.deepEqual(action, style);
            finish = () => {
                if (!canSchedule?.() || ending === 'refuse') return resolve(false);
                calls.push('filter_sweep'); resolve(true);
            };
        });
        assert.equal(session.styleReviewId(style), undefined);
        session.receive({ kind: 'dj', requestId: 'set1', expiresAt: 5000, plan: DEFAULT_DJ_SET }, true);
        reviews[0].settle(true);
        assert.equal(session.styleReviewId(style), 'set1');
        assert.equal(session.approveStyle('set2', style), false);
        assert.equal(session.approveStyle('set1', { ...style, bars: 16 }), false);
        assert.equal(session.approveStyle('set1', { ...style, from: 'B' }), false);
        assert.equal(session.approveStyle('set1', style), true);
        const handler = port.runSmartTransition;
        delete port.runSmartTransition;
        const command = { type: 'dj', action: 'perform_transition', planRequestId: 'set1' } as const;
        assert.equal(session.check(command), 'plan_not_ready');
        port.runSmartTransition = handler;
        relay.acceptSync(relay.beginSync(), { paired: true, command: { requestId: 'go', ttlMs: 1000, command } });
        const poll = relay.beginSync();
        assert.equal(poll.commandAck?.status, 'scheduled');
        relay.acceptSync(poll, { paired: true, commandAckResult: { requestId: 'go', accepted: true } });
        assert.deepEqual(activity, []);
        if (ending === 'expire') now = 1001;
        if (ending === 'revoke') session.close();
        if (ending === 'change-source') view.decks.A.assetId = null;
        if (ending === 'stop-pending') session.execute({ type: 'dj', action: 'stop' }, 'stop');
        if (ending === 'replace-port') currentPort = { ...port, ready: () => false };
        finish();
        await new Promise<void>(resolve => setImmediate(resolve));
        assert.deepEqual(calls, ending === 'accept' ? ['filter_sweep'] : ending === 'stop-pending' ? ['stop'] : []);
        assert.deepEqual(activity, [ending === 'accept' ? 'executed' : 'rejected']);
    }
});
