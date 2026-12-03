import { Console } from 'node:console';

// The CLI and MCP reserve stdout for JSON. Ignore only Strudel's two browser
// startup notices in Node and retain other dependency diagnostics on stderr.
const studioConsole = new Console({ stdout: process.stderr, stderr: process.stderr });
const startupNotices = new Set(['cannot use window: not in browser?', '%c\u{1F300} @strudel/core loaded \u{1F300}']);

for (const method of ['log', 'warn'] as const) {
    const write = studioConsole[method].bind(studioConsole);
    studioConsole[method] = (...args: unknown[]) => {
        if (typeof args[0] !== 'string' || !startupNotices.has(args[0])) write(...args);
    };
}

globalThis.console = studioConsole;
