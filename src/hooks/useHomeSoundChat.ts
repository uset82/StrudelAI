'use client';

import { useEffect, useRef, useState } from 'react';
import { CHANNEL_NAMES } from '@/lib/studio/defaultTracks';
import { homeScoreMatches, homeSoundSuggestions, suggestedHomeEdit, type HomeStemEdit } from '@/lib/studio/homeSoundEdits';
import { updateAudioLayer, setTempoBpm } from '@/lib/strudel/engine';
import { useWorkstationStore, effectiveWorkstationBpm, type WorkstationStoreState } from '@/store/useWorkstationStore';

type SoundProposal = { prompt: string; base: WorkstationStoreState; edits: HomeStemEdit[] };
type HomeSoundChatOptions = {
    log: (prompt: string | null, message: string) => void;
    unlock: () => Promise<boolean>;
};

export function useHomeSoundChat({ log, unlock }: HomeSoundChatOptions) {
    const [proposal, setProposal] = useState<SoundProposal | null>(null);
    const [listening, setListening] = useState(false);
    const [stale, setStale] = useState(false);
    const [status, setStatus] = useState('');
    const auditionId = useRef(0);
    const auditionActive = useRef(false);
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const selected = useWorkstationStore(s => s.selectedStem);
    const voice = useWorkstationStore(s => s.tracks.voice);
    const suggestions = homeSoundSuggestions(selected, voice);

    const silencePreview = () => {
        ++auditionId.current;
        clearTimeout(timer.current);
        if (auditionActive.current) {
            auditionActive.current = false;
            void updateAudioLayer('home-sound-preview', 'silence').catch(() => {});
        }
        setListening(false);
    };
    const discard = () => {
        silencePreview();
        setProposal(null);
        setStatus('');
        setStale(false);
    };
    useEffect(() => () => {
        silencePreview();
    }, []);
    useEffect(() => {
        if (!proposal) return;
        const check = (state: WorkstationStoreState, previous: WorkstationStoreState) => {
            if (!homeScoreMatches(proposal.base, state)) {
                silencePreview();
                setStale(true);
            } else if (previous.isPlaying && !state.isPlaying) silencePreview();
        };
        const current = useWorkstationStore.getState();
        check(current, current);
        return useWorkstationStore.subscribe(check);
    }, [proposal]);

    const submit = (prompt: string) => {
        const base = useWorkstationStore.getState();
        discard();
        const edit = suggestedHomeEdit(prompt, base);
        if (edit) {
            log(prompt, `Preview the ${CHANNEL_NAMES[edit.stem]} change below.`);
            setProposal({ prompt, base, edits: [edit] });
        } else {
            log(prompt, 'That sound is already in the mix.');
        }
    };

    const hear = async () => {
        if (!proposal || !homeScoreMatches(proposal.base, useWorkstationStore.getState())) return;
        if (auditionActive.current) { silencePreview(); return; }
        const id = ++auditionId.current;
        auditionActive.current = true;
        setListening(true);
        try {
            if (!await unlock()) throw new Error('Audio output could not start.');
            if (id !== auditionId.current) return;
            const store = useWorkstationStore.getState();
            const bpm = effectiveWorkstationBpm(store.bpm, store.pitchRatio);
            if (!store.isPlaying) setTempoBpm(bpm);
            const source = proposal.edits.map(edit => edit.sound);
            await updateAudioLayer('home-sound-preview', source.length === 1 ? source[0] : `stack(\n${source.join(',\n')}\n)`, {
                transportStart: { canStart: () => id === auditionId.current, committed: () => {} },
            });
            if (id === auditionId.current) timer.current = setTimeout(silencePreview, 480000 / bpm);
        } catch (problem) {
            if (id === auditionId.current) {
                silencePreview();
                setStatus(problem instanceof Error ? problem.message : 'Could not play the preview.');
            }
        }
    };

    const apply = async () => {
        if (!proposal) return;
        const current = useWorkstationStore.getState();
        if (!homeScoreMatches(proposal.base, current)) { setStale(true); return; }
        discard();
        try {
            await current.applyStemEdits(
                Object.fromEntries(proposal.edits.map(edit => [edit.stem, edit.pattern])),
                { selectStem: false },
            );
            current.setOledTab('code');
            setStatus(`Applied to ${proposal.edits.map(edit => CHANNEL_NAMES[edit.stem]).join(' and ')}.`);
        } catch (problem) {
            setStatus(problem instanceof Error ? problem.message : 'Could not apply the sound.');
        }
    };
    return { suggestions, proposal, status, stale, listening, submit, hear, apply, discard };
}
