// Run with the local Studio (including Socket.IO) and loopback pairing broker already started.
// The hosted check never sends music, credentials, or a request to create a pairing.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('../', import.meta.url));
const local = 'http://127.0.0.1:3163';
const hosted = 'https://strudelai.uset182.chatgpt.site/?room=qa-live-016-mxc6fbal#studio=code';
const stages = [
    ['Local Code route', 'tools/test-studio-route-smoke.mjs', local, '--browser', '--require-guided'],
    ['Desktop performance', 'tools/test-studio-editor-bridge-browser.mjs', local],
    ['Mobile performance', 'tools/test-studio-editor-bridge-browser.mjs', local, '--mobile'],
    ['Coding and recovery', '--import', 'tsx', 'tools/test-coding-chat-browser.mjs', local],
    ['Hosted Code route', 'tools/test-studio-route-smoke.mjs', hosted, '--browser', '--require-guided'],
];

for (const [label, ...args] of stages) {
    console.log('Checking ' + label);
    const result = spawnSync(process.execPath, args, {
        cwd, shell: false, windowsHide: true, timeout: 240_000,
        env: { ...process.env, AETHER_QA_REQUIRE_SOCKET: '1' },
        stdio: 'inherit',
    });
    if (result.status !== 0) {
        console.error('Release blocked at ' + label + '.');
        process.exitCode = 1;
        break;
    }
}
