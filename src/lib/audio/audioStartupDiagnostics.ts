export type HostAudioContext = 'top-level' | 'embedded';

export type SignalVerificationStatus =
    | 'pending'
    | 'signal_confirmed'
    | 'muted_by_mixer'
    | 'silent_host_blocked'
    | 'context_locked';

export interface AudioStartupDiagnostic {
    attemptId: number;
    timestampIso: string;
    source: 'dj' | 'code';
    action: string;
    hostContext: HostAudioContext;
    userActivationActive: boolean | null;
    userActivationEver: boolean | null;
    contextStateBefore: AudioContextState | 'unavailable';
    contextStateAfter: AudioContextState | 'unavailable';
    resumeTimedOut: boolean;
    sourceStarted: boolean;
    outputPeakDbfs: number | null;
    signalStatus: SignalVerificationStatus;
    blockedByHost: boolean;
    error: string | null;
}

export interface ResumeBoundedResult {
    state: AudioContextState | 'unavailable';
    timedOut: boolean;
    error: string | null;
}

export const AUDIO_RESUME_TIMEOUT_MS = 2500;
export const AUDIO_SIGNAL_THRESHOLD_DBFS = -55;

type DiagnosticListener = (history: readonly AudioStartupDiagnostic[]) => void;

const MAX_DIAGNOSTIC_HISTORY = 40;
let nextAttemptId = 1;
const diagnosticHistory: AudioStartupDiagnostic[] = [];
const listeners = new Set<DiagnosticListener>();

export function detectHostAudioContext(
    win: Pick<Window, 'self' | 'top'> | undefined = typeof window !== 'undefined' ? window : undefined,
): HostAudioContext {
    if (!win) return 'top-level';
    try {
        return win.self !== win.top ? 'embedded' : 'top-level';
    } catch {
        // Cross-origin frame access throws SecurityError -> guaranteed embedded host.
        return 'embedded';
    }
}

export function readUserActivationState(
    nav: (Pick<Navigator, 'userAgent'> & { userActivation?: { isActive?: boolean; hasBeenActive?: boolean } }) | undefined =
        typeof navigator !== 'undefined' ? (navigator as Navigator & { userActivation?: { isActive?: boolean; hasBeenActive?: boolean } }) : undefined,
): { isActive: boolean | null; hasBeenActive: boolean | null } {
    const activation = nav?.userActivation;
    if (!activation) return { isActive: null, hasBeenActive: null };
    return {
        isActive: typeof activation.isActive === 'boolean' ? activation.isActive : null,
        hasBeenActive: typeof activation.hasBeenActive === 'boolean' ? activation.hasBeenActive : null,
    };
}

/**
 * Awaits AudioContext.resume() with a strict upper bound so embedded hosts that
 * leave resume() unresolved (autoplay-muted panes or cross-origin iframes) fail
 * fast and report diagnostics instead of hanging indefinitely.
 */
export async function resumeAudioContextBounded(
    ctx: Pick<AudioContext, 'state' | 'resume'> | null | undefined,
    options?: { timeoutMs?: number; existingResume?: Promise<void> | null },
): Promise<ResumeBoundedResult> {
    if (!ctx) {
        return { state: 'unavailable', timedOut: false, error: 'Web Audio API is unavailable in this host.' };
    }
    if (ctx.state === 'running') {
        return { state: 'running', timedOut: false, error: null };
    }
    if (ctx.state === 'closed') {
        return { state: 'closed', timedOut: false, error: 'AudioContext is closed.' };
    }

    const timeoutMs = options?.timeoutMs ?? AUDIO_RESUME_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;

    try {
        const resumePromise = options?.existingResume ?? ctx.resume();
        const timeoutPromise = new Promise<'timeout'>((resolve) => {
            timer = setTimeout(() => {
                timedOut = true;
                resolve('timeout');
            }, timeoutMs);
        });

        await Promise.race([
            resumePromise.then(() => 'settled' as const),
            timeoutPromise,
        ]);

        const state = ctx.state as AudioContextState;
        if (state === 'running') {
            return { state: 'running', timedOut: false, error: null };
        }
        if (timedOut) {
            return {
                state,
                timedOut: true,
                error: `AudioContext.resume() timed out after ${timeoutMs} ms (state stayed "${state}").`,
            };
        }
        return {
            state,
            timedOut: false,
            error: `AudioContext stayed "${state}" after resume().`,
        };
    } catch (err) {
        return {
            state: ctx.state,
            timedOut: false,
            error: err instanceof Error ? err.message : 'AudioContext.resume() rejected.',
        };
    } finally {
        if (timer !== undefined) clearTimeout(timer);
    }
}

export function classifyPlaybackSignal(params: {
    contextState: AudioContextState | 'unavailable';
    sourceStarted: boolean;
    outputPeakDbfs: number | null;
    mixerMuted: boolean;
    hostContext: HostAudioContext;
    silenceFloorDbfs?: number;
}): SignalVerificationStatus {
    const threshold = params.silenceFloorDbfs ?? AUDIO_SIGNAL_THRESHOLD_DBFS;
    if (params.contextState !== 'running') return 'context_locked';
    if (!params.sourceStarted) return 'pending';
    if (params.outputPeakDbfs !== null && Number.isFinite(params.outputPeakDbfs) && params.outputPeakDbfs > threshold) {
        return 'signal_confirmed';
    }
    if (params.mixerMuted) return 'muted_by_mixer';
    if (params.hostContext === 'embedded') return 'silent_host_blocked';
    return 'pending';
}

export function shouldOfferOpenInBrowser(diag: AudioStartupDiagnostic | null | undefined): boolean {
    if (!diag) return false;
    if (diag.hostContext !== 'embedded') return false;
    return (
        diag.blockedByHost ||
        diag.resumeTimedOut ||
        diag.contextStateAfter !== 'running' ||
        diag.signalStatus === 'silent_host_blocked'
    );
}

export function formatAudioStartupSummary(diag: AudioStartupDiagnostic): string {
    const hostLabel = diag.hostContext === 'embedded' ? 'embedded pane' : 'browser';
    if (diag.signalStatus === 'signal_confirmed') {
        const peak = diag.outputPeakDbfs !== null ? `${diag.outputPeakDbfs.toFixed(1)} dBFS` : 'active';
        return `Audio running in ${hostLabel} (${peak}).`;
    }
    if (diag.signalStatus === 'muted_by_mixer') {
        return `Audio engine running, but output is muted by mixer fader/crossfader.`;
    }
    if (diag.signalStatus === 'silent_host_blocked') {
        return `This ${hostLabel} kept audio silent after starting playback. Open StrudelAI in a full browser tab to hear output.`;
    }
    if (diag.contextStateAfter !== 'running') {
        if (diag.hostContext === 'embedded') {
            return `Audio unlock failed in this embedded pane (${diag.error ?? `state: ${diag.contextStateAfter}`}). Open in browser instead of retrying here.`;
        }
        return `Audio did not start (${diag.error ?? `state: ${diag.contextStateAfter}`}). Click once directly in the page to unlock audio.`;
    }
    return `Audio context running in ${hostLabel}.`;
}

function publishHistory() {
    const snapshot = [...diagnosticHistory];
    if (typeof window !== 'undefined') {
        (window as Window & { __STRUDEL_AUDIO_DIAGNOSTICS__?: readonly AudioStartupDiagnostic[] }).__STRUDEL_AUDIO_DIAGNOSTICS__ = snapshot;
    }
    for (const listener of listeners) {
        try {
            listener(snapshot);
        } catch {
            /* ignore listener failure */
        }
    }
}

export function recordAudioStartupDiagnostic(
    input: Omit<AudioStartupDiagnostic, 'attemptId' | 'timestampIso'>,
): AudioStartupDiagnostic {
    const entry: AudioStartupDiagnostic = {
        ...input,
        attemptId: nextAttemptId++,
        timestampIso: new Date().toISOString(),
    };
    diagnosticHistory.push(entry);
    if (diagnosticHistory.length > MAX_DIAGNOSTIC_HISTORY) {
        diagnosticHistory.splice(0, diagnosticHistory.length - MAX_DIAGNOSTIC_HISTORY);
    }
    publishHistory();
    return entry;
}

export function updateAudioStartupDiagnostic(
    attemptId: number,
    patch: Partial<Omit<AudioStartupDiagnostic, 'attemptId' | 'timestampIso'>>,
): AudioStartupDiagnostic | null {
    const index = diagnosticHistory.findIndex((item) => item.attemptId === attemptId);
    if (index < 0) return null;
    const updated: AudioStartupDiagnostic = { ...diagnosticHistory[index], ...patch };
    diagnosticHistory[index] = updated;
    publishHistory();
    return updated;
}

export function getAudioStartupDiagnostics(): readonly AudioStartupDiagnostic[] {
    return [...diagnosticHistory];
}

export function getLatestAudioStartupDiagnostic(source?: 'dj' | 'code'): AudioStartupDiagnostic | null {
    for (let i = diagnosticHistory.length - 1; i >= 0; i--) {
        if (!source || diagnosticHistory[i].source === source) return diagnosticHistory[i];
    }
    return null;
}

export function subscribeAudioStartupDiagnostics(listener: DiagnosticListener): () => void {
    listeners.add(listener);
    listener(getAudioStartupDiagnostics());
    return () => {
        listeners.delete(listener);
    };
}

export function resetAudioStartupDiagnosticsForTest(): void {
    diagnosticHistory.length = 0;
    nextAttemptId = 1;
    publishHistory();
}
