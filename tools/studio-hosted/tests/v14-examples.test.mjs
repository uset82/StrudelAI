// CH2.13 / CH2.14 — validates the v1.4 copyable examples under tools/studio-hosted/examples/.
// Pure node tests (no server): the same argument objects are checked against the authoritative
// server zod schemas by test_dj4_deepseek_w2.ts (CH2.08) and against contract.mjs here.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
    CLIENT_CONTRACT_VERSION,
    V14_CLIENT_TOOLS,
    V14_CONTRACT_EXAMPLES,
    V14_TOOL_NAMES,
    validateV14ToolArgs,
} from '../contract.mjs';

const EXAMPLES_DIR = fileURLToPath(new URL('../examples/', import.meta.url));
const contentOf = (name) => readFileSync(`${EXAMPLES_DIR}${name}`, 'utf8');
const jsonOf = (name) => JSON.parse(contentOf(name));

// Same secret-shape guards as examples.test.mjs: no token- or pairing-code-shaped string belongs
// in a committed example file, and the removed --token flag must not reappear.
const TOKEN_LIKE = /[A-Za-z0-9_-]{43}/;
const CODE_LIKE = /(^|[^A-Za-z0-9_-])[A-Za-z0-9_-]{24}(?![A-Za-z0-9_-])/;
const NEW_EXAMPLE_FILES = [
    'v14-tool-calls.json',
    'v14-bundle-args.json',
    'v14-deck-args.json',
    'v14-cli.md',
    'mcp-host-configs.md',
    'claude-code-mcp.json',
    'codex-mcp.toml',
];

test('v14-tool-calls.json covers exactly the seven v1.4 tools and matches contract.mjs examples', () => {
    const file = jsonOf('v14-tool-calls.json');
    assert.equal(file.contractVersion, CLIENT_CONTRACT_VERSION);
    assert.equal(file.contractVersion, '1.4');
    assert.deepEqual(Object.keys(file.tools).sort(), [...V14_TOOL_NAMES].sort());
    for (const tool of V14_CLIENT_TOOLS) {
        const entry = file.tools[tool.name];
        assert.ok(entry, `missing example for ${tool.name}`);
        assert.deepEqual(entry.scopes, tool.scopes, `${tool.name} scopes`);
        assert.deepEqual(entry.arguments, V14_CONTRACT_EXAMPLES[tool.name].args, `${tool.name} arguments must equal the contract examples`);
        const checked = validateV14ToolArgs(tool.name, entry.arguments);
        assert.equal(checked.ok, true, `${tool.name}: ${checked.message}`);
    }
    // The bundled args file is a valid hosted_bundle_schedule argument object.
    const bundle = jsonOf('v14-bundle-args.json');
    assert.equal(validateV14ToolArgs('hosted_bundle_schedule', bundle).ok, true);
    assert.deepEqual(bundle.codeEdits, file.tools.hosted_bundle_schedule.arguments.codeEdits);
    // The deck args file is a valid hosted_deck_perform argument object.
    const deck = jsonOf('v14-deck-args.json');
    assert.equal(validateV14ToolArgs('hosted_deck_perform', deck).ok, true);
    assert.equal(deck.action, 'transition');
    assert.equal(deck.bars, 8);
});

test('MCP host configs exist for Claude Code, Codex, Cursor, VS Code and generic hosts; each IDE row is explicit', () => {
    const claude = jsonOf('claude-code-mcp.json');
    const server = claude.mcpServers?.['strudel-studio-hosted'];
    assert.ok(server, 'claude-code-mcp.json must define mcpServers["strudel-studio-hosted"]');
    assert.equal(server.command, 'node');
    assert.equal(server.type, 'stdio');
    assert.ok(server.args[0].endsWith('tools/studio-hosted/mcp-server.mjs'));
    assert.equal(server.args.includes('--base-url'), true);
    // No secrets in the recipe: only a loopback base URL.
    assert.match(server.args[server.args.indexOf('--base-url') + 1], /^http:\/\/127\.0\.0\.1:\d+$/);

    const codex = contentOf('codex-mcp.toml');
    assert.match(codex, /\[mcp_servers\.strudel-studio-hosted\]/);
    assert.match(codex, /command = "node"/);
    assert.match(codex, /tools\/studio-hosted\/mcp-server\.mjs/);
    assert.match(codex, /--base-url/);

    const cursor = jsonOf('cursor-mcp.json');
    assert.ok(cursor.mcpServers?.['strudel-studio-hosted']);
    const vscode = jsonOf('vscode-mcp.json');
    assert.ok(vscode.servers?.['strudel-studio-hosted']);

    const matrix = contentOf('mcp-host-configs.md');
    for (const ide of ['ZCode', 'WorkBuddy', 'DeepSeek', 'Cursor', 'Claude Code', 'Codex']) {
        assert.match(matrix, new RegExp(`\\| ${ide} \\|`), `${ide} row must exist in the host config matrix`);
    }
    assert.equal((matrix.match(/\*\*untested \(app\)\*\*/g) ?? []).length >= 7, true, 'every IDE row must state the real app was untested');
    assert.match(matrix, /untested as unsupported/i);
    // The CLI recipes document every v1.4 alias.
    const cli = contentOf('v14-cli.md');
    for (const alias of ['hud', 'crate', 'preview', 'deck', 'bundle', 'cue-replace', 'cue-cancel', 'timeline']) {
        assert.match(cli, new RegExp(`live-cli\\.mjs[^\\n]* ${alias}\\b`), `v14-cli.md must include the ${alias} alias`);
    }
    assert.match(cli, /--idempotency-key/);
    assert.match(cli, /beat-phase 0\.94/);
});

test('no v1.4 example file contains a token- or code-shaped secret, the removed --token flag, or a committed bearer value', () => {
    for (const name of NEW_EXAMPLE_FILES) {
        assert.equal(existsSync(`${EXAMPLES_DIR}${name}`), true, `${name} missing`);
        const content = contentOf(name);
        assert.doesNotMatch(content, TOKEN_LIKE, `${name}: 43-char token-shaped string found`);
        assert.doesNotMatch(content, CODE_LIKE, `${name}: 24-char code-shaped string found`);
        assert.doesNotMatch(content, /--token/, `${name}: references the removed --token flag`);
        assert.doesNotMatch(content, /Bearer\s+[A-Za-z0-9._-]{16,}/, `${name}: committed bearer value found`);
    }
});
