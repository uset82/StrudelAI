'use client';

import { useEffect, useRef, useState } from 'react';
import { CHANNEL_NAMES } from '@/lib/studio/defaultTracks';
import { parseDrumRateEdit } from '@/lib/music/stemRate';
import { cleanHomePattern, homeAgentContext, homeEditTargets, homeScoreMatches, homeSoundSuggestions, makeHomeStemEdit, suggestedHomeEdit, type HomeStemEdit } from '@/lib/studio/homeSoundEdits';
import { checkWorkstationCodeSandbox } from '@/lib/audio/workstationMasterBus';
import { updateAudioLayer, setTempoBpm } from '@/lib/strudel/engine';
import { useWorkstationStore, effectiveWorkstationBpm, type WorkstationStoreState } from '@/store/useWorkstationStore';
import type { HomeMusicResult } from './useSonicSocket';

type SoundProposal = { prompt: string; base: WorkstationStoreState; edits: HomeStemEdit[] };
type HomeSoundChatOptions = {
    request: (prompt: string, previous?: HomeMusicResult) => Promise<HomeMusicResult | null>;
    log: (prompt: string | null, message: string) => void;
    unlock: () => Promise<boolean>;
};
const moreSounds = /^(?:(?:please )?(?:add|suggest|show)(?: me)? )?(?:some |more |other )+(?:sounds?|layers?|options?)[.?!]*$/i;

export function useHomeSoundChat({ request, log, unlock }: HomeSoundChatOptions) {
    const [proposal, setProposal] = useState<SoundProposal | null>(null);
    const [listening, setListening] = useState(false);
    const [stale, setStale] = useState(false);
    const [status, setStatus] = useState('');
    const generation = useRef(0);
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
        ++generation.current;
        silencePreview();
        setProposal(null);
        setStatus('');
        setStale(false);
    };
    useEffect(() => () => {
        ++generation.current;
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

    const submit = async (prompt: string) => {
        const base = useWorkstationStore.getState();
        const targets = homeEditTargets(prompt, base.selectedStem);
        discard();
        if (!targets.length) {
            if (moreSounds.test(prompt.trim())) {
                log(prompt, 'Choose a sound below or name the instrument you want to add.');
                return true;
            }
            return false;
        }
        const id = generation.current;
        const local = suggestedHomeEdit(prompt, base);
        if (local) {
            log(prompt, `Preview the ${CHANNEL_NAMES[local.stem]} change below.`);
            setProposal({ prompt, base, edits: [local] });
            return true;
        }
        if (parseDrumRateEdit(prompt)) {
            log(prompt, 'Start a drum loop with the Drums pad, then ask to change its speed.');
            return true;
        }
        if (targets.includes('voice') && /\b(?:my (?:voice|recording)|vocal (?:take|recording))\b/i.test(prompt) && !cleanHomePattern(base.tracks.voice)) {
            log(prompt, 'Record a take with the Voice pad, then add an effect.');
            return true;
        }
        if (suggestions.some(option => option === prompt)) {
            log(prompt, 'That sound is already in the mix.');
            return true;
        }
        try {
            const result = await request(prompt, homeAgentContext(base));
            if (id !== generation.current || !result) return true;
            const edits = targets.flatMap(stem => {
                const source = result.state?.tracks[stem].pattern ?? (targets.length === 1 && !result.state ? result.source : '');
                const edit = makeHomeStemEdit(stem, source, base.tracks[stem], /^\s*(?:please\s+)?(?:add|layer|a[ñn]ade|agrega)\b/i.test(prompt));
                return edit && checkWorkstationCodeSandbox(edit.pattern).ok ? [edit] : [];
            });
            if (edits.length) setProposal({ prompt, base, edits });
            else setStatus('The reply contained no new pattern for those instruments.');
        } catch (problem) {
            if (id === generation.current) setStatus(problem instanceof Error ? problem.message : 'Unable to generate this sound.');
        }
        return true;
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
            await current.applyStemEdits(Object.fromEntries(proposal.edits.map(edit => [edit.stem, edit.pattern])));
            current.setOledTab('code');
            setStatus(`Applied to ${proposal.edits.map(edit => CHANNEL_NAMES[edit.stem]).join(' and ')}.`);
        } catch (problem) {
            setStatus(problem instanceof Error ? problem.message : 'Could not apply the sound.');
        }
    };
    const accepts = (prompt: string) => homeEditTargets(prompt, useWorkstationStore.getState().selectedStem).length > 0 || moreSounds.test(prompt.trim());
    return { suggestions, proposal, status, stale, listening, accepts, submit, hear, apply, discard };
}
