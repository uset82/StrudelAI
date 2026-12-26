'use client';

import { useCallback, useEffect, useRef } from 'react';
import { getAudioContext } from '@strudel/webaudio';
import { readLiveWorkstationPhase } from '@/lib/audio/barBeatPhase';
import { readWorkstationScore } from '@/lib/audio/workstationScore';
import { unlockStrudelAudioInGesture } from '@/lib/audio/mobileAudioUnlock';
import {
    prepareStudioSamples,
    setTempoBpm,
    updateAudioLayer,
} from '@/lib/strudel/engine';
import {
    applyWorkstationBusParams,
    applyWorkstationStemMutes,
    buildWorkstationPlaybackCode,
    bypassWorkstationBusForStudio,
    ensureWorkstationMasterBus,
    isWorkstationRecording,
    silenceWorkstationBusFx,
    startWorkstationRecording,
    stopWorkstationRecording,
    syncWorkstationTempo,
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

type WorkstationTake = HomeMusicResult & { id: string; label: string };

interface UseWorkstationAudioControllerOptions {
    result?: WorkstationTake | null;
    unlock: () => Promise<boolean>;
    onAudioError?: (message: string) => void;
}

/**
 * Bridges `useWorkstationStore` (3D Turntable hardware controls + CodeMirror OLED screen)
 * to the real Strudel audio engine + zipper-free Web Audio master bus + MediaRecorder.
 *
 * ZERO COLD AUDIO INVARIANT: Never touches AudioContext on mount or state sync;
 * audio unlock happens strictly inside explicit user actions.
 */
export function useWorkstationAudioController({
    result,
    unlock,
    onAudioError,
}: UseWorkstationAudioControllerOptions) {
    const generationRef = useRef(0);
    const hasLayerRef = useRef(false);
    const playStartedAtRef = useRef<number | null>(null);
    const reevalTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const quantizeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    // Keep volatile props in refs so the transport bridge effect never tears down
    // active playback when `unlock` or `result` identity updates on re-render.
    const resultRef = useRef<WorkstationTake | null>(null);
    const unlockRef = useRef(unlock);
    const onAudioErrorRef = useRef(onAudioError);
    useEffect(() => {
        unlockRef.current = unlock;
        onAudioErrorRef.current = onAudioError;
    }, [onAudioError, unlock]);

    const unlockInGesture = useCallback(async () => {
        try {
            // Synchronously resume + fire 1-frame unlock buffer inside the active user gesture
            // before async worklets or sample downloads start.
            const context = unlockStrudelAudioInGesture();
            const ok = await unlockRef.current();
            if (context) {
                const rateKhz = Math.round((context.sampleRate || 44100) / 100) / 10;
                useWorkstationStore.getState().setAudioDebugLine(
                    ok
                        ? `Audio ${context.state} · ${rateKhz} kHz`
                        : `Audio ${context.state} — tap Enable audio to unlock`,
                );
            }
            return ok;
        } catch {
            return false;
        }
    }, []);

    const cancelPendingReeval = useCallback(() => {
        if (reevalTimerRef.current) {
            clearTimeout(reevalTimerRef.current);
            reevalTimerRef.current = null;
        }
        if (quantizeTimerRef.current) {
            clearTimeout(quantizeTimerRef.current);
            quantizeTimerRef.current = null;
            useWorkstationStore.getState().setArmedQuantizeLabel(null);
        }
    }, []);

    const loadTake = useCallback((take: WorkstationTake) => {
        if (resultRef.current === take) return;
        resultRef.current = take;
        const tracks: Partial<WorkstationStemPatterns> = {};
        if (take.state?.tracks) {
            for (const stem of WORKSTATION_STEMS) {
                const pat = take.state.tracks[stem]?.pattern;
                if (typeof pat === 'string') tracks[stem] = pat;
            }
        }
        useWorkstationStore.getState().applyGeneratedTake({
            id: take.id,
            label: take.label,
            code: take.displayCode || take.source || formatWorkstationStack(tracks),
            tracks: Object.keys(tracks).length > 0 ? tracks : undefined,
            bpm: take.bpm,
            musicalKey: take.musicalKey ?? take.state?.scale ?? undefined,
            bars: take.bars,
            thought: take.thought ?? null,
            notice: take.notice ?? null,
        });
    }, []);

    useEffect(() => {
        if (result) loadTake(result);
    }, [loadTake, result]);

    const releasePresentationLayer = useCallback(() => {
        generationRef.current++;
        cancelPendingReeval();
        if (hasLayerRef.current) {
            hasLayerRef.current = false;
            void updateAudioLayer('presentation', 'silence').catch(() => {});
        }
    }, [cancelPendingReeval]);

    const evaluateActiveWorkstation = useCallback(
        async (
            id: number,
            audioReady?: Promise<boolean>,
            overrideCode?: string,
            audition?: { bpm?: number; current: () => boolean },
            atBarBoundary = false,
        ): Promise<boolean | undefined> => {
            const canStart = () => id === generationRef.current && (!audition || audition.current());
            if (audioReady) {
                const unlocked = await audioReady;
                if (!canStart()) return;
                if (!unlocked) throw new Error('Check your audio output and press Play again.');
            }
            if (!canStart()) return;

            const store = useWorkstationStore.getState();
            const score = overrideCode !== undefined && overrideCode !== store.appliedCode
                ? readWorkstationScore(overrideCode) : store;
            const attachedBus = ensureWorkstationMasterBus(store.knobs);
            const useBusFxSends = Boolean(attachedBus?.delaySendGain);
            const compiled = buildWorkstationPlaybackCode({
                code: overrideCode ?? store.appliedCode,
                customCode: score.customCode,
                tracks: score.tracks,
                useTracks: true,
                knobs: store.knobs,
                pitchRatio: store.pitchRatio,
                stemMuted: store.stemMuted,
                stemSolo: store.stemSolo,
                useBusFxSends,
            });

            if (!compiled.ok) {
                store.setValidationError(compiled.error);
                return;
            }
            store.setValidationError(null);

            const activeResult = resultRef.current;
            if (activeResult?.prepareAudio) {
                await activeResult.prepareAudio();
                if (!canStart()) return;
            }
            await prepareStudioSamples(compiled.code);
            if (!canStart()) return;

            const { bpm, pitchRatio, knobs, stemMuted, stemSolo, stemGain } = useWorkstationStore.getState();
            const effBpm = effectiveWorkstationBpm(audition?.bpm ?? bpm, pitchRatio);
            syncWorkstationTempo(effBpm);
            ensureWorkstationMasterBus(knobs);
            applyWorkstationBusParams(knobs);
            applyWorkstationStemMutes(stemMuted, stemSolo, stemGain, true);
            setTempoBpm(effBpm);
            hasLayerRef.current = true;
            let started = false;
            await updateAudioLayer('presentation', compiled.code, {
                atBarBoundary,
                transportStart: {
                    canStart,
                    committed: () => {
                        if (!canStart()) return;
                        const current = useWorkstationStore.getState();
                        started = true;
                        if (playStartedAtRef.current === null && typeof performance !== 'undefined') {
                            playStartedAtRef.current = performance.now();
                        }
                        if (overrideCode !== undefined && !audition) {
                            useWorkstationStore.setState({
                                appliedCode: overrideCode, tracks: score.tracks, customCode: score.customCode,
                            });
                        }
                        applyWorkstationStemMutes(current.stemMuted, current.stemSolo, current.stemGain);
                        const ctx = getAudioContext() as AudioContext | undefined;
                        const rateKhz = ctx ? Math.round((ctx.sampleRate || 44100) / 100) / 10 : 48;
                        current.setIsPlaying(true);
                        current.setCueingStem(null);
                        current.setAudioError(null);
                        current.setAudioDebugLine(`Audio ${ctx?.state ?? 'running'} · ${rateKhz} kHz`);
                        onAudioErrorRef.current?.('');
                    },
                },
            });
            return started;
        },
        [],
    );

    const scheduleStrudelMacroReeval = useCallback(() => {
        const store = useWorkstationStore.getState();
        if (!store.isPlaying) return;
        cancelPendingReeval();
        reevalTimerRef.current = setTimeout(() => {
            void evaluateActiveWorkstation(++generationRef.current).catch(() => {});
        }, 90);
    }, [cancelPendingReeval, evaluateActiveWorkstation]);

    const stop = useCallback(() => {
        playStartedAtRef.current = null;
        silenceWorkstationBusFx();
        releasePresentationLayer();
        useWorkstationStore.setState({ isPlaying: false, isCueing: false, cueingStem: null, armedQuantizeLabel: null });
    }, [releasePresentationLayer]);

    const startPlayback = useCallback(async (id: number, audioReady?: Promise<boolean>, overrideCode?: string, atBarBoundary = false) => {
        try {
            await evaluateActiveWorkstation(id, audioReady, overrideCode, undefined, atBarBoundary);
        } catch (problem) {
            if (id !== generationRef.current) return;
            // updateAudioLayer restores the last committed layer on evaluation failure.
            const message =
                problem instanceof Error
                    ? problem.message
                    : 'Check your audio output and press Play again.';
            const state = useWorkstationStore.getState();
            if (overrideCode !== undefined) state.setValidationError(message);
            else state.setAudioError(message);
            onAudioErrorRef.current?.(message);
        } finally {
            const state = useWorkstationStore.getState();
            if (id === generationRef.current && state.isCueing) state.setIsCueing(false);
        }
    }, [evaluateActiveWorkstation]);

    const play = useCallback(async () => {
        const state = useWorkstationStore.getState();
        cancelPendingReeval();
        const id = ++generationRef.current;
        if (!state.isPlaying) state.setIsCueing(true);
        await startPlayback(id, state.isPlaying ? undefined : unlockInGesture());
    }, [cancelPendingReeval, startPlayback, unlockInGesture]);

    const beginTakeCue = useCallback(() => {
        cancelPendingReeval();
        const id = ++generationRef.current;
        useWorkstationStore.setState({ isCueing: true, audioError: null });
        onAudioErrorRef.current?.('');
        const audioReady = unlockInGesture();
        return (take?: WorkstationTake) => {
            if (id !== generationRef.current) return;
            if (!take) {
                useWorkstationStore.getState().setIsCueing(false);
                return;
            }
            loadTake(take);
            void startPlayback(id, audioReady);
        };
    }, [cancelPendingReeval, loadTake, startPlayback, unlockInGesture]);

    const toggleRecord = useCallback(async () => {
        const store = useWorkstationStore.getState();
        if (isWorkstationRecording() || store.isRecording) {
            const url = await stopWorkstationRecording();
            store.setIsRecording(false);
            if (url) store.setRecordedBlobUrl(url);
            return;
        }

        if (store.isCueing) return;
        if (!store.isPlaying) await play();
        const current = useWorkstationStore.getState();
        if (!current.isPlaying) return;
        const started = startWorkstationRecording(current.knobs);
        current.setIsRecording(started);
        if (!started) {
            current.setAudioError('Audio recording is not supported in this browser.');
        }
    }, [play]);

    // Mount bridge ONCE for the lifetime of Home (never resets when unlock/result update)
    useEffect(() => {
        const updateMixImmediate = () => {
            const state = useWorkstationStore.getState();
            if (state.isPlaying || state.isCueing) {
                applyWorkstationStemMutes(state.stemMuted, state.stemSolo, state.stemGain);
            }
        };
        const updateMixQuantizable = () => {
            const state = useWorkstationStore.getState();
            if (!state.isPlaying) {
                updateMixImmediate();
                return;
            }
            if (state.quantizeMode === '1bar') {
                const effBpm = effectiveWorkstationBpm(state.bpm, state.pitchRatio);
                const phase = readLiveWorkstationPhase(state.bars, effBpm, playStartedAtRef.current);
                if (phase.msToNextBar > 35) {
                    const nextBar = (phase.bar % Math.max(1, state.bars)) + 1;
                    const ctx = getAudioContext() as AudioContext | undefined;
                    const atAudioTime = ctx && ctx.state === 'running'
                        ? ctx.currentTime + phase.msToNextBar / 1000
                        : undefined;
                    // Schedule the actual stem gain transition on the Web Audio clock so UI stalls cannot make it late.
                    const scheduledOnClock = atAudioTime !== undefined
                        && applyWorkstationStemMutes(state.stemMuted, state.stemSolo, state.stemGain, false, atAudioTime);
                    state.setArmedQuantizeLabel(`ARMED · BAR ${String(nextBar).padStart(2, '0')}`);
                    if (quantizeTimerRef.current) clearTimeout(quantizeTimerRef.current);
                    quantizeTimerRef.current = setTimeout(() => {
                        quantizeTimerRef.current = null;
                        const live = useWorkstationStore.getState();
                        live.setArmedQuantizeLabel(null);
                        if (!scheduledOnClock && (live.isPlaying || live.isCueing)) {
                            applyWorkstationStemMutes(live.stemMuted, live.stemSolo, live.stemGain);
                        }
                    }, phase.msToNextBar);
                    return;
                }
            }
            updateMixImmediate();
        };
        useWorkstationStore.getState().registerTransportBridge({
            play,
            refreshScore: play,
            stop,
            unlockGesture: (previewStem) => {
                const state = useWorkstationStore.getState();
                unlockStrudelAudioInGesture({ previewStem: state.isPlaying ? undefined : previewStem });
            },
            evaluateCode: async (code: string) => {
                const state = useWorkstationStore.getState();
                const shouldQuantize = state.isPlaying && state.quantizeMode === '1bar';
                cancelPendingReeval();
                if (shouldQuantize) {
                    const effBpm = effectiveWorkstationBpm(state.bpm, state.pitchRatio);
                    const phase = readLiveWorkstationPhase(state.bars, effBpm, playStartedAtRef.current);
                    if (phase.msToNextBar > 35) {
                        const nextBar = (phase.bar % Math.max(1, state.bars)) + 1;
                        state.setArmedQuantizeLabel(`DROP · BAR ${String(nextBar).padStart(2, '0')}`);
                        quantizeTimerRef.current = setTimeout(() => {
                            quantizeTimerRef.current = null;
                            useWorkstationStore.getState().setArmedQuantizeLabel(null);
                        }, phase.msToNextBar);
                    }
                }
                await startPlayback(++generationRef.current, state.isPlaying ? undefined : unlockInGesture(), code, shouldQuantize);
            },
            auditionCode: async (code, bpm, current) => {
                cancelPendingReeval();
                return (await evaluateActiveWorkstation(++generationRef.current, undefined, code, { bpm, current })) === true;
            },
            toggleRecord,
            onBpmChange: (bpm: number) => {
                const state = useWorkstationStore.getState();
                const effBpm = effectiveWorkstationBpm(bpm, state.pitchRatio);
                syncWorkstationTempo(effBpm);
                if (state.isPlaying) {
                    setTempoBpm(effBpm);
                }
            },
            onPitchChange: (pitchRatio: number) => {
                const state = useWorkstationStore.getState();
                const effBpm = effectiveWorkstationBpm(state.bpm, pitchRatio);
                syncWorkstationTempo(effBpm);
                if (state.isPlaying) {
                    setTempoBpm(effBpm);
                    scheduleStrudelMacroReeval();
                }
            },
            onKnobChange: (knob: WorkstationKnobKey) => {
                const state = useWorkstationStore.getState();
                if (!state.isPlaying) return;
                const handled = applyWorkstationBusParams(state.knobs);
                const hasSendBuses = Boolean(ensureWorkstationMasterBus(state.knobs)?.delaySendGain);
                if ((knob === 'delay' || knob === 'reverb' || knob === 'room') && (!handled || !hasSendBuses)) {
                    scheduleStrudelMacroReeval();
                }
            },
            onStemMuteChange: updateMixQuantizable,
            onStemSoloChange: updateMixQuantizable,
            onStemGainChange: updateMixImmediate,
        });

        return () => {
            useWorkstationStore.getState().registerTransportBridge(null);
            if (hasLayerRef.current) {
                const clear = { drums: false, bass: false, melody: false, voice: false, fx: false };
                applyWorkstationStemMutes(clear, clear);
            }
            stop();
            bypassWorkstationBusForStudio();
            if (isWorkstationRecording()) {
                void stopWorkstationRecording();
            }
            useWorkstationStore.getState().setIsRecording(false);
        };
    }, [
        cancelPendingReeval, evaluateActiveWorkstation, play,
        scheduleStrudelMacroReeval,
        startPlayback,
        stop,
        toggleRecord,
        unlockInGesture,
    ]);

    return { beginTakeCue, stop };
}
