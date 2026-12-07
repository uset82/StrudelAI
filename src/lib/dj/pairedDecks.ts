/** One controller per mounted browser tab. Access is granted by the pairing adapter. */
export type PairedDeck = 'A' | 'B';
export type DeckKnobs = Record<'low' | 'mid' | 'high' | 'filter' | 'echo' | 'fader', number>;
export type PairedDjCommand =
    | { action: 'play' | 'pause'; deck: PairedDeck }
    | ({ action: 'mix'; deck: PairedDeck } & Partial<DeckKnobs>)
    | { action: 'crossfader'; value: number }
    | { action: 'transition'; from: PairedDeck; bars: 4 | 8 | 16; style: 'smooth_blend' | 'bass_swap' | 'filter_sweep' | 'echo_out' };
export type PairedDjReceipt = {
    requestId: string;
    status: 'armed' | 'applied' | 'expired' | 'rejected';
    actualBar?: number;
    targetBar?: number;
    reason?: string;
};
export type PairedDeckState = DeckKnobs & { playing: boolean; bpm: number | null; bar: number | null };
export type PairedDjSnapshot = {
    decks: Record<PairedDeck, PairedDeckState>;
    crossfader: number;
    bpm: number | null;
    bar: number | null;
    section: string;
    audioUnlocked: boolean;
    recording: boolean;
    nextArmed: { requestId: string | null; targetBar: number } | null;
};

export type PairedDjObservation = { read: () => PairedDjReceipt; cancel?: () => void };
export type PairedDeckControlPort = {
    snapshot: () => PairedDjSnapshot;
    execute: (requestId: string, command: PairedDjCommand) => PairedDjObservation;
};

export function createPairedDeckRegistry() {
    let port: PairedDeckControlPort | null = null;
    const observations = new Map<string, PairedDjObservation>();
    function revoke() {
        for (const entry of observations.values()) entry.cancel?.();
        observations.clear();
    }
    return {
        bind(value: PairedDeckControlPort) {
            if (port !== value) revoke();
            port = value;
            return () => {
                if (port === value) {
                    revoke();
                    port = null;
                }
            };
        },
        snapshot: () => port?.snapshot() ?? null,
        apply(requestId: string, command: PairedDjCommand): PairedDjReceipt {
            const known = observations.get(requestId);
            if (known) return known.read();
            if (!port) return { requestId, status: 'rejected', reason: 'DJ workspace is unavailable.' };
            let observation: PairedDjObservation;
            try {
                observation = port.execute(requestId, command);
            } catch {
                observation = { read: () => ({ requestId, status: 'rejected', reason: 'The audio engine could not complete this action.' }) };
            }
            observations.set(requestId, observation);
            return observation.read();
        },
        receipt: (requestId: string) => observations.get(requestId)?.read(),
        revoke,
    };
}

const tabDecks = createPairedDeckRegistry();
export const bindPairedDecks = tabDecks.bind;
export const readPairedDecks = tabDecks.snapshot;
export const applyPairedDeckCommand = tabDecks.apply;
export const pairedDeckReceipt = tabDecks.receipt;
export const revokePairedDecks = tabDecks.revoke;
