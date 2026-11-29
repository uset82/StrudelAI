import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { STUDIO_TRACKS, type StudioTrack } from '../src/lib/studio/commands';
import { validateStrudelDraft } from '../src/lib/studio/strudelDraft';

export type JoinedBassDraft = Readonly<{ requestId: string; trackId: 'bass'; baseRevision: number; source: string }>;

/** Adapt an already paired HTTP or IDE/MCP client. Return the `ok/result` envelope, parsed from the transport. */
export interface JoinedBassClient {
    readProject(signal: AbortSignal): Promise<unknown>;
    proposeDraft(draft: JoinedBassDraft, signal: AbortSignal): Promise<unknown>;
    readDraftStatus(requestId: string, signal: AbortSignal): Promise<unknown>;
}

/** These operations belong to the browser, never the IDE. Use an isolated fixture project. */
export interface JoinedBassBrowser {
    /** Return an unwrapped { revision, tracks } snapshot, e.g. from Code's Export snapshot. */
    readProject(signal: AbortSignal): Promise<unknown>;
    /** Read the draft visible for review: { trackId, source, baseRevision }. Do not stage it here. */
    readReviewedDraft(signal: AbortSignal): Promise<unknown>;
    /** In the browser, confirm the same draft is still selected and press Apply draft once. */
    approveReviewedDraft(draft: JoinedBassDraft, signal: AbortSignal): Promise<void>;
    /** In the browser, confirm the revision and press Undo once. */
    undoBassEdit(appliedRevision: number, signal: AbortSignal): Promise<void>;
}

const failureMessages = {
    invalid_options: 'Use a positive bounded deadline and poll interval.',
    adapter_failed: 'An adapter operation failed. Check the configured fixture pairing and browser.',
    timeout: 'The joint check reached its deadline before the current phase finished.',
    invalid_response: 'An adapter returned an unexpected snapshot, draft, or status envelope.',
    client_rejected: 'The paired client or server rejected an operation expected to succeed.',
    fixture_invalid: 'Use a fresh, isolated project with a different bass source and room for two revisions.',
    initial_mismatch: 'The IDE and browser did not start with the same five tracks and revision.',
    wrong_initial_status: 'A newly proposed draft must start pending.',
    draft_rejected: 'The browser rejected the proposal; nothing was approved by the check.',
    draft_expired: 'The proposal expired before local approval.',
    not_staged: 'The browser acknowledged staging without the matching draft visible for review.',
    premature_edit: 'A proposal or staging changed a track or revision before browser approval.',
    wrong_apply: 'Apply must store the proposed bass, preserve all four other tracks, and advance one revision.',
    wrong_undo: 'Undo must restore all five original tracks and advance one revision.',
    wrong_applied_readout: 'The client did not report false before Apply and true after the approved revision was published.',
    publication_mismatch: 'The paired client did not report the same snapshot as the browser.',
} as const;

export type JoinedBassPhase = 'read' | 'propose' | 'review' | 'approve' | 'publish_apply' | 'undo' | 'publish_undo';
export type JoinedBassReport =
    | { ok: true; revisions: { before: number; approved: number; undone: number }; tracksCompared: 5 }
    | { ok: false; phase: JoinedBassPhase; code: keyof typeof failureMessages; message: string };

class ScenarioFailure extends Error {
    constructor(readonly code: keyof typeof failureMessages) {
        super(failureMessages[code]);
    }
}

function fail(code: keyof typeof failureMessages): never {
    throw new ScenarioFailure(code);
}

type Snapshot = { revision: number; tracks: Record<StudioTrack, string> };
type DraftStatus = 'pending' | 'staged' | 'rejected' | 'expired';

function isRecord(input: unknown): input is Record<string, unknown> {
    return typeof input === 'object' && input !== null && !Array.isArray(input);
}

function unwrap(input: unknown) {
    if (!isRecord(input)) fail('invalid_response');
    if (input.ok === false) fail('client_rejected');
    if (input.ok !== true || !isRecord(input.result)) fail('invalid_response');
    return input.result;
}

function readSnapshot(input: unknown): Snapshot {
    if (!isRecord(input) || typeof input.revision !== 'number' || !Number.isSafeInteger(input.revision) || input.revision < 0) fail('invalid_response');
    const tracks = input.tracks;
    if (!isRecord(tracks) || Object.keys(tracks).length !== STUDIO_TRACKS.length) fail('invalid_response');
    const copy = {} as Snapshot['tracks'];
    for (const track of STUDIO_TRACKS) {
        const source = tracks[track];
        if (typeof source !== 'string') fail('invalid_response');
        copy[track] = source;
    }
    return { revision: input.revision, tracks: copy };
}

function sameSnapshot(a: Snapshot, b: Snapshot) {
    return a.revision === b.revision && STUDIO_TRACKS.every(track => a.tracks[track] === b.tracks[track]);
}

function readStatus(input: unknown, expectedId: string): DraftStatus {
    const { requestId, status } = unwrap(input);
    if (requestId !== expectedId) fail('invalid_response');
    if (status === 'pending' || status === 'staged' || status === 'rejected' || status === 'expired') return status;
    fail('invalid_response');
}

function verifyStillReviewable(status: DraftStatus) {
    if (status === 'rejected') fail('draft_rejected');
    if (status === 'expired') fail('draft_expired');
}

async function invoke<T>(signal: AbortSignal, action: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (signal.aborted) fail('timeout');
    let onAbort!: () => void;
    const aborted = new Promise<never>((_, reject) => {
        onAbort = () => reject(new ScenarioFailure('timeout'));
        signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
        return await Promise.race([action(signal), aborted]);
    } catch {
        // Adapter failures may contain request URLs, provider replies, or secrets.
        fail(signal.aborted ? 'timeout' : 'adapter_failed');
    } finally {
        signal.removeEventListener('abort', onAbort);
    }
}

/** Run once per transport against a fresh, stopped test project, not a musician's active session.
 * The adapters must honor the signal and perform only the described operations.
 * This check does not connect to a server, log responses, or grant browser privileges itself.
 */
export async function runJoinedBassAcceptance(options: {
    client: JoinedBassClient;
    browser: JoinedBassBrowser;
    /** Optional client-derived evidence; never read `applied` from the raw HTTP receipt. */
    readApplied?: (requestId: string, signal: AbortSignal) => Promise<unknown>;
    timeoutMs?: number;
    pollIntervalMs?: number;
}): Promise<JoinedBassReport> {
    const { client, browser, readApplied, timeoutMs = 30_000, pollIntervalMs = 150 } = options;
    let phase: JoinedBassPhase = 'read';
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    const { signal } = controller;
    const ideSnapshot = async () => readSnapshot(unwrap(await invoke(signal, s => client.readProject(s))));
    const browserSnapshot = async () => readSnapshot(await invoke(signal, s => browser.readProject(s)));
    const waitForPublication = async (expected: Snapshot) => {
        for (;;) {
            const current = await ideSnapshot();
            if (current.revision < expected.revision) {
                await sleep(pollIntervalMs, undefined, { signal });
                continue;
            }
            if (!sameSnapshot(current, expected)) fail('publication_mismatch');
            return;
        }
    };
    try {
        if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000 ||
            !Number.isSafeInteger(pollIntervalMs) || pollIntervalMs < 1 || pollIntervalMs > 5_000) fail('invalid_options');
        timeout = setTimeout(() => controller.abort(), timeoutMs);
        const before = await ideSnapshot();
        if (!sameSnapshot(before, await browserSnapshot())) fail('initial_mismatch');
        const source = 'note("e2 g2").s("triangle")';
        const checked = validateStrudelDraft(source);
        if (!checked.ok || before.revision > Number.MAX_SAFE_INTEGER - 2) fail('fixture_invalid');
        const expectedBass = `expr:${checked.code}`;
        if (before.tracks.bass === expectedBass) fail('fixture_invalid');

        phase = 'propose';
        const proposal: JoinedBassDraft = Object.freeze({ requestId: `joined-bass-${randomUUID()}`, trackId: 'bass', baseRevision: before.revision, source });
        if (readStatus(await invoke(signal, s => client.proposeDraft(proposal, s)), proposal.requestId) !== 'pending') fail('wrong_initial_status');
        const retry = readStatus(await invoke(signal, s => client.proposeDraft(proposal, s)), proposal.requestId);
        verifyStillReviewable(retry);

        phase = 'review';
        for (;;) {
            const status = readStatus(await invoke(signal, s => client.readDraftStatus(proposal.requestId, s)), proposal.requestId);
            verifyStillReviewable(status);
            if (status === 'staged') break;
            await sleep(pollIntervalMs, undefined, { signal });
        }
        if (!sameSnapshot(before, await browserSnapshot()) || !sameSnapshot(before, await ideSnapshot())) fail('premature_edit');
        const draft = await invoke(signal, s => browser.readReviewedDraft(s));
        if (!isRecord(draft) || draft.trackId !== 'bass' || draft.baseRevision !== proposal.baseRevision || draft.source !== source) fail('not_staged');
        if (readApplied && await invoke(signal, s => readApplied(proposal.requestId, s)) !== false) fail('wrong_applied_readout');

        phase = 'approve';
        await invoke(signal, s => browser.approveReviewedDraft(proposal, s));
        const applied: Snapshot = { revision: before.revision + 1, tracks: { ...before.tracks, bass: expectedBass } };
        if (!sameSnapshot(applied, await browserSnapshot())) fail('wrong_apply');
        phase = 'publish_apply';
        await waitForPublication(applied);
        if (readApplied && await invoke(signal, s => readApplied(proposal.requestId, s)) !== true) fail('wrong_applied_readout');

        phase = 'undo';
        await invoke(signal, s => browser.undoBassEdit(applied.revision, s));
        const undone: Snapshot = { revision: applied.revision + 1, tracks: before.tracks };
        if (!sameSnapshot(undone, await browserSnapshot())) fail('wrong_undo');
        phase = 'publish_undo';
        await waitForPublication(undone);

        return { ok: true, revisions: { before: before.revision, approved: applied.revision, undone: undone.revision }, tracksCompared: 5 };
    } catch (error) {
        const code = error instanceof ScenarioFailure ? error.code : signal.aborted ? 'timeout' : 'adapter_failed';
        return { ok: false, phase, code, message: failureMessages[code] };
    } finally {
        clearTimeout(timeout);
        controller.abort();
    }
}
