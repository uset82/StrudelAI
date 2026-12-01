import type { StudioTrack } from './commands';
import type { StudioArrangementPlan } from './arrangementPlan';
import type { StudioSsnnPresetPlan } from './ssnnPlan';
import type { StudioVoicePresetPlan } from './voicePlan';
import type { HostedDiagnostic, HostedPendingMultiTrackDraft, HostedPendingRangeDraft } from './hostedLanes';
import type { z } from 'zod';
import type { mixerPlanSchema } from './mixerPlan';
import type { GardenVariationReceipt, GardenVariationRequest } from './gardenPaired';

export type StudioPairingDraft = {
    requestId: string;
    trackId: StudioTrack;
    source: string;
    baseRevision: number;
    expiresAt: number;
};

export type StudioPairedMultiTrackDraft = HostedPendingMultiTrackDraft;
export type StudioPairedTrackProposal = StudioPairingDraft | StudioPairedMultiTrackDraft | HostedPendingRangeDraft;

export type StudioPairedArrangementDraft = {
    kind: 'arrangement';
    requestId: string;
    plan: StudioArrangementPlan;
    expiresAt: number;
};

export type StudioPairedSsnnPreset = {
    kind: 'ssnn';
    requestId: string;
    plan: StudioSsnnPresetPlan;
    expiresAt: number;
};

export type StudioPairedVoicePreset = {
    kind: 'voice';
    requestId: string;
    plan: StudioVoicePresetPlan;
    expiresAt: number;
};

export type StudioPairedMixerEdit = {
    kind: 'mixer';
    requestId: string;
    plan: z.infer<typeof mixerPlanSchema>;
    expiresAt: number;
};

export type StudioPairedGardenVariation = {
    kind: 'garden';
    requestId: string;
    request: GardenVariationRequest;
    expiresAt: number;
};

export type StudioPairingPending = StudioPairingDraft | StudioPairedArrangementDraft | StudioPairedSsnnPreset | StudioPairedVoicePreset | StudioPairedMixerEdit | StudioPairedGardenVariation;

export type StudioPairingAck = { requestId: string; status: 'staged' | 'rejected'; reason?: string; diagnostics?: HostedDiagnostic[]; garden?: GardenVariationReceipt };
