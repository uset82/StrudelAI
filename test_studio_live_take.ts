import assert from 'node:assert/strict';
import test from 'node:test';
import { LiveTake, type LiveTakeCommand, type LiveTakeSnapshot } from './src/lib/studio/liveTake';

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

test('local controls use the next playable bar when audio lookahead has consumed the requested bar', () => {
    const f=fixture();
    try {
        f.advance(23.99);
        assert.equal(f.take.arm(f.cue('remote-late',1)).status,'expired');
        const local = f.cue('local-next',1);
        const receipt = f.take.armNextAvailable(local);
        assert.equal(receipt.status,'armed');
        assert.equal(receipt.targetBar,3);
        f.advance(26.1);
        assert.equal(f.take.receipt(local.requestId)?.actualBar,3);
        assert.deepEqual(f.take.snapshot().ledger.map(e => e.bar),[3]);
    } finally { f.take.dispose(); }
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
        f.advance(26.1);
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
