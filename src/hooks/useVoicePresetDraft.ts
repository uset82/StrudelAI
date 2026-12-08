import { useCallback, useMemo, useRef, useState } from 'react';
import { DEFAULT_EFFECT_SETTINGS, type VoiceEffectSettings, type VoiceStyle } from '@/lib/voice-synthesizer/types';
import { buildStudioVoicePreset, getVoiceSnapshot, type StudioVoiceAmbience } from '@/lib/studio/voicePlan';
import type { StudioPairedVoicePreset, StudioPairingAck } from '@/lib/studio/browser-pairing-types';

type Document = { presetId: VoiceStyle; effects: VoiceEffectSettings; revision: number; ambience?: StudioVoiceAmbience };
type Draft = Extract<ReturnType<typeof buildStudioVoicePreset>, { ok: true }>;

export function useVoicePresetDraft() {
    const [document, setDocument] = useState<Document>({ presetId: 'neutral', effects: { ...DEFAULT_EFFECT_SETTINGS }, revision: 0 });
    const latest = useRef(document);
    const [draft, setDraft] = useState<Draft | null>(null);
    const pending = useRef(draft);
    const [notice, setNotice] = useState('');
    const [undo, setUndo] = useState<Document | null>(null);
    const undoSlot = useRef(undo);

    const update = useCallback((presetId: VoiceStyle, effects: VoiceEffectSettings, ambience: StudioVoiceAmbience | undefined) => {
        const before = latest.current;
        if (before.presetId === presetId && before.ambience?.type === ambience?.type && before.ambience?.volume === ambience?.volume
            && Object.keys(before.effects).every(key => before.effects[key as keyof VoiceEffectSettings] === effects[key as keyof VoiceEffectSettings])) return false;
        const next = { presetId, effects, ambience, revision: before.revision + 1 };
        latest.current = next;
        setDocument(next);
        undoSlot.current = null;
        setUndo(null);
        return true;
    }, []);

    const changeEffect = useCallback((key: keyof VoiceEffectSettings, value: number) => {
        const document = latest.current;
        if (Number.isFinite(value)) update(document.presetId, { ...document.effects, [key]: value }, document.ambience);
    }, [update]);

    const replace = useCallback((draft: Draft | null) => { pending.current = draft; setDraft(draft); }, []);

    const stage = useCallback((raw: unknown, fromWorkspace = false) => {
        const input = fromWorkspace && raw && typeof raw === 'object' && !Array.isArray(raw)
            ? { version: 1, baseRevision: latest.current.revision, ...raw } : raw;
        const result = buildStudioVoicePreset(input);
        if (!result.ok) { setNotice(result.message); return result; }
        if (result.plan.baseRevision !== latest.current.revision) {
            const message = 'The voice settings changed. Read the current revision and prepare a fresh draft.';
            setNotice(message);
            return { ok: false as const, message };
        }
        if (pending.current?.plan.baseRevision === result.plan.baseRevision && JSON.stringify(pending.current.plan) !== JSON.stringify(result.plan)) {
            const message = 'Apply or discard the open voice draft before preparing another.';
            setNotice(message);
            return { ok: false as const, message };
        }
        replace(result);
        setNotice('Draft ready for review. The applied effects and audio are unchanged.');
        return result;
    }, [replace]);

    const stagePaired = useCallback(({ requestId, plan, expiresAt }: StudioPairedVoicePreset): StudioPairingAck => {
        if (expiresAt <= Date.now()) return { requestId, status: 'rejected', reason: 'The voice proposal expired.' };
        const result = stage(plan);
        return result.ok ? { requestId, status: 'staged' } : { requestId, status: 'rejected', reason: result.message.slice(0, 120) };
    }, [stage]);

    const apply = useCallback(() => {
        const selected = pending.current;
        if (!selected) return;
        const before = latest.current;
        const result = buildStudioVoicePreset(selected.plan);
        if (!result.ok || result.plan.baseRevision !== before.revision) {
            setNotice('The voice settings changed. Prepare a fresh draft.'); return;
        }
        if (update(result.preset.id, result.preset.effects, result.plan.ambience ?? before.ambience)) { undoSlot.current = before; setUndo(before); }
        replace(null);
        setNotice(`${result.preset.label} applied for the next processed preview or export. No audio started.`);
    }, [replace, update]);

    const selectPreset = useCallback((presetId: VoiceStyle) => {
        const before = latest.current;
        const result = buildStudioVoicePreset({ version: 1, baseRevision: before.revision, presetId });
        if (!result.ok) {
            setNotice(result.message);
            return;
        }
        if (update(result.preset.id, result.preset.effects, before.ambience)) {
            undoSlot.current = before;
            setUndo(before);
        }
        replace(null);
        setNotice(`${result.preset.label} selected.`);
    }, [replace, update]);

    const undoLast = useCallback(() => {
        const previous = undoSlot.current;
        if (!previous) return;
        update(previous.presetId, previous.effects, previous.ambience);
        setNotice('Previous voice settings restored. No audio started.');
    }, [update]);
    const discard = useCallback(() => { replace(null); setNotice('Voice draft discarded.'); }, [replace]);
    const snapshot = useMemo(() => getVoiceSnapshot(document.presetId, document.effects, document.revision), [document]);

    return { presetId: document.presetId, effects: document.effects, ambience: document.ambience, snapshot, stagePaired, changeEffect, selectPreset, stage,
        controls: { presetId: document.presetId, revision: document.revision, draft, notice, canUndo: !!undo, stage, apply, discard, undoLast } };
}
