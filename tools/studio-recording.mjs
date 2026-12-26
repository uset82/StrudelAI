// Records what each stem of the Code studio really plays, for tests that listen.
export const ORBITS = { drums: 96, bass: 97, melody: 98, voice: 99, fx: 100, mix: 0 };

/** Puts a score into the editor and starts it, or swaps it into the running one. Resolves once it plays. */
export async function runScore(page, stems, bpm) {
    const code = `stack(\n${Object.entries(stems).map(([stem, line]) => `  // ${stem.toUpperCase()}\n  ${line}`).join(',\n')}\n)`;
    await page.locator('#strudel-code-editor').fill(code);
    if (bpm) {
        const tempo = page.getByLabel('Live session tempo in beats per minute');
        await tempo.fill(String(bpm));
        await tempo.press('Enter');
    }
    const before = await page.evaluate(() => window.__strudelScheduler__?.pattern && (window.qaPattern = window.__strudelScheduler__.pattern) && 1);
    await page.locator('[data-code-run-mix]').click();
    await page.waitForFunction(before => {
        const { pattern, started } = window.__strudelScheduler__ ?? {};
        return started && pattern && (!before || pattern !== window.qaPattern);
    }, before, { timeout: 60_000 });
}

/** Installs `qaTap` on the page: it listens to orbits and gives back what it heard, placed on the audio clock. */
const installTap = page => page.evaluate(() => {
    window.qaTap ??= async orbits => {
        const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
        const outputOf = orbit => orbit ? window.getStudioOrbitOutput?.(orbit) : window.getStudioAudioOutput?.();
        while (!orbits.every(outputOf)) await wait(50);
        const { context } = outputOf(orbits[0]);
        window.qaRecorder ??= context.audioWorklet.addModule(URL.createObjectURL(new Blob([`registerProcessor('qa-recorder', class extends AudioWorkletProcessor {
            constructor() {
                super();
                this.stopped = false;
                this.buf = new Float32Array(2048);
                this.offset = 0;
                this.startTime = 0;
                this.port.onmessage = () => {
                    if (this.offset > 0) {
                        const tail = this.buf.slice(0, this.offset);
                        this.port.postMessage([this.startTime, tail], [tail.buffer]);
                        this.offset = 0;
                    }
                    this.stopped = true;
                };
            }
            process([[left, right]]) {
                if (this.stopped) return false;
                if (left) {
                    if (this.offset === 0) this.startTime = currentTime;
                    const r = right ?? left;
                    for (let i = 0; i < left.length; i++) this.buf[this.offset++] = (left[i] + r[i]) * 0.5;
                    if (this.offset >= this.buf.length) {
                        const out = this.buf;
                        this.port.postMessage([this.startTime, out], [out.buffer]);
                        this.buf = new Float32Array(2048);
                        this.offset = 0;
                    }
                }
                return true;
            }
        })`], { type: 'text/javascript' })));
        await window.qaRecorder;
        const taps = orbits.map(orbit => {
            const output = outputOf(orbit), node = new AudioWorkletNode(context, 'qa-recorder'), blocks = [];
            node.port.onmessage = ({ data }) => blocks.push(data);
            output.connect(node);
            return { output, node, blocks };
        });
        return { context, stop: (start, seconds) => taps.map(({ output, node, blocks }) => {
            output.disconnect(node);
            node.port.postMessage('stop');
            const rate = context.sampleRate, samples = new Float32Array(Math.ceil(seconds * rate));
            for (const [at, block] of blocks) {
                const first = Math.round((at - start) * rate);
                if (first + block.length <= 0 || first >= samples.length) continue;
                const srcStart = first < 0 ? -first : 0;
                const dstStart = first < 0 ? 0 : first;
                const len = Math.min(block.length - srcStart, samples.length - dstStart);
                if (len > 0) samples.set(block.subarray(srcStart, srcStart + len), dstStart);
            }
            const bytes = new Uint8Array(samples.buffer);
            let text = '';
            for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
            return btoa(text);
        }) };
    };
});
const samplesOf = (stems, texts) => Object.fromEntries(stems.map((stem, i) => {
    const raw = Buffer.from(texts[i], 'base64');
    return [stem, new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length))];
}));

/** Everything that these stems play while something happens. `from` is the audio time of the first sample. */
export async function recordWhile(page, stems, action) {
    await installTap(page);
    await page.evaluate(async orbits => { const tap = await window.qaTap(orbits); window.qaTape = { ...tap, from: tap.context.currentTime + .05 }; }, stems.map(stem => ORBITS[stem]));
    await action();
    const data = await page.evaluate(() => { const { context, stop, from } = window.qaTape; return { rate: context.sampleRate, from, stems: stop(from, context.currentTime - from) }; });
    return { rate: data.rate, from: data.from, stems: samplesOf(stems, data.stems) };
}

/** The same until the music has reached a cycle, also when the tempo changes. */
export const recordUntil = (page, stems, cycle) => recordWhile(page, stems, () => page.waitForFunction(cycle => window.__strudelScheduler__.now() >= cycle, cycle, { timeout: 180_000, polling: 40 }));

/** The next whole bars of these stems: `bar(stem, n)` gives the samples of bar n, mono. The stem `mix` is everything together, before the limiter. */
export async function recordStems(page, stems, bars) {
    await installTap(page);
    const data = await page.evaluate(async ([orbits, bars]) => {
        const scheduler = window.__strudelScheduler__, wait = ms => new Promise(resolve => setTimeout(resolve, ms));
        const { context, stop } = await window.qaTap(orbits);
        // What played before is planned up to 350 ms ahead.
        const from = Math.ceil(scheduler.now() + 0.6 * scheduler.cps), marks = [];
        while (scheduler.now() < from + bars + 0.3) { marks.push([context.currentTime, scheduler.now()]); await wait(40); }
        const middle = i => marks.reduce((sum, mark) => sum + mark[i], 0) / marks.length, time = middle(0), cycle = middle(1);
        const bar = marks.reduce((sum, [t, c]) => sum + (t - time) * (c - cycle), 0) / marks.reduce((sum, [, c]) => sum + (c - cycle) ** 2, 0);
        // Notes sound 49.5 ms after the scheduler's own position: its delay of 100 ms, less one tick.
        const start = time + (from - cycle) * bar + 0.0495;
        const stall = marks.reduce((most, [at], i) => i ? Math.max(most, at - marks[i - 1][0]) : most, 0);
        return { rate: context.sampleRate, bar, from, stall, stems: stop(start, (bars + 0.1) * bar) };
    }, [stems.map(stem => ORBITS[stem]), bars]);
    const recorded = samplesOf(stems, data.stems);
    // Notes come late when the page stands still for longer than it plans ahead. Then the computer was too busy for this test.
    if (data.stall > 0.25) console.warn(`The page stood still for ${Math.round(1000 * data.stall)} ms during this recording: notes may have come late.`);
    return {
        rate: data.rate, seconds: data.bar,
        /** The bar's own number in the music, for patterns that change from bar to bar. */
        first: data.from,
        bar: (stem, n, share = 1) => recorded[stem].subarray(Math.round(n * data.bar * data.rate), Math.round((n + share) * data.bar * data.rate)),
    };
}

export const loudness = samples => 10 * Math.log10(samples.reduce((sum, v) => sum + v * v, 0) / samples.length + 1e-12);

/** Strength of every frequency. `hz` is the distance between two values. */
export function spectrum(samples, rate) {
    const size = 2 ** Math.max(15, Math.ceil(Math.log2(samples.length))), re = new Float64Array(size), im = new Float64Array(size);
    samples.forEach((v, i) => { re[i] = v * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / samples.length)); });
    for (let i = 1, j = 0; i < size; i++) {
        let bit = size >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) [re[i], re[j]] = [re[j], re[i]];
    }
    for (let half = 1; half < size; half *= 2) for (let k = 0; k < half; k++) {
        const cos = Math.cos(Math.PI * k / half), sin = -Math.sin(Math.PI * k / half);
        for (let a = k, b = k + half; b < size; a += 2 * half, b += 2 * half) {
            const x = re[b] * cos - im[b] * sin, y = re[b] * sin + im[b] * cos;
            re[b] = re[a] - x; im[b] = im[a] - y; re[a] += x; im[a] += y;
        }
    }
    return { hz: rate / size, power: Float64Array.from({ length: size / 2 }, (_, k) => re[k] ** 2 + im[k] ** 2) };
}

/** How far the strongest frequency near `expected` is from it, in cents, and how much of the sound sits on its overtones. */
export function tuning(samples, rate, expected) {
    const { hz, power } = spectrum(samples, rate), near = 2 ** (0.8 / 12);
    let best = 0;
    for (let k = Math.floor(expected / near / hz); k <= expected * near / hz; k++) if (power[k] > (power[best] ?? 0)) best = k;
    let harmonic = 0, all = 0;
    const width = Math.max(3 * rate / samples.length, expected * 0.01);
    power.forEach((v, k) => {
        const f = k * hz, h = Math.round(f / expected);
        if (f < 20 || f > 16_000) return;
        all += v;
        if (h > 0 && Math.abs(f - h * expected) < width) harmonic += v;
    });
    return { cents: 1200 * Math.log2(best * hz / expected), harmonic: harmonic / all };
}

/** The middle of the spectrum in Hz: higher is brighter. */
export function brightness(samples, rate) {
    const { hz, power } = spectrum(samples, rate);
    let sum = 0, all = 0;
    power.forEach((v, k) => { const f = k * hz, strength = Math.sqrt(v); if (f > 20 && f < 18_000) { sum += f * strength; all += strength; } });
    return sum / all;
}
