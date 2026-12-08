import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { LiveTake, type LiveTakeCommand, type LiveTakeSnapshot } from './src/lib/studio/liveTake';
import { isCheckTake, parseStoredLiveSetlist, sortSetlistCues } from './src/lib/studio/liveSetlist';
import { extractCodeMixerTracks, replaceCodeMixerSection } from './src/lib/studio/codeMixerRouting';
import { validatePerformerCode, validateSlotFillSource } from './src/lib/studio/liveSlotValidator';

function fixture() {
    let t = 20.1;
    const alarms = new Map<number,()=>void>();
    let ends = 0, tails = 0;
    let persisted: LiveTakeSnapshot | undefined;
    const take = new LiveTake({
        clock:() => ({audioTime:t,cycle:t/2,secondsPerBar:2,scheduledThrough:(t+.2)/2, alarm:(at,fn) => {
            alarms.set(at,fn); return () => { alarms.delete(at); };
        }}),
        persist:snap => { persisted=snap; },
    });
    const {takeId} = take.begin({bars:16,bpm:120,sections:[{bar:1,name:'Platform'},{bar:9,name:'Tunnel'}],
        tailSeconds:3,onEnd:() => ends++,onTail:() => tails++});
    const cue = (id:string, afterBar:number):LiveTakeCommand => ({
        requestId:id,label:'Fader',timing:{takeId,afterBar,quantize:'next_bar'},
        changes:[{track:'bass',kind:'gain',value:1}],prepare:()=>{},
    });
    const advance = (audioTime:number) => { t=audioTime; take.tick(); };
    return {take,takeId,advance,alarms,cue,ends:()=>ends,tails:()=>tails,persisted:()=>persisted};
}

test('next bar and next eight-bar phrase use the original take clock after controller reconnection', () => {
    const f=fixture();
    try {
        f.advance(22.35);
        let prepared=0;
        const cmd=f.cue('bass',1);
        cmd.prepare = boundary => {assert.deepEqual(boundary,{bar:2,cycle:12,audioTime:24,secondsPerBar:2});prepared++;};
        assert.equal(f.take.arm(cmd).status,'armed');
        assert.equal(f.take.arm(cmd).status,'armed');
        const phrase=f.cue('melody',1);
        phrase.timing.quantize='next_phrase';
        assert.equal(f.take.arm(phrase).targetBar,9);
        // No polling from the controller for eight bars.
        f.advance(38.2);
        assert.equal(prepared,1);
        assert.equal(f.take.arm(cmd).status,'applied');
        assert.equal(f.take.snapshot().section,'Tunnel');
        assert.deepEqual(f.take.snapshot().ledger.map(x=>[x.requestId,x.bar,x.seconds]),[['bass',2,2],['melody',9,16]]);
        const reload=new LiveTake({clock:()=>null,previous:f.persisted()});
        assert.equal(reload.snapshot().state,'ended');
        assert.equal(reload.receipt('bass')?.actualBar,2);
    } finally {f.take.dispose();}
});

test('a late or wrong-take command expires without modifying sound or the confirmed ledger', () => {
    const f=fixture();
    try {
        f.advance(37.99);
        const late=f.cue('late',8);
        late.prepare=()=>assert.fail('Lookahead already consumed the bar.');
        assert.equal(f.take.arm(late).status,'expired');
        const other=f.cue('old',8);other.timing.takeId='old';
        assert.equal(f.take.arm(other).status,'expired');
        assert.deepEqual(f.take.snapshot().ledger,[]);
    } finally {f.take.dispose();}
});

test('rejected preparation and uncommitted edits never get an applied receipt', async () => {
    const f=fixture();
    try {
        f.advance(22.2);
        const broken=f.cue('invalid',1);
        broken.prepare=async()=>{throw Error('invalid pattern');};
        f.take.arm(broken);
        await Promise.resolve();
        assert.equal(f.take.receipt('invalid')?.status,'expired');
        const uncommitted=f.cue('not-evaluated',1);uncommitted.applied=()=>false;
        f.take.arm(uncommitted);
        // F-028: expiry window is 2 full bars past boundary (boundary = 24, +2 bars = 28).
        f.advance(28.1);
        assert.equal(f.take.receipt('not-evaluated')?.status,'expired');
        assert.deepEqual(f.take.snapshot().ledger,[]);
    } finally {f.take.dispose();}
});

test('audio-time alarms end the performance once after its echo without a controller heartbeat', () => {
    const f=fixture();
    try {
        f.take.setRecording(true);
        f.alarms.get(54)!();
        assert.equal(f.take.snapshot().recording,true);
        assert.equal(f.take.snapshot().state,'tail');
        f.alarms.get(57)!();
        assert.equal(f.take.snapshot().elapsedSeconds,35);
        assert.equal(f.take.snapshot().recording,false);
        assert.equal(f.take.snapshot().state,'ended');
        f.take.stop();
        assert.equal(f.ends(),1);
        assert.equal(f.tails(),1);
    } finally {f.take.dispose();}
});

test('F-003: src/** contains no mojibake sequences (Â or â€)', () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const full = join(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (/\.(ts|tsx|js|jsx|css)$/.test(entry.name)) {
                const content = readFileSync(full, 'utf8');
                if (/\u00C2|\u00E2\u20AC/.test(content)) offenders.push(full);
            }
        }
    };
    walk(join(process.cwd(), 'src'));
    assert.deepEqual(offenders, [], `Found mojibake in: ${offenders.join(', ')}`);
});

test('F-004: mid-take BPM edits are refused with a message and clock drift does not terminate the take', () => {
    let secondsPerBar = 2; // 120 BPM
    const t = 20.1;
    let driftSeen = 0;
    const take = new LiveTake({
        clock: () => ({ audioTime: t, cycle: t / 2, secondsPerBar, scheduledThrough: (t + .2) / 2 }),
    });
    try {
        take.begin({
            bars: 16, bpm: 120, sections: [{ bar: 1, name: 'Intro' }], tailSeconds: 1,
            onTempoDrift: (expected) => { driftSeen = expected; secondsPerBar = 240 / expected; },
        });
        const refusal = take.requestTempoChange(128);
        assert.equal(refusal.ok, false);
        assert.match(refusal.reason ?? '', /locked at 120 BPM/i);
        secondsPerBar = 240 / 128;
        take.tick();
        assert.equal(driftSeen, 120);
        assert.equal(take.snapshot().state, 'running');
    } finally { take.dispose(); }
});

test('F-010 & F-011: late Next bar auto-shifts with notice, preserves per-cue errors, and supports multi-cue cancel/clear', () => {
    const f = fixture();
    try {
        // At t=33.99: cycle=16.995, scheduledThrough=17.095, origin=11 -> bar 6 -> next_bar=7 -> cycle 17 <= 17.095 (too late for bar 7!)
        f.advance(33.99);
        const shifted = f.take.arm({
            ...f.cue('late-shift', 6),
            autoAdvanceLateBar: true,
        });
        assert.equal(shifted.status, 'armed');
        assert.equal(shifted.targetBar, 8);
        assert.equal(shifted.shiftedFromBar, 7);
        assert.equal(shifted.leadBars, 2);
        assert.match(shifted.notice ?? '', /Too late for bar 7, armed for bar 8/);

        // Arm a bad cue (beyond endBar) and another valid cue: earlier error stays in cues list.
        const bad = f.take.arm({ ...f.cue('too-far', 6), targetBar: 99 });
        assert.equal(bad.status, 'expired');
        const good = f.take.arm({ ...f.cue('bar-10', 6), targetBar: 10 });
        assert.equal(good.status, 'armed');
        assert.equal(good.targetBar, 10);
        const cues = f.take.cues();
        assert.equal(cues.find(c => c.requestId === 'too-far')?.status, 'expired');
        assert.equal(cues.find(c => c.requestId === 'late-shift')?.status, 'armed');
        assert.equal(cues.find(c => c.requestId === 'bar-10')?.status, 'armed');

        // Cancel one cue without disturbing the other, then clear remaining.
        f.take.cancel('late-shift', 'Cancelled individually.');
        assert.equal(f.take.receipt('late-shift')?.status, 'expired');
        assert.equal(f.take.receipt('bar-10')?.status, 'armed');
        assert.equal(f.take.cancelAll('Cleared.'), 1);
        assert.equal(f.take.receipt('bar-10')?.status, 'expired');
    } finally { f.take.dispose(); }
});

test('F-005 & F-012: final mix settlement writes to ledger and check takes never auto-download', () => {
    const f = fixture();
    try {
        f.take.recordFinalMix({ bass: 1 });
        assert.ok(f.take.snapshot().ledger.some(e => e.changes.some(c => c.track === 'bass' && c.kind === 'finalGain' && c.value === 1)));
        const parsed = parseStoredLiveSetlist(JSON.stringify({
            bars: 64, tailSeconds: 4, sectionsText: '1 Intro\n17 Drop', checkTake: false,
            cues: [
                { id: 'c2', bar: 17, label: 'Drop', kind: 'score', source: 's("bd*4")' },
                { id: 'c1', bar: 5, label: 'Bass rise', kind: 'ramp', track: 'bass', from: 0.4, to: 1, bars: 2 },
            ],
        }));
        assert.deepEqual(sortSetlistCues(parsed.cues).map(c => c.bar), [5, 17]);
        assert.equal(isCheckTake([{ bar: 1, name: 'Check' }, { bar: 5, name: 'Check B' }], false), true);
        assert.equal(isCheckTake([{ bar: 1, name: 'Intro' }, { bar: 17, name: 'Drop' }], false), false);
        assert.equal(isCheckTake([{ bar: 1, name: 'Intro' }], true), true);
    } finally { f.take.dispose(); }
});

test('F-007a/b: extractCodeMixerTracks and replaceCodeMixerSection splice validated drafts cleanly', () => {
    const score = `stack(\n  // 1. Drums\n  s("RolandTR909_bd*4"),\n  // 2. Melody\n  note("c4 e4 g4").s("triangle")\n)`;
    const tracks = extractCodeMixerTracks(score);
    assert.ok(tracks);
    assert.equal(tracks.drums, 's("RolandTR909_bd*4")');
    assert.equal(tracks.melody, 'note("c4 e4 g4").s("triangle")');
    assert.equal(tracks.bass, '');

    const spliced = replaceCodeMixerSection(score, 'melody', 'note("e4 g4 b4 d5").s("sawtooth").lpf(1600)');
    assert.equal(spliced.ok, true);
    if (!spliced.ok) throw Error('expected ok');
    assert.equal(spliced.before, 'note("c4 e4 g4").s("triangle")');
    assert.ok(spliced.source.includes('note(m("e4 g4 b4 d5")).s("sawtooth").lpf(1600)'));
    assert.ok(spliced.source.includes('s("RolandTR909_bd*4")'));

    const inserted = replaceCodeMixerSection(score, 'bass', 'note("a1*4").s("sine")');
    assert.equal(inserted.ok, true);
    if (!inserted.ok) throw Error('expected ok');
    assert.equal(inserted.before, '');
    assert.ok(inserted.source.includes('// BASS'));

    const bad = replaceCodeMixerSection(score, 'melody', 'fetch("https://evil.example")');
    assert.equal(bad.ok, false);
});

test('F-028: late commit records actualBar and lateMs honestly, while explicit engine error expires immediately', () => {
    const f = fixture();
    try {
        f.advance(22.2);
        const commitState: { committedAt?: number } = {};
        const lateCue = f.cue('late-ok', 1); // boundary = bar 2, audioTime = 24.0
        lateCue.applied = () => (commitState.committedAt !== undefined ? { applied: true, committedAt: commitState.committedAt } : false);
        assert.equal(f.take.arm(lateCue).status, 'armed');

        // Still not committed at 24.2 (within 2-bar window -> stays armed).
        f.advance(24.2);
        assert.equal(f.take.receipt('late-ok')?.status, 'armed');

        // Engine commits 350 ms late at 24.35 -> applied with lateMs = 350!
        commitState.committedAt = 24.35;
        f.advance(24.4);
        const receipt = f.take.receipt('late-ok');
        assert.equal(receipt?.status, 'applied');
        assert.equal(receipt?.actualBar, 2);
        assert.equal(receipt?.lateMs, 350);
        assert.equal(f.take.snapshot().ledger[0]?.lateMs, 350);

        // Explicit engine error expires immediately instead of waiting 2 bars.
        const errCue = f.cue('err-now', 2); // bar 3, audioTime = 26.0
        errCue.applied = () => ({ applied: false, error: 'Syntax error on evaluation' });
        assert.equal(f.take.arm(errCue).status, 'armed');
        f.advance(26.05);
        const errReceipt = f.take.receipt('err-now');
        assert.equal(errReceipt?.status, 'expired');
        assert.match(errReceipt?.reason ?? '', /Syntax error on evaluation/);
    } finally { f.take.dispose(); }
});

test('F-027: LiveTake drives its scheduler poll through an injected Worker ticker when available', () => {
    let tickFn: (() => void) | null = null;
    let cleared = 0;
    let t = 20.1;
    const take = new LiveTake({
        clock: () => ({ audioTime: t, cycle: t / 2, secondsPerBar: 2, scheduledThrough: (t + 0.2) / 2 }),
        ticker: () => ({
            setInterval(cb) { tickFn = cb; return 42; },
            clearInterval(id) { if (id === 42) { tickFn = null; cleared++; } },
            isWorkerBacked: () => true,
            dispose() { tickFn = null; },
        }),
    });
    try {
        take.begin({ bars: 8, bpm: 120, sections: [{ bar: 1, name: 'Intro' }], tailSeconds: 1 });
        const fn = tickFn as (() => void) | null;
        assert.ok(fn !== null, 'expected LiveTake to subscribe to injected worker ticker');
        t = 24.1;
        fn();
        assert.equal(take.snapshot().bar, 2);
    } finally {
        take.dispose();
        assert.ok(cleared >= 1);
    }
});

test('Live DJ v2: validateSlotFillSource & validatePerformerCode enforce Strudel syntax, key, maxGain, sounds, and maxEventsPerBar', () => {
    assert.deepEqual(
        validateSlotFillSource('note("e4 g4 b4 d5").s("sine").gain(0.5)', {
            key: 'E minor',
            maxGain: 0.8,
            sounds: ['sine', 'triangle'],
            maxEventsPerBar: 8,
        }),
        { ok: true },
    );

    const badKey = validateSlotFillSource('note("f4 g#4 c5").s("sine").gain(0.5)', { key: 'E minor' });
    assert.equal(badKey.ok, false);
    if (!badKey.ok) assert.equal(badKey.code, 'constraint_violation');

    const badGain = validateSlotFillSource('note("e4 g4").s("sine").gain(1.4)', { maxGain: 0.8 });
    assert.equal(badGain.ok, false);
    if (!badGain.ok) assert.equal(badGain.code, 'constraint_violation');

    const badSound = validateSlotFillSource('note("e4 g4").s("sawtooth")', { sounds: ['sine', 'triangle'] });
    assert.equal(badSound.ok, false);
    if (!badSound.ok) assert.equal(badSound.code, 'constraint_violation');

    const tooMany = validateSlotFillSource('note("e4 g4 b4 d5 e5").s("sine")', { maxEventsPerBar: 4 });
    assert.equal(tooMany.ok, false);
    if (!tooMany.ok) assert.equal(tooMany.code, 'constraint_violation');

    const badSyntax = validatePerformerCode('s("bd*4").bank("RolandTR909")');
    assert.equal(badSyntax.ok, false);
    if (!badSyntax.ok) assert.equal(badSyntax.code, 'invalid_draft');
});
