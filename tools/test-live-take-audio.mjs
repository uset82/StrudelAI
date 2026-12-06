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
            ? 'export const ensureCodeStemOutput = id => window.inputs[id]; export const getCodeMixerInput = () => null'
            : 'export const getStudioMasterOutput = () => window.master; export const getMeterChannels = () => null; export const getOutputAnalyser = () => null; export const readStudioOrbitLevel = () => null'}));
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
        const destination = ctx.createMediaStreamDestination();
        master.connect(destination);
        const bass = ctx.createOscillator(), hats = ctx.createOscillator();
        bass.frequency.value = 100;
        hats.frequency.value = 3000;
        const hatVolume = ctx.createGain();
        hats.connect(hatVolume).connect(inputs[96]);
        bass.connect(inputs[97]);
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
            changes:[{kind:'gain',track:'bass',value:.76}],prepare:at=>mixer.scheduleGainRamp('bass',.12,.76,at.audioTime,at.audioTime+2)};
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
    console.log(JSON.stringify(measured,null,2));
} finally {await browser.close();}
