import type { StudioDiagnostic, StudioProject } from './commands';
import type { StudioArrangementSnapshot } from './arrangementPlan';
import type { StudioSsnnSnapshot } from './ssnnPlan';
import type { StudioVoiceSnapshot } from './voicePlan';
import type { StudioMixerSnapshot } from './mixerPlan';
import type { StudioPairingAck } from './browser-pairing-types';

export type LaneSnapshots = {
    arrangement?: StudioArrangementSnapshot; ssnn?: StudioSsnnSnapshot;
    voice?: StudioVoiceSnapshot; mixer?: StudioMixerSnapshot;
};
export type LaneConsent = { shareArrangement: boolean; shareSsnn: boolean; shareVoice: boolean; shareMixer: boolean };

// Project a fresh allowlist on every start/sync. Never spread the whole project or hook props.
export function browserSharedSnapshot({ tracks, revision }: Pick<StudioProject, 'tracks' | 'revision'>, consent: LaneConsent, lanes: LaneSnapshots, meter?: () => StudioMixerSnapshot['levels']) {
    const levels = consent.shareMixer && lanes.mixer ? meter?.() : undefined;
    return {
        tracks, revision,
        ...(consent.shareArrangement && lanes.arrangement ? { arrangement: lanes.arrangement } : {}),
        ...(consent.shareSsnn && lanes.ssnn ? { ssnn: lanes.ssnn } : {}),
        ...(consent.shareVoice && lanes.voice ? { voice: lanes.voice } : {}),
        ...(consent.shareMixer && lanes.mixer ? { mixer: levels ? { ...lanes.mixer, levels } : lanes.mixer } : {}),
    };
}

export function draftDiagnosticAck(requestId: string, diagnostics: StudioDiagnostic[]): StudioPairingAck {
    return {
        requestId, status: 'rejected', reason: 'The draft did not pass the browser’s Strudel validation.',
        diagnostics: diagnostics.slice(0, 10).map(({ line, column, message }) => ({ line, column, message: message.slice(0, 200) })),
    };
}

// The local v1 broker has a strict ack schema. Detailed diagnostics are additive on hosted v1.2 only.
export function browserWireAck(ack: StudioPairingAck, hosted: boolean) {
    const { diagnostics, ...basic } = ack;
    return hosted && ack.status === 'rejected' && diagnostics?.length ? { ...basic, diagnostics } : basic;
}
