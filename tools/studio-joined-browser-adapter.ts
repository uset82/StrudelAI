import { parseStudioProject, STUDIO_TRACKS, type StudioDraft, type StudioProject } from '../src/lib/studio/commands';
import { validateStrudelDraft } from '../src/lib/studio/strudelDraft';
import type { JoinedBassBrowser, JoinedBassDraft } from './test-studio-joined-bass';

type BassReview = Readonly<Pick<StudioDraft, 'id' | 'source' | 'baseRevision'> & { trackId: 'bass' }>;

export type JoinedBassBrowserControl =
    | Readonly<{ label: 'Apply draft'; revision: number; draft: BassReview }>
    | Readonly<{ label: 'Undo'; revision: number }>;

/** UI driver for a fresh, stopped, disposable local tab. This adapter grants no pairing or browser privileges. */
export interface JoinedBassBrowserHarness {
    /** Only a driver which created the isolated fixture may attest to this; never attach to an active musical tab. */
    readonly isolatedFixture: true;
    /** Click `Export snapshot` in `Track drafts in Code` and parse the newly downloaded JSON. */
    exportSnapshot(signal: AbortSignal): Promise<unknown>;
    /** Recheck the currently visible revision, matching bass textarea for Apply, and enabled button immediately
     * before one native activation in `Track drafts in Code`. The draft ID is from export, not shown in the DOM.
     * Wait for the visible revision to advance before resolving. Honor cancellation; do not retry a click.
     */
    clickCodeControl(control: JoinedBassBrowserControl, signal: AbortSignal): Promise<void>;
}

type Snapshot = Pick<StudioProject, 'revision' | 'tracks'>;

function sameProject(a: Snapshot, b: Snapshot) {
    return a.revision === b.revision && STUDIO_TRACKS.every(track => a.tracks[track] === b.tracks[track]);
}

function toSnapshot(project: StudioProject): Snapshot {
    return { revision: project.revision, tracks: { ...project.tracks } };
}

function visibleBassDraft(project: StudioProject): BassReview | null {
    const draft = project.draft;
    if (!draft || draft.trackId !== 'bass' || draft.baseRevision !== project.revision || draft.diagnostics.length !== 0) return null;
    return { id: draft.id, baseRevision: draft.baseRevision, trackId: 'bass', source: draft.source };
}

function matchesDraft(a: BassReview, b: Pick<JoinedBassDraft, 'trackId' | 'baseRevision' | 'source'>) {
    return a.trackId === b.trackId && a.baseRevision === b.baseRevision && a.source === b.source;
}

/** Takes real portable exports as evidence; neither the IDE nor this adapter can apply by mutating browser state. */
export function createJoinedBassBrowserAdapter(harness: JoinedBassBrowserHarness): JoinedBassBrowser {
    if (harness.isolatedFixture !== true) throw new Error('A disposable Studio browser fixture is required.');

    let baseline: Snapshot | undefined;
    let reviewed: BassReview | undefined;
    let approved: Snapshot | undefined;
    let appliedAttempted = false;
    let undoneAttempted = false;
    let busy = false;

    async function withOperation<T>(signal: AbortSignal, action: () => Promise<T>): Promise<T> {
        signal.throwIfAborted();
        if (busy) throw new Error('Finish the current browser fixture operation first.');
        busy = true;
        try {
            return await action();
        } finally {
            busy = false;
        }
    }

    async function readExport(signal: AbortSignal) {
        signal.throwIfAborted();
        const raw = await harness.exportSnapshot(signal);
        signal.throwIfAborted();
        let project: StudioProject;
        try {
            project = parseStudioProject(raw);
        } catch {
            throw new Error('The Code panel did not export a valid Studio snapshot.');
        }
        if (project.undo.length || project.redo.length || project.receipts.length) {
            throw new Error('The Code panel must export a portable Studio snapshot.');
        }
        return project;
    }

    return {
        readProject: signal => withOperation(signal, async () => {
            const exported = await readExport(signal);
            if (!baseline) {
                if (exported.draft) throw new Error('Start this acceptance check without a pre-existing draft.');
                baseline = toSnapshot(exported);
            }
            return toSnapshot(exported);
        }),
        readReviewedDraft: signal => withOperation(signal, async () => {
            if (!baseline || appliedAttempted) throw new Error('Read the initial fixture before reviewing a bass draft.');
            const exported = await readExport(signal);
            const draft = visibleBassDraft(exported);
            reviewed = draft && sameProject(baseline, exported) ? draft : undefined;
            if (!reviewed) return null;
            return { trackId: reviewed.trackId, baseRevision: reviewed.baseRevision, source: reviewed.source };
        }),
        approveReviewedDraft: (proposal, signal) => withOperation(signal, async () => {
            if (!baseline || !reviewed || appliedAttempted || !matchesDraft(reviewed, proposal)) {
                throw new Error('Approval requires the matching reviewed bass draft and no prior Apply attempt.');
            }
            const exported = await readExport(signal);
            const draft = visibleBassDraft(exported);
            if (!draft || draft.id !== reviewed.id || !matchesDraft(draft, proposal) || !sameProject(exported, baseline)) {
                throw new Error('The reviewed bass draft or its underlying project changed before approval.');
            }
            const validated = validateStrudelDraft(draft.source);
            const bass = validated.ok ? `expr:${validated.code}` : null;
            if (bass === null || bass === baseline.tracks.bass || baseline.revision > Number.MAX_SAFE_INTEGER - 2) {
                throw new Error('The fixture needs a valid changed bass and room for Apply and Undo revisions.');
            }
            const expected = { revision: baseline.revision + 1, tracks: { ...baseline.tracks, bass } };
            signal.throwIfAborted();
            appliedAttempted = true;
            await harness.clickCodeControl({ label: 'Apply draft', revision: exported.revision, draft }, signal);
            signal.throwIfAborted();
            approved = expected;
        }),
        undoBassEdit: (appliedRevision, signal) => withOperation(signal, async () => {
            if (!approved || undoneAttempted || appliedRevision !== approved.revision) {
                throw new Error('Undo is only available once at the revision created by Apply.');
            }
            const exported = await readExport(signal);
            if (exported.draft || !sameProject(exported, approved)) {
                throw new Error('The project no longer contains exactly the approved bass edit.');
            }
            signal.throwIfAborted();
            undoneAttempted = true;
            await harness.clickCodeControl({ label: 'Undo', revision: exported.revision }, signal);
            signal.throwIfAborted();
        }),
    };
}
