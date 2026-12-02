// node tools/test-dj-control-drags.mjs [http://127.0.0.1:3163]
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const origin = new URL(process.argv[2] ?? 'http://127.0.0.1:3163');
assert.ok(origin.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname));
const browser = await chromium.launch(process.env.AETHER_QA_BROWSER
    ? { executablePath: process.env.AETHER_QA_BROWSER }
    : process.platform === 'win32' ? { channel: 'msedge' } : {});

// Inspect the chassis and platter, never their intentionally moving caps or vinyl.
async function sample(control) {
    return control.evaluate(async el => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const boxes = {};
        for (const part of document.querySelectorAll('.dj-deck, .dj-mixer, .dj-platter, .dj-deck-transport')) {
            if (!part.getClientRects().length) continue;
            const key = part.getAttribute('aria-label') ?? part.parentElement.dataset.deck + ' transport';
            const { x, y, width, height } = part.getBoundingClientRect();
            boxes[key] = { x, y, width, height };
        }
        const value = el.getAttribute('aria-valuenow') ?? el.value;
        const cap = el.querySelector('.dj-fader-cap')?.getBoundingClientRect();
        const rail = el.getBoundingClientRect();
        boxes.control = { x: rail.x, y: rail.y, width: rail.width, height: rail.height };
        const scroll = [];
        for (let node = el.parentElement; node; node = node.parentElement) {
            scroll.push([node.scrollLeft, node.scrollTop]);
        }
        const capInset = !cap ? null : el.getAttribute('aria-orientation') === 'vertical'
            ? Math.min(cap.top - rail.top, rail.bottom - cap.bottom)
            : Math.min(cap.left - rail.left, rail.right - cap.right);
        return { boxes, scroll, value: Number(value), capInset, text: el.textContent };
    });
}

function checkChassis(name, frames) {
    const first = frames[0].boxes;
    assert.ok(Object.keys(first).length > 0, 'Missing DJ control surface');
    for (const { boxes, scroll } of frames.slice(1)) {
        assert.deepEqual(scroll, frames[0].scroll, name + ' scrolled its container');
        assert.deepEqual(Object.keys(boxes), Object.keys(first), name + ' switched the active surface');
        for (const [part, rect] of Object.entries(first)) {
            for (const [axis, before] of Object.entries(rect)) {
                // Choosing a recording exposes its beatgrid editor below the browse rail.
                if (name === 'Browse library' && part === 'Master mix' && axis === 'height') continue;
                const delta = boxes[part][axis] - before;
                assert.ok(Math.abs(delta) <= 1, `${name} moved ${part}.${axis} by ${delta.toFixed(2)}px`);
            }
        }
    }
}

async function run(viewport, touch) {
    const context = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch });
    try {
        const page = await context.newPage();
        const cdp = await context.newCDPSession(page);
        await page.goto(new URL('/#studio=dj', origin).href, { waitUntil: 'domcontentloaded' });
        const deckA = page.getByRole('button', { name: 'A platter', exact: true });
        await deckA.waitFor();
        await page.evaluate(() => document.fonts.ready);
        const switchPanel = async name => {
            if (touch) await page.getByRole('navigation', { name: 'DJ working surface' })
                .getByRole('button', { name, exact: true }).tap();
        };

        async function drag(control, originFraction, offsets) {
            await control.evaluate(el => el.scrollIntoView({ behavior: 'instant', block: 'center' }));
            const frames = [await sample(control)];
            const box = await control.boundingBox();
            const x = box.x + originFraction[0] * box.width, y = box.y + originFraction[1] * box.height;
            const hit = await control.evaluate((el, [x, y]) => el.contains(document.elementFromPoint(x, y)), [x, y]);
            assert.ok(hit, 'Drag start is obscured for ' + await control.getAttribute('aria-label'));
            const sendTouch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });
            if (touch) await sendTouch('touchStart', [{ x, y }]);
            else { await page.mouse.move(x, y); await page.mouse.down(); }
            frames.push(await sample(control));
            for (const [dx, dy] of offsets) {
                if (touch) await sendTouch('touchMove', [{ x: x + dx, y: y + dy }]);
                else await page.mouse.move(x + dx, y + dy, { steps: 3 });
                frames.push(await sample(control));
            }
            if (touch) await sendTouch('touchEnd', []);
            else await page.mouse.up();
            frames.push(await sample(control));
            return frames;
        }

        const slider = name => page.getByRole('slider', { name, exact: true });
        async function checkRotary(name) {
            const frames = await drag(slider(name), [.62, .5], [[-6, 0], [-30, 0], [36, 0]]);
            checkChassis(name, frames);
            const [initial, down, smallMove, left, right, released] = frames.map(item => item.value);
            assert.equal(down, initial, name + ' jumped on pointer down');
            assert.ok(Math.abs(smallMove - initial) <= .1, name + ' jumped on a six-pixel adjustment');
            assert.ok(left < initial && right > left, name + ' must track left and right across the dial');
            assert.equal(released, right, name + ' changed when released');
        }

        await switchPanel('Deck B');
        await checkRotary('B tempo');
        await switchPanel('Master mix');
        await checkRotary('Channel A high EQ');
        await checkRotary('Main');

        for (const name of touch ? ['crossfader', 'Mobile quick crossfader'] : ['crossfader']) {
            const frames = await drag(slider(name), [.5, .5], [[-40, 0], [40, 0]]);
            checkChassis(name, frames);
            assert.ok(frames[2].value < 0 && frames[3].value > 0, name + ' did not move through center');
            assert.equal(frames.at(-1).value, frames[3].value);
        }
        const level = await drag(slider('Channel B fader'), [.5, .15], [[0, 45], [-12, 45], [0, 4]]);
        checkChassis('Channel B fader', level);
        assert.ok(level[2].value < level[1].value && level[4].value > level[2].value);
        assert.equal(level[2].value, level[3].value, 'Moving a vertical fader sideways changed its level');

        for (const [name, vertical] of [['crossfader', false], ['Channel B fader', true]]) {
            const control = slider(name);
            const grip = await control.evaluate((el, vertical) => {
                const rail = el.getBoundingClientRect(), cap = el.querySelector('.dj-fader-cap').getBoundingClientRect();
                return [(cap.left + cap.width * (vertical ? .5 : .8) - rail.left) / rail.width,
                    (cap.top + cap.height * (vertical ? .8 : .5) - rail.top) / rail.height];
            }, vertical);
            const box = await control.boundingBox();
            const travel = vertical ? box.height : box.width;
            const fromStart = travel * grip[vertical ? 1 : 0];
            const near = -fromStart - 2, far = travel - fromStart + 2;
            const frames = await drag(control, grip, vertical ? [[0, far], [0, near]] : [[near, 0], [far, 0]]);
            checkChassis(name, frames);
            assert.equal(frames[0].value, frames[1].value, name + ' jumped to the edge of its cap on grab');
            assert.equal(frames[2].value, vertical ? 0 : -1, name + ' missed the low stop');
            assert.equal(frames[3].value, 1, name + ' missed the high stop');
            assert.ok(frames.every(frame => frame.capInset >= -1), name + ' cap travelled past the end of its rail');
        }

        // Only recorded decks expose the physical rim-bend gesture.
        await page.getByRole('button', { name: 'Load demo decks' }).click();
        await page.getByText('Extended on Deck A, Drama on Deck B', { exact: false }).first().waitFor();
        const browse = slider('Browse library');
        const maxIndex = Number(await browse.getAttribute('max'));
        assert.ok(maxIndex >= 2, 'The library needs patterns and both demo recordings');
        const rail = await browse.boundingBox();
        const library = await drag(browse, [.5, .5], [[-.49 * rail.width, 0], [.49 * rail.width, 0]]);
        checkChassis('Browse library', library);
        assert.equal(library[2].value, 0);
        assert.equal(library[3].value, maxIndex);
        await switchPanel('Deck A');
        await page.waitForFunction(() => document.querySelector('[aria-label="A platter"]')?.title.includes('scratch'));
        const wheel = await drag(deckA, [.5, .05], [[-14, 3], [16, 3]]);
        checkChassis('A platter', wheel);
        assert.match(wheel[2].text, /BEND/);
        assert.doesNotMatch(wheel.at(-1).text, /BEND/);
        assert.equal(await deckA.getAttribute('aria-pressed'), 'false', 'Rim drag started playback');

        const deck = page.getByRole('region', { name: 'Deck A', exact: true });
        await deck.getByRole('button', { name: 'Play', exact: true }).click();
        await deck.getByRole('button', { name: 'Pause', exact: true }).waitFor();
        await checkRotary('A tempo');
        assert.equal(await deckA.getAttribute('aria-pressed'), 'true', 'Turning pitch interrupted the playing deck');
        await deck.getByRole('button', { name: 'Pause', exact: true }).click();
        console.log(`${touch ? 'Touch' : 'Mouse'} at ${viewport.width}×${viewport.height}: knobs, faders, library browsing and recorded jog wheel passed`);
    } finally {
        await context.close();
    }
}

try {
    // At this desktop size the two-deck workspace is ~758px wide between sidebars.
    await run({ width: 1275, height: 900 }, false);
    await run({ width: 390, height: 844 }, true);
} finally {
    await browser.close();
}
