import type { StudioProject } from './commands';
import type { GardenApplyResult, GardenCandidate, GardenOriginalControlsRequest, GardenTarget } from './gardenComparison';
import { buildGardenSoundReview, editGardenOriginalControls, editGardenSound } from './gardenSoundEdit';

/** One normal Studio history entry. The Playlist and any open review draft have separate ownership. */
export function applyGardenCandidate(project: StudioProject, target: GardenTarget, candidate: GardenCandidate):
    {project: StudioProject; result: GardenApplyResult} {
    const {trackId} = target;
    const before = project.tracks[trackId];
    const edited = editGardenSound(before, target, candidate.timbre);
    if (edited.status === 'review') {
        const patch = buildGardenSoundReview(target, candidate.timbre);
        return {project, result: {status:'review', reason:edited.reason,
            ...(patch.status === 'edited' ? {draft:{originalSource:before, referenceSource:patch.source}} : {})}};
    }
    return commitGardenSound(project, trackId, edited.source);
}

export function applyGardenOriginalControls(project: StudioProject, request: GardenOriginalControlsRequest):
    {project: StudioProject; result: GardenApplyResult} {
    const {target, controls, controlPoint} = request;
    const edited = editGardenOriginalControls(project.tracks[target.trackId], target, controls, controlPoint);
    if (edited.status === 'review') return {project, result:edited};
    return commitGardenSound(project, target.trackId, edited.source);
}

function commitGardenSound(project: StudioProject, trackId: GardenTarget['trackId'], after: string):
    {project: StudioProject; result: GardenApplyResult} {
    const before = project.tracks[trackId];
    if (after === before) return {project, result:{status:'applied', projectRevision:project.revision}};
    const next = {...project, revision:project.revision + 1, tracks:{...project.tracks, [trackId]:after},
        undo:[...project.undo, {trackId, before, after}].slice(-40), redo:[]};
    return {project:next, result:{status:'applied', projectRevision:next.revision}};
}
