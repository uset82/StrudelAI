import { useCallback, useMemo, useRef, useState } from 'react';
import { getArrangementSnapshot, previewArrangementPlan, type StudioArrangementPlan } from '@/lib/studio/arrangementPlan';
import type { ArrangementAgentPatch, RhythmReport } from '@/lib/studio/arrangeChatPlan';
import { applyAgentArrangementPatch } from '@/lib/arrangement/sessionSync';
import type { StudioPairedArrangementDraft, StudioPairingAck } from '@/lib/studio/browser-pairing-types';
import type { ArrangementState, SonicSessionState } from '@/types/sonic';

type Timeline = { arrangement: ArrangementState; revision: number };
type Draft = { plan: StudioArrangementPlan; summary: string; sourceChange?: { before: string; after: string } };

function sameTimeline(a: ArrangementState, b: ArrangementState) {
    return a.groups === b.groups && a.markers === b.markers && a.bpm === b.bpm && a.scale === b.scale
        && a.totalBars === b.totalBars && a.loopStart === b.loopStart && a.loopEnd === b.loopEnd && a.loopEnabled === b.loopEnabled
        && a.timeSignature.beats === b.timeSignature.beats && a.timeSignature.noteValue === b.timeSignature.noteValue;
}

export function useArrangementDraft(createArrangement: () => ArrangementState) {
    const [timeline, setTimeline] = useState<Timeline>(() => ({ arrangement: createArrangement(), revision: 0 }));
    const [draft, setDraft] = useState<Draft | null>(null);
    const [feedback, setFeedback] = useState('');
    const [undo, setUndo] = useState<Timeline | null>(null);
    // Owner polling returns a synchronous acknowledgment. Update refs in event
    // handlers so a second command cannot consume an older rendered revision.
    const current = useRef(timeline);
    const pending = useRef(draft);
    const undoSlot = useRef(undo);

    const updateArrangement = useCallback((arrangement: ArrangementState) => {
        const previous = current.current;
        if (previous.arrangement === arrangement) return;
        const revision = sameTimeline(previous.arrangement, arrangement) ? previous.revision : previous.revision + 1;
        const next = { arrangement, revision };
        current.current = next;
        setTimeline(next);
        if (revision !== previous.revision && undoSlot.current) {
            undoSlot.current = null;
            setUndo(null);
        }
    }, []);

    const replaceDraft = useCallback((next: Draft | null) => {
        pending.current = next;
        setDraft(next);
    }, []);

    const stage = useCallback((raw: unknown) => {
        const { arrangement, revision } = current.current;
        const review = previewArrangementPlan(arrangement, revision, raw);
        if (!review.ok) return review;
        if (pending.current?.plan.baseRevision === revision) return { ok: false as const, message: 'Apply or discard the open arrangement draft first.' };
        replaceDraft({ plan: review.plan, summary: review.summary, sourceChange: review.sourceChange });
        setFeedback('Draft ready for review. The timeline and playback are unchanged.');
        return { ok: true as const };
    }, [replaceDraft]);

    const previewJson = useCallback((json: string) => {
        let input: unknown;
        try {
            if (json.length > 4096) throw new Error('Plan is too large');
            input = JSON.parse(json) as unknown;
        } catch {
            setFeedback('Paste a valid arrangement plan JSON object (up to 4,096 characters).');
            return false;
        }
        const result = stage(input);
        if (!result.ok) setFeedback(result.message);
        return result.ok;
    }, [stage]);

    const stageFromChat = useCallback((json: string) => {
        let command: unknown;
        try {
            if (json.length > 4096) throw new Error('Command is too large');
            command = JSON.parse(json) as unknown;
        } catch {
            return 'After /arrange, paste an edit as JSON. For example: {"type":"add_marker","markerId":"intro","name":"Intro","bar":0}. Bars in commands start at 0.';
        }
        const result = stage({ version: 1, baseRevision: current.current.revision, command });
        return result.ok ? 'The draft is ready in Arrange → Arrangement drafts. The timeline and playback are unchanged.' : result.message;
    }, [stage]);

    const stagePairedArrangement = useCallback(({ requestId, plan, expiresAt }: StudioPairedArrangementDraft): StudioPairingAck => {
        if (expiresAt <= Date.now()) return { requestId, status: 'rejected', reason: 'The IDE arrangement plan expired.' };
        const result = stage(plan);
        return result.ok ? { requestId, status: 'staged' } : { requestId, status: 'rejected', reason: result.message.slice(0, 120) };
    }, [stage]);

    const apply = useCallback(() => {
        const active = pending.current;
        if (!active) return;
        const before = current.current;
        if (before.arrangement.isPlaying) { setFeedback('Pause Arrange before applying the draft.'); return; }
        const review = previewArrangementPlan(before.arrangement, before.revision, active.plan);
        if (!review.ok) { setFeedback(review.message); return; }
        updateArrangement(review.next);
        const entry = { arrangement: before.arrangement, revision: current.current.revision };
        undoSlot.current = entry;
        setUndo(entry);
        replaceDraft(null);
        setFeedback('Arrangement edit applied. Playback is unchanged.');
    }, [replaceDraft, updateArrangement]);

    const discard = useCallback(() => {
        if (!pending.current) return;
        replaceDraft(null);
        setFeedback('Arrangement draft discarded.');
    }, [replaceDraft]);

    const undoLastEdit = useCallback(() => {
        const entry = undoSlot.current;
        const now = current.current;
        if (!entry || entry.revision !== now.revision) return;
        if (now.arrangement.isPlaying) { setFeedback('Pause Arrange before undoing the edit.'); return; }
        updateArrangement({ ...entry.arrangement, currentBar: now.arrangement.currentBar, isPlaying: false });
        setFeedback('Arrangement edit undone. Playback is unchanged.');
    }, [updateArrangement]);

    const applyAgentPatch = useCallback((
        sessionState: SonicSessionState | null,
        patch: ArrangementAgentPatch,
        rhythmReport?: RhythmReport | null,
    ) => {
        const before = current.current.arrangement;
        const applied = applyAgentArrangementPatch(before, sessionState, patch, rhythmReport);
        if (applied.changed) {
            updateArrangement(applied.arrangement);
        }
        return {
            changed: applied.changed,
            before,
            after: applied.arrangement,
            updatedClipIds: applied.updatedClipIds,
            updatedLaneIds: applied.updatedLaneIds,
        };
    }, [updateArrangement]);

    const snapshot = useMemo(() => getArrangementSnapshot(timeline.arrangement, timeline.revision), [timeline]);
    return {
        arrangement: timeline.arrangement, updateArrangement, applyAgentPatch, stagePairedArrangement, stageFromChat, snapshot,
        controls: { revision: timeline.revision, isPlaying: timeline.arrangement.isPlaying, draft, feedback, canUndo: undo !== null,
            previewJson, apply, discard, undoLastEdit },
    };
}
