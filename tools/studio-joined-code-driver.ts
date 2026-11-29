import { mkdtemp, open, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { JoinedBassBrowserHarness } from './studio-joined-browser-adapter';

/** Thin bridge to an existing isolated Chromium test harness. No app state or pairing tokens. */
export interface JoinedCodeDriver {
    /** Use the DOM only to observe a fixed expression; never evaluate a Strudel draft. */
    read(expression: string, signal: AbortSignal): Promise<unknown>;
    /** Locate the control and dispatch one native browser activation. */
    click(locator: string, signal: AbortSignal): Promise<void>;
    /** Configure this fixture tab's Chromium downloads. No shared browser profile. */
    downloadTo(directory: string, signal: AbortSignal): Promise<void>;
}

const codePanel = 'document.querySelector(\'[aria-label="Track drafts in Code"]\')';
const currentRevision = `Array.from(panel.querySelectorAll('span')).some(el => el.textContent.trim() === 'Revision ' + revision)`;
const buttons = 'Array.from(panel.querySelectorAll(\'button\'))';
const maxSnapshotBytes = 4 * 1024 * 1024;

async function waitForSample<T>(read: () => Promise<T | undefined>, signal: AbortSignal): Promise<T> {
    for (;;) {
        signal.throwIfAborted();
        const value = await read();
        signal.throwIfAborted();
        if (value !== undefined) return value;
        await sleep(80, undefined, { signal });
    }
}

export function createJoinedCodeHarness(options: {
    isolatedFixture: true;
    origin: string;
    driver: JoinedCodeDriver;
}): JoinedBassBrowserHarness {
    const { origin, driver } = options;
    const expected = new URL(origin);
    if (!options.isolatedFixture || expected.origin !== origin || expected.protocol !== 'http:' ||
        !['localhost', '127.0.0.1', '[::1]'].includes(expected.hostname)) {
        throw new Error('Joined bass browser checks require a disposable HTTP loopback Studio.');
    }

    const guardedLocator = (label: string, condition = 'true') => `(() => {
        if (location.origin !== ${JSON.stringify(origin)}) return null;
        const panel = ${codePanel};
        if (!panel?.getClientRects().length || !(${condition})) return null;
        return ${buttons}.find(el => !el.disabled && el.textContent.trim() === ${JSON.stringify(label)}) ?? null;
    })()`;

    return {
        isolatedFixture: true,
        async exportSnapshot(signal) {
            signal.throwIfAborted();
            const directory = await mkdtemp(join(tmpdir(), 'aether-joined-bass-'));
            const snapshot = join(directory, 'studio-project.json');
            try {
                await driver.downloadTo(directory, signal);
                signal.throwIfAborted();
                await driver.click(guardedLocator('Export snapshot'), signal);
                return await waitForSample(async () => {
                    let file;
                    try { file = await open(snapshot, 'r'); }
                    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
                    try {
                        const { size } = await file.stat();
                        if (size > maxSnapshotBytes) throw new Error('The fixture snapshot exceeded its size limit.');
                        if (size === 0) return;
                        const storage = Buffer.alloc(size + 1);
                        const { bytesRead } = await file.read(storage);
                        if (bytesRead !== size) return;
                        try { return JSON.parse(storage.toString('utf8', 0, size)) as unknown; }
                        catch (error) { if (!(error instanceof SyntaxError)) throw error; return; }
                    } finally { await file.close(); }
                }, signal);
            } finally {
                // Only remove the known test download, never a user download directory.
                await unlink(snapshot).catch(() => {});
                await rmdir(directory).catch(() => {});
            }
        },
        async clickCodeControl(control, signal) {
            signal.throwIfAborted();
            const draftMatches = control.label === 'Apply draft'
                ? `const draft = panel.querySelector('textarea[aria-label="bass Strudel draft"]');
                   if (draft?.value !== ${JSON.stringify(control.draft.source)}) return false;`
                : '';
            await driver.click(guardedLocator(control.label, `(() => {
                const revision = ${control.revision};
                if (!(${currentRevision})) return false;
                ${draftMatches}
                return true;
            })()`), signal);
            await waitForSample(async () => {
                const advanced = await driver.read(`(() => {
                    const panel = ${codePanel}, revision = ${control.revision + 1};
                    return location.origin === ${JSON.stringify(origin)} && !!panel && (${currentRevision});
                })()`, signal);
                return advanced === true ? true : undefined;
            }, signal);
        },
    };
}
