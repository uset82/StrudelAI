import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LiveTake } from './src/lib/studio/liveTake';
import { liveTakeSnapshotSchema } from './src/lib/studio/performanceProtocol';
import { createBrowserStudioControl } from './src/lib/studio/browser-studio-control';
import { CODE_STEMS, routeCodeMixerSource } from './src/lib/studio/codeMixerRouting';
import { browserPairingScopes, resolveBrowserPairingRelay } from './src/lib/studio/browser-pairing-relay';
import { browserSharedSnapshot } from './src/lib/studio/browser-shared-lanes';
import { FileHostedPairingStore } from './src/lib/studio/hosted/fileStore';
import { HostedPairingService } from './src/lib/studio/hosted/service';
import { callPluginTool, openConnectionRequest } from './src/lib/studio/plugin/tools';
import type { CodeMixerStrip } from './src/lib/audio/codePlaybackMixer';
import type { StudioTrack } from './src/lib/studio/commands';

const original = 'stack(\n // Drums\n s("bd*4"),\n // Bass\n note("a2 ~").s("sine"),\n)';
const ttl = () => Date.now() + 10000;
function fixture(source = original) {
    const doc = { id: 'p1', source, bpm: 120 };
    const strips = Object.fromEntries(CODE_STEMS.map(s => [s, { volume: 1, muted: false, solo: false }])) as Record<StudioTrack, CodeMixerStrip>;
    const targetStrip = (id: StudioTrack) => strips[id];
    const setStrips = (changes: Partial<Record<StudioTrack, Partial<CodeMixerStrip>>>) => {
        for (const id of CODE_STEMS) if (changes[id]) strips[id] = {...strips[id], ...changes[id]};
    };
    const control = createBrowserStudioControl(() => ({
        read: () => doc, write: source => { doc.source = source; },
        targetStrip, effectiveStrip: targetStrip, setStrips,
    }));
    const project = control.snapshot().project;
    const drum = { requestId: 'r1', baseRevision: project.revision, source: 's("hh*8")', trackId: 'drums' as const, expiresAt: ttl() };
    return { control, doc, strips, drum, targetStrip, setStrips };
}

test('large editor revisions stay intact locally and cannot invalidate a paired heartbeat', () => {
    const {doc, targetStrip, setStrips} = fixture();
    const clock = {cycle:.5, scheduledThrough:.55, audioTime:1, secondsPerBar:2};
    const take = new LiveTake({clock:() => clock});
    const longLabel = '長い駅名'.repeat(80);
    const largeSource = ' '.repeat(40_000) + 's("bd")';
    const control = createBrowserStudioControl(() => ({
        read: () => doc, write: source => { doc.source = source; },
        targetStrip, effectiveStrip:targetStrip, setStrips,
        performance:{take,scheduleSource(){},scheduleMix(){},commitSource(){return true;},commitMix(){return true;}},
    }));
    try {
        const started = take.begin({bpm:120,bars:32,tailSeconds:1,sections:[{bar:1,name:longLabel}]});
        take.arm({requestId:'next',timing:{takeId:started.takeId,afterBar:0,quantize:'next_bar'},
            label:longLabel,changes:[],prepare(){}});
        for (let i=0; i<13; i++) {
            take.confirmNow(longLabel, [{track:'editor',kind:'source',value:i === 12 ? largeSource : 'x'.repeat(4_096)}]);
        }
        const local = take.snapshot();
        const published = liveTakeSnapshotSchema.parse(control.snapshot().performance);
        assert.equal(published.ledger.length,12);
        assert.equal(published.section.length,160);
        assert.equal(published.next?.label.length,160);
        assert.equal(published.ledger.at(-1)?.label.length,160);
        assert.match(String(published.ledger.at(-1)?.changes[0].value),/40007 characters saved in the studio take log/);
        assert.ok(JSON.stringify(published).length < 25000);
        assert.equal(local.section,longLabel);
        assert.equal(local.ledger.length,13);
        assert.equal(local.ledger.at(-1)?.changes[0].value,largeSource);
    } finally { take.dispose(); }
});

test('hosted direct control requires an explicit checkbox and never grants local relay edit or transport', () => {
    const local = resolveBrowserPairingRelay(false, undefined);
    const hosted = resolveBrowserPairingRelay(false, undefined, 'enabled');
    assert.deepEqual(browserPairingScopes(local, false, false, false, true), ['read']);
    assert.deepEqual(browserPairingScopes(hosted), ['read']);
    assert.deepEqual(browserPairingScopes(hosted, false, false, false, true), ['read', 'draft', 'control']);
});
test('hosted plugin reads distinguish blank, mapped and protected scores and advertise the actual mixer routes', async () => {
    const { control, doc } = fixture('');
    const consent = { shareArrangement: false, shareSsnn: false, shareVoice: false, shareMixer: true };
    const snapshot = () => {
        const { project, mixer } = control.snapshot();
        return browserSharedSnapshot(project, consent, { mixer });
    };
    const origin = 'https://studio.example.test';
    const env = { ...process.env, STRUDEL_PLUGIN_ORIGIN: origin, STRUDEL_PLUGIN_SESSION_KEY: randomBytes(32).toString('hex') };
    const directory = await mkdtemp(join(tmpdir(), 'strudel-score-read-'));
    try {
        const service = new HostedPairingService({ store: new FileHostedPairingStore({ filePath: join(directory, 'sessions.json') }) });
        const call = (name: string, args: unknown) => callPluginTool(service, env, 'test-musician', name, args);
        const pairing = await call('pair_studio', {});
        assert.ok('studio' in pairing && pairing.studio && pairing.connectionRequest);
        const { studio, connectionRequest } = pairing;
        const grant = await service.startPairing(origin, { scopes: ['read', 'draft', 'control'], snapshot: snapshot() });
        await service.approvePluginPairing(openConnectionRequest(connectionRequest, env), origin, grant);
        const read = async () => {
            await service.syncBrowser(grant.sessionId, origin, grant.ownerToken, { snapshot: snapshot() });
            const result = await call('read_studio', { studio });
            assert.ok('tracks' in result);
            return result;
        };
        const edit = async (trackId: StudioTrack, source: string) => {
            const baseRevision = control.snapshot().project.revision;
            const requestId = 'edit-' + baseRevision;
            await call('edit_tracks', { studio, requestId, baseRevision, edits: [{ trackId, source }] });
            const delivery = await service.syncBrowser(grant.sessionId, origin, grant.ownerToken, { snapshot: snapshot() });
            assert.ok(delivery.direct && delivery.pending && !('kind' in delivery.pending));
            const { ack } = control.receive(delivery.pending, () => true);
            await service.syncBrowser(grant.sessionId, origin, grant.ownerToken, { snapshot: snapshot(), ack });
            const receipt = await call('edit_status', { studio, requestId });
            assert.ok('status' in receipt);
            return receipt.status;
        };
        const empty = await read();
        assert.equal(empty.scoreState, 'blank');
        assert.deepEqual(empty.editableTrackIds, CODE_STEMS);
        assert.deepEqual(empty.mixer?.routedTrackIds, []);
        assert.equal(await edit('drums', 's("hh*8")'), 'applied');
        assert.equal((await read()).tracks.drums, 's("hh*8")');

        const standalone = 'note("a3*4").s("sine")';
        doc.source = standalone;
        const unmapped = await read();
        assert.equal(unmapped.scoreState, 'unmapped');
        assert.deepEqual(unmapped.tracks, empty.tracks);
        assert.deepEqual(unmapped.editableTrackIds, []);
        assert.deepEqual(unmapped.mixer?.routedTrackIds, []);
        assert.match(unmapped.recoveryHint ?? '', /stack\(\n\s*\/\/ drums\n/);
        assert.ok(!JSON.stringify(unmapped).includes('a3*4'));
        assert.equal(await edit('drums', 's("bd*4")'), 'rejected');
        assert.equal(doc.source, standalone);

        doc.source = original;
        const labelled = await read();
        assert.equal(labelled.scoreState, 'labelled');
        assert.deepEqual(labelled.editableTrackIds, CODE_STEMS);
        assert.deepEqual(labelled.mixer?.routedTrackIds, ['drums', 'bass']);
        assert.equal(labelled.recoveryHint, undefined);
        assert.equal(await edit('fx', 's("pink").gain(0.1)'), 'applied');
        const added = await read();
        assert.deepEqual(added.mixer?.routedTrackIds, ['drums', 'bass', 'fx']);
        assert.ok(added.mixer!.revision > labelled.mixer!.revision);

        doc.source = 'stack(\n // drums\n s("bd"),\n // drums\n s("sd")\n)';
        const duplicates = await read();
        assert.equal(duplicates.scoreState, 'unmapped');
        assert.deepEqual(duplicates.editableTrackIds, []);
        assert.deepEqual(duplicates.mixer?.routedTrackIds, ['drums']);
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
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

test('a durable armed fade survives a missing client, retries once, and expires a late phrase', async () => {
    let cycle = 12.2;
    const take = new LiveTake({clock: () => ({cycle, scheduledThrough: cycle + .04, audioTime: cycle * 2, secondsPerBar: 2})});
    take.begin({bars: 208, bpm: 120, sections: [{bar: 1, name: 'Andén'}], tailSeconds: 1});
    cycle = 13.25;
    take.tick();
    const doc = {id: 'show', bpm:120, source:original};
    const {strips, targetStrip, setStrips} = fixture();
    let effectiveGain = 1;
    let prepareCount = 0, commitCount = 0;
    const control = createBrowserStudioControl(() => ({
        read: () => doc, write: source => {doc.source = source;},
        targetStrip, setStrips,
        effectiveStrip: id => id === 'bass' ? {...strips[id], volume:effectiveGain} : strips[id],
        performance: {
            take, scheduleSource: () => {}, commitSource: () => true,
            scheduleMix: (ops, at) => {
                assert.equal(at.cycle, 21);
                assert.deepEqual(ops, [{type:'set_gain', trackId:'bass', gain:.85, from:.44, durationBars:2}]);
                strips.bass.volume = .85;
                prepareCount++;
            },
            commitMix: () => { commitCount++; return true; },
        },
    }));
    const snapshot = () => {
        const {project,mixer,performance} = control.snapshot();
        return {...project,mixer,performance};
    };
    const dir = await mkdtemp(join(tmpdir(), 'strudel-live-clock-'));
    try {
        const origin = 'https://studio.example.test';
        const env = {...process.env, STRUDEL_PLUGIN_ORIGIN:origin, STRUDEL_PLUGIN_SESSION_KEY:randomBytes(32).toString('hex')};
        const reopen = () => new HostedPairingService({store:new FileHostedPairingStore({filePath:join(dir,'sessions.json')})});
        let service = reopen();
        const call = (name:string, args:unknown) => callPluginTool(service,env,'musician',name,args);
        const pair = await call('pair_studio',{});
        assert.ok('studio' in pair && pair.studio && pair.connectionRequest);
        const {studio} = pair;
        const owner = await service.startPairing(origin,{scopes:['read','draft','control'],snapshot:snapshot()});
        await service.approvePluginPairing(openConnectionRequest(pair.connectionRequest,env),origin,owner);
        const sync = (ack?:unknown) => service.syncBrowser(owner.sessionId,origin,owner.ownerToken,
            {snapshot:snapshot(), ...(ack ? {ack} : {})});
        const view = await call('read_studio',{studio});
        assert.ok('performance' in view && view.performance?.bar === 1 && view.performance.takeId);
        const timing = {quantize:'next_phrase',takeId:view.performance.takeId,afterBar:view.performance.bar};
        const ops = [{type:'set_gain',trackId:'bass',gain:.85,from:.44,durationBars:2}];
        const args = {studio, requestId:'bass-ride', baseRevision:0, timing, operations:ops};
        assert.equal((await call('mix_tracks',args) as {status:string}).status,'pending');
        const delivery = await sync();
        assert.ok(delivery.direct && delivery.pending && 'kind' in delivery.pending && delivery.pending.kind === 'mixer');
        const cmd = delivery.pending;
        const armed = control.receive(cmd, () => true).ack;
        assert.equal(armed.status,'armed');
        assert.equal(control.snapshot().mixer.revision,1);
        assert.equal(control.receive(cmd, () => true).ack.status,'armed');
        await sync(armed);
        service = reopen();
        assert.equal((await call('mix_tracks',args) as {status:string}).status,'armed');
        await assert.rejects(() => call('mix_tracks',{...args,timing:{...timing,afterBar:2}}),/different draft/);
        const receipt = await call('edit_status',{studio,requestId:args.requestId});
        assert.ok('targetBar' in receipt && receipt.targetBar === 9);
        effectiveGain = .44;
        cycle = 21.01;
        take.tick();
        await sync(control.receipt(args.requestId));
        const confirmed = await call('edit_status',{studio,requestId:args.requestId});
        assert.ok('actualBar' in confirmed && confirmed.actualBar === 9 && 'applied' in confirmed && confirmed.applied === true);
        assert.equal((await call('mix_tracks',args) as {status:string}).status,'applied');
        assert.equal(prepareCount,1);
        assert.equal(commitCount,1);
        const recovered = await call('read_studio',{studio});
        assert.ok('performance' in recovered && recovered.performance?.ledger[0]?.bar === 9);
        assert.ok(recovered.mixer?.tracks);
        assert.equal(recovered.mixer.tracks.bass.gain,.44);
        const rampRevision = recovered.mixer.revision;
        effectiveGain = .67;
        await sync();
        const continued = await call('read_studio',{studio});
        assert.ok('mixer' in continued && continued.mixer?.tracks);
        assert.equal(continued.mixer.tracks.bass.gain,.67);
        assert.equal(continued.mixer.revision,rampRevision);
        const mute = {studio, requestId:'manual-during-fade', baseRevision:rampRevision,
            operations:[{type:'set_mute',trackId:'bass',muted:true}]};
        await call('mix_tracks',mute);
        const immediate = await sync();
        assert.ok(immediate.direct && immediate.pending && 'kind' in immediate.pending && immediate.pending.kind === 'mixer');
        const result = control.receive(immediate.pending,() => true);
        assert.equal(result.ack.status,'applied');
        await sync(result.ack);
        assert.equal(strips.bass.volume,.85);
        assert.equal(strips.bass.muted,true);
        assert.equal(control.snapshot().mixer.revision,rampRevision+1);
        const late = {studio, requestId:'late', baseRevision:0,timing,edits:[{trackId:'bass',source:'note("a2*2")'}]};
        await call('edit_tracks',late);
        const lateDelivery = await sync();
        assert.ok(lateDelivery.direct && lateDelivery.pending && !('kind' in lateDelivery.pending));
        const missed = control.receive(lateDelivery.pending,() => true).ack;
        assert.equal(missed.status,'expired');
        await sync(missed);
        const outcome = await call('edit_status',{studio, requestId:'late'});
        assert.ok('actualBar' in outcome && outcome.actualBar === 9 && outcome.status === 'expired');
        assert.equal(doc.source,original);
        await assert.rejects(() => call('mix_tracks',{...args,timing:undefined}),/ramp requires/);
    } finally {
        take.dispose();
        await rm(dir,{recursive:true,force:true});
    }
});
