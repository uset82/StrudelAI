import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

export const gestureCases = ['foreign-release', 'cold-cancel', 'cold-exit', 'deliberate-unlock'];

/** Run each case in a fresh document. Input is delivered by Chromium, including the unrelated pointer. */
export async function measureOwnership(name, { cdp, read, signal, gesture, until }) {
    const cold = await signal();
    assert.equal(cold.contexts, 0, name + ': clean audio state');
    assert.equal(await read('navigator.userActivation.hasBeenActive'), false, name + ': clean gesture state');
    await read(`window.qa.pointers = [];
        for (const type of ['pointerdown','pointerup','pointercancel','lostpointercapture']) {
            window.addEventListener(type, event => window.qa.pointers.push({
                type, id: event.pointerId, kind: event.pointerType, trusted: event.isTrusted
            }), { capture: true });
        }
        true`);
    async function tapHeader() {
        const p = await read(`(() => {
            const box = document.querySelector('.wb-brand').getBoundingClientRect();
            return { x: box.left + box.width / 2, y: box.top + box.height / 2, id: 11 };
        })()`);
        await cdp('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [p] });
        await cdp('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    }
    async function audible() {
        return until(name + ': audible sustained branch', async () => {
            const state = await signal();
            return state.listening && state.rms > .002 && state;
        });
    }
    const observations = { cold };
    if (name === 'foreign-release') {
        await cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
        await gesture('start', .4);
        observations.held = await audible();
        await tapHeader();
        observations.otherReleased = await signal();
        await gesture('end', .4);
    } else if (name === 'deliberate-unlock') {
        await gesture('start', .4);
        await gesture('end', .4);
        await until('first deliberate tap unlocks audio', () => read('window.qa.contexts.some(ctx => ctx.state === "running")'));
        await gesture('start', .4);
        observations.held = await audible();
        await gesture('end', .4);
    } else {
        await gesture('start', .4);
        if (name === 'cold-cancel') await gesture('cancel', .4);
        await read("location.hash = '#studio=code'; true");
        await until('Code navigation', () => read("document.querySelector('.wb-tabs [aria-label=Code]')?.getAttribute('aria-pressed') === 'true'"));
        observations.onCode = await signal();
        if (name === 'cold-exit') await gesture('end', .4);
        await tapHeader();
    }
    await delay(500);
    observations.final = await signal();
    observations.events = await read('window.qa.pointers');
    return observations;
}

export function verifyOwnership(results) {
    const failures = [];
    for (const [name, { held, otherReleased, onCode, final, events }] of Object.entries(results)) {
        try {
            assert.ok(events.every(event => event.trusted), 'trusted pointer events');
            assert.equal(final.mic, 0);
            assert.equal(final.armed, 'false');
            if (name === 'foreign-release') {
                const mouse = events.find(e => e.kind === 'mouse' && e.type === 'pointerdown');
                const touchUp = events.findIndex(e => e.kind === 'touch' && e.type === 'pointerup' && e.id !== mouse?.id);
                const mouseUp = events.findIndex(e => e.kind === 'mouse' && e.type === 'pointerup' && e.id === mouse?.id);
                assert.ok(mouse && touchUp > 0 && mouseUp > touchUp, 'the unrelated pointer released first');
                assert.ok(held.listening && otherReleased.listening && otherReleased.rms > .002, 'foreign release kept the owning note alive');
            }
            if (onCode) {
                assert.equal(onCode.contexts, 0, 'cold navigation');
                assert.equal(final.contexts, 0, 'pending unlock fired on Code');
                assert.equal(final.radius, onCode.radius, 'hidden Garden changed its branch after exit');
            }
            assert.ok(final.rms < .0001 && !final.listening, 'the owning gesture ended in silence');
        } catch (error) { failures.push(name + ': ' + error.message); }
    }
    assert.deepEqual(failures, []);
}
