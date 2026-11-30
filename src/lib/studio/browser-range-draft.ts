import type { StudioProject } from './commands';
import type { StudioPairingAck } from './browser-pairing-types';
import { hostedPendingRangeDraftSchema, spliceHostedRange, toHostedDiagnostics, type HostedPendingRangeDraft, type HostedRangeDraftRequest } from './hostedLanes';
import { validateStrudelDraft } from './strudelDraft';

export function isHostedBrowserRangeDraft(value: unknown): value is HostedPendingRangeDraft {
    return hostedPendingRangeDraftSchema.safeParse(value).success;
}

type StageRange = (input: Omit<HostedRangeDraftRequest, 'requestId'>) => { ok: true } | { ok: false; error: { code: string } };

/** Re-check the musician's current track, not the relay's snapshot. This port can only stage. */
export function stageHostedBrowserRangeDraft(project: StudioProject, command: HostedPendingRangeDraft, stage: StageRange, now = Date.now()): StudioPairingAck {
    const { requestId, trackId, baseRevision, start, end, expected, replacement } = command;
    const reject = (reason: string): StudioPairingAck => ({ requestId, status: 'rejected', reason });
    if (command.expiresAt <= now) return reject('expired');
    if (baseRevision !== project.revision) return reject('revision_conflict');
    const spliced = spliceHostedRange(project.tracks[trackId], command);
    if (!spliced.ok) return reject(spliced.code);
    const checked = validateStrudelDraft(spliced.source);
    if (!checked.ok) return {
        ...reject('invalid_draft'), diagnostics: toHostedDiagnostics([{ trackId, diagnostics: checked.diagnostics }]),
    };
    if (project.draft || project.multiDraft) return reject('draft_pending');
    // Preserve the range metadata: Apply rechecks this selection and Undo restores the exact source.
    const reply = stage({ trackId, baseRevision, start, end, expected, replacement });
    return reply.ok ? { requestId, status: 'staged' } : reject(reply.error.code);
}
