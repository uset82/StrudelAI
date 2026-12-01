// Run with Node 22+ against a local production preview. Each run uses a new isolated room.
import assert from 'node:assert/strict';
import { spawn, execFileSync, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const origin = new URL(process.argv[2] ?? 'http://127.0.0.1:3137');
assert.equal(origin.hostname, '127.0.0.1');
const outDir = process.argv[3] ? resolve(process.argv[3]) : fileURLToPath(new URL('.', import.meta.url));
await mkdir(outDir, {recursive:true});
const tmp = await mkdtemp(join(tmpdir(), 'strudel-grow-listen-'));
const exe = process.env.AETHER_QA_BROWSER ?? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync);
const browser = spawn(exe, ['--headless=new', '--no-first-run', '--disable-background-networking', '--no-proxy-server',
    '--remote-debugging-port=0', '--window-size=1440,900', '--user-data-dir=' + tmp, 'about:blank'], { windowsHide:true, stdio:'ignore' });
let socket;
async function until(label, fn, timeout = 16000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
        const value = await fn().catch(() => false);
        if (value) return value;
        await delay(80);
    }
    throw Error('Timed out at ' + label);
}

// A parallel, muted recording path on each existing context's destination.
// This intercepts no browser playback, microphone, or device permissions.
function instrument() {
    const original = AudioNode.prototype.connect;
    const guard = window.growEvidence = { contexts: [], mic: 0, armed: false, hits:[] };
    const bufferHashes = new WeakMap();
    const hitBySource = new WeakMap();
    const decode = BaseAudioContext.prototype.decodeAudioData;
    BaseAudioContext.prototype.decodeAudioData = function(raw,...args) {
        const hash = crypto.subtle.digest('SHA-256',raw.slice(0)).then(bytes=>[...new Uint8Array(bytes)].map(x=>x.toString(16).padStart(2,'0')).join(''));
        const decoded = decode.call(this,raw,...args);
        decoded.then(async b => bufferHashes.set(b,await hash),()=>{});
        return decoded;
    };
    const playSample = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function(...a) {
        const hash = bufferHashes.get(this.buffer);
        if (guard.armed && hash) {
            const hit = {hash, when:a[0]??0, rate:this.playbackRate.value};
            guard.hits.push(hit);
            hitBySource.set(this,hit);
        }
        return playSample.apply(this,a);
    };
    AudioNode.prototype.connect = function(dest, ...rest) {
        const hit = hitBySource.get(this);
        if (hit && dest instanceof BiquadFilterNode && dest.type === 'lowpass') {
            hit.cutoff = dest.frequency.value;
            hit.resonance = dest.Q.value;
        }
        const entry = guard.contexts.find(e => e.ctx === this.context);
        if (entry && dest === this.context.destination && this !== entry.proc) original.call(this, entry.proc, rest[0] ?? 0, 0);
        return original.call(this, dest, ...rest);
    };
    const Native = window.AudioContext;
    window.AudioContext = new Proxy(Native, {construct(target,args,ctor) {
        const ctx = Reflect.construct(target,args,ctor);
        const proc = ctx.createScriptProcessor(1024, 1, 1);
        const entry = {ctx, proc, chunks:[]};
        guard.contexts.push(entry);
        proc.onaudioprocess = ev => {
            if (guard.armed) entry.chunks.push(ev.inputBuffer.getChannelData(0).slice());
        };
        original.call(proc, ctx.destination);
        return ctx;
    }});
    if ('webkitAudioContext' in window) window.webkitAudioContext = window.AudioContext;
    if (navigator.mediaDevices) {
        const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = (...a) => { guard.mic++; return get(...a); };
    }
}

const bass = 'slowcat(note("d2 ~ [f2 a2] ~").s("triangle").gain(0.54),note("~ c3 ~ a1").s("triangle").gain(0.42))';
const drums = 'stack(s("aether_rock_kick:1 ~ ~ ~").gain(0.62),s("~ aether_rock_snare:2 ~ aether_rock_snare:3").gain(0.42),s("~ ~ [aether_rock_hat:1 aether_rock_hat:3] ~").gain(0.2))';
const report = { timestamp:new Date().toISOString(), source:{ bass,drums }, captures:{}, renders:[] };
try {
    const port = await until('Chromium', async () => (await readFile(join(tmp,'DevToolsActivePort'),'utf8')).split('\n')[0].trim());
    const page = (await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(p=>p.type==='page');
    socket = new WebSocket(page.webSocketDebuggerUrl);
    await once(socket,'open');
    const pending = new Map();
    let seq = 0;
    function send(method,params={}) {
        return new Promise((resolve,reject) => {
            const id = ++seq;
            pending.set(id,{resolve,reject});
            socket.send(JSON.stringify({id,method,params}));
        });
    }
    socket.onmessage = ({data}) => {
        const msg = JSON.parse(data);
        const p = pending.get(msg.id);
        if (!p) return;
        pending.delete(msg.id);
        if (msg.error) p.reject(Error(msg.error.message)); else p.resolve(msg.result);
    };
    async function evaluate(fn,...args) {
        const r = await send('Runtime.evaluate',{ expression:'('+fn.toString()+')(...'+JSON.stringify(args)+')',
            userGesture:true, returnByValue:true, awaitPromise:true });
        if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
        return r.result.value;
    }
    async function click(selector,label) {
        await until(label ?? selector, () => evaluate((s,label) => {
            const el = [...document.querySelectorAll(s)].find(n => n.getClientRects().length && !n.disabled &&
                (!label || n.textContent.trim()===label || n.getAttribute('aria-label')===label));
            if (!el) return false;
            el.scrollIntoView({block:'nearest'}); el.click(); return true;
        },selector,label));
    }
    const nav = label => click('nav[aria-label="Studio workspaces"] button',label);
    const capture = () => click('#garden-comparison-bar button[aria-label^="Capture"]');
    const gtext = () => evaluate(()=>document.querySelector('.garden-instrument')?.innerText??'');
    const choice = slot => click('[data-slot="'+slot+'"]');
    await send('Page.enable');
    await send('Page.addScriptToEvaluateOnNewDocument',{source:'('+instrument.toString()+')()'});
    await send('Page.navigate',{url:origin.origin+'/?room=grow-audio-'+Date.now()+'#studio=garden'});
    await until('Grow control',()=>evaluate(()=>!!document.querySelector('.garden-instrument')));
    await click('.garden-instrument button','Grow');
    await click('.garden-instrument button','Bass');
    const cold = () => evaluate(()=>({contexts:growEvidence.contexts.length,microphone:growEvidence.mic,
        armed:document.querySelector('.wb-transport')?.getAttribute('data-studio-transport-armed')}));
    assert.deepEqual(report.cold = await cold(),{contexts:0,microphone:0,armed:'false'});
    await capture();
    await until('empty take remains playable', async () => (await gtext()).includes('Empty take'));
    assert.deepEqual(await cold(),report.cold);
    assert.match(await gtext(),/Reference/i);
    report.emptyTake = 'Empty take · reference preview remains ready';
    const startMeter = () => evaluate(()=>{for(const c of growEvidence.contexts)c.chunks=[];growEvidence.armed=true;});
    const readPeak = () => evaluate(()=>{
        growEvidence.armed=false;
        let peak=0;
        for(const {chunks} of growEvidence.contexts)for(const chunk of chunks)for(const x of chunk)peak=Math.max(peak,Math.abs(x));
        return peak;
    });
    await startMeter(); await click('#garden-comparison-bar button[aria-label^="Play Reference"]');
    await delay(730);
    report.referencePeak=await readPeak();
    assert.ok(report.referencePeak>0.002,'Reference sound audible after an empty take');
    await nav('Code');
    await click('button','Channel rack');
    async function edit(label,source) {
        await click('button','Open '+label+' draft editor');
        await evaluate((label,source) => {
            const el = document.querySelector('textarea[aria-label="'+label.toLowerCase()+' Strudel draft"]');
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,source);
            el.dispatchEvent(new Event('input',{bubbles:true}));
        },label,source);
        await click('section[aria-label="Track drafts in Code"] button','Apply draft');
    }
    await edit('Bass',bass); await edit('Drums',drums);
    await nav('Garden');
    await click('[aria-label="Transport mode"] button','PAT');
    async function startRack() {
        await click('.wb-transport-controls button','Play');
        await until('PAT playing',()=>evaluate(()=>document.querySelector('.wb-transport')?.dataset.studioMainTransport==='playing'));
    }
    const stopRack = () => click('.wb-transport-controls button','Stop');
    await click('.garden-instrument button','Voice');
    await startRack(); await capture();
    await until('empty Voice while Bass and Drums are playing', async () => (await gtext()).includes('Empty take'));
    await stopRack();
    report.emptyLiveTrack='Voice captured zero of the audible Bass and Drums events';
    for (const track of ['Bass','Drums']) {
        await click('.garden-instrument button',track);
        if (track === 'Drums') {
            await until('select the recorded snare as the only drum target', () => evaluate(() => {
                const select = document.querySelector('select[aria-label="Target drum sound"]');
                if (!Array.from(select?.options ?? []).some(option => option.value === 'aether_rock_snare')) return false;
                select.value = 'aether_rock_snare';
                select.dispatchEvent(new Event('change', {bubbles:true}));
                return true;
            }));
        }
        await startRack(); await capture();
        const events = await until('captured '+track,async () => (await gtext()).match(/Captured (\d+) events for comparison/i)?.[1]);
        report.captures[track] = Number(events);
        assert.equal(Number(events),track==='Bass'?5:10);
        await stopRack();
        await click('.garden-instrument button','Grow 3');
        const sampleVoices = new Map();
        for (const slot of track==='Bass'?['Original','A','B','C']:['Original','B']) {
            await choice(slot);
            await evaluate(()=>{ for (const x of growEvidence.contexts) x.chunks=[]; growEvidence.hits=[]; growEvidence.armed=true; });
            await click('#garden-comparison-bar button[aria-label="Play the phrase"]');
            const fingerprint = await until('frozen phrase',()=>evaluate(()=>{
                const p=document.querySelector('.garden-instrument [data-phrase-playing="true"]');
                return p?.dataset.phraseFingerprint;
            }));
            await delay(4600);
            // The deliberate reference note opened Garden's context first. PAT's
            // context can still contain queued tails just after transport Stop.
            const signal = await evaluate(()=>{
                growEvidence.armed=false;
                const {ctx,chunks} = growEvidence.contexts[0];
                const buf = new Float32Array(chunks.reduce((n,c)=>n+c.length,0));
                let pos=0;
                for (const chunk of chunks) {buf.set(chunk,pos); pos+=chunk.length;}
                const first=buf.findIndex(x=>Math.abs(x)>0.0002);
                if (first < 0) return null;
                const pcm=buf.slice(first,first+4*ctx.sampleRate);
                const out=new Int16Array(pcm.length);
                for (let i=0;i<pcm.length;i++) out[i]=Math.round(Math.max(-1,Math.min(1,pcm[i]))*32767);
                const b=new Uint8Array(out.buffer);
                let raw=''; for(let i=0;i<b.length;i+=8192)raw+=String.fromCharCode(...b.subarray(i,i+8192));
                return {data:btoa(raw),sampleRate:ctx.sampleRate,count:pcm.length,hits:growEvidence.hits};
            });
            await click('#garden-comparison-bar button[aria-label="Stop the phrase"]');
            assert.ok(signal && signal.count===4*signal.sampleRate,'4 s captured PCM');
            const raw=join(tmp,track+'-'+slot+'.s16');
            const bytes=Buffer.from(signal.data,'base64');
            sampleVoices.set(slot,signal.hits);
            await writeFile(raw,bytes);
            const args=['-hide_banner','-loglevel','info','-f','s16le','-ar',String(signal.sampleRate),'-ac','1','-i',raw];
            const meter=spawnSync('ffmpeg',[...args,'-af','ebur128=peak=true:framelog=verbose','-f','null','-'],{encoding:'utf8'});
            const tail=meter.stderr.slice(meter.stderr.lastIndexOf('Summary:'));
            const nativeLufs=Number(tail.match(/I:\s*(-?[\d.]+) LUFS/)?.[1]);
            const peak=Number(tail.match(/Peak:\s*(-?[\d.]+) dBFS/)?.[1]);
            assert.ok(Number.isFinite(nativeLufs) && nativeLufs > -65 && Number.isFinite(peak) && peak < -0.1);
            const trimDb=-27-nativeLufs;
            const file=track.toLowerCase()+'-'+slot.toLowerCase()+'.flac';
            execFileSync('ffmpeg',[...args,'-loglevel','error','-af',`volume=${trimDb.toFixed(2)}dB`,'-y',join(outDir,file)]);
            const sources = [...new Set(signal.hits.map(h=>h.hash))];
            const record = {track,slot,file,fingerprint,sampleRate:signal.sampleRate,nativeLufs,nativeTruePeakDbfs:peak,trimDb:Number(trimDb.toFixed(2))};
            if (track==='Drums') {
                const mapping={};
                for(const name of ['kick-soft-2','snare-accent-1','snare-accent-2','hat-soft-2','hat-accent-2']) {
                    const asset = await readFile('public/studio-sounds/rock-v1/'+name+'.wav');
                    const sha = createHash('sha256').update(asset).digest('hex');
                    assert.ok(sources.includes(sha),'actually scheduled exact WAV '+name);
                    mapping[name]=sha;
                }
                record.scheduledAssetHashes=mapping;
            }
            report.renders.push(record);
        }
        assert.equal(new Set(report.renders.filter(r=>r.track===track).map(r=>r.fingerprint)).size,1);
        if (track==='Bass') {
            await choice('Original');
            await click('#garden-comparison-bar button[aria-label="Play the phrase"]');
            const during = [];
            for (const slot of ['Original','A','B','C','Original']) {
                await choice(slot); await delay(240);
                during.push(await evaluate(()=>{
                    const d=document.querySelector('.garden-instrument [data-phrase-playing="true"]')?.dataset;
                    return {slot:d?.selectedSlot,beat:Number(d?.phraseBeat),fingerprint:d?.phraseFingerprint};
                }));
            }
            assert.equal(new Set(during.map(d=>d.fingerprint)).size,1);
            assert.deepEqual(during.map(d=>d.slot),['Original','A','B','C','Original']);
            assert.ok(during.every((d,i)=>!i||d.beat>during[i-1].beat));
            report.continuousSwitch=during;
            await click('#garden-comparison-bar button[aria-label="Stop the phrase"]');
            await delay(350); await startMeter(); await delay(350);
            report.stopPeak=await readPeak(); assert.ok(report.stopPeak<0.0001);
        }
        if (track==='Drums') {
            const assets = report.renders.at(-1).scheduledAssetHashes;
            const voice = (slot,hash) => {
                const hits = sampleVoices.get(slot);
                const hit = hits.find(item => item.hash === hash);
                assert.ok(Number.isFinite(hit.cutoff) && Number.isFinite(hit.resonance));
                return {onset:Number((hit.when - hits[0].when).toFixed(4)), rate:hit.rate,
                    cutoff:hit.cutoff, resonance:hit.resonance};
            };
            report.drumVoices = {};
            for (const [name,hash] of Object.entries(assets)) {
                const original = voice('Original',hash);
                const candidate = voice('B',hash);
                assert.equal(candidate.onset,original.onset);
                assert.equal(candidate.rate,original.rate);
                if (name.startsWith('snare')) assert.notEqual(candidate.cutoff,original.cutoff);
                else assert.deepEqual(candidate,original);
                report.drumVoices[name] = {original,candidate};
            }
        }
    }
    report.end = await cold();
    assert.equal(report.end.microphone,0);
    assert.equal(report.end.armed,'false');
    await writeFile(join(outDir,'results.json'),JSON.stringify(report,null,2)+'\n');
    console.log(JSON.stringify(report));
} finally {
    socket?.close(); browser.kill();
    if (dirname(resolve(tmp))===resolve(tmpdir()) && resolve(tmp).startsWith(join(resolve(tmpdir()),'strudel-grow-listen-'))) {
        await rm(tmp,{recursive:true,force:true,maxRetries:8,retryDelay:250}).catch(()=>{});
    }
}
