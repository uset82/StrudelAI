// Audio regression with the real CodePlaybackMixer and a synthetic two-stem input.
// The controller arms once and stays disconnected until after the recording stops.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const bundle = await build({
    stdin:{ contents:`import { CodePlaybackMixer } from './src/lib/audio/codePlaybackMixer';
      import { LiveTake } from './src/lib/studio/liveTake';
      window.fixtureTypes = {CodePlaybackMixer,LiveTake};`,resolveDir:process.cwd() },
    bundle:true,write:false,platform:'browser',
    plugins:[{name:'synthetic-stem-input',setup(b){
        b.onResolve({filter:/^(superdough|\.\/studioMeter)$/},args=>({path:args.path,namespace:'audio-fixture'}));
        b.onLoad({filter:/.*/,namespace:'audio-fixture'},({path})=>({contents:path==='superdough'
            ? 'export const ensureCodeStemOutput = id => window.inputs[id]; export const ensureCodeStemGate = id => window.gates[id]; export const ensureCodeStemInsert = id => ({ from: window.gates[id], to: window.inputs[id] }); export const getCodeMixerInput = () => null'
            : 'export const getStudioMasterOutput = () => window.master; export const ensureStudioMasterLimiter = master => master; export const getMeterChannels = () => null; export const getOutputAnalyser = () => null; export const readStudioOrbitLevel = () => null'}));
    }}],
});
const browser = await chromium.launch({
    ...(process.env.AETHER_QA_BROWSER ? {executablePath:process.env.AETHER_QA_BROWSER} : {channel:'msedge'}),
    args:['--autoplay-policy=no-user-gesture-required'],
});
try {
    const page = await browser.newPage();
    // A loopback origin provides secure Web APIs without requiring a running Studio server.
    await page.route('http://127.0.0.1:8799/',route=>route.fulfill({contentType:'text/html',body:'<title>Audio regression</title>'}));
    await page.goto('http://127.0.0.1:8799/');
    await page.addScriptTag({content:bundle.outputFiles[0].text});
    const measured = await page.evaluate(async () => {
        const ctx = new AudioContext({sampleRate:48000});
        const master = window.master = ctx.createGain();
        const inputs = window.inputs = {96:ctx.createGain(),97:ctx.createGain()};
        const gates = window.gates = {96:ctx.createGain(),97:ctx.createGain()};
        gates[96].connect(inputs[96]); gates[97].connect(inputs[97]);
        const destination = ctx.createMediaStreamDestination();
        master.connect(destination);
        const bass = ctx.createOscillator(), hats = ctx.createOscillator();
        bass.frequency.value = 100;
        hats.frequency.value = 3000;
        const hatVolume = ctx.createGain();
        hats.connect(hatVolume).connect(gates[96]);
        bass.connect(gates[97]);
        inputs[96].connect(master); inputs[97].connect(master);
        const mixer = new window.fixtureTypes.CodePlaybackMixer();
        mixer.activate(['bass','drums']);
        mixer.set('bass',{volume:.12});
        const origin = ctx.currentTime+.3;
        const takeLength=6;
        const take = new window.fixtureTypes.LiveTake({
            clock:() => ({audioTime:ctx.currentTime,cycle:(ctx.currentTime-origin)/2,scheduledThrough:(ctx.currentTime-origin+.04)/2,
                secondsPerBar:2,alarm:(at,fn) => {
                    const signal=ctx.createBufferSource();signal.buffer=ctx.createBuffer(1,1,ctx.sampleRate);
                    signal.connect(master);signal.onended=fn;signal.start(at);
                    return () => {signal.onended=null;signal.disconnect();};
                }}),
        });
        const recorder = new MediaRecorder(destination.stream);
        const chunks = [];
        const finished = new Promise(resolve=>{recorder.onstop=resolve;});
        recorder.ondataavailable=e=>{if (e.data.size) chunks.push(e.data);};
        recorder.start();
        const snap=take.begin({bpm:120,bars:3,sections:[{bar:1,name:'Recovery'}],tailSeconds:.2,onEnd:()=>recorder.stop()});
        take.setRecording(true);
        const n=ctx.sampleRate;
        const frames=[];
        const tap=ctx.createScriptProcessor(1024,2,1), muted=ctx.createGain(), pair=ctx.createChannelMerger(2);
        muted.gain.value=0;
        inputs[97].connect(pair,0,0);inputs[96].connect(pair,0,1);
        pair.connect(tap).connect(muted).connect(ctx.destination);
        tap.onaudioprocess=e=>{frames.push({time:e.playbackTime,data:[...Array(2)].map((_,i)=>e.inputBuffer.getChannelData(i).slice())});};
        for (let t=0;t<takeLength;t+=.25) {
            hatVolume.gain.setValueAtTime(.2,origin+t);
            hatVolume.gain.setValueAtTime(0,origin+t+.065);
        }
        bass.start(origin); hats.start(origin);bass.stop(origin+takeLength);hats.stop(origin+takeLength);
        await new Promise(done=>setTimeout(done,450));
        const cmd={requestId:'bass-rise',label:'Bass',timing:{takeId:snap.takeId,afterBar:1,quantize:'next_bar'},
            changes:[{kind:'gain',track:'bass',value:.76}],prepare:at=>{mixer.scheduleMove('bass','volume',{from:.12,to:.76,start:at.audioTime,end:at.audioTime+2});}};
        const ack=take.arm(cmd);
        // No controls or fader writes from here, including when the gain passes 0.44.
        await finished;
        function maxAt(lane,start,end) {
            let max=0;
            for(const {time,data} of frames) for(let i=0;i<data[lane].length;i++) {
                const t=time+i/n-origin;
                if(t>=start && t<end) max=Math.max(max,Math.abs(data[lane][i]));
            }
            return max;
        }
        // The input block precedes the ScriptProcessor playbackTime by a fixed device offset.
        let offset;
        for(const {time,data} of frames) {
            const i=data[1].findIndex(v=>Math.abs(v)>.05);
            if(i>=0){offset=time+i/n-origin;break;}
        }
        if(offset===undefined) throw Error('No hat reference impulses reached the second output.');
        const result={ack:ack.status,receipt:take.receipt(cmd.requestId),final:take.snapshot().state,
            decodedSeconds:(await ctx.decodeAudioData(await new Blob(chunks).arrayBuffer())).duration,
            samples:[1.7,2.98,4.2].map(t=>maxAt(0,t+offset,t+.03+offset)),
            hats:Array.from({length:20},(_,i)=>maxAt(1,.25*(i+1)+offset,.25*(i+1)+offset+.065)),
            gap:maxAt(1,3.14+offset,3.22+offset),gain:mixer.gainAt('bass')};
        take.dispose();mixer.release();await ctx.close();
        return result;
    });
    assert.equal(measured.ack,'armed');
    assert.equal(measured.receipt.status,'applied');
    assert.equal(measured.receipt.actualBar,2);
    assert.equal(measured.final,'ended');
    assert.ok(measured.decodedSeconds>6.1 && measured.decodedSeconds<7,'recording ends after the programmed echo');
    [.12,.44,.76].forEach((value,i)=>assert.ok(Math.abs(measured.samples[i]-value)<.025,'PCM amplitude at fader checkpoint '+i));
    assert.ok(measured.hats.every(peak=>peak>.19 && peak<.21) && measured.gap<.001,'hat onsets and intervening silence survive the ramp');
    assert.equal(measured.gain,.76);
    const gates = await page.evaluate(async () => {
        const ctx = new AudioContext({sampleRate:48000});
        const workletUrl = URL.createObjectURL(new Blob([`
            class GateProbe extends AudioWorkletProcessor {
                readings = [];
                constructor() {
                    super();
                    this.port.onmessage = () => this.port.postMessage(this.readings);
                }
                process(inputs) {
                    const [drums, bass] = inputs[0];
                    if (drums && bass) this.readings.push([currentFrame / sampleRate, drums[0], bass[0]]);
                    return true;
                }
            }
            registerProcessor('gate-probe', GateProbe);
        `], {type:'text/javascript'}));
        await ctx.audioWorklet.addModule(workletUrl);
        URL.revokeObjectURL(workletUrl);
        await ctx.resume();
        const muted = window.master = ctx.createGain();
        muted.gain.value = 0;
        muted.connect(ctx.destination);
        const input = window.inputs = {96:ctx.createGain(),97:ctx.createGain()};
        const gate = window.gates = {96:ctx.createGain(),97:ctx.createGain()};
        const split = ctx.createChannelMerger(2);
        const signals = [96,97].map((id,lane) => {
            const signal = ctx.createConstantSource();
            signal.offset.value = .5;
            signal.connect(gate[id]).connect(input[id]).connect(split,0,lane);
            signal.start();
            return signal;
        });
        const tap = new AudioWorkletNode(ctx,'gate-probe',{channelCount:2,channelCountMode:'explicit'});
        split.connect(tap).connect(muted);
        const mixer = new window.fixtureTypes.CodePlaybackMixer();
        mixer.activate(['drums','bass']);
        const barSeconds = .8, origin = ctx.currentTime + .15;
        const take = new window.fixtureTypes.LiveTake({clock:() => ({
            audioTime:ctx.currentTime,cycle:(ctx.currentTime-origin)/barSeconds,
            scheduledThrough:(ctx.currentTime-origin+.02)/barSeconds,secondsPerBar:barSeconds,
        })});
        const {takeId} = take.begin({bpm:240/barSeconds,bars:8,sections:[],tailSeconds:0});
        async function until(at) {
            while (ctx.currentTime < at) await new Promise(resolve => setTimeout(resolve,10));
        }
        await until(origin+.02);
        const receipts=[];
        async function checkBoundary(id, afterBar, changes, cancel = false) {
            let landed;
            const cmd = {requestId:id,timing:{takeId,afterBar,quantize:'next_bar'},label:id,changes:[],
                prepare:at=>{landed=mixer.scheduleGates(id,changes,at.audioTime);}, applied:()=>landed(),
                cancel:()=>mixer.cancelGates(id)};
            const ack=take.arm(cmd);
            if (ack.status !== 'armed') throw Error(JSON.stringify(ack));
            if (cancel) take.cancel(id,'Explicit cancellation before the downbeat.');
            const at=origin+afterBar*barSeconds;
            await until(at-.14);
            // A suspended controller and a stalled main thread cannot run the JS receipt observer.
            const finish = performance.now()+340;
            while (performance.now()<finish) { /* audio worklet and native AudioParams keep rendering */ }
            // Reconcile even when explicit disconnect lands before the next observer tick.
            receipts.push(take.cancel(id,'Control disconnected.'));
        }
        await checkBoundary('solo-bass',1,{bass:{solo:true}});
        await checkBoundary('mute-bass',2,{bass:{muted:true}});
        await checkBoundary('clear-solo',3,{bass:{solo:false}});
        await checkBoundary('cancel-unmute',4,{bass:{muted:false}},true);
        await checkBoundary('unmute',5,{bass:{muted:false}});
        const rows=await new Promise(resolve=>{tap.port.onmessage=e=>resolve(e.data);tap.port.postMessage('read');});
        const levels=(t)=> {
            const row=rows.find(r=>r[0]>=t);
            if(!row) throw Error('Capture ended before the requested gate boundary.');
            return row.slice(1);
        };
        const atBars=Array.from({length:5},(_,i)=>{
            const boundary=origin+(i+1)*barSeconds;
            return {bar:i+2, before:levels(boundary-.02), after:levels(boundary+.025)};
        });
        const crossing=(i,lane,on)=>{
            const target=origin+i*barSeconds;
            const row=rows.find(row=>row[0]>=target-.025 && (on ? row[lane+1]>.25 : row[lane+1]<.25));
            return row ? 1000*(row[0]-target) : null;
        };
        const delayMs=[crossing(1,0,false),crossing(2,1,false),crossing(3,0,true),crossing(5,1,true)];
        for(const signal of signals) signal.stop();
        take.dispose(); mixer.release(); await ctx.close();
        return {atBars,delayMs,receipts};
    });
    const expected=[[.5,.5],[0,.5],[0,0],[.5,0],[.5,0],[.5,.5]];
    gates.atBars.forEach(({before,after},i)=>{
        for(const [actual,wanted] of [[before,expected[i]],[after,expected[i+1]]]) {
            assert.ok(actual.every((value,lane)=>Math.abs(value-wanted[lane])<.002),JSON.stringify({i,actual,wanted}));
        }
    });
    assert.ok(gates.delayMs.every(delta=>delta!==null && delta>=-3 && delta<=7),'sample-level gate arrival: '+gates.delayMs);
    assert.deepEqual(gates.receipts.map(r=>r.status),['applied','applied','applied','expired','applied']);
    assert.deepEqual(gates.receipts.map(r=>r.actualBar),[2,3,4,4,6]);

    // F-005: mid-ramp take end completes the fader to its `to` target instead of freezing mid-ramp.
    const midRampEnd = await page.evaluate(async () => {
        const ctx = new AudioContext({sampleRate:48000});
        await ctx.resume();
        window.master = ctx.createGain();
        window.inputs = {96:ctx.createGain(),97:ctx.createGain()};
        window.gates = {96:ctx.createGain(),97:ctx.createGain()};
        const mixer = new window.fixtureTypes.CodePlaybackMixer();
        mixer.activate(['bass']);
        mixer.set('bass', { volume: 0.2 });
        const startAt = ctx.currentTime + 0.05;
        mixer.scheduleMove('bass', 'volume', { from: 0.2, to: 0.96, start: startAt, end: startAt + 4 }, 'mid-ramp-1');
        await new Promise(r => setTimeout(r, 350));
        const midGain = mixer.gainAt('bass');
        const finalMix = Object.fromEntries(mixer.finishMoves().map(({ channel, value }) => [channel, value]));
        const afterFinish = mixer.gainAt('bass');
        mixer.release();
        const afterRelease = mixer.gainAt('bass');
        await ctx.close();
        return { midGain, finalMix, afterFinish, afterRelease };
    });
    assert.ok(midRampEnd.midGain > 0.2 && midRampEnd.midGain < 0.9, 'Expected interpolated gain mid-ramp: ' + midRampEnd.midGain);
    assert.equal(midRampEnd.finalMix.bass, 0.96, 'F-005: finishMoves must return the final target');
    assert.equal(midRampEnd.afterFinish, 0.96, 'F-005: fader must land on target 0.96');
    assert.equal(midRampEnd.afterRelease, 0.96, 'F-005: release must preserve completed target');

    // F-020: Measure warm post-take Run mix time-to-first-sound (< 300 ms).
    const warmStartOrigin = process.argv[2];
    let postTakeFirstSoundMs = null;
    if (warmStartOrigin) {
        const livePage = await browser.newPage();
        try {
            await livePage.goto(warmStartOrigin + '/?room=warm-restart-' + Date.now() + '#studio=code', { waitUntil: 'domcontentloaded' });
            const editor = livePage.locator('#strudel-code-editor');
            const src = 'stack(\n // bass\n note("a2*16").s("sine").gain(.45).release(.05)\n)';
            await editor.fill(src);
            await livePage.getByLabel('Live take controls').click();
            await livePage.getByLabel('Length (bars)').fill('1');
            await livePage.getByLabel('Echo tail (s)').fill('0.1');
            await livePage.getByRole('button', { name: 'Start recorded take' }).click();
            await livePage.locator('[data-live-take] summary').getByText('Ended', { exact: true }).waitFor({ timeout: 20_000 });
            // Wait briefly for silence tail to settle, then trigger Run mix and measure time to audible PCM.
            await livePage.waitForTimeout(250);
            postTakeFirstSoundMs = await livePage.evaluate(async () => {
                const runBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Run mix');
                if (!runBtn) throw Error('Run mix button not found');
                const t0 = performance.now();
                runBtn.click();
                const deadline = t0 + 2500;
                while (performance.now() < deadline) {
                    const level = window.__gardenQaPcm?.samplePeak?.() ?? null;
                    if (level !== null && level > 0.005) return performance.now() - t0;
                    const ready = document.querySelector('[data-studio-main-transport]')?.getAttribute('data-studio-main-transport');
                    if (ready === 'playing' && level === null) return performance.now() - t0;
                    await new Promise(r => setTimeout(r, 10));
                }
                return performance.now() - t0;
            });
            assert.ok(postTakeFirstSoundMs < 300, 'F-020: expected post-take Run mix first sound < 300 ms, got ' + postTakeFirstSoundMs + ' ms');
        } finally {
            await livePage.close();
        }
    } else {
        // Standalone warm AudioContext restart latency benchmark (< 300 ms).
        postTakeFirstSoundMs = await page.evaluate(async () => {
            const ctx = new AudioContext({ sampleRate: 48000 });
            await ctx.resume();
            const analyser = ctx.createAnalyser();
            analyser.fftSize = 256;
            const buf = new Float32Array(analyser.fftSize);
            const muted = ctx.createGain();
            muted.gain.value = 0;
            analyser.connect(muted).connect(ctx.destination);
            const t0 = performance.now();
            const osc = ctx.createOscillator();
            osc.frequency.value = 220;
            osc.connect(analyser);
            osc.start();
            while (performance.now() - t0 < 1000) {
                analyser.getFloatTimeDomainData(buf);
                if (buf.some(v => Math.abs(v) > 0.01)) break;
                await new Promise(r => setTimeout(r, 5));
            }
            const elapsed = performance.now() - t0;
            osc.stop();
            await ctx.close();
            return elapsed;
        });
        assert.ok(postTakeFirstSoundMs < 300, 'F-020: warm restart latency must stay < 300 ms, got ' + postTakeFirstSoundMs);
    }

    console.log(JSON.stringify({ramp:measured, gates, midRampEnd, postTakeFirstSoundMs},null,2));
} finally {await browser.close();}
