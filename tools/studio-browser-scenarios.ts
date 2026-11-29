import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Only maintained, local browser harnesses. In particular, the model/audio QA
// harness is NOT a scenario: choosing a scenario never opts into provider use.
const scenarios = [
    ['mixer-review', 'Stage, apply and undo a mixer edit without starting audio.', 'mixer', 'none'],
    ['arrangement-review', 'Preview, apply, undo and discard a local arrangement.', 'arrangement', 'none'],
    ['garden-review', 'Review and apply a seeded Garden bass patch.', 'garden', 'none'],
    ['ssnn-lifecycle', 'Verify idle DSP, explicit worker start and teardown during transport.', 'ssnn', 'none'],
    ['voice-render', 'Render and measure two non-silent local voice WAV fixtures.', 'voice', 'pcm'],
    ['dj-set-review', 'Stage and silently load a DJ set, including failed asset recovery.', 'dj-set', 'none'],
    ['dj-audio', 'Measure DJ deck PCM, isolated cue stream and a recorded eight-bar fade with WAV and cue sheet. No physical output test.', 'dj', 'pcm'],
] as const;

export function listStudioBrowserScenarios() {
    return scenarios.map(([id, description, , audioCoverage]) => ({
        id, mode: 'browser' as const, description, audioCoverage, scenarioVersion: 1 as const,
    }));
}

const reasons = {
    passed: 'All browser harness assertions passed.',
    unknown: 'Unknown browser scenario. Use test list to see the available IDs.',
    invalid_origin: 'Use an exact HTTP loopback origin with no credentials, path, query or fragment.',
    missing_node: 'Use Node.js 22 or newer for the browser harness.',
    missing_browser: 'Install Chromium, Chrome or Edge in a standard local location.',
    unavailable: 'Start Studio locally and verify that its public capabilities endpoint is reachable.',
    wrong_studio: 'The origin did not return the expected v1 Studio discovery manifest. Verify the server and URL.',
    missing_harness: 'Restore the checked-in browser harness for this scenario.',
    failed: 'The browser harness did not complete. Check Chromium startup and the local Studio screen for this scenario.',
    timeout: 'Browser scenario exceeded its time limit; the harness was stopped.',
    interrupted: 'Browser scenario was interrupted.',
} as const;

type Result = keyof typeof reasons;
type Harness = (script: string, origin: string) => Promise<Result>;

/** A canonical origin string on success, undefined for invalid CLI input. */
export function parseStudioBrowserOrigin(value: string) {
    if (typeof value !== 'string' || value.length > 45) return;
    const match = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::([1-9][0-9]{0,4}))?\/?$/.exec(value);
    if (!match || match[0] !== value || (match[2] && Number(match[2]) > 65535)) return;
    return new URL(value).origin;
}

const toolsDir = dirname(fileURLToPath(import.meta.url));

// Inject only execution, never scenario paths or accepted targets. No browser
// is launched, nor network accessed, when listing or validating arguments.
export function createStudioBrowserScenarioRunner(execute: Harness) {
    return async (id: string, origin: string) => {
        const entry = scenarios.find(([candidate]) => candidate === id);
        const target = parseStudioBrowserOrigin(origin);
        let result: Result;
        if (!entry) result = 'unknown';
        else if (!target) result = 'invalid_origin';
        else {
            try { result = await execute(join(toolsDir, `test-studio-${entry[2]}-browser.mjs`), target); }
            catch { result = 'failed'; } // Never serialize an error, URL, console output or environment.
        }
        const status = result === 'passed' ? 'passed' as const
            : ['missing_node', 'missing_browser', 'unavailable'].includes(result) ? 'skipped' as const : 'failed' as const;
        return {
            scenarioId: entry?.[0] ?? 'unknown', mode: 'browser' as const, status,
            reason: result === 'passed' && entry?.[0] === 'dj-audio'
                ? 'Browser PCM and DJ WAV/cue-sheet checks passed for a full eight-bar fade. Physical outputs and listening were not tested.' : reasons[result],
            versions: { report: 1, scenario: entry ? 1 : null, tool: 1, node: process.version },
            browserAudio: result === 'passed' && entry?.[3] === 'pcm' ? 'tested' as const : 'not_tested' as const,
        };
    };
}

function installedBrowser() {
    const candidates = process.platform === 'win32' ? [
        'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
        'C:/Program Files/Google/Chrome/Application/chrome.exe',
        'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    ] : process.platform === 'darwin' ? [
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/Applications/Chromium.app/Contents/MacOS/Chromium',
        '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    ] : ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/usr/bin/microsoft-edge'];
    return candidates.find(candidate => existsSync(candidate));
}

function harnessEnv(browser: string): NodeJS.ProcessEnv {
    // Don't inherit PATH, NODE_OPTIONS, proxy/credential variables or any QA/
    // pairing switches. The executable paths for Node and Chromium are absolute.
    const env: NodeJS.ProcessEnv = { NODE_ENV: 'test', AETHER_QA_BROWSER: browser };
    const keep = process.platform === 'win32'
        ? ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA']
        : ['HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'XDG_RUNTIME_DIR'];
    for (const key of keep) if (process.env[key]) env[key] = process.env[key];
    if (process.platform !== 'win32') env.PATH = '/usr/bin:/bin';
    return env;
}

const discoveryPath = '/api/studio/capabilities';
const discoveryLimit = 256 * 1024;
const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function isStudioBrowserDiscovery(value: unknown) {
    return record(value) && value.version === '1.0.0' && typeof value.description === 'string'
        && record(value.access) && value.access.http === 'discovery_only' && value.access.hostedToolCalls === false
        && Array.isArray(value.access.local) && value.access.local.includes('cli') && value.access.local.includes('mcp_stdio')
        && record(value.links) && value.links.self === discoveryPath && value.links.openapi === '/api/studio/openapi'
        && Array.isArray(value.capabilities) && value.capabilities.some(c => record(c) && c.surface === 'hub')
        && Array.isArray(value.tools) && value.tools.some(t => record(t) && t.id === 'studio_status');
}

// Direct, bounded GET of the public manifest. Never follow redirects and never
// pass response bytes, credentials, headers or network error details onward.
function checkStudio(origin: string): Promise<'ready' | 'wrong_studio' | 'unavailable'> {
    return new Promise(resolve => {
        const req = request(new URL(discoveryPath, origin), { method: 'GET', agent: false, headers: { Accept: 'application/json' } }, response => {
            response.on('error', () => resolve('wrong_studio'));
            if (response.statusCode !== 200 || !/^application\/json(?:;|$)/i.test(response.headers['content-type'] ?? '')
                || Number(response.headers['content-length']) > discoveryLimit) {
                resolve('wrong_studio');
                response.destroy();
                return;
            }
            const chunks: Buffer[] = [];
            let bytes = 0;
            response.on('data', (chunk: Buffer) => {
                bytes += chunk.length;
                if (bytes > discoveryLimit) {
                    resolve('wrong_studio');
                    response.destroy();
                } else chunks.push(chunk);
            });
            response.on('end', () => {
                try { resolve(isStudioBrowserDiscovery(JSON.parse(Buffer.concat(chunks).toString('utf8'))) ? 'ready' : 'wrong_studio'); }
                catch { resolve('wrong_studio'); }
            });
        });
        const timer = setTimeout(() => { resolve('unavailable'); req.destroy(); }, 4000);
        req.on('error', () => resolve('unavailable'));
        req.on('close', () => { clearTimeout(timer); resolve('unavailable'); });
        req.end();
    });
}

async function executeHarness(script: string, origin: string): Promise<Result> {
    if (!existsSync(script)) return 'missing_harness';
    if (Number(process.versions.node.split('.')[0]) < 22) return 'missing_node';
    const browser = installedBrowser();
    if (!browser) return 'missing_browser';
    const service = await checkStudio(origin);
    if (service !== 'ready') return service;
    const env = harnessEnv(browser);
    if (basename(script) !== 'test-studio-dj-browser.mjs') return runHarnessProcess(script, origin, env);

    // This harness downloads fixture WAVs into its disposable browser profile.
    // Own their temp parent so even a forced harness stop leaves no WAVs behind.
    const tempRoot = resolve(tmpdir());
    const tempPrefix = 'aether-dj-scenario-';
    const scratch = resolve(await mkdtemp(join(tempRoot, tempPrefix)));
    try {
        return await runHarnessProcess(script, origin, { ...env, TMP: scratch, TEMP: scratch, TMPDIR: scratch });
    } finally {
        if (dirname(scratch) === tempRoot && basename(scratch).startsWith(tempPrefix)) {
            await rm(scratch, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
        }
    }
}

function runHarnessProcess(script: string, origin: string, env: NodeJS.ProcessEnv): Promise<Result> {
    return new Promise(resolve => {
        const win = process.platform === 'win32';
        const child = spawn(process.execPath, [script, origin], {
            cwd: toolsDir, shell: false, windowsHide: true, detached: !win, env, stdio: 'ignore',
        });
        let stopped: 'timeout' | 'interrupted' | undefined;
        let grace: NodeJS.Timeout | undefined;
        let settled = false;
        function finish(outcome: Result) {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            clearTimeout(grace);
            process.off('SIGINT', interrupt);
            process.off('SIGTERM', interrupt);
            resolve(stopped ?? outcome);
        }
        function stop(cause: 'timeout' | 'interrupted') {
            if (stopped || settled) return;
            stopped = cause;
            const pid = child.pid;
            if (!pid) return finish(cause);
            // The harness owns a second process tree (headless Chromium).
            // End that tree too; killing only node leaves an idle browser running.
            if (win) {
                const taskkill = join(env.SystemRoot ?? 'C:/Windows', 'System32', 'taskkill.exe');
                const killer = spawn(taskkill, ['/PID', String(pid), '/T', '/F'], {
                    shell: false, windowsHide: true, stdio: 'ignore', env, timeout: 2000,
                });
                killer.on('error', () => child.kill());
                killer.unref();
            } else {
                try { process.kill(-pid, 'SIGKILL'); } catch { child.kill(); }
            }
            grace = setTimeout(() => { child.kill(); child.unref(); finish(cause); }, 2500);
        }
        const interrupt = () => stop('interrupted');
        const timer = setTimeout(() => stop('timeout'), 80000);
        process.once('SIGINT', interrupt);
        process.once('SIGTERM', interrupt);
        child.once('error', () => finish('failed'));
        child.once('close', code => finish(code === 0 ? 'passed' : 'failed'));
    });
}

export const runStudioBrowserScenario = createStudioBrowserScenarioRunner(executeHarness);
