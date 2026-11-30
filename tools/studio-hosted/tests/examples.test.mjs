// Validates the shipped examples: the JSON proposals must be sendable per contract
// v1/v1.2, and no example may contain a secret-shaped string (tokens are 43 chars,
// pairing codes 24 chars — neither ever belongs in a committed file).

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { validateDraftInput, validateMultiTrackRequest, validateRangeRequest, spliceRange } from '../contract.mjs';

const EXAMPLES_DIR = fileURLToPath(new URL('../examples/', import.meta.url));
const EXAMPLE_FILES = ['vscode-mcp.json', 'cursor-mcp.json', 'http-powershell.md', 'draft-proposal.json', 'multi-track-draft.json', 'range-draft.json'];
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

test('multi-track-draft.json passes validateMultiTrackRequest with exactly drums and bass', () => {
    const draft = JSON.parse(contentOf('multi-track-draft.json'));
    const check = validateMultiTrackRequest(draft);
    assert.equal(check.ok, true, check.message);
    assert.equal(typeof draft.requestId, 'string');
    assert.equal(Number.isInteger(draft.baseRevision), true, 'one baseRevision for the whole batch');
    assert.deepEqual(draft.edits.map((edit) => edit.trackId).sort(), ['bass', 'drums']);
    assert.equal(new Set(draft.edits.map((edit) => edit.trackId)).size, draft.edits.length, 'trackId values are distinct');
    for (const edit of draft.edits) assert.ok(edit.source.length > 0);

    const duplicated = structuredClone(draft);
    duplicated.edits = [draft.edits[0], { ...draft.edits[1], trackId: draft.edits[0].trackId }];
    const rejected = validateMultiTrackRequest(duplicated);
    assert.equal(rejected.ok, false, 'the same trackId twice is rejected');
    assert.equal(rejected.code, 'invalid_edits');
});

test('range-draft.json passes validateRangeRequest and changes only the last bass note', () => {
    const draft = JSON.parse(contentOf('range-draft.json'));
    const check = validateRangeRequest(draft);
    assert.equal(check.ok, true, check.message);
    assert.equal(draft.trackId, 'bass');
    assert.equal(draft.expected, 'e2');
    const spliced = spliceRange('note("e2 e2 e2 e2").s("triangle")', draft);
    assert.equal(spliced.ok, true, spliced.code);
    assert.equal(spliced.source, 'note("e2 e2 e2 b1").s("triangle")');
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
