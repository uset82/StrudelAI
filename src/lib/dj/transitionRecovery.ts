import type { DjSmartTransitionStyle } from './preListenRender';

export type DjDeckId = 'A' | 'B';

export interface DjTransitionMixSnapshot {
    crossfader: number;
    deckAFader: number;
    deckBFader: number;
    deckAEqLow: number;
    deckAEqMid: number;
    deckAEqHigh: number;
    deckBEqLow: number;
    deckBEqMid: number;
    deckBEqHigh: number;
    killLowA: boolean;
    killMidA: boolean;
    killHighA: boolean;
    killLowB: boolean;
    killMidB: boolean;
    killHighB: boolean;
    deckAFilter: number;
    deckBFilter: number;
    echoA: number;
    reverbA: number;
    echoB: number;
    reverbB: number;
}

export interface DjCancelledTransitionRecovery {
    reason: string;
    style: DjSmartTransitionStyle;
    from: DjDeckId;
    snapshot: DjTransitionMixSnapshot;
    cancelledAtMs: number;
}

export type DjTransitionEditAction =
    | { kind: 'set_hotcue'; deck: DjDeckId; slot: number }
    | { kind: 'recall_hotcue'; deck: DjDeckId; slot: number }
    | { kind: 'fx_pad_toggle'; deck: DjDeckId; fx: string }
    | { kind: 'slicer_seek'; deck: DjDeckId }
    | { kind: 'beat_jump'; deck: DjDeckId }
    | { kind: 'loop_pad'; deck: DjDeckId }
    | { kind: 'sampler_pad'; deck: DjDeckId }
    | { kind: 'cue_reference'; deck: DjDeckId }
    | { kind: 'crossfader' }
    | { kind: 'channel_fader'; deck: DjDeckId }
    | { kind: 'kill_low'; deck: DjDeckId }
    | { kind: 'filter'; deck: DjDeckId }
    | { kind: 'fx_send'; deck: DjDeckId; fx: 'echo' | 'reverb' | 'flanger' | 'roll' }
    | { kind: 'stop_deck'; deck: DjDeckId }
    | { kind: 'replace_source'; deck: DjDeckId }
    | { kind: 'tempo_or_seek'; deck: DjDeckId };

/**
 * Decides whether a performer edit actually invalidates an in-flight DJ transition.
 * Unrelated edits (setting an unused hot cue, toggling FX pads, sampler hits,
 * headphone Ref switching, or non-owned FX sends) return null so transitions survive them.
 */
export function getTransitionInvalidationReason(
    action: DjTransitionEditAction,
    activeStyle: DjSmartTransitionStyle,
    activeFrom: DjDeckId,
): string | null {
    switch (action.kind) {
        case 'set_hotcue':
        case 'fx_pad_toggle':
        case 'sampler_pad':
        case 'cue_reference':
            return null;

        case 'fx_send':
            if (activeStyle === 'echo_out' && action.deck === activeFrom && (action.fx === 'echo' || action.fx === 'reverb')) {
                return `Transition cancelled: manual Deck ${action.deck} ${action.fx} override during Echo Out.`;
            }
            return null;

        case 'kill_low':
            if (activeStyle === 'bass_swap') {
                return `Transition cancelled: manual Deck ${action.deck} Low Kill override during Bass Swap.`;
            }
            return null;

        case 'filter':
            if (activeStyle === 'filter_sweep') {
                return `Transition cancelled: manual Deck ${action.deck} Filter override during Filter Sweep.`;
            }
            return null;

        case 'crossfader':
            return 'Transition cancelled by the manual crossfader.';

        case 'channel_fader':
            return `Transition cancelled by the manual Deck ${action.deck} fader.`;

        case 'recall_hotcue':
            return `Transition cancelled: recalled Hot Cue ${action.slot + 1} on Deck ${action.deck}.`;

        case 'slicer_seek':
        case 'beat_jump':
            return `Transition cancelled: beat-slice jump on Deck ${action.deck}.`;

        case 'loop_pad':
            return `Transition cancelled: beat loop engaged on Deck ${action.deck}.`;

        case 'stop_deck':
            return `Transition cancelled: Deck ${action.deck} playback stopped.`;

        case 'replace_source':
            return `Transition cancelled: Deck ${action.deck} source was replaced.`;

        case 'tempo_or_seek':
            return `Transition cancelled: Deck ${action.deck} timing or tempo changed.`;
    }
}
