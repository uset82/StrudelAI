// Run against a local release candidate: node tools/test-code-editor-diagnostics.mjs <origin>
import assert from 'node:assert/strict';
import { launchGardenBrowser } from './garden3d-browser.mjs';

const origin = process.argv[2] || 'http://127.0.0.1:3163';
const studio = await launchGardenBrowser({ origin, disableWebGL: true });
const { page } = studio;
const editor = page.locator('#strudel-code-editor');
const run = page.getByRole('button', { name: 'Run mix', exact: true });
const alert = page.locator('.wb-code').getByRole('alert');
const fix = alert.getByRole('button', { name: 'Auto-Fix', exact: true });
const playing = page.locator('[data-studio-main-transport="playing"]');
const validG = 'note("g4*4").gain(0.35).s("sine")';
const validA = 'note("a3*4").gain(0.35).s("sine")';
const incomplete = validA.slice(0, -1);

// Sampling just these two fundamental frequencies distinguishes a rejected change
// from an apparently healthy transport that silently started playing the new pitch.
async function measurePitches() {
    return page.evaluate(async () => {
        const output = window.getStudioAudioOutput();
        const analyser = output.context.createAnalyser();
        analyser.fftSize = 8192;
        analyser.smoothingTimeConstant = 0;
        const bins = new Float32Array(analyser.frequencyBinCount);
        const peaks = { g4: -200, a3: -200 };
        output.connect(analyser);
        try {
            for (let frame = 0; frame < 30; frame++) {
                await new Promise(resolve => setTimeout(resolve, 40));
                analyser.getFloatFrequencyData(bins);
                for (const [pitch, hz] of [['g4', 392], ['a3', 220]]) {
                    const bin = Math.round(hz * analyser.fftSize / output.context.sampleRate);
                    peaks[pitch] = Math.max(peaks[pitch], ...bins.slice(bin - 1, bin + 2));
                }
            }
            return peaks;
        } finally {
            output.disconnect(analyser);
        }
    });
}

async function expectTone(pitch, description) {
    const other = pitch === 'g4' ? 'a3' : 'g4';
    let levels;
    for (let window = 0; window < 4; window++) {
        levels = await measurePitches();
        if (levels[pitch] > -60 && levels[pitch] > levels[other] + 14) {
            console.log(description, { g4: levels.g4.toFixed(1), a3: levels.a3.toFixed(1) });
            return;
        }
    }
    assert.fail(description + ' ' + JSON.stringify(levels));
}

try {
    await studio.open('code', { width: 1440, height: 900 });
    await editor.waitFor();
    for (const action of [() => run.click(), () => editor.press('Control+Enter'), () => editor.press('Meta+Enter')]) {
        await editor.fill(incomplete);
        await action();
        await alert.getByText("Unclosed '('", { exact: true }).waitFor();
        assert.equal(await editor.inputValue(), incomplete);
        assert.equal(await playing.count(), 0, 'An invalid draft must leave the stopped transport idle.');
    }

    await editor.fill(validG);
    await run.click();
    await playing.first().waitFor();
    await expectTone('g4', 'Valid editor score');
    for (const action of [() => run.click(), () => editor.press('Control+Enter')]) {
        await editor.fill(incomplete);
        await action();
        await alert.getByText("Unclosed '('", { exact: true }).waitFor();
        assert.equal(await editor.inputValue(), incomplete);
        assert.ok(await playing.count(), 'Rejected edit should keep prior transport running.');
        await expectTone('g4', 'Previous G4 survives invalid Run');
    }
    await fix.click();
    assert.equal(await editor.inputValue(), validA, 'Auto-Fix inserts the missing delimiter in the visible score.');
    await alert.waitFor({ state: 'hidden' });
    await editor.press('Meta+Enter');
    await expectTone('a3', 'Repaired editor score');

    const unsupported = 'note("a3").s("sine").inventedStudioTestMethod()';
    await editor.fill(unsupported);
    for (const action of [() => run.click(), () => editor.press('Control+Enter')]) {
        await action();
        await alert.getByText(/inventedStudioTestMethod/).waitFor();
        assert.equal(await fix.count(), 0, 'An unsupported runtime method has no automatic repair.');
        assert.equal(await editor.inputValue(), unsupported);
    }

    await editor.fill(validG);
    await editor.press('Control+Enter');
    await alert.waitFor({ state: 'hidden' });
    await expectTone('g4', 'Manual recovery from runtime error');
    const annotated = '// avoid .slider() here\n' + validA;
    await editor.fill(annotated);
    await run.click();
    await expectTone('a3', 'Helper names in comments allow valid music to play');
    assert.equal(await alert.count(), 0);
    assert.equal(await editor.inputValue(), annotated);
    await page.locator('.wb-code').getByRole('button', { name: 'Stop audio', exact: true }).click();
    await playing.first().waitFor({ state: 'hidden' });
    console.log('PASS manual Run, keyboard, syntax repair and runtime recovery');
} finally {
    await studio.close();
}
