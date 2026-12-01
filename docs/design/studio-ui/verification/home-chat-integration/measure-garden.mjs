import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { gestureCases, measureOwnership, verifyOwnership } from './garden-pointer-regression.mjs';

const origin = new URL(process.argv[2] ?? 'http://127.0.0.1:3119');
const ownership = process.argv[3] === '--pointer-ownership';
assert.ok(process.argv.length <= 3 || (ownership && process.argv.length === 4), 'Optional flag: --pointer-ownership');
assert.ok(origin.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(origin.hostname));
const executable = process.env.AETHER_QA_BROWSER ?? [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync) ?? 'chromium';
const profile = await mkdtemp(join(tmpdir(), 'branch-audition-measurement-'));
const browser = spawn(executable, ['--headless=new', '--no-first-run', '--disable-extensions', '--disable-background-networking', '--no-proxy-server',
    '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
let ws;
let sequence = 0;
const pending = new Map();
async function until(label, callback) {
    let error;
    for (let attempt = 0; attempt < 150; attempt++) {
        try {
            const result = await callback();
            if (result) return result;
        } catch (cause) { error = cause; }
        await delay(180);
    }
    throw new Error('Timed out waiting for ' + label, { cause: error });
}
function cdp(method, params = {}) {
    return new Promise((resolve, reject) => {
        pending.set(++sequence, { resolve, reject });
        ws.send(JSON.stringify({ id: sequence, method, params }));
    });
}
async function read(expression) {
    const { result, exceptionDetails } = await cdp('Runtime.evaluate', { expression, returnByValue: true });
    if (exceptionDetails) throw new Error(result.description ?? exceptionDetails.text);
    return result.value;
}
function installCapture() {
    window.qa = { contexts: [], mic: 0, capture: null, chunks: [] };
    const originalConnect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (...args) {
        const result = originalConnect.apply(this, args);
        if (args[0] !== this.context.destination || window.qa.capture) return result;
        const ctx = this.context;
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 8192;
        analyser.smoothingTimeConstant = 0;
        const processor = ctx.createScriptProcessor(1024, 1, 1);
        processor.onaudioprocess = ({ inputBuffer }) => window.qa.chunks.push(inputBuffer.getChannelData(0).slice());
        originalConnect.call(this, analyser);
        originalConnect.call(analyser, processor);
        // The monitor's output buffers remain zero. The original route to the destination stays connected.
        originalConnect.call(processor, ctx.destination);
        window.qa.capture = { analyser, ctx, processor };
        return result;
    };
    for (const key of ['AudioContext', 'webkitAudioContext']) {
        if (window[key]) window[key] = new Proxy(window[key], {
            construct(target, args) { const ctx = Reflect.construct(target, args); window.qa.contexts.push(ctx); return ctx; }
        });
    }
    if (navigator.mediaDevices?.getUserMedia) {
        const mic = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = (...args) => { window.qa.mic++; return mic(...args); };
    }
}
function inspectSignal() {
    const capture = window.qa.capture;
    const sample = new Float32Array(8192);
    const bins = new Float32Array(4096);
    bins.fill(-Infinity);
    capture?.analyser.getFloatTimeDomainData(sample);
    capture?.analyser.getFloatFrequencyData(bins);
    let energy = 0, total = 0, sum = 0;
    for (const x of sample) energy += x*x;
    for (let i = 1; i < bins.length; i++) {
        const power = 10 ** (bins[i] / 10);
        total += power;
        if (capture) sum += power * i * capture.ctx.sampleRate / 8192;
    }
    return { contexts: window.qa.contexts.length, mic: window.qa.mic, rms: Math.sqrt(energy / sample.length),
        centroidHz: total ? Math.round(sum / total) : 0, seconds: capture?.ctx.currentTime ?? 0,
        listening: document.querySelector('.garden-instrument')?.dataset.gardenListening === 'true',
        radius: Number(document.querySelector('[aria-label="Branch growth"]')?.value),
        armed: document.querySelector('[data-studio-main-transport]')?.getAttribute('data-studio-transport-armed'),
        branch: document.querySelector('#garden-radial-control [aria-pressed=true]')?.getAttribute('aria-label') };
}
function extractWav() {
    const { chunks, capture } = window.qa;
    if (!capture || !chunks.length) throw new Error('No captured output frames');
    const sampleCount = chunks.reduce((sum, data) => sum + data.length, 0);
    const bytes = new Uint8Array(44 + sampleCount * 2);
    const view = new DataView(bytes.buffer);
    const ascii = (at, s) => [...s].forEach((c, i) => view.setUint8(at+i, c.charCodeAt(0)));
    ascii(0, 'RIFF'); view.setUint32(4, bytes.length-8,true); ascii(8,'WAVE'); ascii(12,'fmt ');
    view.setUint32(16,16,true); view.setUint16(20,1,true); view.setUint16(22,1,true);
    view.setUint32(24,capture.ctx.sampleRate,true); view.setUint32(28,capture.ctx.sampleRate*2,true);
    view.setUint16(32,2,true); view.setUint16(34,16,true); ascii(36,'data'); view.setUint32(40,sampleCount*2,true);
    let i=44;
    for(const chunk of chunks) for(const sample of chunk) { view.setInt16(i,Math.round(Math.max(-1,Math.min(1,sample))*32767),true); i+=2; }
    let binary='';
    for(let j=0;j<bytes.length;j+=8192) binary+=String.fromCharCode(...bytes.subarray(j,j+8192));
    return btoa(binary);
}
const measurements = {};
try {
    const debugPort = await until('browser launch', async () => (await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0].trim());
    const pages = await (await fetch('http://127.0.0.1:'+debugPort+'/json/list')).json();
    ws = new WebSocket(pages.find(page => page.type === 'page').webSocketDebuggerUrl);
    await new Promise((resolve,reject) => { ws.onopen=resolve; ws.onerror=reject; });
    ws.onmessage = ({ data }) => {
        const m = JSON.parse(data);
        const hit = pending.get(m.id);
        if (hit) {
            pending.delete(m.id);
            if (m.error) hit.reject(m.error);
            else hit.resolve(m.result);
        }
    };
    await cdp('Page.enable');
    await cdp('Page.addScriptToEvaluateOnNewDocument',{source:'('+installCapture+')()'});
    const runs = ownership
        ? gestureCases.map(name => name === 'foreign-release' ? ['mouse',1440,900,name] : ['touch',390,844,name])
        : [['mouse',1440,900],['touch',390,844]];
    for(const [device,width,height,caseName] of runs) {
        await cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:device==='touch'});
        await cdp('Emulation.setTouchEmulationEnabled',{enabled:device==='touch'});
        const url = new URL('/?room=garden-held-'+(caseName ?? device)+'-'+process.pid+'#studio=garden',origin);
        await cdp('Page.navigate',{url:url.href});
        const selector='#garden-radial-control svg';
        const box = await until('Garden radial',()=>read("(()=>{const n=document.querySelector('"+selector+"');if(!n?.getClientRects().length)return null;n.scrollIntoView({block:'center',inline:'center'});return n.getBoundingClientRect().toJSON()})()"));
        async function gesture(phase, radius) {
            const x=box.left+box.width*(.5+27/200+radius*40/200), y=box.top+box.height*.5;
            if(device==='touch') {
                const type={start:'touchStart',move:'touchMove',end:'touchEnd',cancel:'touchCancel'}[phase];
                await cdp('Input.dispatchTouchEvent',{type,touchPoints:['end','cancel'].includes(phase)?[]:[{x,y}]});
            } else {
                const type={start:'mousePressed',move:'mouseMoved',end:'mouseReleased'}[phase];
                await cdp('Input.dispatchMouseEvent',{type,x,y,button:'left',buttons:phase==='end'?0:1,clickCount:1});
            }
        }
        const signal=()=>read('('+inspectSignal+')()');
        if (ownership) {
            measurements[caseName] = await measureOwnership(caseName, { cdp, read, signal, gesture, until });
            continue;
        }
        const key = async (name,code) => {
            for (const type of ['rawKeyDown','keyUp']) await cdp('Input.dispatchKeyEvent',{type,code:name,key:name,windowsVirtualKeyCode:code});
        };
        const result=measurements[device]={ viewport:[width,height], cold:await signal(), held:[] };
        result.startElement = await read('(() => {const n=document.elementFromPoint('+ (box.left+box.width*(.5+27/200)) +','+(box.top+box.height*.5)+');return n ? [n.tagName,n.getAttribute("aria-label"),n.getAttribute("class")] : null;})()');
        if (device === 'touch') {
            // Mobile browsers grant Web Audio sticky user activation on a completed tap (touchend), not on cold touchstart.
            const tapTarget = await read("(() => { const b = document.querySelector('#garden-radial-control [data-branch=\"3\"], #garden-radial-control [aria-label=\"D# branch\"], #garden-radial-control [aria-label=\"Branch 4, D#\"]'); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()");
            await cdp('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: tapTarget.x, y: tapTarget.y }] });
            await cdp('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
            await delay(380);
            await read('window.qa.chunks.length = 0; true');
        }
        await gesture('start',0);
        for(const radius of [0,.25,.5,1,.5,0]) {
            if(radius || result.held.length) await gesture('move',radius);
            await delay(420);
            result.held.push({target:radius,...await signal()});
        }
        await gesture('end',0);
        await delay(380); result.released=await signal();
        const framesArrived = await read('window.qa.chunks.length > 0');
        if (framesArrived) {
            const wav=await read('('+extractWav+')()');
            await writeFile(new URL('garden-held-'+device+'.wav',import.meta.url),Buffer.from(wav,'base64'));
        } else { console.log(device, 'No output frames', JSON.stringify(result)); }
        await gesture('start',.4); await delay(300); result.beforeCancel=await signal();
        if(device==='touch') await gesture('cancel',.4);
        else { await key('Escape',27); }
        await delay(380); result.cancelled=await signal();
        if(device==='mouse') await gesture('end',.4);
        await gesture('start',.4); await delay(300); result.beforeExit=await signal();
        await key('F6',117);
        await delay(420); result.afterExit=await signal();
        result.exitHash=await read('location.hash');
        if(device==='touch') await gesture('cancel',.4);
        else await gesture('end',.4);
    }
    if (ownership) {
        console.log(JSON.stringify(measurements));
        verifyOwnership(measurements);
        console.log('Pointer ownership, cold cancellation, cold exit and deliberate touch unlock passed.');
    } else {
        await writeFile(new URL('garden-held.json',import.meta.url),JSON.stringify(measurements,null,2)+'\n');
        for (const result of Object.values(measurements)) {
            assert.equal(result.cold.contexts,0);
            for(const sample of result.held) {
                assert.ok(sample.listening && sample.rms>.002 && sample.mic===0 && sample.armed==='false','audible, isolated preview');
                assert.ok(Math.abs(sample.radius-sample.target)<.03,'radius follows gesture');
            }
            assert.ok(Math.abs(result.held[0].centroidHz-result.held[3].centroidHz)>10,'spectral shape changes with growth');
            assert.ok(result.beforeCancel.rms>.002 && result.beforeExit.rms>.002);
            assert.equal(result.exitHash,'#studio=code');
            for(const ended of [result.released,result.cancelled,result.afterExit]) assert.ok(ended.rms<.0001 && !ended.listening,'audition stopped');
        }
        console.log('Mouse and emulated touch: audible during drag, spectral change at fixed branch, silence after release, cancel and workspace exit.');
    }
} finally {
    if (ws?.readyState===1) { ws.send(JSON.stringify({id:++sequence,method:'Browser.close'})); await delay(400); ws.close(); }
    browser.kill();
    browser.unref();
}

