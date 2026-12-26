import { javascriptLanguage } from '@codemirror/lang-javascript';
import { z } from 'zod';
import { UNSAFE_CODE_PATTERN } from './codeSandbox';
import { validateVibeCoderSyntax } from './codeStemSections';
import { adviceFor, STUDIO_FUNCTION_NAMES } from './strudelVocabulary';

export const EDITOR_SOURCE_LIMIT = 32_768;
export const EDITOR_DIFF_LIMIT = EDITOR_SOURCE_LIMIT * 4 + 512;
export const EDITOR_COMMAND_TTL_MS = 10_000;
const sourceSchema = z.string().max(EDITOR_SOURCE_LIMIT);
const hashSchema = z.string().regex(/^[a-f0-9]{64}$/);
const revisionSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const identity = {
    room: z.string().min(1).max(200),
    documentId: z.string().min(1).max(240),
};

const playbackSchema = z.strictObject({
    editor: z.enum(['idle', 'starting', 'playing']),
    transport: z.string().max(40),
    runningRevision: revisionSchema.nullable(),
    audioUnlocked: z.boolean(),
});

const documentSchema = z.strictObject({
    ...identity, revision: revisionSchema, source: sourceSchema, sourceHash: hashSchema,
});

export const editorSnapshotSchema = documentSchema.extend({
    label: z.string().max(200),
    view: z.string().max(40),
    visible: z.boolean(),
    bpm: z.number().nullable(),
    key: z.string().max(80).nullable(),
    playback: playbackSchema,
    errors: z.array(z.string().max(500)).max(5),
    undoDepth: z.number().int().nonnegative(),
});

const target = { ...identity, expectedRevision: revisionSchema, sourceHash: hashSchema };
export const editorCommandSchema = z.discriminatedUnion('action', [
    z.strictObject({
        action: z.literal('apply'), ...target,
        newSource: sourceSchema, newSourceHash: hashSchema, approvalId: hashSchema,
        diff: z.string().min(1).max(EDITOR_DIFF_LIMIT), summary: z.string().trim().min(1).max(500),
    }),
    z.strictObject({ action: z.literal('undo'), ...target }),
    z.strictObject({ action: z.literal('run'), ...target }),
    z.strictObject({ action: z.literal('stop') }),
]);

const EDITOR_ERRORS = {
    not_paired: 'Open the local Code workspace, create a pairing code, and call studio_pair.',
    bridge_offline: 'Start the local Studio pairing broker and try again.',
    pairing_revoked: 'The Studio pairing was disconnected. Create a new pairing code to reconnect.',
    pairing_expired: 'The Studio pairing expired. Create a new pairing code to reconnect.',
    tab_unreachable: 'The paired Studio tab stopped responding. Open Code and create a new pairing.',
    browser_timeout: 'The browser did not acknowledge the editor command in time. Read the editor state before retrying.',
    insufficient_scope: 'The pairing does not grant permission for this editor action.',
    editor_not_shared: 'Share the Code editor text when creating a local pairing.',
    editor_not_visible: 'Open the Living or Source tab of the Code workspace.',
    document_changed: 'The visible editor document changed. Read the current document and preview the edit again.',
    revision_conflict: 'The editor text changed. Read the current revision before trying again.',
    approval_mismatch: 'The edit does not match an active preview. Preview the edit again.',
    undo_conflict: 'The editor changed after the last assistant edit. The current text was kept.',
    nothing_to_undo: 'There is no assistant edit to undo for this document.',
    invalid_code: 'The source did not pass the editor checks.',
    user_action_required: 'Click Run mix in the Code editor once to enable audio.',
    run_failed: 'The editor could not run the requested revision.',
    request_conflict: 'The request ID was already used for a different action.',
    draft_pending: 'Wait for the paired tab to acknowledge the pending request.',
} as const;

export type EditorErrorCode = keyof typeof EDITOR_ERRORS;
export const editorErrorCodeSchema = z.enum(Object.keys(EDITOR_ERRORS) as [EditorErrorCode, ...EditorErrorCode[]]);
const failureSchema = z.strictObject({
    ok: z.literal(false),
    error: z.strictObject({
        code: editorErrorCodeSchema,
        message: z.string().max(500),
        diagnostics: z.array(z.string().max(500)).max(20).optional(),
    }),
});

export const editorCommandResultSchema = z.union([
    documentSchema.extend({ ok: z.literal(true), status: z.enum(['applied', 'undone']) }),
    z.strictObject({
        ok: z.literal(true), status: z.literal('running'), playback: playbackSchema,
        levels: z.strictObject({ peakDbfs: z.number(), rmsDbfs: z.number() }).nullable(),
        heard: z.literal('unknown'),
    }),
    z.strictObject({ ok: z.literal(true), status: z.literal('stopped'), playback: playbackSchema }),
    failureSchema,
]);

export type EditorCommand = z.infer<typeof editorCommandSchema>;
export type EditorSnapshot = z.infer<typeof editorSnapshotSchema>;
export type EditorPlayback = z.infer<typeof playbackSchema>;
export type EditorCommandResult = z.infer<typeof editorCommandResultSchema>;
export type EditorFailure = z.infer<typeof failureSchema>;

export function editorError(code: EditorErrorCode, message: string = EDITOR_ERRORS[code], diagnostics?: string[]): EditorFailure {
    return { ok: false, error: { code, message: message.slice(0, 500), ...(diagnostics ? { diagnostics } : {}) } };
}

export function editorTargetError(snapshot: EditorSnapshot, command: EditorCommand) {
    // Stop always works, also when the editor is hidden or the text was edited.
    if (command.action === 'stop') return null;
    if (!snapshot.visible) return editorError('editor_not_visible');
    if (command.room !== snapshot.room || command.documentId !== snapshot.documentId) return editorError('document_changed');
    if (command.expectedRevision !== snapshot.revision || command.sourceHash !== snapshot.sourceHash) return editorError('revision_conflict');
    return null;
}

export type EditorUndoEntry = { revision: number; sourceHash: string };

export function checkEditorUndo(snapshot: EditorUndoEntry, lastEdit?: EditorUndoEntry) {
    if (!lastEdit) return editorError('nothing_to_undo');
    if (snapshot.revision !== lastEdit.revision || snapshot.sourceHash !== lastEdit.sourceHash) return editorError('undo_conflict');
    return null;
}

type ApprovalBinding = {
    sessionId: string;
    room: string;
    documentId: string;
    expectedRevision: number;
    sourceHash: string;
    newSourceHash: string;
};

export function approvalIdFor<T>(binding: ApprovalBinding, digest: (text: string) => T): T {
    return digest(JSON.stringify([binding.sessionId, binding.room, binding.documentId, binding.expectedRevision, binding.sourceHash, binding.newSourceHash]));
}

export async function editorSourceHash(source: string): Promise<string> {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(source));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function normalizeEditorSource(source: string) {
    return source.replace(/\r\n?/g, '\n');
}

type DiffRow = { kind: ' ' | '+' | '-'; text: string };

function diffRows(old: string[], next: string[]): DiffRow[] {
    let prefix = 0;
    while (prefix < old.length && prefix < next.length && old[prefix] === next[prefix]) prefix++;
    let suffix = 0;
    while (suffix < old.length - prefix && suffix < next.length - prefix &&
        old[old.length - 1 - suffix] === next[next.length - 1 - suffix]) suffix++;

    const before = old.slice(prefix, old.length - suffix);
    const after = next.slice(prefix, next.length - suffix);
    const rows: DiffRow[] = old.slice(0, prefix).map((text) => ({ kind: ' ', text }));
    // Bound matching work even when every character is on its own line.
    if ((before.length + 1) * (after.length + 1) <= 250_000) {
        const width = after.length + 1;
        const lengths = new Uint32Array((before.length + 1) * width);
        for (let i = before.length - 1; i >= 0; i--) {
            for (let j = after.length - 1; j >= 0; j--) {
                lengths[i * width + j] = before[i] === after[j] ? 1 + lengths[(i + 1) * width + j + 1]
                    : Math.max(lengths[(i + 1) * width + j], lengths[i * width + j + 1]);
            }
        }
        for (let i = 0, j = 0; i < before.length || j < after.length;) {
            if (i < before.length && j < after.length && before[i] === after[j]) {
                rows.push({ kind: ' ', text: before[i++] });
                j++;
            } else if (i < before.length && (j === after.length || lengths[(i + 1) * width + j] >= lengths[i * width + j + 1])) {
                rows.push({ kind: '-', text: before[i++] });
            } else {
                rows.push({ kind: '+', text: after[j++] });
            }
        }
    } else {
        for (const text of before) rows.push({ kind: '-', text });
        for (const text of after) rows.push({ kind: '+', text });
    }
    for (const text of old.slice(old.length - suffix)) rows.push({ kind: ' ', text });
    return rows;
}

const lines = (source: string) => source.match(/[^\n]*\n|[^\n]+$/g) ?? [];

export function lineDiff(old: string, next: string) {
    if (old.length > EDITOR_SOURCE_LIMIT || next.length > EDITOR_SOURCE_LIMIT) {
        throw new RangeError('Editor diff input exceeds the source limit.');
    }
    const rows = diffRows(lines(old), lines(next));
    const changedLines: { old: { line: number; text: string }[]; new: { line: number; text: string }[] } = { old: [], new: [] };
    let oldLine = 0;
    let newLine = 0;
    let first = rows.length;
    let last = -1;
    for (const [i, row] of rows.entries()) {
        if (row.kind !== '+') oldLine++;
        if (row.kind !== '-') newLine++;
        if (row.kind === ' ') continue;
        first = Math.min(first, i);
        last = i;
        changedLines[row.kind === '-' ? 'old' : 'new'].push({
            line: row.kind === '-' ? oldLine : newLine, text: row.text.replace(/\n$/, ''),
        });
    }
    if (last === -1) return { diff: '', changedLines };
    // One hunk, with up to three lines of context at its outer edges. Keeping
    // intervening context bounds output without ever omitting an approved edit.
    const start = Math.max(0, first - 3);
    const hunk = rows.slice(start, last + 4);
    const oldCount = hunk.filter((row) => row.kind !== '+').length;
    const newCount = hunk.filter((row) => row.kind !== '-').length;
    const diff = [
        '--- a/strudel-code\n+++ b/strudel-code\n',
        '@@ -' + (oldCount ? start + 1 : start) + ',' + oldCount + ' +' + (newCount ? start + 1 : start) + ',' + newCount + ' @@\n',
        ...hunk.map(({ kind, text }) => kind + text + (text.endsWith('\n') ? '' : '\n\\ No newline at end of file\n')),
    ].join('');
    return { diff, changedLines };
}

const ALLOWED_IDENTIFIERS = new Set([...STUDIO_FUNCTION_NAMES, 'mini', 'time', 'true', 'false']);

const MASKED_SYNTAX = new Set(['String', 'LineComment', 'BlockComment', 'Number']);
const FORBIDDEN_CHANGED_SYNTAX = /[=;\x60[\]{}\\]|=>/;
const IDENTIFIER = /[\p{ID_Start}$_][\p{ID_Continue}$\u200c\u200d]*/gu;

/** `x => x.rev()` as an argument. The x stands for the pattern: it takes calls, and nothing calls it. */
const CHANGE = /^\(?\s*([a-z]\w{0,11})\s*\)?\s*=>\s*(?![\s{])/i;

function scanCode(source: string) {
    const tree = javascriptLanguage.parser.parse(source);
    const parts: string[] = [];
    const changes: { input: string; from: number; to: number }[] = [];
    let from = 0;
    let syntaxError = false;
    tree.iterate({
        enter(node) {
            if (node.type.isError) syntaxError = true;
            while (changes.length && changes[changes.length - 1].to <= node.from) changes.pop();
            const parent = node.node.parent;
            if (node.name === 'ArrowFunction' && parent?.name === 'ArgList') {
                const change = CHANGE.exec(source.slice(node.from, node.to));
                if (change) changes.push({ input: change[1], from: node.from, to: node.to });
            }
            // What the music needs besides names and calls: the lists of arrange([4, a], [8, b]), and changes.
            const list = (node.name === '[' || node.name === ']') && parent?.name === 'ArrayExpression';
            const arrow = node.name === 'Arrow' && changes.some(change => change.from === parent?.from);
            const input = /^Variable(?:Name|Definition)$/.test(node.name) && !/^\s*\(/.test(source.slice(node.to))
                && changes.some(change => change.input === source.slice(node.from, node.to));
            if (!list && !arrow && !input && !MASKED_SYNTAX.has(node.name)) return;
            parts.push(source.slice(from, node.from), source.slice(node.from, node.to).replace(/[^\r\n]/g, ' '));
            from = node.to;
            return false;
        },
    });
    parts.push(source.slice(from));
    return { code: parts.join(''), syntaxError };
}

function checkCode(source: string, prior?: string): { ok: boolean; diagnostics: string[] } {
    const invalid = (message: string) => ({ ok: false, diagnostics: [message] });
    if (source.length > EDITOR_SOURCE_LIMIT) return invalid('Editor source must be at most 32,768 characters.');
    if (prior !== undefined && prior.length > EDITOR_SOURCE_LIMIT) return invalid('The current editor source is too large to preview.');
    if (/[\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/.test(source)) {
        return invalid('Editor source contains a hidden line break or direction control.');
    }
    const parsed = scanCode(source);
    if (parsed.syntaxError) return invalid('The editor source contains invalid JavaScript syntax.');
    const syntax = validateVibeCoderSyntax(source);
    if (!syntax.valid) return invalid(syntax.message);
    const unsafe = parsed.code.match(UNSAFE_CODE_PATTERN);
    if (unsafe) return invalid('Blocked non-musical identifier "' + unsafe[0] + '".');

    const codeLines = lines(parsed.code);
    // Compare both literal and parsed text. Moving a comment/string boundary
    // can change executable code even on a line whose raw text stayed the same.
    const markedLines = (raw: string, masked: string[]) => lines(raw).map((line, i) => JSON.stringify([line, masked[i]]));
    const changes = prior === undefined ? codeLines : diffRows(markedLines(prior, lines(scanCode(prior).code)), markedLines(source, codeLines))
        .filter((row) => row.kind === '+').map((row) => (JSON.parse(row.text) as [string, string])[1]);
    for (const code of changes) {
        if (FORBIDDEN_CHANGED_SYNTAX.test(code)) return invalid('An edited line contains syntax outside the supported Strudel expressions.');
        for (const [identifier] of code.matchAll(IDENTIFIER)) {
            if (!ALLOWED_IDENTIFIERS.has(identifier)) {
                return invalid(`Unsupported identifier "${identifier.slice(0, 100)}" on an edited line. ${adviceFor(identifier)}`.trimEnd());
            }
        }
    }
    return { ok: true, diagnostics: [] };
}

export function validateEditorCode(source: string) {
    return checkCode(source);
}

export function checkAssistantEdit(old: string, next: string) {
    return checkCode(next, old);
}
