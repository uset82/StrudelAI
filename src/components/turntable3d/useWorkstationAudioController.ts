'use client';

import { useCallback, useEffect, useRef } from 'react';
import {
    prepareStudioSamples,
    setTempoBpm,
    updateAudioLayer,
} from '@/lib/strudel/engine';
import {
    applyWorkstationBusParams,
    applyWorkstationStemMutes,
    buildWorkstationPlaybackCode,
    ensureWorkstationMasterBus,
    isWorkstationRecording,
    startWorkstationRecording,
    stopWorkstationRecording,
} from '@/lib/audio/workstationMasterBus';
import {
    effectiveWorkstationBpm,
    formatWorkstationStack,
    useWorkstationStore,
    WORKSTATION_STEMS,
    type WorkstationKnobKey,
    type WorkstationStemPatterns,
} from '@/store/useWorkstationStore';
import type { HomeMusicResult } from '@/hooks/useSonicSocket';
import type { InstrumentType } from '@/types/sonic';

interface UseWorkstationAudioControllerOptions {
    result?: (HomeMusicResult & { id: string; prompt: string; label: string }) | null;
    unlock: () => Promise<boolean>;
    onAudioError?: (message: string) => void;
}

/**
 * Bridges `useWorkstationStore` (3D Turntable hardware controls + CodeMirror OLED screen)
 * to the real Strudel audio engine + zipper-free Web Audio master bus + MediaRecorder.
 *
 * ZERO COLD AUDIO INVARIANT: Never touches AudioContext on mount or state sync;
 * audio unlock happens strictly inside explicit user actions (`play`, `evaluateCode`, `toggleRecord`).
 */
export function useWorkstationAudioController({
    result,
    unlock,
    onAudioError,
}: UseWorkstationAudioControllerOptions) {
    const generationRef = useRef(0);
    const hasLayerRef = useRef(false);
    const customEditedCodeRef = useRef(false);
    const reevalTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    // Keep volatile props in refs so the transport bridge effect never tears down
    // active playback when `unlock` or `result` identity updates on re-render.
    const resultRef = useRef(result);
    const unlockRef = useRef(unlock);
    const onAudioErrorRef = useRef(onAudioError);
    useEffect(() => {
        resultRef.current = result;
        unlockRef.current = unlock;
        onAudioErrorRef.current = onAudioError;
    }, [onAudioError, result, unlock]);

    const cancelPendingReeval = useCallback(() => {
        if (reevalTimerRef.current) {
            clearTimeout(reevalTimerRef.current);
            reevalTimerRef.current = null;
        }
    }, []);

    // Sync newly generated Home AI results cleanly into the 3D OLED + 5-stem store
    useEffect(() => {
        if (!result) return;
        const tracks: Partial<WorkstationStemPatterns> = {};
        if (result.state?.tracks) {
            for (const stem of WORKSTATION_STEMS) {
                const pat = result.state.tracks[stem]?.pattern;
                if (typeof pat === 'string') tracks[stem] = pat;
            }
        }
        customEditedCodeRef.current = false;
        useWorkstationStore.getState().applyGeneratedTake({
            id: result.id,
            label: result.label,
            code: result.displayCode || result.source || formatWorkstationStack(tracks),
            tracks: Object.keys(tracks).length > 0 ? tracks : undefined,
            bpm: result.bpm,
            musicalKey: result.musicalKey ?? result.state?.scale ?? undefined,
            bars: result.bars,
            thought: result.thought ?? null,
            notice: result.notice ?? null,
        });
    }, [result]);

    const releasePresentationLayer = useCallback(() => {
        generationRef.current++;
        cancelPendingReeval();
        if (hasLayerRef.current) {
            hasLayerRef.current = false;
            void updateAudioLayer('presentation', 'silence').catch(() => {});
        }
    }, [cancelPendingReeval]);

    const evaluateActiveWorkstation = useCallback(
        async (overrideCode?: string, ensureUnlocked = false) => {
            const store = useWorkstationStore.getState();
            const isDirectOverride = typeof overrideCode === 'string';
            if (isDirectOverride) {
                customEditedCodeRef.current = true;
            }

            const hasValidTracks = WORKSTATION_STEMS.some((stem) => {
                const pat = store.tracks[stem]?.trim();
                return Boolean(pat && pat !== 'silence' && pat !== 's("~")');
            });

            const compiled = buildWorkstationPlaybackCode({
                code: isDirectOverride ? overrideCode : store.code,
                tracks: store.tracks,
                useTracks: hasValidTracks && !customEditedCodeRef.current,
                knobs: store.knobs,
                pitchRatio: store.pitchRatio,
                stemMuted: store.stemMuted,
                stemSolo: store.stemSolo,
            });

            if (!compiled.ok) {
                store.setValidationError(compiled.error);
                return;
            }
            store.setValidationError(null);

            const id = ++generationRef.current;

            if (ensureUnlocked) {
                const unlocked = await unlockRef.current();
                if (id !== generationRef.current) return;
                if (!unlocked) {
                    const msg = 'Check your audio output and press Play again.';
                    store.setAudioError(msg);
                    onAudioErrorRef.current?.(msg);
                    throw new Error(msg);
                }
            }

            ensureWorkstationMasterBus(store.knobs);
            applyWorkstationBusParams(store.knobs);
            applyWorkstationStemMutes(store.stemMuted, store.stemSolo);

            const activeResult = resultRef.current;
            if (activeResult?.prepareAudio) {
                await activeResult.prepareAudio();
                if (id !== generationRef.current) return;
            }
            await prepareStudioSamples(compiled.code);
            if (id !== generationRef.current) return;

            setTempoBpm(effectiveWorkstationBpm(store.bpm, store.pitchRatio));
            hasLayerRef.current = true;
            await updateAudioLayer('presentation', compiled.code);
            if (id !== generationRef.current) return;

            // Re-assert stem mutes once orbits spin up
            applyWorkstationStemMutes(store.stemMuted, store.stemSolo);
            store.setIsPlaying(true);
            store.setAudioError(null);
            onAudioErrorRef.current?.('');
        },
        [],
    );

    const scheduleStrudelMacroReeval = useCallback(() => {
        const store = useWorkstationStore.getState();
        if (!store.isPlaying) return;
        cancelPendingReeval();
        reevalTimerRef.current = setTimeout(() => {
            void evaluateActiveWorkstation(undefined, false).catch(() => {});
        }, 140);
    }, [cancelPendingReeval, evaluateActiveWorkstation]);

    const play = useCallback(async () => {
        try {
            await evaluateActiveWorkstation(undefined, true);
        } catch (problem) {
            releasePresentationLayer();
            const message =
                problem instanceof Error
                    ? problem.message
                    : 'Check your audio output and press Play again.';
            useWorkstationStore.getState().setIsPlaying(false);
            useWorkstationStore.getState().setAudioError(message);
            onAudioErrorRef.current?.(message);
        }
    }, [evaluateActiveWorkstation, releasePresentationLayer]);

    const stop = useCallback(() => {
        releasePresentationLayer();
        useWorkstationStore.getState().setIsPlaying(false);
    }, [releasePresentationLayer]);

    const toggleRecord = useCallback(async () => {
        const store = useWorkstationStore.getState();
        if (isWorkstationRecording() || store.isRecording) {
            const url = await stopWorkstationRecording();
            store.setIsRecording(false);
            if (url) store.setRecordedBlobUrl(url);
            return;
        }

        const unlocked = await unlockRef.current();
        if (!unlocked) {
            const msg = 'Enable audio output before recording.';
            store.setAudioError(msg);
            onAudioErrorRef.current?.(msg);
            return;
        }

        if (!store.isPlaying) {
            await play();
        }
        const started = startWorkstationRecording(useWorkstationStore.getState().knobs);
        store.setIsRecording(started);
        if (!started) {
            store.setAudioError('Audio recording is not supported in this browser.');
        }
    }, [play]);

    // Mount bridge ONCE for the lifetime of Home (never resets when unlock/result update)
    useEffect(() => {
        useWorkstationStore.getState().registerTransportBridge({
            play,
            stop,
            evaluateCode: async (code: string) => {
                const isRunning = useWorkstationStore.getState().isPlaying;
                await evaluateActiveWorkstation(code, !isRunning);
            },
            toggleRecord,
            onBpmChange: (bpm: number) => {
                const state = useWorkstationStore.getState();
                if (state.isPlaying) {
                    setTempoBpm(effectiveWorkstationBpm(bpm, state.pitchRatio));
                }
            },
            onPitchChange: (pitchRatio: number) => {
                const state = useWorkstationStore.getState();
                if (state.isPlaying) {
                    setTempoBpm(effectiveWorkstationBpm(state.bpm, pitchRatio));
                    scheduleStrudelMacroReeval();
                }
            },
            onKnobChange: (knob: WorkstationKnobKey) => {
                const state = useWorkstationStore.getState();
                if (!state.isPlaying) return;
                if (knob === 'level' || knob === 'filter' || knob === 'resonance') {
                    applyWorkstationBusParams(state.knobs);
                } else {
                    scheduleStrudelMacroReeval();
                }
            },
            onStemMuteChange: (_stem: InstrumentType, _muted, allMuted) => {
                const state = useWorkstationStore.getState();
                if (!state.isPlaying) return;
                const appliedDirect = applyWorkstationStemMutes(allMuted, state.stemSolo);
                if (!appliedDirect) scheduleStrudelMacroReeval();
            },
            onStemSoloChange: (_stem: InstrumentType, _solo, allSolo) => {
                const state = useWorkstationStore.getState();
                if (!state.isPlaying) return;
                const appliedDirect = applyWorkstationStemMutes(state.stemMuted, allSolo);
                if (!appliedDirect) scheduleStrudelMacroReeval();
            },
        });

        return () => {
            useWorkstationStore.getState().registerTransportBridge(null);
            releasePresentationLayer();
            if (isWorkstationRecording()) {
                void stopWorkstationRecording();
            }
            useWorkstationStore.getState().setIsPlaying(false);
            useWorkstationStore.getState().setIsRecording(false);
        };
    }, [
        evaluateActiveWorkstation,
        play,
        releasePresentationLayer,
        scheduleStrudelMacroReeval,
        stop,
        toggleRecord,
    ]);

    return { play, stop, toggleRecord };
}
