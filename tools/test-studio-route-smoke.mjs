// node tools/test-studio-route-smoke.mjs http://127.0.0.1:3163 --browser --screenshots
// node tools/test-studio-route-smoke.mjs 'https://strudelai.uset182.chatgpt.site/?room=qa-live-016-mxc6fbal#studio=code' --browser
// No credentials, real pairing, audio, or changes to the musician's project.
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const [rawTarget = process.env.STUDIO_ROUTE_SMOKE_URL, ...flags] = process.argv.slice(2);
const target = URL.parse(rawTarget);
assert.ok(target && !target.username && !target.password && target.pathname === '/',
    'Supply a Studio origin or Code room URL without credentials.');
const local = ['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname);
assert.ok(target.protocol === 'https:' || (local && target.protocol === 'http:'), 'Use HTTPS or local HTTP.');
assert.ok([...target.searchParams.keys()].every(key => key === 'room') &&
    target.searchParams.getAll('room').length <= 1 && (!target.hash || target.hash === '#studio=code'),
    'Only a single room and #studio=code are supported. Never pass a pairing link.');
if (!target.searchParams.has('room')) target.searchParams.set('room', 'qa-route-smoke');
assert.ok(/^[A-Za-z0-9_-]{1,80}$/.test(target.searchParams.get('room')), 'Invalid room name.');
target.hash = 'studio=code';
assert.ok(flags.every(flag => ['--browser', '--screenshots', '--require-guided'].includes(flag)), 'Unknown smoke test option.');

const root = new URL('/', target);
const capabilitiesPath = '/api/studio/capabilities';
const openapiPath = '/api/studio/openapi';
const report = { origin: target.origin, http: {}, checks: [] };
const out = flags.includes('--screenshots') ? join('scratch', 'code-control', local ? 'local' : 'hosted') : null;
const sizes = [[1672, 941], [1920, 1080], [1440, 900], [1280, 720], [390, 844]];

async function get(name, url, json = false) {
    const response = await fetch(url, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(45_000) });
    report.http[name] = response.status;
    assert.ok(response.status === 200, name + ' returned HTTP ' + response.status);
    const mime = response.headers.get('content-type')?.split(';')[0];
    assert.ok(mime === (json ? 'application/json' : 'text/html'), name + ' returned an unexpected content type.');
    if (json) return response.json();

    // The App Router embeds a generic NotFoundBoundary in its scripts even on
    // a healthy response. Only inspect the HTML document outside those scripts.
    const { document } = new JSDOM(await response.text()).window;
    for (const tag of document.querySelectorAll('script,style,template')) tag.remove();
    assert.ok(document.title.includes('StrudelAI') && !/404|not found/i.test(document.title)
        && document.querySelector('main')?.textContent.includes('Opening StrudelAI')
        && !document.body.textContent.includes('This page could not be found'),
        name + ' did not return the StrudelAI app shell.');
}

async function checkDiscovery() {
    await get('root', root);
    await get('code', target);
    const caps = await get('capabilities', new URL(capabilitiesPath, root), true);
    const spec = await get('openapi', new URL(openapiPath, root), true);
    assert.ok(caps?.access?.http === 'discovery_only' && caps.access.hostedToolCalls === false
        && caps.links?.self === capabilitiesPath && caps.links.openapi === openapiPath
        && ['enabled', 'disabled'].includes(caps.hostedPairing), 'Unexpected Studio discovery contract.');
    assert.ok(spec?.openapi === '3.1.0' && spec.paths?.[capabilitiesPath]?.get?.operationId === 'getStudioCapabilities'
        && spec.paths[openapiPath]?.get?.operationId === 'getStudioOpenApi'
        && spec.paths['/api/studio/v1/pair/start']?.post?.operationId === 'startHostedStudioPairing'
        && caps.hostedPairingContract?.basePath === '/api/studio/v1'
        && spec['x-studio-hosted-contract']?.basePath === caps.hostedPairingContract.basePath,
        'Unexpected Studio OpenAPI contract.');
    const controls = caps.capabilities?.find(surface => surface.surface === 'code')?.controls;
    for (const [action, scope] of Object.entries({ state: 'read', apply: 'edit', run: 'perform', stop: 'perform' })) {
        const entry = controls?.find(control => control.id === 'code.editor_' + action);
        assert.ok(entry?.status === 'covered' && entry.channels?.length === 1 && entry.channels[0] === 'local_pairing'
            && entry.requiredScope === scope && (action !== 'run' || entry.audioUnlocked === true),
            'Incorrect local editor capability for ' + action);
    }
    if (!local && caps.hostedPairing === 'enabled') {
        // Verify the deployment allowlist without creating a session or submitting source.
        for (const [origin, expected] of [[target.origin, 204], ['https://different.invalid', 403]]) {
            const response = await fetch(new URL('/api/studio/v1/pair/start', root), {
                method: 'OPTIONS', redirect: 'error', signal: AbortSignal.timeout(10_000),
                headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' },
            });
            assert.ok(response.status === expected && response.headers.get('access-control-allow-origin') === (expected === 204 ? target.origin : null),
                'Unexpected pairing origin policy. Expected the exact deployment origin ' + target.origin);
        }
        report.originPolicy = 'verified';
    }
    report.discovery = { hostedPairing: caps.hostedPairing, http: 'discovery_only', editor: 'local_pairing' };
}

async function checkSize(browser, width, height, includeRoot) {
    const name = width + 'x' + height;
    const result = { name, ok: false, blockedLookups: 0, unexpectedPairingRequests: 0,
        pageErrors: 0, audioContexts: 0, step: 'browser context' };
    report.checks.push(result);
    const mobile = width === 390;
    const context = await browser.newContext({
        viewport: { width, height }, isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block',
    });
    try {
        // Isolate each cold start. Even the supplied QA room must never
        // receive a socket connection, provider request or pairing write.
        await context.routeWebSocket('**/*', ws => ws.close());
        await context.route('**/*', route => {
            const request = route.request();
            const { origin, pathname } = new URL(request.url());
            // Some deployments look up pending requests on wrench open.
            // Count and block that empty lookup separately from any attempt to pair.
            if (origin === target.origin && pathname === '/api/studio/v1/owner/pair-requests'
                && request.method() === 'POST' && request.postData() === '{}' && !request.headers().authorization) {
                result.blockedLookups++;
                return route.abort();
            }
            if (/^\/(?:api\/studio\/v1\/|api\/strudel-plugin\/|v1\/|mcp\b)/.test(pathname)) {
                result.unexpectedPairingRequests++;
                return route.abort();
            }
            if (origin !== target.origin || !['GET', 'HEAD'].includes(request.method())
                || (/^\/(?:api\/|socket\.io\/)/.test(pathname) && pathname !== capabilitiesPath)) {
                return route.abort();
            }
            return route.continue();
        });
        const page = await context.newPage();
        page.setDefaultTimeout(10_000);
        page.on('pageerror', () => result.pageErrors++);
        const cdp = await context.newCDPSession(page);
        cdp.on('WebAudio.contextCreated', () => result.audioContexts++);
        await cdp.send('WebAudio.enable');
        const capture = async kind => {
            if (!out) return;
            await page.screenshot({
                path: join(out, kind + '-' + name + '.png'),
                mask: [page.getByText(/^Panel [A-Za-z0-9_-]+$/).filter({ visible: true }),
                    page.locator('[aria-label="IDE pairing code"]:visible, [aria-label="ChatGPT connection request"]:visible')],
                maskColor: '#19241d',
            });
        };
        const navigate = async url => {
            const response = await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 60_000 });
            assert.ok(response?.status() === 200 && !response.request().redirectedFrom());
        };
        if (includeRoot) {
            result.step = 'Home workspace';
            await navigate(root);
            await page.locator('#home-music-request').waitFor({ timeout: 45_000 });
            assert.ok(await page.getByRole('button', { name: 'Open Studio', exact: true }).isVisible());
            result.home = true;
        }
        result.step = 'Code workspace';
        await navigate(target);
        const studio = page.locator('main [data-workspace="simple"]');
        const workspace = studio.locator('[data-vibecoder-workspace="true"]');
        const editor = workspace.getByRole('textbox', { name: 'Strudel code editor', exact: true });
        await editor.waitFor({ timeout: 45_000 });
        result.editorReady = await editor.isEditable() && (await editor.inputValue()).trim().length > 0;
        assert.ok(result.editorReady);
        assert.ok(page.url() === target.href && !(await page.getByText('This page could not be found.', { exact: true }).isVisible()));
        assert.ok(await workspace.getByRole('button', { name: 'Run mix', exact: true }).isVisible());
        result.step = 'Idle transport';
        const idle = studio.locator('[data-studio-main-transport="idle"][data-studio-transport-armed="false"]');
        await idle.waitFor({ state: 'attached' });
        await page.evaluate(async () => { await document.fonts.ready; });
        if (out && !mobile) {
            // Let the optional visualizer settle before capturing desktop evidence.
            await workspace.locator('[data-botanical-model="loaded"], [data-renderer="fallback"]').first()
                .waitFor({ timeout: 5000 }).catch(() => {});
        }
        result.overflow = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - innerWidth));
        await capture('code');
        assert.ok(result.overflow <= 2);

        result.step = 'Pairing entry';
        const connect = page.getByRole('button', { name: 'Connect to Codex', exact: true });
        const guided = await connect.isVisible();
        result.entry = guided ? 'Connect to Codex' : 'wrench';
        if (flags.includes('--require-guided')) assert.ok(guided, 'This deployment is missing the Connect to Codex action.');
        if (local || guided) {
            const strip = page.locator('[data-code-connection]');
            await strip.waitFor();
            assert.ok(guided && /disconnected/i.test(await strip.innerText()));
            await connect.click();
        } else {
            await page.getByLabel('Studio IDE pairing and mixer drafts', { exact: true }).click();
        }
        result.step = 'Unpaired permissions';
        const panel = page.locator('[data-studio-pairing-panel]');
        await panel.waitFor();
        if (!guided && await panel.getAttribute('open') === null) await panel.locator(':scope > summary').click();
        const create = panel.getByRole('button', { name: 'Create pairing code', exact: true });
        await create.waitFor();
        await create.click({ trial: true });
        const grants = panel.getByRole('checkbox');
        result.permissions = await grants.count();
        assert.ok(result.permissions > 0 && await panel.locator('input:checked').count() === 0);
        assert.ok(await panel.getByLabel('IDE pairing code').count() === 0
            && await panel.getByRole('button', { name: 'Disconnect IDE' }).count() === 0);
        if (local) {
            for (const label of ['Share the Code editor text', 'Allow edits I approve in chat (Undo available)', 'Allow Run/Stop in this tab']) {
                assert.ok(await panel.getByRole('checkbox', { name: label, exact: true }).isVisible());
            }
        }
        await capture('permissions');
        result.step = 'No authorization or playback';
        result.stillIdle = await idle.count() === 1;
        assert.ok(result.stillIdle && page.url() === target.href);
        assert.ok(result.pageErrors === 0 && result.unexpectedPairingRequests === 0 && result.audioContexts === 0);
        result.ok = true;
        delete result.step;
    } catch (error) {
        // Playwright's raw errors can contain HTML, source text and request details.
        result.failure = error.name === 'TimeoutError' ? 'timeout' : 'check failed';
        process.exitCode = 1;
    } finally {
        await context.close();
    }
}

try {
    if (out) await mkdir(out, { recursive: true });
    await checkDiscovery();
    if (flags.includes('--browser') || flags.includes('--require-guided') || out) {
        const { chromium } = await import('playwright-core');
        const executablePath = process.env.AETHER_QA_BROWSER;
        const browser = await chromium.launch({
            ...(executablePath ? { executablePath } : process.platform === 'win32' ? { channel: 'chrome' } : {}),
            args: ['--autoplay-policy=user-gesture-required'],
        });
        try {
            report.chromium = browser.version();
            for (const [width, height] of sizes) {
                await checkSize(browser, width, height, width === sizes[0][0] || width === 390);
            }
        } finally {
            await browser.close();
        }
    }
} catch (error) {
    process.exitCode = 1;
    report.failure = error.code === 'ERR_ASSERTION' ? error.message : 'Route, discovery or browser unavailable.';
}
report.ok = !process.exitCode;
const summary = JSON.stringify(report, null, 2);
console.log(summary);
if (out) await writeFile(join(out, 'report.json'), summary + '\n');
