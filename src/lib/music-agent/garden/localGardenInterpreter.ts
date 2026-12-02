import { parseGrowRequestBias } from '@/lib/synplant/growVariations';
import type { GardenPatchControls } from '@/lib/synplant/gardenPatchControls';
import {
    clampBias, clampControls, sanitizeText,
    type GardenInterpretRequest, type GardenInterpretation, type GardenIntent, type GardenProviderError,
} from './gardenInterpretation';
import {
    buildPatchNames, clarifyReply, localFallbackReply, notGardenReply, targetMismatchReply, variationReply,
} from './gardenCopy';

/**
 * Deterministic, client-safe Garden interpreter. This is the fallback whenever
 * the provider is unavailable, and the unit-test oracle for the server path.
 * No node, network, DOM or model imports.
 */

const TRACK_WORDS: Array<[GardenInterpretRequest['trackId'], RegExp]> = [
    ['bass', /\b(bass|bassline|sub)\b/i],
    ['drums', /\b(drums?|beat|kick|snare|hat|percussion|groove)\b/i],
    ['melody', /\b(melody|lead|guitar|keys?|piano|rhodes|synth|riff|chord|arp)\b/i],
    ['voice', /\b(voice|vocal|choir|sing)\b/i],
    ['fx', /\b(fx|effects?|reverb|delay|texture|atmosphere)\b/i],
];

const WHOLE_TRACK = /\b(?:full|whole|entire)\s+(?:track|song|arrangement|beat)|\barrangement\b|\bmulti-?track\b|\b(?:make|create|generate|produce|write|build)\b.{0,40}\b(?:techno|house|rock|hip\s*-?\s*hop|boom\s*-?\s*bap|acid|jazz|trap|ambient|dnb|drum\s*(?:and|&)\s*bass|disco|funk)\b.{0,30}\b(?:beat|track|song|loop|arrangement)\b|^(?:make|create|generate|produce|build)\s+(?:me\s+)?(?:a|an|some)?\s*(?:new\s+)?(?:beat|track|song|loop|arrangement)\b/i;

const QUESTION = /^(?:what|how|why|can you|do you|help)\b|\?$/i;

function requestedTracks(prompt: string): GardenInterpretRequest['trackId'][] {
    return TRACK_WORDS.filter(([, pattern]) => pattern.test(prompt)).map(([id]) => id);
}

function requestedDrumVoice(prompt: string): string | undefined {
    const match = prompt.match(/\b(kick|snare|hi-?hat|hat|clap|perc)\b/i);
    return match ? match[1].toLowerCase().replace(/^hi-?hat$/, 'hat') : undefined;
}

function parseControls(prompt: string): GardenPatchControls | undefined {
    const text = prompt.toLowerCase();
    const controls: GardenPatchControls = {};
    const explicitDb = text.match(/([+-]?\d+(?:\.\d+)?)\s*db\b/);
    if (explicitDb) {
        let db = Number(explicitDb[1]);
        if (/\b(quieter|lower|reduce|less loud)\b/.test(text)) db = -Math.abs(db);
        controls.volumeDb = db;
    } else if (/\b(quieter|lower volume|less loud|turn it down)\b/.test(text)) {
        controls.volumeDb = -3;
    } else if (/\b(louder|more volume|turn it up|boost)\b/.test(text)) {
        controls.volumeDb = 2;
    }

    if (/\b(longer|long|sustained|let it ring|slower release|more tail)\b/.test(text)) controls.releaseSeconds = 1.5;
    else if (/\b(shorter|short|tighter|cut off|quick release|less tail)\b/.test(text)) controls.releaseSeconds = 0.06;

    if (/\b(wider|more space|more reverb|more room|dub|wash|airy)\b/.test(text)) controls.effect = 0.55;
    else if (/\b(drier|less space|dry|closer|more direct)\b/.test(text)) controls.effect = 0.1;

    if (/\b(detune|detuned|atonal|microtonal|out of tune)\b/.test(text)) controls.atonality = 0.55;
    else if (/\b(in tune|less detune|more tonal|clean tuning)\b/.test(text)) controls.atonality = 0;

    const cents = text.match(/([+-]?\d+(?:\.\d+)?)\s*cents?\b/);
    if (cents) controls.tuningCents = Number(cents[1]);
    else if (/\bup\s+(?:a|one)\s+semitone\b/.test(text)) controls.tuningCents = 100;
    else if (/\bdown\s+(?:a|one)\s+semitone\b/.test(text)) controls.tuningCents = -100;
    else if (/\bdown\s+a\s+quarter\s+tone\b/.test(text)) controls.tuningCents = -50;
    else if (/\bup\s+a\s+quarter\s+tone\b/.test(text)) controls.tuningCents = 50;

    return Object.keys(controls).length > 0 ? controls : undefined;
}

export type LocalGardenResult = {
    intent: GardenIntent;
    /** undefined means "no target conflict"; the caller falls through to variation. */
    clarification?: 'target_mismatch' | 'no_change' | 'ambiguous';
    requestedTrack?: GardenInterpretRequest['trackId'];
};

export function classifyGardenRequest(request: GardenInterpretRequest): LocalGardenResult {
    const prompt = request.prompt;
    if (WHOLE_TRACK.test(prompt)) return { intent: 'not_garden' };
    if (QUESTION.test(prompt.trim())) return { intent: 'clarify', clarification: 'no_change' };

    const tracks = requestedTracks(prompt);
    if (tracks.length > 1) return { intent: 'clarify', clarification: 'ambiguous' };
    if (tracks.length === 1 && tracks[0] !== request.trackId) {
        return { intent: 'clarify', clarification: 'target_mismatch', requestedTrack: tracks[0] };
    }
    const voice = requestedDrumVoice(prompt);
    if (voice && request.trackId !== 'drums') {
        return { intent: 'clarify', clarification: 'target_mismatch', requestedTrack: request.trackId };
    }
    if (voice && request.drumVoice && voice !== request.drumVoice) {
        return { intent: 'clarify', clarification: 'target_mismatch', requestedTrack: request.trackId };
    }
    return { intent: 'variation' };
}

export function interpretGardenLocally(
    request: GardenInterpretRequest,
    providerError?: GardenProviderError,
): GardenInterpretation {
    const classification = classifyGardenRequest(request);
    const bias = clampBias(parseGrowRequestBias(request.prompt));
    const controls = clampControls(parseControls(request.prompt));
    const names = buildPatchNames(request, bias);

    if (classification.intent === 'not_garden') {
        return {
            source: 'local', intent: 'not_garden', reply: notGardenReply(),
            biasOverrides: bias, controls, names, ...(providerError ? { providerError } : {}),
        };
    }
    if (classification.intent === 'clarify') {
        const reply = classification.clarification === 'target_mismatch'
            ? targetMismatchReply(
                classification.requestedTrack || 'another sound',
                request.trackId,
            )
            : clarifyReply(classification.clarification || 'no_change');
        return {
            source: 'local', intent: 'clarify', reply,
            biasOverrides: bias, controls, names, ...(providerError ? { providerError } : {}),
        };
    }
    const reply = providerError
        ? localFallbackReply({ trackId: request.trackId, bias, providerError })
        : variationReply({ trackId: request.trackId, bias, controls });
    return {
        source: 'local', intent: 'variation', reply: sanitizeText(reply, 280),
        biasOverrides: bias, ...(controls ? { controls } : {}), names,
        ...(providerError ? { providerError } : {}),
    };
}
