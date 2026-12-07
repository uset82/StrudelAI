import type { StudioProject } from './commands';
import type { StudioArrangementSnapshot } from './arrangementPlan';
import type { StudioSsnnSnapshot } from './ssnnPlan';
import type { StudioVoiceSnapshot } from './voicePlan';
import type { StudioMixerSnapshot } from './mixerPlan';
import { toHostedDiagnostics, type StudioScoreState } from './hostedLanes';
import type { StudioPairingAck } from './browser-pairing-types';
import type { EditorSnapshot } from './editorBridge';
import { readSsnnMatchBrowserSnapshot } from './ssnnMatchBridge';
import type { StudioPanel } from './panelIdentity';

export type LaneSnapshots = {
    arrangement?: StudioArrangementSnapshot; ssnn?: StudioSsnnSnapshot;
    voice?: StudioVoiceSnapshot; mixer?: StudioMixerSnapshot;
    editor?: EditorSnapshot;
    getPanel?: () => StudioPanel;
};
export type LaneConsent = { shareArrangement: boolean; shareSsnn: boolean; shareVoice: boolean; shareMixer: boolean; shareEditor?: boolean; sharePanel?: boolean };

// Project a fresh allowlist on every start/sync. Never spread the whole project or hook props.
type SharedProject = Pick<StudioProject, 'tracks' | 'revision'> & { scoreState?: StudioScoreState };
export function browserSharedSnapshot({ tracks, revision, scoreState }: SharedProject, consent: LaneConsent, lanes: LaneSnapshots, meter?: () => StudioMixerSnapshot['levels']) {
    const levels = consent.shareMixer && lanes.mixer ? meter?.() : undefined;
    const match = consent.shareSsnn && lanes.ssnn ? readSsnnMatchBrowserSnapshot() : undefined;
    return {
        tracks, revision,
        ...(consent.sharePanel && lanes.getPanel ? { panel: lanes.getPanel() } : {}),
        ...(scoreState ? { scoreState } : {}),
        ...(consent.shareArrangement && lanes.arrangement ? { arrangement: lanes.arrangement } : {}),
        ...(consent.shareSsnn && lanes.ssnn ? { ssnn: match ? { ...lanes.ssnn, match } : lanes.ssnn } : {}),
        ...(consent.shareVoice && lanes.voice ? { voice: lanes.voice } : {}),
        ...(consent.shareMixer && lanes.mixer ? { mixer: levels ? { ...lanes.mixer, levels } : lanes.mixer } : {}),
        ...(consent.shareEditor && lanes.editor ? { editor: lanes.editor } : {}),
    };
}

export function draftDiagnosticAck(requestId: string, diagnostics: Parameters<typeof toHostedDiagnostics>[0]): StudioPairingAck {
    return {
        requestId, status: 'rejected', reason: 'The draft did not pass the browser’s Strudel validation.',
        diagnostics: toHostedDiagnostics(diagnostics),
    };
}

// The local v1 broker has a strict ack schema. Detailed diagnostics are additive on hosted v1.2 only.
export function browserWireAck(ack: StudioPairingAck, hosted: boolean) {
    const { diagnostics, ...basic } = ack;
    return hosted && ack.status === 'rejected' && diagnostics?.length ? { ...basic, diagnostics } : basic;
}
