import { useCallback, useEffect, useRef, useState } from 'react';
import { applyStudioMixerOperations, getMixerSnapshot, mixerPlanSchema, type StudioMixerOperation, type StudioMixerPlan, type StudioMixerSnapshot } from '@/lib/studio/mixerPlan';
import type { StudioPairedMixerEdit, StudioPairingAck } from '@/lib/studio/browser-pairing-types';
import type { InstrumentType, SonicSessionState } from '@/types/sonic';

const roles: InstrumentType[] = ['drums', 'bass', 'melody', 'voice', 'fx'];
type Draft = { plan: StudioMixerPlan; changes: string[] };
type Review = { ok: true; draft: Draft; original: SonicSessionState; result: SonicSessionState } | { ok: false; message: string };

const percentage = (value: number) => `${Math.round(value * 100)}%`;
const onOff = (value: boolean) => value ? 'on' : 'off';

function describeChanges(before: StudioMixerSnapshot, after: StudioMixerSnapshot) {
    const changes: string[] = [];
    if (before.bpm !== after.bpm) changes.push(`Tempo: ${before.bpm} → ${after.bpm} BPM`);
    for (const id of roles) {
        const a = before.tracks[id];
        const b = after.tracks[id];
        if (a.gain !== b.gain) changes.push(`${id} gain: ${percentage(a.gain)} → ${percentage(b.gain)}`);
        if (a.muted !== b.muted) changes.push(`${id} mute: ${onOff(a.muted)} → ${onOff(b.muted)}`);
        if (a.solo !== b.solo) changes.push(`${id} solo: ${onOff(a.solo)} → ${onOff(b.solo)}`);
        const effects = Object.keys(a.fx) as (keyof typeof a.fx)[];
        for (const fx of effects) if (a.fx[fx] !== b.fx[fx]) changes.push(`${id} ${fx}: ${percentage(a.fx[fx])} → ${percentage(b.fx[fx])}`);
    }
    return changes;
}

export function useMixerDraft(state: SonicSessionState | null, readState: () => SonicSessionState, commit: (next: SonicSessionState, atBarBoundary?: boolean) => void) {
    const [draft, setDraft] = useState<Draft | null>(null);
    const currentDraft = useRef<Draft | null>(null);
    const [undo, setUndo] = useState<{ before: SonicSessionState; revision: number } | null>(null);
    const undoSlot = useRef(undo);
    const [notice, setNotice] = useState('');
    const observation = useRef<{ key?: string; revision: number; snapshot?: StudioMixerSnapshot }>({ revision: 0 });
    const [snapshot, setSnapshot] = useState<StudioMixerSnapshot | undefined>();

    const observe = useCallback((value: SonicSessionState) => {
        const projection = getMixerSnapshot(value, 0);
        const key = projection ? JSON.stringify(projection) : 'unavailable';
        const previous = observation.current;
        if (previous.key === key) return previous.snapshot;
        const revision = previous.revision + (previous.key === undefined ? 0 : 1);
        const next = projection ? { ...projection, revision } : undefined;
        observation.current = { key, revision, snapshot: next };
        setSnapshot(next);
        if (undoSlot.current && undoSlot.current.revision !== revision) { undoSlot.current = null; setUndo(null); }
        return next;
    }, []);

    useEffect(() => {
        // External song/room changes publish after the committed React state
        // has synchronized to the authoritative session ref.
        let cancelled = false;
        queueMicrotask(() => { if (!cancelled) observe(readState()); });
        return () => { cancelled = true; };
    }, [observe, readState, state]);

    const replaceDraft = useCallback((next: Draft | null) => { currentDraft.current = next; setDraft(next); }, []);

    const review = useCallback((raw: unknown, withRevision: boolean): Review => {
        const original = readState();
        const before = observe(original);
        if (!before) return { ok: false, message: 'The current mixer settings are unavailable.' };
        const input = withRevision && raw && typeof raw === 'object' && !Array.isArray(raw)
            ? { version: 1, baseRevision: before.revision, ...raw } : raw;
        const parsed = mixerPlanSchema.safeParse(input);
        if (!parsed.success) return { ok: false, message: 'Use a version 1 mixer plan with up to 12 bounded tempo, gain, mute, solo or FX edits.' };
        const plan = parsed.data;
        if (plan.baseRevision !== before.revision) return { ok: false, message: 'The mixer changed. Read its current revision and prepare a fresh draft.' };
        const result = applyStudioMixerOperations(original, plan.operations);
        const after = getMixerSnapshot(result, before.revision);
        if (!after) return { ok: false, message: 'This draft would leave the mixer in an unsupported state.' };
        const changes = describeChanges(before, after);
        if (!changes.length) return { ok: false, message: 'This draft would not change the mixer.' };
        return { ok: true, draft: { plan, changes }, original, result };
    }, [observe, readState]);

    const stage = useCallback((raw: unknown, withRevision = false) => {
        const result = review(raw, withRevision);
        if (!result.ok) { setNotice(result.message); return result; }
        const open = currentDraft.current;
        if (open?.plan.baseRevision === result.draft.plan.baseRevision && JSON.stringify(open.plan) !== JSON.stringify(result.draft.plan)) {
            const message = 'Apply or discard the open mixer draft before preparing another.';
            setNotice(message); return { ok: false as const, message };
        }
        replaceDraft(result.draft);
        setNotice('Mixer draft ready. No settings, code or playback have changed.');
        return { ok: true as const, changes: result.draft.changes.length };
    }, [replaceDraft, review]);

    const stagePaired = useCallback(({ requestId, plan, expiresAt }: StudioPairedMixerEdit): StudioPairingAck => {
        if (Date.now() >= expiresAt) return { requestId, status: 'rejected', reason: 'The mixer proposal expired.' };
        const result = stage(plan);
        return result.ok ? { requestId, status: 'staged' } : { requestId, status: 'rejected', reason: result.message.slice(0, 120) };
    }, [stage]);

    const apply = useCallback(() => {
        const pending = currentDraft.current;
        if (!pending) return;
        const result = review(pending.plan, false);
        if (!result.ok) { setNotice(result.message); return; }
        commit(result.result);
        const changed = observe(result.result);
        if (changed) { const entry = { before: result.original, revision: changed.revision }; undoSlot.current = entry; setUndo(entry); }
        replaceDraft(null);
        setNotice('Mixer settings applied. Track code and transport are unchanged.');
    }, [commit, observe, replaceDraft, review]);

    const undoLastEdit = useCallback(() => {
        const current = readState();
        const latest = observe(current);
        const entry = undoSlot.current;
        if (!entry || latest?.revision !== entry.revision) return;
        const tracks = { ...current.tracks };
        for (const id of roles) {
            const { volume, muted, solo, fx } = entry.before.tracks[id];
            tracks[id] = { ...tracks[id], volume, muted, solo, fx };
        }
        const restored = { ...current, bpm: entry.before.bpm, tracks };
        commit(restored);
        observe(restored);
        setNotice('Mixer settings restored without changing code or transport.');
    }, [commit, observe, readState]);

    const edit = useCallback((operation: StudioMixerOperation | ((state: SonicSessionState) => StudioMixerOperation)) => {
        const current = readState();
        const op = typeof operation === 'function' ? operation(current) : operation;
        const parsed = mixerPlanSchema.shape.operations.safeParse([op]);
        if (!parsed.success) return;
        const result = applyStudioMixerOperations(current, parsed.data);
        if (result === current) return;
        commit(result, false); observe(result);
    }, [commit, observe, readState]);

    const discard = useCallback(() => { replaceDraft(null); setNotice('Mixer draft discarded.'); }, [replaceDraft]);
    return { snapshot, stage, stagePaired, edit, controls: { snapshot, draft, notice, canUndo: !!undo, stage, apply, discard, undoLastEdit } };
}
