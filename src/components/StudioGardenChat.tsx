'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useGardenStore } from '@/store/useGardenStore';
import type { GardenComparisonPort } from '@/lib/studio/gardenComparison';
import { interpretGardenRequest } from '@/lib/studio/gardenInterpretClient';
import { classifyGardenRequest } from '@/lib/music-agent/garden/localGardenInterpreter';
import { GardenChatPatchCard } from './garden3d/panels/GardenChatPatchCard';

interface InterpretationCard {
    source: 'local' | 'openrouter';
    sourceLabel: string;
    candidateIds: readonly string[];
}

export function useStudioGardenChat(active: boolean, comparison: GardenComparisonPort, log: (prompt: string | null, reply: string) => void) {
    const [pending, setPending] = useState(false);
    const [interpretation, setInterpretation] = useState<InterpretationCard | null>(null);
    const controller = useRef<AbortController | null>(null);
    const view = useGardenStore(s => active ? s.view : null);
    useEffect(() => () => { controller.current?.abort(); }, [active, comparison]);
    const request = useCallback(async (prompt: string, explicit: boolean) => {
        const { view: current, actions } = useGardenStore.getState();
        const before = comparison.inspect();
        const timbre = current?.slots[current.selectedSlot].timbre;
        if (!current || !actions || !before || !timbre || current.page !== 'grow') {
            if (explicit) log(prompt, 'Open Grow and select a sound first.');
            return explicit;
        }
        const input = {
            prompt: prompt.slice(0, 500), trackId: current.track, drumVoice: before.target.drumVoice,
            seed: current.seedKey.slice(0, 80), controls: current.controls,
            timbre: { synth: timbre.synth, cutoffHz: timbre.cutoffHz, resonance: timbre.resonance, attack: timbre.attack, decay: timbre.decay },
            bpm: current.bpm ?? undefined, musicalKey: current.musicalKey ?? undefined,
        };
        if (!explicit && classifyGardenRequest(input).intent === 'not_garden') return false;
        controller.current?.abort();
        const run = new AbortController();
        controller.current = run;
        setPending(true);
        try {
            const result = await interpretGardenRequest(input, { signal: run.signal });
            if (run.signal.aborted) return true;
            const now = comparison.inspect();
            if (!now || now.roomId !== before.roomId || now.projectRevision !== before.projectRevision
                || now.plantRevision !== before.plantRevision || now.target.trackId !== before.target.trackId
                || now.target.drumVoice !== before.target.drumVoice || now.selectedSlot !== before.selectedSlot
                || useGardenStore.getState().view?.page !== 'grow') {
                log(prompt, 'The sound changed while the request was running. Send it again for the current sound.');
                return true;
            }
            if (result.intent !== 'variation') {
                log(prompt, result.reply);
                return true;
            }
            const made = await actions.requestVariations(prompt, result);
            if (run.signal.aborted) return true;
            const candidates = comparison.inspect()?.candidates;
            if (made.ok && candidates) {
                setInterpretation({ source: result.source, sourceLabel: result.source === 'local' ? 'Local interpreter — AI unavailable' : 'AI · ' + (result.model ?? 'OpenRouter'), candidateIds: Object.values(candidates).map(c => c.id) });
                actions.selectSlot('A');
            }
            log(prompt, made.ok ? result.reply : made.message);
        } finally {
            if (controller.current === run) setPending(false);
        }
        return true;
    }, [comparison, log]);
    const slot = view?.slots[view.selectedSlot];
    const card = view && slot && view.page === 'grow' && (() => {
        const id = slot.candidateId ?? slot.plantSeed;
        const interpreted = slot.candidateId && interpretation?.candidateIds.includes(slot.candidateId) ? interpretation : null;
        const currentActions = () => {
            const state = useGardenStore.getState();
            const latest = state.view?.slots[view.selectedSlot];
            return state.view?.page === 'grow' && state.view.track === view.track && state.view.selectedSlot === view.selectedSlot
                && latest && (latest.candidateId ?? latest.plantSeed) === id ? state.actions : null;
        };
        const audition = () => currentActions()?.auditionSlot(view.selectedSlot);
        return <GardenChatPatchCard name={view.selectedSlot === 'Original' ? (slot.timbre?.vibe || view.seedKey) + ' ' + (slot.timbre?.synth ?? '') : slot.label}
            meta={[view.track, view.musicalKey, view.bpm ? view.bpm + ' BPM' : ''].filter(Boolean).join(' · ').toUpperCase()}
            waveform={slot.waveform ?? null} playing={view.listening && view.soundingSlot === view.selectedSlot}
            onPlay={audition} onAudition={audition} applyDisabled={!slot.available || (view.selectedSlot !== 'Original' && view.comparison !== 'ready')}
            onApplyToArrange={async () => {
                const result = await currentActions()?.applyToArrange();
                log(null, result?.message ?? 'Select the current patch to apply it.');
            }}
            source={interpreted?.source ?? 'local'} sourceLabel={interpreted?.sourceLabel ?? 'Garden patch'}/>;
    })();
    return { request, pending, card, view };
}
