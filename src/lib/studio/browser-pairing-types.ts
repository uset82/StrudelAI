import type { LiveCommandOptions } from './performanceProtocol';
import type { StudioTrack } from './commands';
import type { StudioArrangementPlan } from './arrangementPlan';
import type { StudioSsnnPresetPlan } from './ssnnPlan';
import type { StudioVoicePresetPlan } from './voicePlan';
import type { HostedDiagnostic, HostedPendingMultiTrackDraft, HostedPendingRangeDraft } from './hostedLanes';
import { z } from 'zod';
import type { mixerPlanSchema } from './mixerPlan';
import type { GardenVariationReceipt, GardenVariationRequest } from './gardenPaired';
import { editorCommandSchema, type EditorCommandResult } from './editorBridge';

export const browserEditorCommandSchema = z.strictObject({
    kind: z.literal('editor_command'),
    requestId: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
    expiresAt: z.number(),
    command: editorCommandSchema,
});

export type StudioEditorCommandAck = { requestId: string; status: 'done' | 'rejected'; result: EditorCommandResult };

export type StudioPairingDraft = {
    performance?: LiveCommandOptions;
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
    performance?: LiveCommandOptions;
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
export type StudioDirectAck = StudioPairingAck | { requestId: string; status: 'applied' | 'expired' | 'armed'; targetBar?: number; actualBar?: number; reason?: string };
