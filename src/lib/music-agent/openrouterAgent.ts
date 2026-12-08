import { OpenRouter, callModel, maxCost, stepCountIs, tool } from '@openrouter/agent';
import { z } from 'zod';
import {
    assertCloudflareFreeModel,
    createCloudflareOpenRouterBeforeRequestHook,
    getOpenRouterApiKey,
    getOpenRouterHeaders,
    getOpenRouterModelCandidates,
    getOpenRouterTimeoutMs,
    shouldTryNextFreeModel,
} from '@/lib/ai/openrouter-config';
import { buildMusicContext, routeMusicIntent, isPureChatGreeting, getMultilingualChatReply, type MusicContext, type MusicIntent } from '@/lib/music/musicIntent';
import type { SonicSessionState, InstrumentType } from '@/types/sonic';
import type { AgentUpdateResponse, TrackMap } from '@/lib/music/genreTemplates';
import { validateGeneratedTracks } from '@/lib/music/strudelValidation';
import { validateStrudelCode } from '@/agents/StrudelCodeAudioValidationAgent';
import { GENRE_STYLE_TRAITS } from './styleTraits';
import {
    TrackMapSchema,
    TRACK_IDS,
    type MusicAgentPipelineResult,
} from './types';
import {
    buildLocalMusicAgentPipeline,
    formatAgentGrounding,
    preservesStudioInstruments,
    toAgentUpdateResponse,
} from './pipeline';
import {
    cacheBuiltInFallback,
    cachedBuiltInFallback,
    markProviderQuota,
    providerFailureKind,
    providerQuotaCoolingDown,
    providerRequestKey,
    providerStatusCode,
    withBuiltInGeneratorNotice,
    type ProviderFailureKind,
} from './providerFallback';
import {
    sanitizeStrudelTrack,
    scrubUnsafeTracks,
    workstationResponseFields,
    type WorkstationContext,
} from './soundDesign';
import {
    extractCodeFromMarkdown,
    sanitizeGeneratedCode,
    cleanStrudelCode,
    parseStrudelCodeToTracks,
} from '@/lib/music/codeExtractor';

type MusicAgentResponseSource = MusicAgentPipelineResult['source'] | 'openrouter_agent';

type MusicAgentDebugMetadata = {
    source: MusicAgentResponseSource;
    providerFailure?: ProviderFailureKind | null;
    genre: string;
    requestedScope: string;
    targetTracks: string[];
    validation: MusicAgentPipelineResult['validation'];
    review: Pick<MusicAgentPipelineResult['review'], 'score' | 'matchesIntent' | 'listenability' | 'problems' | 'improvements'>;
    traces: MusicAgentPipelineResult['traces'];
};

function getFriendlyChatReply(prompt: string): string {
    return getMultilingualChatReply(prompt);
}

type AgentUpdateResponseWithDebug = AgentUpdateResponse & {
    debug?: MusicAgentDebugMetadata;
    displayCode?: string;
    musicalKey?: string;
    bars?: number;
};

// Built on first use. The OpenRouter client throws when the key is empty, and
// constructing it at module scope took the whole route down at import time on
// an unconfigured deployment instead of letting the caller fall back.
let agentClient: OpenRouter | null = null;
let agentClientApiKey = '';

function getAgentClient(): OpenRouter {
    const apiKey = getOpenRouterApiKey();
    if (!apiKey) {
        throw new Error('OPENROUTER_API_KEY is not configured; the music agent cannot call a provider.');
    }
    if (!agentClient || agentClientApiKey !== apiKey) {
        agentClientApiKey = apiKey;
        const headers = getOpenRouterHeaders();
        agentClient = new OpenRouter({
            apiKey,
            timeoutMs: getOpenRouterTimeoutMs(),
            httpReferer: headers['HTTP-Referer'],
            appTitle: headers['X-Title'],
            hooks: [createCloudflareOpenRouterBeforeRequestHook()],
        });
    }
    return agentClient;
}

function extractJson(text: string) {
    const direct = text.trim();
    if (direct.startsWith('{') && direct.endsWith('}')) return direct;
    const fenced = direct.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced) return fenced[1].trim();
    const object = direct.match(/\{[\s\S]*"tracks"[\s\S]*\}/);
    return object?.[0]?.trim() || null;
}

function stripUnsupported(code: string) {
    return code
        .replace(/[“”„‟«»]/g, '"')
        .replace(/[‘’‚‛‹›`]/g, "'")
        .replace(/^\s*\$:\s*/gm, '')
        .replace(/\.bank\([^)]*\)/gi, '')
        .replace(/\.slider\([^)]*\)/gi, '')
        .replace(/\._pianoroll\([^)]*\)/gi, '')
        .replace(/\.analyze\([^)]*\)/gi, '')
        .replace(/\banalyze\([^)]*\)/gi, '')
        .replace(/\.cpm\([^)]*\)/gi, '')
        .replace(/\bcpm\([^)]*\)/gi, '')
        .replace(/setcpm\([^)]*\)/gi, '')
        .replace(/,\s*(\)|\]|\})/g, '$1')
        .trim();
}

function isSilentPlaceholder(code: string) {
    const compact = code.replace(/\s+/g, '');
    if (/^s\((['"])~\1\)(?:\.gain\(0(?:\.0+)?\))?$/i.test(compact)) return true;
    if (/^note\(/i.test(compact) && /\.gain\(0(?:\.0+)?\)$/i.test(compact)) return true;
    if (/^sound\(/i.test(compact) && /\.gain\(0(?:\.0+)?\)$/i.test(compact)) return true;
    return false;
}

function sanitizeTrack(value: string | null) {
    if (!value) return value;
    let stripped = stripUnsupported(value).trim();
    if ((stripped.startsWith('"') && stripped.endsWith('"')) ||
        (stripped.startsWith("'") && stripped.endsWith("'")) ||
        (stripped.startsWith('`') && stripped.endsWith('`'))) {
        stripped = stripped.slice(1, -1).trim();
    }
    stripped = cleanStrudelCode(stripped);
    return isSilentPlaceholder(stripped) ? null : sanitizeStrudelTrack(stripped);
}



const RAP_VOCAL_BED_THOUGHT = 'Rap vocal-bed loop: punchy half-time drums, low sub bass, and open space for vocals. No melodic lead was added.';

function isRapVocalBedIntent(intent: MusicIntent) {
    return intent.templateId === 'hiphop' && intent.clearTracks.includes('melody') && intent.clearTracks.includes('voice');
}

function applyIntentClears(response: AgentUpdateResponse, intent: MusicIntent): AgentUpdateResponse {
    if (intent.clearTracks.length === 0) return response;
    const tracks = { ...response.tracks };
    for (const trackId of intent.clearTracks) {
        tracks[trackId] = 'silence';
    }
    if (response.type === 'chat') {
        return { ...response, tracks };
    }
    return { 
        ...response, 
        tracks, 
        thought: isRapVocalBedIntent(intent) ? RAP_VOCAL_BED_THOUGHT : response.thought 
    };
}

const AgentResponseSchema = z.object({
    type: z.literal('update_tracks'),
    thought: z.string(),
    bpm: z.number().int().min(40).max(240),
    tracks: TrackMapSchema,
});

function createTools(prompt: string, currentCode: string | undefined, intent: MusicIntent) {
    const getStyleTraits = tool({
        name: 'get_style_traits',
        description: 'Return genre trait guidance. Use it to avoid wrong-genre or robotic Strudel code.',
        inputSchema: z.object({ genre: z.string() }),
        outputSchema: z.object({ traits: z.string() }),
        execute: ({ genre }) => {
            // Confirmed for 2.3: artist-mapped genres (e.g. "trance" for tiesto) return the full trait object
            // (richer failureModes etc from styleTraits updates) instead of falling to generic.
            const key = genre in GENRE_STYLE_TRAITS ? genre as keyof typeof GENRE_STYLE_TRAITS : 'generic';
            return { traits: JSON.stringify(GENRE_STYLE_TRAITS[key]) };
        },
    });

    const validateTracks = tool({
        name: 'validate_tracks',
        description: 'Validate generated Strudel tracks against syntax, role, and genre requirements.',
        inputSchema: z.object({
            tracks: TrackMapSchema,
        }),
        outputSchema: z.object({
            valid: z.boolean(),
            issues: z.array(z.object({ trackId: z.string(), reason: z.string() })),
        }),
        execute: async ({ tracks }) => {
            const legacy = validateGeneratedTracks(tracks as TrackMap, prompt, currentCode, intent);
            const issues = [...legacy.issues];

            // Run agent validation for each track
            for (const [trackId, code] of Object.entries(tracks)) {
                if (!code || code === 'silence') continue;
                try {
                    const agentResult = await validateStrudelCode(code, {
                        userPrompt: intent.targetTracks.length === 1 && intent.targetTracks[0] === trackId ? prompt : undefined,
                        enableAudioValidation: false,
                    });
                    if (!agentResult.approved) {
                        for (const err of agentResult.errors) {
                            issues.push({
                                trackId: trackId as InstrumentType,
                                reason: `${err.message}${err.suggestedPatch ? ` Suggested patch: ${err.suggestedPatch}` : ''}`,
                            });
                        }
                    }
                } catch (err) {
                    console.warn(`[ValidationAgent] Tool error validating track "${trackId}":`, err);
                }
            }

            return {
                valid: issues.length === 0,
                issues,
            };
        },
    });

    return [getStyleTraits, validateTracks] as const;
}

function withDebugMetadata(
    response: AgentUpdateResponse,
    local: MusicAgentPipelineResult,
    source: MusicAgentResponseSource,
    providerFailure: ProviderFailureKind | null = null,
): AgentUpdateResponseWithDebug {
    return {
        ...response,
        debug: {
            source,
            providerFailure,
            genre: local.brief.genre,
            requestedScope: local.brief.requestedScope,
            targetTracks: local.brief.targetTracks,
            validation: local.validation,
            review: {
                score: local.review.score,
                matchesIntent: local.review.matchesIntent,
                listenability: local.review.listenability,
                problems: local.review.problems,
                improvements: local.review.improvements,
            },
            traces: local.traces,
        },
    };
}

export async function refineWithOpenRouterAgent(params: {
    prompt: string;
    currentCode?: string;
    context: MusicContext;
    intent: MusicIntent;
    local: MusicAgentPipelineResult;
    preview?: { bpm: number; tracks: TrackMap };
    signal?: AbortSignal;
    workstationContext?: WorkstationContext;
    /** Called once per failed provider attempt; quota is terminal for the request. */
    onProviderFailure?: (kind: ProviderFailureKind) => void;
}): Promise<AgentUpdateResponse | null> {
    if (!getOpenRouterApiKey()) {
        params.onProviderFailure?.('unavailable');
        return null;
    }
    if (params.intent.kind === 'tempo_change' || params.intent.kind === 'track_only') return null;
    const requestKey = providerRequestKey(params.prompt, params.preview);
    const promptKey = providerRequestKey(params.prompt);
    if (providerQuotaCoolingDown(requestKey) || providerQuotaCoolingDown(promptKey)) {
        // A previous request already hit the provider quota. Do not send the
        // same musical request again, including client-triggered refinement.
        params.onProviderFailure?.('quota');
        return null;
    }
    const deadline = AbortSignal.timeout(Math.max(1, Math.min(60_000, getOpenRouterTimeoutMs())));
    const signal = params.signal ? AbortSignal.any([params.signal, deadline]) : deadline;

    const grounding = formatAgentGrounding(params.prompt, params.local.brief, params.local.theory, params.local.sound);
    const candidate = params.preview ?? toAgentUpdateResponse(params.local);
    const tools = createTools(params.prompt, params.currentCode, params.intent);
    const input = [
        'You are a small agent team for generating enjoyable Strudel music code.',
        'Roles: UserIntentAgent, MusicTheoryAgent, SoundDesignAgent, StrudelCodeAgent, CodeValidationAgent, MusicQualityReviewAgent, RefinementAgent.',
        'Return ONLY JSON matching: {"type":"update_tracks","thought":string,"bpm":number,"tracks":{"drums":string|null,"bass":string|null,"melody":string|null,"voice":string|null,"fx":string|null}}.',
        'Use examples and traits as reference material only. Do not simply copy examples unless the deterministic candidate is already the best musical answer.',
        'Avoid robotic repetition, random notes, unsupported helpers, fake genre claims, and muddy gain stacking.',
        'For rock-family requests, include realistic backbeat drums, bass, and a guitar-like riff/chord track.',
        'When the candidate uses registered studio sounds, retain those sound IDs and vary the rhythms, notes, accents, or effects within the track.',
        'For rock and hard rock, harder means tighter rhythm, stronger backbeat, and E-minor root/fifth pairs such as E/B, G/D, and A/E; do not raise guitar distortion above 0.18.',
        'Do not add silent placeholder tracks such as s("~").gain(0) or note(m("c4")).gain(0); use null instead.',
        'Before final JSON, use validate_tracks when you change any track.',
        params.workstationContext
            ? `Workstation context: key=${params.workstationContext.musicalKey || 'auto'}, bars=${params.workstationContext.bars || 'auto'}, macros=${JSON.stringify(params.workstationContext.knobs || {})}. Keep note material in the selected key and phrase to the requested bar length.`
            : '',
        'MULTILINGUAL AWARENESS: If the user prompt is in Spanish or another language, understand the musical requests and write the "thought" explanation in that same language.',
        'CRITICAL FOR ARTIST/GENRE/CONCEPT: Respect explicit artist references (e.g. tiesto) or abstract concepts (e.g. UFO communication) from the user request and grounding. Produce DISTINCT output matching the requested style (trance arps for tiesto, ethereal pads/FX for ufo) rather than falling back to generic C-minor balanced beat unless user literally asked for generic.',
        grounding,
        params.preview ? 'Compose one alternate take of this exact preview. Keep its BPM, active tracks and instrument choices. Make an audible musical change.' : '',
        `Current candidate:\n${JSON.stringify(candidate)}`,
        `User request: ${params.prompt}`,
    ].filter(Boolean).join('\n\n');

    let lastError: unknown;
    const candidates = getOpenRouterModelCandidates();
    for (let index = 0; index < candidates.length; index++) {
        const model = assertCloudflareFreeModel(candidates[index]);
        const nextModel = candidates[index + 1];
        if (signal.aborted) {
            if (!params.signal?.aborted) params.onProviderFailure?.('timeout');
            return null;
        }
        try {
            const result = callModel(getAgentClient(), {
                model,
                input,
                tools,
                temperature: 0.35,
                maxOutputTokens: 2000,
                reasoning: { enabled: false },
                stopWhen: [stepCountIs(3), maxCost(0.04)],
                allowFinalResponse: 'Return the final validated JSON response now.',
            }, { signal, retries: { strategy: 'none' } });
            const text = await result.getText();
            if (signal.aborted) {
                if (!params.signal?.aborted) params.onProviderFailure?.('timeout');
                return null;
            }
            let parsed: z.infer<typeof AgentResponseSchema> | null = null;
            let tracks: TrackMap | null = null;
            let bpm = params.intent.nextBpm || params.context.currentBpm || 120;
            let thought = '';

            const json = extractJson(text);
            if (json) {
                try {
                    const parsedJson = JSON.parse(json);
                    const validationResult = AgentResponseSchema.safeParse(parsedJson);
                    if (validationResult.success) {
                        parsed = validationResult.data;
                    } else {
                        console.warn('[MusicAgent] JSON schema validation failed:', validationResult.error);
                    }
                } catch (e) {
                    console.warn('[MusicAgent] JSON parse failed, trying raw code extraction fallback:', e);
                }
            }

            if (parsed) {
                // LLM successfully returned structured JSON!
                // Start with candidate tracks as base, and overwrite with anything the LLM returned that is NOT null/undefined
                const mergedTracks = { ...candidate.tracks };
                for (const trackId of ['drums', 'bass', 'melody', 'voice', 'fx'] as const) {
                    const llmTrack = parsed.tracks[trackId];
                    if (llmTrack !== undefined && llmTrack !== null) {
                        mergedTracks[trackId] = sanitizeTrack(llmTrack);
                    }
                }
                tracks = mergedTracks;
                bpm = parsed.bpm;
                thought = parsed.thought;
            } else if (!params.preview) {
                // JSON parsing failed or wasn't in the correct format. Let's try raw code extraction fallback.
                const rawCode = extractCodeFromMarkdown(text);
                if (rawCode) {
                    console.log('[MusicAgent] Extracted raw code from OpenRouter response:', rawCode.substring(0, 100));
                    const sanitized = sanitizeGeneratedCode(rawCode);
                    const parsedTracks = parseStrudelCodeToTracks(sanitized);
                    
                    // Start with candidate tracks as base, and overwrite with parsed tracks
                    const mergedTracks = { ...candidate.tracks };
                    if (parsedTracks.drums) mergedTracks.drums = sanitizeGeneratedCode(parsedTracks.drums);
                    if (parsedTracks.bass) mergedTracks.bass = sanitizeGeneratedCode(parsedTracks.bass);
                    if (parsedTracks.melody) mergedTracks.melody = sanitizeGeneratedCode(parsedTracks.melody);
                    if (parsedTracks.voice) mergedTracks.voice = sanitizeGeneratedCode(parsedTracks.voice);
                    if (parsedTracks.fx) mergedTracks.fx = sanitizeGeneratedCode(parsedTracks.fx);
                    
                    tracks = mergedTracks;
                    thought = 'Extracted Strudel code from OpenRouter response.';
                }
            }

            if (!tracks) {
                console.warn('[MusicAgent] No JSON or raw code tracks could be parsed from model response.');
                if (/^(1|true|yes)$/i.test(process.env.MUSIC_AGENT_DEBUG || '')) {
                    console.warn('[MusicAgent] Unparsed provider text:', text.slice(0, 500));
                }
                continue;
            }

            tracks = scrubUnsafeTracks(tracks).tracks;
            for (const id of params.intent.preserveTracks) tracks[id] = params.context.tracks[id];
            if (!preservesStudioInstruments(candidate.tracks, tracks)) continue;
            const validation = validateGeneratedTracks(tracks, params.prompt, params.currentCode, params.intent);
            if (!validation.valid) {
                console.warn('[MusicAgent] OpenRouter refinement rejected by legacy validation:', validation.issues);
                continue;
            }

            // Run agent validation and patch if needed
            let approved = true;
            for (const trackId of TRACK_IDS) {
                const trackCode = tracks[trackId];
                if (!trackCode || trackCode === 'silence') continue;
                try {
                    const agentResult = await validateStrudelCode(trackCode, {
                        userPrompt: params.intent.targetTracks.length === 1 && params.intent.targetTracks[0] === trackId ? params.prompt : undefined,
                        enableAudioValidation: false,
                    });
                    if (!agentResult.approved) {
                        const patch = agentResult.errors.find(e => e.suggestedPatch)?.suggestedPatch;
                        if (patch) {
                            (tracks as Record<string, string | null>)[trackId] = patch;
                            console.log(`[ValidationAgent] Applied patch for track "${trackId}" in OpenRouter flow`);
                        } else {
                            console.warn(`[ValidationAgent] Track "${trackId}" rejected in OpenRouter flow and no patch available:`, agentResult.errors.map(e => e.message).join('; '));
                            approved = false;
                        }
                    }
                } catch (err) {
                    console.warn(`[ValidationAgent] Error validating track "${trackId}" in OpenRouter flow:`, err);
                    approved = false;
                }
            }

            if (!approved) {
                continue;
            }

            const refined = applyIntentClears({
                type: 'update_tracks',
                thought: thought || parsed?.thought || '',
                bpm: params.preview?.bpm ?? bpm,
                tracks,
            }, params.intent);
            if (signal.aborted) {
                if (!params.signal?.aborted) params.onProviderFailure?.('timeout');
                return null;
            }
            if (params.preview && !isGenuineVariation(params.preview.tracks, refined.tracks)) continue;
            if (!preservesStudioInstruments(candidate.tracks, refined.tracks)
                || !validateGeneratedTracks(refined.tracks, params.prompt, params.currentCode, params.intent).valid) continue;
            return refined;
        } catch (err) {
            if (params.signal?.aborted) return null;
            if (signal.aborted) {
                params.onProviderFailure?.('timeout');
                return null;
            }
            const failure = providerFailureKind(err);
            const status = providerStatusCode(err);
            if (failure === 'quota' && shouldTryNextFreeModel(model, nextModel, status)) {
                lastError = err;
                console.warn(`[MusicAgent] Free model "${model}" rate-limited (HTTP ${status}); falling back to "${nextModel}".`);
                continue;
            }
            if (failure) params.onProviderFailure?.(failure);
            if (failure === 'quota') {
                // A quota response is terminal for this musical request: do not
                // rotate to another model, retry, or launch later refinement.
                markProviderQuota(requestKey);
                markProviderQuota(promptKey);
                console.warn(`[MusicAgent] Provider quota reached for model "${model}"; using the built-in fallback once.`);
                return null;
            }
            if (failure === 'timeout') return null;
            lastError = err;
            console.warn(`[MusicAgent] OpenRouter agent failed (${model}).`);
        }
    }

    if (lastError) {
        console.warn('[MusicAgent] Falling back to local pipeline after OpenRouter agent failure.');
    }
    // 2.6: when disabled or fails, local path (via buildLocal... using updated intent/brief/theory from 2.1-2.2) still produces distinct output for tiesto/ufo etc.
    return null;
}

function comparisonPattern(value: string | null) {
    const compact = value?.replace(/^expr:\s*/i, '').replace(/\s+/g, '').replace(/['`]/g, '"') ?? '';
    return compact === 'silence' ? '' : compact;
}

export function isGenuineVariation(preview: TrackMap, variation: TrackMap): boolean {
    const pairs = TRACK_IDS.map(id => [comparisonPattern(preview[id]), comparisonPattern(variation[id])]);
    return pairs.every(([before, after]) => Boolean(before) === Boolean(after))
        && pairs.some(([before, after]) => before !== after)
        && preservesStudioInstruments(preview, variation);
}

export async function runMusicAgentVariation(params: {
    prompt: string;
    currentCode?: string | null;
    currentState?: Partial<SonicSessionState> | null;
    context: MusicContext;
    intent: MusicIntent;
    preview: { bpm: number; tracks: TrackMap };
    signal?: AbortSignal;
    workstationContext?: WorkstationContext;
}): Promise<AgentUpdateResponse | null> {
    if (!getOpenRouterApiKey() || params.signal?.aborted || params.intent.kind !== 'create_full_style') return null;
    if (!validateGeneratedTracks(params.preview.tracks, params.prompt, params.currentCode ?? undefined, params.intent).valid) return null;

    const requestKey = providerRequestKey(params.prompt, params.preview);
    const cached = cachedBuiltInFallback<AgentUpdateResponse>(requestKey);
    if (cached) return cached;

    // Build exactly one deterministic alternate take up front. If the provider
    // fails (quota, timeout or transport), this is the result returned to the
    // musician; no second local generation and no further provider request.
    const local = buildLocalMusicAgentPipeline({ ...params, enableOpenRouter: false, variationOffset: 7 });
    let failure: ProviderFailureKind | null = null;
    const refined = await refineWithOpenRouterAgent({
        ...params,
        currentCode: params.currentCode || undefined,
        local,
        onProviderFailure: kind => { failure = kind === 'quota' || failure === null ? kind : failure; },
    });
    if (refined) return refined;
    if (!failure) return null;
    if (!local.validation.valid) return null;
    const fallback = toAgentUpdateResponse(local);
    const response = { ...fallback, thought: withBuiltInGeneratorNotice(fallback.thought) };
    if (failure === 'quota') cacheBuiltInFallback(requestKey, response);
    console.warn(`[MusicAgent] Provider ${failure}; returning one built-in variation with the fallback notice.`);
    return response;
}

export async function runMusicAgentPipeline(params: {
    prompt: string;
    currentCode?: string | null;
    currentState?: Partial<SonicSessionState> | null;
    context?: MusicContext;
    intent?: MusicIntent;
    enableOpenRouter?: boolean;
    includeDebug?: boolean;
    signal?: AbortSignal;
    workstationContext?: WorkstationContext;
}): Promise<AgentUpdateResponseWithDebug> {
    const context = params.context || buildMusicContext({ currentState: params.currentState, currentCode: params.currentCode });
    const intent = params.intent || routeMusicIntent(params.prompt, context);

    // Early exit for pure chat/greetings — do not force music generation
    if (!params.intent && isPureChatGreeting(params.prompt)) {
        const reply = getFriendlyChatReply(params.prompt);
        // Return a chat-shaped response (UI handles type: 'chat' and ignores extra music fields)
        return { type: 'chat', message: reply } as AgentUpdateResponseWithDebug;
    }

    const local = buildLocalMusicAgentPipeline({ ...params, context, intent });
    const localResponse = toAgentUpdateResponse(local);

    if (intent.drumRateEdit) {
        const drums = local.tracks.drums;
        const checked = drums && local.validation.valid
            ? await validateStrudelCode(drums, { userPrompt: params.prompt, enableAudioValidation: false }).catch(() => null)
            : null;
        const response: AgentUpdateResponse = checked?.approved ? localResponse : {
            type: 'chat',
            message: context.activeTracks.includes('drums')
                ? 'Check the drum code before changing its speed.'
                : 'Add a drum loop before changing its speed.',
            bpm: context.currentBpm,
            tracks: { ...localResponse.tracks, drums: null },
        };
        return params.includeDebug ? withDebugMetadata(response, local, local.source) : response;
    }

    let finalResponse: AgentUpdateResponse;
    let finalSource: MusicAgentResponseSource = local.source;
    let usedBuiltInFallback = false;
    let providerFailure: ProviderFailureKind | null = null;

    if (params.enableOpenRouter === false || intent.kind === 'tempo_change') {
        finalResponse = applyIntentClears(localResponse, intent);
    } else {
        const refined = await refineWithOpenRouterAgent({
            prompt: params.prompt,
            currentCode: params.currentCode || undefined,
            context,
            intent,
            local,
            signal: params.signal,
            workstationContext: params.workstationContext,
            onProviderFailure: kind => { providerFailure = kind === 'quota' || providerFailure === null ? kind : providerFailure; },
        });

        if (refined) {
            finalResponse = applyIntentClears(refined, intent);
            finalSource = 'openrouter_agent';
        } else {
            finalResponse = applyIntentClears(localResponse, intent);
            // The requested provider path did not produce a usable take. The
            // response is built-in, so it must carry the notice even when the
            // failure was invalid JSON rather than a transport error.
            usedBuiltInFallback = true;
        }
    }

    finalResponse = applyIntentClears(finalResponse, intent);

    // Run final agent validation and patch if needed
    for (const trackId of ['drums', 'bass', 'melody', 'voice', 'fx'] as const) {
        const trackCode = finalResponse.tracks[trackId];
        if (!trackCode || trackCode === 'silence') continue;
        try {
            const agentResult = await validateStrudelCode(trackCode, {
                userPrompt: intent.targetTracks.length === 1 && intent.targetTracks[0] === trackId ? params.prompt : undefined,
                enableAudioValidation: false,
            });
            if (!agentResult.approved) {
                const patch = agentResult.errors.find(e => e.suggestedPatch)?.suggestedPatch;
                if (patch) {
                    (finalResponse.tracks as Record<string, string | null>)[trackId] = cleanStrudelCode(patch);
                    console.log(`[ValidationAgent] Applied final patch for track "${trackId}" in pipeline`);
                } else {
                    console.warn(`[ValidationAgent] Final track "${trackId}" in pipeline rejected and cannot patch:`, agentResult.errors.map(e => e.message).join('; '));
                }
            } else {
                // Always clean even on approval to remove redundant nesting
                (finalResponse.tracks as Record<string, string | null>)[trackId] = cleanStrudelCode(trackCode);
            }
        } catch (err) {
            console.warn(`[ValidationAgent] Error in final track validation for "${trackId}":`, err);
            (finalResponse.tracks as Record<string, string | null>)[trackId] = cleanStrudelCode(trackCode);
        }
    }

    const finalValidation = validateGeneratedTracks(finalResponse.tracks, params.prompt, params.currentCode || undefined, intent);
    if (!finalValidation.valid || !preservesStudioInstruments(localResponse.tracks, finalResponse.tracks)) {
        console.warn('[MusicAgent] Final response rejected by legacy validation; returning local pipeline output:', finalValidation.issues);
        finalResponse = applyIntentClears(localResponse, intent);
        finalSource = local.source;
        usedBuiltInFallback = true;
    }

    const scrubbed = scrubUnsafeTracks(finalResponse.tracks);
    if (scrubbed.removed.length > 0) {
        console.warn('[MusicAgent] Rejected unsafe JS in generated tracks:', scrubbed.removed);
        finalResponse = applyIntentClears(localResponse, intent);
        finalSource = local.source;
        usedBuiltInFallback = true;
    } else {
        finalResponse = { ...finalResponse, tracks: scrubbed.tracks };
    }

    if (params.workstationContext && finalResponse.type === 'update_tracks' && intent.kind !== 'tempo_change') {
        finalResponse = {
            ...finalResponse,
            ...workstationResponseFields(finalResponse.tracks, finalResponse.bpm, params.workstationContext, local.brief.key),
        };
    }

    if (usedBuiltInFallback) {
        finalResponse = { ...finalResponse, thought: withBuiltInGeneratorNotice(finalResponse.thought) };
    }

    return params.includeDebug ? withDebugMetadata(finalResponse, local, finalSource, providerFailure) : finalResponse;
}
