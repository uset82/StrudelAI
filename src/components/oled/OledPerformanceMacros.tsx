'use client';

import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { setWorkstationDelayTime } from '@/lib/audio/workstationMasterBus';
import {
    clampPitchRatio,
    clampUnit,
    effectiveWorkstationBpm,
    useWorkstationStore,
    type WorkstationKnobKey,
} from '@/store/useWorkstationStore';
import styles from './TurntableOledScreen.module.css';

export type OledPerformanceMacroId =
    | 'dub_throw'
    | 'filter_rise'
    | 'build_16'
    | 'vinyl_brake'
    | 'nudge_down'
    | 'nudge_up';

interface TouchedValue {
    before: number;
    applied: number;
}

interface ActiveMacroRun {
    id: OledPerformanceMacroId;
    pressedAtMs: number;
    pressedTimeStamp: number | null;
    touchedKnobs: Partial<Record<WorkstationKnobKey, TouchedValue>>;
    touchedPitch: TouchedValue | null;
    touchedDelayTime: boolean;
}

const MACRO_BUTTONS: ReadonlyArray<{
    id: Exclude<OledPerformanceMacroId, 'nudge_down' | 'nudge_up'>;
    label: string;
    ariaLabel: string;
    tapHoldMs: number;
}> = [
    { id: 'dub_throw', label: 'Dub Throw', ariaLabel: 'Momentary Dub Echo Throw', tapHoldMs: 920 },
    { id: 'filter_rise', label: 'Filter Rise', ariaLabel: 'Momentary Acid Filter Riser', tapHoldMs: 1250 },
    { id: 'build_16', label: '1/16 Build', ariaLabel: 'Momentary 1/16 Build Tension', tapHoldMs: 860 },
    { id: 'vinyl_brake', label: 'Vinyl Brake', ariaLabel: 'Momentary Vinyl Tape Brake', tapHoldMs: 740 },
];

const KNOB_MATCH_EPS = 0.005;
const PITCH_MATCH_EPS = 0.002;
const FILTER_RISE_START = 0.14;
const FILTER_RISE_END = 0.92;
const FILTER_RISE_MS = 2100;

const stop = (event: { stopPropagation(): void }) => event.stopPropagation();

function isPointerOutsideButton(event: ReactPointerEvent<HTMLButtonElement>): boolean {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const pad = 2;
    return (
        event.clientX < rect.left - pad ||
        event.clientX > rect.right + pad ||
        event.clientY < rect.top - pad ||
        event.clientY > rect.bottom + pad
    );
}

/**
 * Momentary DJ FX Throws & Platter Pitch Nudges.
 * - Restores ONLY the parameters this macro set, and ONLY if they still match the macro's applied value
 *   (so any knob the musician turns while an effect runs keeps the musician's value).
 * - Uses pointer capture + blur/visibility guards so sliding off a button never leaves an effect latched.
 * - Ignores pointer-generated `click` events (`event.detail > 0`) so releasing a long hold never re-triggers.
 */
export function OledPerformanceMacros({
    showReset = false,
    onReset,
    className,
}: {
    showReset?: boolean;
    onReset?: () => void;
    className?: string;
} = {}) {
    const [activeMacro, setActiveMacro] = useState<OledPerformanceMacroId | null>(null);
    const activeRunRef = useRef<ActiveMacroRun | null>(null);
    const pointerDownIdRef = useRef<OledPerformanceMacroId | null>(null);
    const releaseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const riserIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

    const clearTimers = useCallback(() => {
        if (releaseTimerRef.current) {
            clearTimeout(releaseTimerRef.current);
            releaseTimerRef.current = null;
        }
        if (riserIntervalRef.current) {
            clearInterval(riserIntervalRef.current);
            riserIntervalRef.current = null;
        }
    }, []);

    const restoreActiveMacro = useCallback(() => {
        clearTimers();
        pointerDownIdRef.current = null;
        const run = activeRunRef.current;
        activeRunRef.current = null;
        setActiveMacro(null);
        if (!run) return;

        const store = useWorkstationStore.getState();
        for (const key of Object.keys(run.touchedKnobs) as WorkstationKnobKey[]) {
            const entry = run.touchedKnobs[key];
            if (!entry) continue;
            // Put back only values that still hold the macro's applied value.
            if (Math.abs(store.knobs[key] - entry.applied) <= KNOB_MATCH_EPS) {
                store.setKnob(key, entry.before);
            }
        }
        if (run.touchedPitch) {
            if (Math.abs(store.pitchRatio - run.touchedPitch.applied) <= PITCH_MATCH_EPS) {
                store.setPitchRatio(run.touchedPitch.before);
            }
        }
        if (run.touchedDelayTime) {
            setWorkstationDelayTime(null, { waitForEchoFade: true });
        }
    }, [clearTimers]);

    useEffect(() => {
        const onWindowBlur = () => {
            if (activeRunRef.current) restoreActiveMacro();
        };
        const onVisibilityChange = () => {
            if (document.hidden && activeRunRef.current) restoreActiveMacro();
        };
        window.addEventListener('blur', onWindowBlur);
        document.addEventListener('visibilitychange', onVisibilityChange);
        return () => {
            window.removeEventListener('blur', onWindowBlur);
            document.removeEventListener('visibilitychange', onVisibilityChange);
            if (activeRunRef.current) {
                restoreActiveMacro();
            } else {
                clearTimers();
            }
        };
    }, [clearTimers, restoreActiveMacro]);

    const engageMacro = useCallback((id: OledPerformanceMacroId, eventTimeStamp?: number) => {
        clearTimers();
        if (activeRunRef.current) {
            restoreActiveMacro();
        }

        const store = useWorkstationStore.getState();
        const pressedAtMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const pressedTimeStamp = typeof eventTimeStamp === 'number' && Number.isFinite(eventTimeStamp) && eventTimeStamp > 0
            ? eventTimeStamp
            : null;
        const effBpm = effectiveWorkstationBpm(store.bpm, store.pitchRatio);
        const run: ActiveMacroRun = {
            id,
            pressedAtMs,
            pressedTimeStamp,
            touchedKnobs: {},
            touchedPitch: null,
            touchedDelayTime: false,
        };

        const applyKnob = (key: WorkstationKnobKey, rawTarget: number) => {
            const before = store.knobs[key];
            const applied = clampUnit(rawTarget);
            run.touchedKnobs[key] = { before, applied };
            store.setKnob(key, applied);
        };
        const applyPitch = (rawTarget: number) => {
            const before = store.pitchRatio;
            const applied = clampPitchRatio(rawTarget);
            run.touchedPitch = { before, applied };
            store.setPitchRatio(applied);
        };

        switch (id) {
            case 'dub_throw':
                // Normal echo is already tempo-synced dotted-eighth; boost wet dub echo & room tail cleanly.
                applyKnob('delay', Math.max(store.knobs.delay, 0.96));
                applyKnob('reverb', Math.max(store.knobs.reverb, 0.80));
                applyKnob('room', Math.max(store.knobs.room, 0.94));
                break;
            case 'filter_rise': {
                applyKnob('filter', FILTER_RISE_START);
                applyKnob('resonance', Math.max(store.knobs.resonance, 0.88));
                applyKnob('reverb', Math.max(store.knobs.reverb, 0.62));
                riserIntervalRef.current = setInterval(() => {
                    const currentRun = activeRunRef.current;
                    if (!currentRun || currentRun.id !== 'filter_rise') return;
                    const filterEntry = currentRun.touchedKnobs.filter;
                    if (!filterEntry) return;
                    const liveStore = useWorkstationStore.getState();
                    // Stop climbing if the musician manually grabbed the filter knob.
                    if (Math.abs(liveStore.knobs.filter - filterEntry.applied) > KNOB_MATCH_EPS) {
                        if (riserIntervalRef.current) {
                            clearInterval(riserIntervalRef.current);
                            riserIntervalRef.current = null;
                        }
                        return;
                    }
                    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
                    const progress = Math.min(1, Math.max(0, (now - currentRun.pressedAtMs) / FILTER_RISE_MS));
                    const shaped = Math.pow(progress, 1.55);
                    const nextVal = clampUnit(FILTER_RISE_START + (FILTER_RISE_END - FILTER_RISE_START) * shaped);
                    filterEntry.applied = nextVal;
                    liveStore.setKnob('filter', nextVal);
                }, 40);
                break;
            }
            case 'build_16':
                setWorkstationDelayTime(Math.max(0.055, (60 / effBpm) / 4));
                run.touchedDelayTime = true;
                applyKnob('delay', Math.max(store.knobs.delay, 0.86));
                applyKnob('room', Math.max(store.knobs.room, 0.88));
                applyKnob('resonance', Math.max(store.knobs.resonance, 0.68));
                applyKnob('filter', 0.68);
                break;
            case 'vinyl_brake':
                applyPitch(-0.08);
                applyKnob('filter', Math.min(store.knobs.filter, 0.22));
                applyKnob('reverb', Math.max(store.knobs.reverb, 0.56));
                break;
            case 'nudge_down':
                applyPitch(Math.max(-0.08, store.pitchRatio - 0.04));
                break;
            case 'nudge_up':
                applyPitch(Math.min(0.08, store.pitchRatio + 0.04));
                break;
        }

        activeRunRef.current = run;
        setActiveMacro(id);
    }, [clearTimers, restoreActiveMacro]);

    const handlePointerDown = useCallback((id: OledPerformanceMacroId, event: ReactPointerEvent<HTMLButtonElement>) => {
        stop(event);
        if (event.button !== 0) return;
        try {
            event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
            // Synthetic or headless events without active pointer id still work via normal up/cancel handlers.
        }
        pointerDownIdRef.current = id;
        engageMacro(id, event.timeStamp);
    }, [engageMacro]);

    const handlePointerUp = useCallback((id: OledPerformanceMacroId, tapHoldMs: number, event: ReactPointerEvent<HTMLButtonElement>) => {
        stop(event);
        if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
            try { event.currentTarget.releasePointerCapture(event.pointerId); } catch { /* ignore */ }
        }
        const wasPointerDown = pointerDownIdRef.current === id;
        pointerDownIdRef.current = null;
        const run = activeRunRef.current;
        if (!run || run.id !== id) return;

        // Sliding off the button and releasing ends the momentary effect immediately.
        if (wasPointerDown && isPointerOutsideButton(event)) {
            restoreActiveMacro();
            return;
        }

        const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const heldMs = (
            run.pressedTimeStamp !== null &&
            typeof event.timeStamp === 'number' &&
            Number.isFinite(event.timeStamp) &&
            event.timeStamp >= run.pressedTimeStamp
        )
            ? event.timeStamp - run.pressedTimeStamp
            : now - run.pressedAtMs;
        if (heldMs >= 220) {
            restoreActiveMacro();
            return;
        }

        if (releaseTimerRef.current) clearTimeout(releaseTimerRef.current);
        releaseTimerRef.current = setTimeout(() => {
            restoreActiveMacro();
        }, tapHoldMs);
    }, [restoreActiveMacro]);

    const handleLostPointerCapture = useCallback((id: OledPerformanceMacroId) => {
        // If pointer capture was lost while the pointer was still held (no pointerup ran), end immediately.
        if (pointerDownIdRef.current === id) {
            restoreActiveMacro();
        }
    }, [restoreActiveMacro]);

    const handleKeyboardOrAgentClick = useCallback((id: OledPerformanceMacroId, tapHoldMs: number, detail: number) => {
        // Pointer interactions (mouse/touch) dispatch click with detail > 0 after pointerup; ignore them.
        if (detail > 0) return;
        if (activeRunRef.current?.id === id) return;
        engageMacro(id);
        if (releaseTimerRef.current) clearTimeout(releaseTimerRef.current);
        releaseTimerRef.current = setTimeout(() => {
            restoreActiveMacro();
        }, tapHoldMs);
    }, [engageMacro, restoreActiveMacro]);

    return (
        <div
            className={`${styles.macroBar}${className ? ` ${className}` : ''}`}
            role="group"
            aria-label="DJ performance FX throws and pitch nudge"
        >
            <span className={styles.macroLabel}>FX THROW</span>
            {MACRO_BUTTONS.map((macro) => (
                <button
                    key={macro.id}
                    type="button"
                    className={styles.macroBtn}
                    data-macro={macro.id}
                    aria-label={macro.ariaLabel}
                    aria-pressed={activeMacro === macro.id}
                    onPointerDown={(event) => handlePointerDown(macro.id, event)}
                    onPointerUp={(event) => handlePointerUp(macro.id, macro.tapHoldMs, event)}
                    onPointerCancel={restoreActiveMacro}
                    onLostPointerCapture={() => handleLostPointerCapture(macro.id)}
                    onClick={(event) => {
                        stop(event);
                        handleKeyboardOrAgentClick(macro.id, macro.tapHoldMs, event.detail);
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
                onPointerDown={(event) => handlePointerDown('nudge_down', event)}
                onPointerUp={(event) => handlePointerUp('nudge_down', 480, event)}
                onPointerCancel={restoreActiveMacro}
                onLostPointerCapture={() => handleLostPointerCapture('nudge_down')}
                onClick={(event) => {
                    stop(event);
                    handleKeyboardOrAgentClick('nudge_down', 480, event.detail);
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
                onPointerDown={(event) => handlePointerDown('nudge_up', event)}
                onPointerUp={(event) => handlePointerUp('nudge_up', 480, event)}
                onPointerCancel={restoreActiveMacro}
                onLostPointerCapture={() => handleLostPointerCapture('nudge_up')}
                onClick={(event) => {
                    stop(event);
                    handleKeyboardOrAgentClick('nudge_up', 480, event.detail);
                }}
            >
                Nudge +
            </button>
            {showReset && (
                <button
                    type="button"
                    className={styles.resetMacroBtn}
                    aria-label="Reset hardware controls"
                    title="Reset all 3D knobs and pitch fader to default"
                    onClick={(event) => {
                        stop(event);
                        if (activeRunRef.current) restoreActiveMacro();
                        useWorkstationStore.getState().resetControls();
                        onReset?.();
                    }}
                >
                    Reset
                </button>
            )}
        </div>
    );
}
