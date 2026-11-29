// Validates the shipped examples: the JSON proposal must be sendable per contract
// v1, and no example may contain a secret-shaped string (tokens are 43 chars,
// pairing codes 24 chars — neither ever belongs in a committed file).

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { validateDraftInput } from '../contract.mjs';

const EXAMPLES_DIR = fileURLToPath(new URL('../examples/', import.meta.url));
const EXAMPLE_FILES = ['vscode-mcp.json', 'cursor-mcp.json', 'http-powershell.md', 'draft-proposal.json'];
const TOKEN_LIKE = /[A-Za-z0-9_-]{43}/;
const CODE_LIKE = /(^|[^A-Za-z0-9_-])[A-Za-z0-9_-]{24}(?![A-Za-z0-9_-])/;

const contentOf = (name) => readFileSync(`${EXAMPLES_DIR}${name}`, 'utf8');

test('draft-proposal.json passes validateDraftInput and targets the bass track', () => {
    const proposal = JSON.parse(contentOf('draft-proposal.json'));
    const check = validateDraftInput(proposal);
    assert.equal(check.ok, true, check.message);
    assert.equal(proposal.trackId, 'bass');
    assert.equal(typeof proposal.baseRevision, 'number');
    assert.ok(proposal.source.length > 0);
});

test('no example file contains a token- or code-shaped string or the removed --token flag', () => {
    for (const name of EXAMPLE_FILES) {
        const content = contentOf(name);
        assert.doesNotMatch(content, TOKEN_LIKE, `${name}: 43-char token-shaped string found`);
        assert.doesNotMatch(content, CODE_LIKE, `${name}: 24-char code-shaped string found`);
        assert.doesNotMatch(content, /--token/, `${name}: references the removed --token flag`);
    }
});

test('http-powershell.md reads the token from the environment, never inline', () => {
    const content = contentOf('http-powershell.md');
    assert.match(content, /\$env:STUDIO_HOSTED_TOKEN/);
    assert.match(content, /sessions\/\$env:STUDIO_HOSTED_SESSION\/project/);
    assert.match(content, /draft-proposal\.json/);
});
