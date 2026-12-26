'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { setWorkstationDelayTime } from '@/lib/audio/workstationMasterBus';
import { effectiveWorkstationBpm, useWorkstationStore, type WorkstationKnobs } from '@/store/useWorkstationStore';
import styles from './TurntableOledScreen.module.css';

export type OledPerformanceMacroId =
    | 'dub_throw'
    | 'filter_rise'
    | 'build_16'
    | 'vinyl_brake'
    | 'nudge_down'
    | 'nudge_up';

interface MacroSnapshot {
    knobs: WorkstationKnobs;
    pitchRatio: number;
    pressedAtMs: number;
}

const MACRO_BUTTONS: ReadonlyArray<{
    id: Exclude<OledPerformanceMacroId, 'nudge_down' | 'nudge_up'>;
    label: string;
    ariaLabel: string;
    tapHoldMs: number;
}> = [
    { id: 'dub_throw', label: 'Dub Throw', ariaLabel: 'Momentary Dub Echo Throw', tapHoldMs: 920 },
    { id: 'filter_rise', label: 'Filter Rise', ariaLabel: 'Momentary Acid Filter Riser', tapHoldMs: 920 },
    { id: 'build_16', label: '1/16 Build', ariaLabel: 'Momentary 1/16 Build Tension', tapHoldMs: 860 },
    { id: 'vinyl_brake', label: 'Vinyl Brake', ariaLabel: 'Momentary Vinyl Tape Brake', tapHoldMs: 740 },
];

const stop = (event: { stopPropagation(): void }) => event.stopPropagation();

/**
 * Momentary DJ FX Throws & Platter Pitch Nudges inside the OLED MIX pane.
 * Every macro directly drives live Web Audio DSP / tempo controls and restores
 * the captured snapshot cleanly on release or unmount.
 */
export function OledPerformanceMacros() {
    const [activeMacro, setActiveMacro] = useState<OledPerformanceMacroId | null>(null);
    const snapshotRef = useRef<MacroSnapshot | null>(null);
    const releaseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const activeIdRef = useRef<OledPerformanceMacroId | null>(null);

    const clearReleaseTimer = useCallback(() => {
        if (releaseTimerRef.current) {
            clearTimeout(releaseTimerRef.current);
            releaseTimerRef.current = null;
        }
    }, []);

    const restoreSnapshot = useCallback(() => {
        clearReleaseTimer();
        const snap = snapshotRef.current;
        snapshotRef.current = null;
        activeIdRef.current = null;
        setActiveMacro(null);
        setWorkstationDelayTime(null);
        if (!snap) return;
        const store = useWorkstationStore.getState();
        (Object.keys(snap.knobs) as Array<keyof WorkstationKnobs>).forEach((key) => {
            if (Math.abs(store.knobs[key] - snap.knobs[key]) > 0.001) {
                store.setKnob(key, snap.knobs[key]);
            }
        });
        if (Math.abs(store.pitchRatio - snap.pitchRatio) > 0.0005) {
            store.setPitchRatio(snap.pitchRatio);
        }
    }, [clearReleaseTimer]);

    useEffect(() => () => {
        if (snapshotRef.current) {
            restoreSnapshot();
        } else if (releaseTimerRef.current) {
            clearTimeout(releaseTimerRef.current);
        }
    }, [restoreSnapshot]);

    const applyMacroProfile = useCallback((id: OledPerformanceMacroId, base: MacroSnapshot) => {
        const store = useWorkstationStore.getState();
        const effBpm = effectiveWorkstationBpm(store.bpm, base.pitchRatio);
        switch (id) {
            case 'dub_throw':
                setWorkstationDelayTime(Math.min(1.2, (60 / effBpm) * 0.75));
                store.setKnob('delay', Math.max(base.knobs.delay, 0.90));
                store.setKnob('reverb', Math.max(base.knobs.reverb, 0.68));
                store.setKnob('room', Math.max(base.knobs.room, 0.84));
                break;
            case 'filter_rise':
                setWorkstationDelayTime(null);
                store.setKnob('filter', 0.58);
                store.setKnob('resonance', Math.max(base.knobs.resonance, 0.84));
                store.setKnob('reverb', Math.max(base.knobs.reverb, 0.62));
                break;
            case 'build_16':
                setWorkstationDelayTime(Math.max(0.055, (60 / effBpm) / 4));
                store.setKnob('delay', Math.max(base.knobs.delay, 0.86));
                store.setKnob('room', Math.max(base.knobs.room, 0.88));
                store.setKnob('resonance', Math.max(base.knobs.resonance, 0.68));
                store.setKnob('filter', 0.68);
                break;
            case 'vinyl_brake':
                setWorkstationDelayTime(null);
                store.setPitchRatio(-0.08);
                store.setKnob('filter', Math.min(base.knobs.filter, 0.22));
                store.setKnob('reverb', Math.max(base.knobs.reverb, 0.56));
                break;
            case 'nudge_down':
                store.setPitchRatio(Math.max(-0.08, base.pitchRatio - 0.04));
                break;
            case 'nudge_up':
                store.setPitchRatio(Math.min(0.08, base.pitchRatio + 0.04));
                break;
        }
    }, []);

    const engageMacro = useCallback((id: OledPerformanceMacroId) => {
        clearReleaseTimer();
        if (snapshotRef.current && activeIdRef.current !== id) {
            restoreSnapshot();
        }
        const store = useWorkstationStore.getState();
        const pressedAtMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const snap: MacroSnapshot = snapshotRef.current
            ? { ...snapshotRef.current, pressedAtMs }
            : { knobs: { ...store.knobs }, pitchRatio: store.pitchRatio, pressedAtMs };
        snapshotRef.current = snap;
        activeIdRef.current = id;
        setActiveMacro(id);
        applyMacroProfile(id, snap);
    }, [applyMacroProfile, clearReleaseTimer, restoreSnapshot]);

    const releaseOrBurstMacro = useCallback((id: OledPerformanceMacroId, tapHoldMs: number) => {
        if (activeIdRef.current !== id || !snapshotRef.current) return;
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const heldMs = now - snapshotRef.current.pressedAtMs;
        if (heldMs >= 220) {
            restoreSnapshot();
            return;
        }
        clearReleaseTimer();
        releaseTimerRef.current = setTimeout(() => {
            restoreSnapshot();
        }, tapHoldMs);
    }, [clearReleaseTimer, restoreSnapshot]);

    const handleKeyboardOrAgentClick = useCallback((id: OledPerformanceMacroId, tapHoldMs: number) => {
        if (activeIdRef.current === id) return;
        engageMacro(id);
        clearReleaseTimer();
        releaseTimerRef.current = setTimeout(() => {
            restoreSnapshot();
        }, tapHoldMs);
    }, [clearReleaseTimer, engageMacro, restoreSnapshot]);

    return (
        <div className={styles.macroBar} role="group" aria-label="DJ performance FX throws and pitch nudge">
            <span className={styles.macroLabel}>FX THROW</span>
            {MACRO_BUTTONS.map((macro) => (
                <button
                    key={macro.id}
                    type="button"
                    className={styles.macroBtn}
                    data-macro={macro.id}
                    aria-label={macro.ariaLabel}
                    aria-pressed={activeMacro === macro.id}
                    onPointerDown={(event) => {
                        stop(event);
                        engageMacro(macro.id);
                    }}
                    onPointerUp={(event) => {
                        stop(event);
                        releaseOrBurstMacro(macro.id, macro.tapHoldMs);
                    }}
                    onPointerCancel={restoreSnapshot}
                    onClick={(event) => {
                        stop(event);
                        handleKeyboardOrAgentClick(macro.id, macro.tapHoldMs);
                    }}
                >
                    {macro.label}
                </button>
            ))}
            <button
                type="button"
                className={styles.nudgeBtn}
                data-macro="nudge_down"
                aria-label="Pitch nudge slower"
                aria-pressed={activeMacro === 'nudge_down'}
                title="Momentary -4% platter pitch bend"
                onPointerDown={(event) => {
                    stop(event);
                    engageMacro('nudge_down');
                }}
                onPointerUp={(event) => {
                    stop(event);
                    releaseOrBurstMacro('nudge_down', 480);
                }}
                onPointerCancel={restoreSnapshot}
                onClick={(event) => {
                    stop(event);
                    handleKeyboardOrAgentClick('nudge_down', 480);
                }}
            >
                Nudge −
            </button>
            <button
                type="button"
                className={styles.nudgeBtn}
                data-macro="nudge_up"
                aria-label="Pitch nudge faster"
                aria-pressed={activeMacro === 'nudge_up'}
                title="Momentary +4% platter pitch bend"
                onPointerDown={(event) => {
                    stop(event);
                    engageMacro('nudge_up');
                }}
                onPointerUp={(event) => {
                    stop(event);
                    releaseOrBurstMacro('nudge_up', 480);
                }}
                onPointerCancel={restoreSnapshot}
                onClick={(event) => {
                    stop(event);
                    handleKeyboardOrAgentClick('nudge_up', 480);
                }}
            >
                Nudge +
            </button>
        </div>
    );
}
