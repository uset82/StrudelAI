export const STUDIO_TRANSPORT_ACTIONS = { start: true, stop: false } as const;
export type StudioTransportAction = keyof typeof STUDIO_TRANSPORT_ACTIONS;
export type StudioTransportOrigin = 'local' | 'paired';
export type StudioTransportStartGate = {
    canStart: () => boolean;
    /** Right before the first notes are planned, when nothing sounds yet. */
    starting?: () => void;
    committed: () => void;
};

type TransportRuntime = {
    audioUnlocked: () => boolean;
    requestLocalUnlock: () => void;
    setArmed: (armed: boolean) => void;
};

/** Shared browser action registry. Remote callers can never initialize or resume audio here. */
export function dispatchStudioTransport(action: StudioTransportAction, origin: StudioTransportOrigin, runtime: TransportRuntime): boolean {
    // A musician can always disarm playback, even with a suspended context.
    if (origin === 'local' && action === 'stop') {
        runtime.setArmed(false);
        return true;
    }
    if (!runtime.audioUnlocked()) {
        if (origin === 'local') runtime.requestLocalUnlock();
        return false;
    }
    runtime.setArmed(STUDIO_TRANSPORT_ACTIONS[action]);
    return true;
}

/** Transport is runtime state; keep track sources and every project field untouched. */
export function setStudioTransportState<T extends { isPlaying: boolean }>(state: T, armed: boolean): T {
    return state.isPlaying === armed ? state : { ...state, isPlaying: armed };
}
