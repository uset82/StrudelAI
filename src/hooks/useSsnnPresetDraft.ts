import { useCallback, useMemo, useRef, useState } from 'react';
import { createDefaultSSNNState } from '@/lib/ssnn/engine';
import { sanitizeIncomingSsnnConfig } from '@/lib/ssnn/safeConfig';
import { buildStudioSsnnReview, getSsnnSnapshot } from '@/lib/studio/ssnnPlan';
import { readSsnnMatchBrowserSnapshot, runReviewedSsnnMatch } from '@/lib/studio/ssnnMatchBridge';
import type { StudioPairedSsnnPreset, StudioPairingAck } from '@/lib/studio/browser-pairing-types';
import type { SSNNState } from '@/types/ssnn';

type ReadyDraft = Extract<ReturnType<typeof buildStudioSsnnReview>, { ok: true }> & { expiresAt?: number };
type Document = { state: SSNNState; revision: number; soundKey: string };
const soundKey = (state: SSNNState) => JSON.stringify({ ...state, isEnabled: false, specListen: false });

export function useSsnnPresetDraft() {
    const [document, setDocument] = useState<Document>(() => {
        const state = createDefaultSSNNState();
        return { state, revision: 0, soundKey: soundKey(state) };
    });
    const latest = useRef(document);
    const [draft, setDraft] = useState<ReadyDraft | null>(null);
    const pending = useRef(draft);
    const [undo, setUndo] = useState<SSNNState | null>(null);
    const lastApplied = useRef(undo);
    const [notice, setNotice] = useState('');
    const readState = useCallback(() => latest.current.state, []);

    const updateLocal = useCallback((patch: Partial<SSNNState>) => {
        const before = latest.current;
        const state = { ...before.state, ...patch };
        if (!state.isEnabled) state.specListen = false;
        const key = soundKey(state);
        const changed = before.soundKey !== key;
        if (!changed && state.isEnabled === before.state.isEnabled && state.specListen === before.state.specListen) return before;
        const next = { state, revision: before.revision + Number(changed), soundKey: key };
        latest.current = next;
        setDocument(next);
        if (changed && lastApplied.current) {
            lastApplied.current = null;
            setUndo(null);
        }
        return next;
    }, []);

    const stop = useCallback(() => { updateLocal({ isEnabled: false, specListen: false }); }, [updateLocal]);
    const applyIncoming = useCallback((raw: unknown) => { updateLocal(sanitizeIncomingSsnnConfig(raw)); }, [updateLocal]);

    const replaceDraft = useCallback((value: ReadyDraft | null) => {
        pending.current = value;
        setDraft(value);
    }, []);

    const stage = useCallback((raw: unknown, expiresAt?: number) => {
        const candidate = buildStudioSsnnReview(raw, latest.current.state, readSsnnMatchBrowserSnapshot());
        if (!candidate.ok) return candidate;
        if (candidate.plan.baseRevision !== latest.current.revision) return { ok: false as const, message: 'The SSNN settings changed. Read the new revision and prepare the preset again.' };
        if (pending.current?.plan.baseRevision === candidate.plan.baseRevision && JSON.stringify(pending.current.plan) !== JSON.stringify(candidate.plan)) {
            return { ok: false as const, message: 'Apply or discard the current SSNN draft first.' };
        }
        replaceDraft({ ...candidate, expiresAt });
        setNotice(candidate.kind === 'match'
            ? 'Match request ready for review. Confirm it in SSNN.'
            : 'Preset ready for review. Apply to change the SSNN settings.');
        return candidate;
    }, [replaceDraft]);

    const preview = useCallback((input: unknown, withRevision = false) => {
        const plan = withRevision && input && typeof input === 'object' && !Array.isArray(input)
            ? { version: 1, baseRevision: latest.current.revision, ...input } : input;
        const result = stage(plan);
        if (!result.ok) setNotice(result.message);
        return result;
    }, [stage]);

    const stagePaired = useCallback(({ requestId, plan, expiresAt }: StudioPairedSsnnPreset): StudioPairingAck => {
        if (expiresAt <= Date.now()) return { requestId, status: 'rejected', reason: 'The SSNN proposal expired.' };
        const result = stage(plan, expiresAt);
        return result.ok ? { requestId, status: 'staged' } : { requestId, status: 'rejected', reason: result.message.slice(0, 120) };
    }, [stage]);

    const apply = useCallback(() => {
        const review = pending.current;
        const current = latest.current;
        if (!review) return;
        if (review.plan.baseRevision !== current.revision) { setNotice('The SSNN settings changed. Prepare the preset again.'); return; }
        if (review.kind === 'match') {
            if (review.expiresAt !== undefined && review.expiresAt <= Date.now()) {
                replaceDraft(null);
                setNotice('The match request expired. Prepare another request.');
                return;
            }
            const operation = review.plan.operation;
            const start = operation.kind === 'match-start';
            const accepted = runReviewedSsnnMatch(operation.referenceId, start ? operation.options ?? {} : null);
            if (!accepted) { setNotice('The reference or match status changed. Read the current state and try again.'); return; }
            replaceDraft(null);
            setNotice(start ? 'Matching the selected reference.' : 'Match cancelled.');
            return;
        }
        if (current.state.isEnabled) { setNotice('Stop SSNN before applying a preset.'); return; }
        const resolved = buildStudioSsnnReview(review.plan, current.state, readSsnnMatchBrowserSnapshot());
        if (!resolved.ok) { setNotice(resolved.message); return; }
        if (resolved.kind !== 'preset') return;
        const { preset } = resolved;
        const { revision } = updateLocal({ ...preset.state, activePreset: preset.id, presetName: preset.name, isEnabled: false, specListen: false });
        if (revision !== current.revision) { lastApplied.current = current.state; setUndo(current.state); }
        replaceDraft(null);
        setNotice(`${preset.name} applied. SSNN is still stopped.`);
    }, [replaceDraft, updateLocal]);

    const discard = useCallback(() => { replaceDraft(null); setNotice('Preset draft discarded.'); }, [replaceDraft]);
    const undoLast = useCallback(() => {
        if (!lastApplied.current || latest.current.state.isEnabled) return;
        updateLocal({ ...lastApplied.current, isEnabled: false, specListen: false });
        setNotice('Restored the previous preset. SSNN is still stopped.');
    }, [updateLocal]);

    const snapshot = useMemo(() => getSsnnSnapshot(document.state, document.revision), [document]);
    return {
        state: document.state, snapshot, readState, updateLocal, stop, applyIncoming, stagePaired, preview,
        controls: { currentName: document.state.presetName, enabled: document.state.isEnabled, revision: document.revision,
            draft,
            notice, canUndo: undo !== null, preview, apply, discard, undoLast },
    };
}
