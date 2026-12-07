import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { liveTimingSchema, liveRampSchema } from '../performanceProtocol';
import { STUDIO_TRACKS } from '../commands';
import { HostedPairingError, hostedRequestIdSchema, hostedRevisionSchema } from '../hosted/types';
import type { HostedCallContext, HostedPairingService } from '../hosted/service';
import { CONTROL_SCOPE, pluginOrigin } from './auth';
import { deckCommandSchema } from './deckProtocol';

const studio = z.string().min(40).max(240).regex(/^[A-Za-z0-9_-]+$/).describe('Opaque studio reference returned by pair_studio for this session.');
const trackId = z.enum(STUDIO_TRACKS);
const change = z.strictObject({ trackId, source: z.string().max(4096) });
const mixOp = z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('set_gain'), trackId, gain: z.number().min(0).max(1),
        from: liveRampSchema.shape.from.optional(), durationBars: liveRampSchema.shape.durationBars.optional() }),
    z.strictObject({ type: z.literal('set_mute'), trackId, muted: z.boolean() }),
    z.strictObject({ type: z.literal('set_solo'), trackId, solo: z.boolean() }),
]);
const schemas = {
    pair_studio: z.strictObject({}),
    read_studio: z.strictObject({ studio }),
    edit_tracks: z.strictObject({ studio, requestId: hostedRequestIdSchema, baseRevision: hostedRevisionSchema, timing: liveTimingSchema.optional(), edits: z.array(change).min(1).max(5) }),
    mix_tracks: z.strictObject({ studio, requestId: hostedRequestIdSchema, baseRevision: hostedRevisionSchema, timing: liveTimingSchema.optional(), operations: z.array(mixOp).min(1).max(12) }),
    edit_status: z.strictObject({ studio, requestId: hostedRequestIdSchema, target: z.literal('decks').optional() }),
    control_decks: z.strictObject({ studio, requestId: hostedRequestIdSchema, command: deckCommandSchema }),
};
type Tool = keyof typeof schemas;
const descriptions: Record<Tool, [string, string]> = {
    pair_studio: ['Request a studio connection', 'Show studioUrl and its local approval deadline from expiresAt. The musician can paste the full link in the Code tab containing their draft or open it for a new tab. Read the studio after approval.'],
    read_studio: ['Read studio tracks and mixer', 'Read the five track patterns and shared mixer controls with their separate revisions. When available, check scoreState and editableTrackIds before editing and mixer.routedTrackIds before mixing.'],
    edit_tracks: ['Edit track patterns', 'Apply requested Strudel track replacements to the paired editor at its current revision. Optionally arm the edit for the next bar or eight-bar phrase using takeId and afterBar from read_studio.performance. Use a unique requestId per edit and reuse it for retries. Read edit_status for the browser result.'],
    mix_tracks: ['Adjust the track mixer', 'Apply requested gain, mute or solo settings at the current mixer revision. Use timing from read_studio.performance to arm a move. For a gain fade supply from, gain (destination) and durationBars together. Reuse requestId when retrying. Read edit_status for the browser result.'],
    edit_status: ['Check an edit', 'Read the status of a change requested through this plugin. Pending awaits delivery. Armed has a targetBar. Applied reports the actualBar of the change; expired means the musical boundary passed.'],
    control_decks: ['Control the authorized DJ decks', 'After the musician grants DJ control, read the decks in read_studio. Play or pause a loaded deck, set EQ/filter/echo/fader or the crossfader (0=A, 1=B), or arm one timed transition. Reuse the same requestId for a retry. Read edit_status with target decks for the browser receipt.'],
};
export const pluginTools = (Object.keys(schemas) as Tool[]).map(name => {
    const readOnly = name === 'read_studio' || name === 'edit_status';
    const { $schema, ...inputSchema } = z.toJSONSchema(schemas[name]);
    void $schema;
    return {
        name, title: descriptions[name][0], description: descriptions[name][1], inputSchema,
        annotations: { readOnlyHint: readOnly, destructiveHint: name === 'edit_tracks' || name === 'mix_tracks' || name === 'control_decks', openWorldHint: false },
        securitySchemes: [{ type: 'oauth2', scopes: [CONTROL_SCOPE] }],
    };
});

// Legacy MCP sessions carry authority themselves. Never send their raw IDs through chat.
// Bind each opaque reference to the authenticated musician. The hosted store enforces its lifetime.
function sessionKey(env: NodeJS.ProcessEnv): Buffer {
    const secret = env.STRUDEL_PLUGIN_SESSION_KEY;
    if (!secret || Buffer.byteLength(secret) < 32) throw new HostedPairingError('unavailable', 'Studio session keys are not configured.', 503);
    return createHash('sha256').update('strudel-plugin-ref-v1\0').update(secret).digest();
}
function seal(id: string, key: Buffer, principal: string): string {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(Buffer.from(principal));
    const data = Buffer.concat([cipher.update(id, 'utf8'), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), data]).toString('base64url');
}
function open(reference: string, key: Buffer, principal: string): string {
    try {
        const buffer = Buffer.from(reference, 'base64url');
        const decipher = createDecipheriv('aes-256-gcm', key, buffer.subarray(0, 12));
        decipher.setAuthTag(buffer.subarray(12, 28));
        decipher.setAAD(Buffer.from(principal));
        return Buffer.concat([decipher.update(buffer.subarray(28)), decipher.final()]).toString('utf8');
    } catch {
        throw new HostedPairingError('not_paired', 'Pair your studio again to continue.', 403);
    }
}

export async function callPluginTool(service: HostedPairingService, env: NodeJS.ProcessEnv, principal: string, name: string, raw: unknown) {
    if (!Object.hasOwn(schemas, name)) throw new HostedPairingError('unknown_tool', 'Unknown StrudelAI tool.', 400);
    const context: HostedCallContext = { rateLimitKey: principal };
    const key = sessionKey(env);
    if (name === 'pair_studio') {
        schemas.pair_studio.parse(raw);
        const { mcpSessionId, unpairedExpiresAt } = await service.initializePluginPairing(context);
        const connectionRequest = seal(mcpSessionId, key, 'browser-approval-only');
        const link = new URL('/', pluginOrigin(env));
        link.searchParams.set('studioRequest', connectionRequest);
        link.searchParams.set('studioRequestExpiresAt', String(unpairedExpiresAt));
        link.hash = 'studio=code';
        return { studio: seal(mcpSessionId, key, principal), connectionRequest, studioUrl: link.href, expiresAt: unpairedExpiresAt };
    }
    if (name === 'read_studio') {
        const input = schemas.read_studio.parse(raw);
        const snapshot = await service.mcpGetProject(open(input.studio, key, principal), context);
        const mix = snapshot.mixer;
        const tracks = mix && Object.fromEntries(STUDIO_TRACKS.map(track => {
            const { gain, muted, solo } = mix.effective?.[track] ?? mix.tracks[track];
            return [track, { gain, muted, solo }];
        }));
        const { scoreState } = snapshot;
        return {
            revision: snapshot.revision, tracks: snapshot.tracks,
            ...(snapshot.panel ? { panel: snapshot.panel } : {}),
            ...(snapshot.decks ? { decks: snapshot.decks } : {}),
            ...(snapshot.performance ? { performance: snapshot.performance } : {}),
            ...(scoreState ? { scoreState, editableTrackIds: scoreState === 'unmapped' ? [] : STUDIO_TRACKS } : {}),
            ...(scoreState === 'unmapped' ? {
                recoveryHint: 'Ask the musician to place their existing music in a top-level stack with one labelled section per track. For example: stack(\n  // drums\n  s("bd*4")\n). Read the studio again after they finish.',
            } : {}),
            mixer: mix ? { revision: mix.revision, bpm: mix.bpm, tracks,
                ...(mix.routedTrackIds ? { routedTrackIds: mix.routedTrackIds } : {}) } : null,
        };
    }
    if (name === 'edit_status') {
        const input = schemas.edit_status.parse(raw);
        const receipt = await service.mcpGetRequestStatus(open(input.studio, key, principal), input.requestId, { ...context, directControl: true, deckReceipt: input.target === 'decks' });
        const { requestId, status, applied, expiresAt, reason, diagnostics, targetBar, actualBar } = receipt;
        return { requestId, status, applied, expiresAt, reason, diagnostics, targetBar, actualBar };
    }
    const direct: HostedCallContext = { ...context, directControl: true };
    if (name === 'control_decks') {
        const input = schemas.control_decks.parse(raw);
        return service.mcpControlDecks(open(input.studio, key, principal), input.requestId, input.command, context);
    }
    if (name === 'edit_tracks') {
        const { studio: ref, requestId, baseRevision, edits, timing } = schemas.edit_tracks.parse(raw);
        if (timing) direct.performance = { timing };
        const id = open(ref, key, principal);
        if (edits.length === 1) return service.mcpProposeDraft(id, { ...edits[0], baseRevision, requestId }, direct);
        return service.mcpProposeMultiTrackDraft(id, { baseRevision, requestId, edits }, direct);
    }
    const { studio: ref, requestId, baseRevision, operations, timing } = schemas.mix_tracks.parse(raw);
    const ramps = operations.flatMap(op => {
        if (op.type !== 'set_gain' || (op.from === undefined && op.durationBars === undefined)) return [];
        if (!timing || op.from === undefined || op.durationBars === undefined)
            throw new HostedPairingError('invalid_input', 'A gain ramp requires timing, from and durationBars.', 400);
        return [{ trackId: op.trackId, from: op.from, durationBars: op.durationBars }];
    });
    if (ramps.some(r => operations.filter(op => op.type === 'set_gain' && op.trackId === r.trackId).length !== 1))
        throw new HostedPairingError('invalid_input', 'Specify one gain destination per ramped track.', 400);
    if (timing) direct.performance = { timing, ...(ramps.length ? { ramps } : {}) };
    const plain = operations.map(op => op.type === 'set_gain'
        ? { type: op.type, trackId: op.trackId, gain: op.gain } : op);
    return service.mcpProposeLaneDraft(open(ref, key, principal), { lane: 'mixer', requestId, plan: { version: 1, baseRevision, operations: plain } }, direct);
}

/** Only the same-origin studio approval route accepts this non-authorizing reference. */
export function openConnectionRequest(reference: string, env: NodeJS.ProcessEnv): string {
    return open(reference, sessionKey(env), 'browser-approval-only');
}
