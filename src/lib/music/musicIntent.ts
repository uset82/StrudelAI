import { InstrumentType, SonicSessionState } from '@/types/sonic';
import {
    GenreKey,
    detectGenre,
    isAdditiveDrumEditPrompt,
    isDoubleTapDrumPrompt,
    isDrumOnlyPrompt,
    isMichaelJacksonPrompt,
    isHumanizePrompt,
    isRepairPrompt,
} from './genreTemplates';
import { findRecipe, GENRE_RECIPES } from './recipes';
import { parseDrumRateEdit, type DrumRateEdit } from './stemRate';

export type MusicIntentKind =
    | 'create_full_style'
    | 'track_only'
    | 'modify_current_track'
    | 'tempo_change'
    | 'repair_current_context'
    | 'style_reference';

export type MusicIntent = {
    kind: MusicIntentKind;
    targetTracks: InstrumentType[];
    preserveTracks: InstrumentType[];
    clearTracks: InstrumentType[];
    templateId: GenreKey | null;
    referenceStyle: string | null;
    currentBpm: number;
    nextBpm: number | null;
    drumRateEdit?: DrumRateEdit;
    isDrumOnly: boolean;
    reason: string;
};

export type MusicContext = {
    currentBpm: number;
    tracks: Record<InstrumentType, string | null>;
    activeTracks: InstrumentType[];
    isDrumOnly: boolean;
    currentCode: string;
    source: 'currentState' | 'currentCode' | 'empty';
};

const TRACK_IDS: InstrumentType[] = ['drums', 'bass', 'melody', 'voice', 'fx'];
const NON_DRUM_TRACKS: InstrumentType[] = ['bass', 'melody', 'voice', 'fx'];

const emptyTracks = (): Record<InstrumentType, string | null> => ({
    drums: null,
    bass: null,
    melody: null,
    voice: null,
    fx: null,
});

const normalizePrompt = (prompt: string) =>
    prompt
        .toLowerCase()
        .replace(/[’‘]/g, "'")
        .replace(/[“”]/g, '"')
        .trim();

import { analyzeMultilingualChat, getMultilingualChatReply } from './multilingualChat';

export { getMultilingualChatReply };

const MUSIC_SIGNALS = /\b(rockl?|rokc|rocl|jazz|jaz|lo-?fi|trap|edm|drill|ambient|disco|funk|fnuk|metal|metall|metla|house|hous|techno|tekno|tehno|pop|dnb|folk|classical|synthwave|punk|pnuk|blink[-\s]*182|blink182|green\s*day|sum\s*41|ramones|offspring|nirvana|metallica|daft\s*punk|eminem|latin|reggae|reggaet[oó]n|cumbia|salsa|bachata|dubstep|rnb|r&b|soul|blues|chiptune|8-?bit|acoustic|indie|guitar|guitarra|piano|synth|sintetizador|bass|bajo|drums?|bater[íi]a|vocals?|voces?|voice|voz|violin|viol[íi]n|trumpet|trompeta|organ|[oó]rgano|saxophone|saxof[oó]n|flute|flauta|horns?|brass|strings?|cuerdas?|pad|lead|pluck|kick|bombo|snare|caja|hats?|hi-?hat|clap|platillos?|cymbal|beat|beats|track|tracks|pista|sound|sounds|sonido|sonidos|music|m[uú]sica|song|songs|canci[oó]n|canciones|tema|temas|loop|loops|bucle|drop|rhythm|ritmo|riff|chords?|acordes?|arpeggio|arpegio|tempo|bpm|fast|r[aá]pido|slow|lento|chill|tranquilo|dark|oscuro|happy|feliz|alegre|sad|triste|heavy|pesado|calm|relaxing|relajante|mellow|energetic|en[eé]rgico|clean|limpio|distort|distorsi[oó]n|distorsionado|reverb|reverberaci[oó]n|delay|eco|filter|filtro|lpf|hpf|mute|silencia|mutear|solo|volume|volumen|play|reproduce|start|inicia|stop|para|det[eé]n|generate|genera|make|haz|create|crea|build|construye|change|cambia|add|a[ñn]ade|agrega|remove|quita|elimina|faster|m[aá]s\s+r[aá]pido|slower|m[aá]s\s+lento|heavier|m[aá]s\s+pesado|softer|m[aá]s\s+suave)\b/i;

const GREETING_PATTERNS = [
    /^(hi|hello|hey|yo|sup|hiya|howdy|hola|buenas|saludos|greetings)(\s+(there|buddy|friend|amigo|aether|bot|assistant|everyone|all|man|dude))?[!?. ,]*$/,
    /^(hi|hello|hey|yo|sup|hiya)?\s*(good\s+(morning|afternoon|evening|day|night)|buenos?\s+(d[ií]as|tardes|noches)|bonjour|guten\s+(tag|morgen|abend))[!?. ,]*$/,
    /^(hi|hello|hey|yo|sup|hiya)?\s*(what'?s up|how'?s it going|how are you|how are ya|how do you do|how's everything|how are you doing|c[oó]mo\s+est[aá]s|qu[eé]\s+tal|c[oó]mo\s+te\s+va)[!?. ,]*$/,
    /^(thanks?|thank you|thx|cheers|appreciate it|nice one|thank you so much|gracias|muchas\s+gracias|merci|danke|obrigad[oa]|grazie)[!?. ,]*$/,
    /^(ok|okay|got it|understood|sure thing|no problem|alright|all right|yep|yeah|cool|nice|awesome|great|sweet|dope|lit|sure|vale|entendido|de\s+acuerdo|perfecto|genial)[!?. ,]*$/,
    /^(help|what can you do|who are you|what is this|ayuda|qu[eé]\s+puedes\s+hacer|qui[eé]n\s+eres|c[oó]mo\s+funciona)[!?. ,]*$/,
    /^(hablas?\s+(espa[ñn]ol|ingl[eé]s)|do\s+you\s+speak\s+(spanish|english))[!?. ,]*$/,
    /^(really\??|what\??|huh\??|why\??|de\s+verdad\??|qu[eé]\??)$/,
    /^\?+$/,
];

export function isPureChatGreeting(prompt: string): boolean {
    const p = normalizePrompt(prompt);
    if (!p) return false;

    // Check conversational queries and studio feature questions FIRST
    const chatAnalysis = analyzeMultilingualChat(prompt);
    if (chatAnalysis && chatAnalysis.isChat) return true;

    // Musical terms and recognized styles always express musical intent and must not be intercepted
    if (MUSIC_SIGNALS.test(p)) return false;
    if (detectGenre(p)) return false;

    for (const pattern of GREETING_PATTERNS) {
        if (pattern.test(p)) return true;
    }
    return false;
}

const normalizeTrackPattern = (value: unknown): string | null => {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^expr:/i.test(trimmed)) return trimmed.replace(/^expr:\s*/i, '').trim() || null;
    return trimmed;
};

const hasAudiblePattern = (value: string | null) => {
    if (!value) return false;
    const trimmed = value.trim();
    return Boolean(trimmed) && trimmed !== 'silence' && trimmed !== 's("~")' && !trimmed.startsWith('//');
};

const inferTracksFromCode = (currentCode?: string | null): Record<InstrumentType, string | null> => {
    const tracks = emptyTracks();
    const code = normalizeTrackPattern(currentCode) || '';
    const cleaned = code
        .replace(/\.analyze\([^)]*\)/gi, '')
        .replace(/^stack\(([\s\S]*)\)$/i, '$1')
        .trim();

    if (!cleaned || cleaned === 'silence' || cleaned.startsWith('//')) return tracks;

    const lower = cleaned.toLowerCase();
    const drumSignals = /\b(rolandtr\d{3}_|bd|sd|snare|cp|clap|hh|hat|kick|cymbal)\b|c2|c4|c6/.test(lower);
    const tonalSignals = /\b[a-g](?:#|b)?[1-6]\b/.test(lower) && /sawtooth|triangle|sine|supersaw|piano/.test(lower);

    if (drumSignals && !tonalSignals) {
        tracks.drums = cleaned;
    } else if (tonalSignals && /c1|c2|bass|lpf\((?:1|2|3|4|5|6|7|8|9)\d{2}\)/.test(lower)) {
        tracks.bass = cleaned;
    } else {
        tracks.melody = cleaned;
    }

    return tracks;
};

export function buildMusicContext(input: {
    currentState?: Partial<SonicSessionState> | null;
    currentCode?: string | null;
} = {}): MusicContext {
    const currentBpm = Math.max(40, Math.min(240, Math.round(input.currentState?.bpm || 120)));
    const tracks = emptyTracks();
    let source: MusicContext['source'] = 'empty';

    if (input.currentState?.tracks) {
        source = 'currentState';
        for (const trackId of TRACK_IDS) {
            const rawTrack = input.currentState.tracks[trackId] as unknown;
            if (typeof rawTrack === 'string') {
                tracks[trackId] = normalizeTrackPattern(rawTrack);
                continue;
            }

            const track = rawTrack as Partial<SonicSessionState['tracks'][InstrumentType]> | null | undefined;
            const pattern = normalizeTrackPattern(track?.pattern);
            tracks[trackId] = track?.muted ? null : pattern;
        }
    }

    if (!TRACK_IDS.some((trackId) => hasAudiblePattern(tracks[trackId])) && input.currentCode) {
        source = 'currentCode';
        Object.assign(tracks, inferTracksFromCode(input.currentCode));
    }

    const activeTracks = TRACK_IDS.filter((trackId) => hasAudiblePattern(tracks[trackId]));
    const isDrumOnly = activeTracks.length > 0 && activeTracks.every((trackId) => trackId === 'drums');

    return {
        currentBpm,
        tracks,
        activeTracks,
        isDrumOnly,
        currentCode: input.currentCode || '',
        source,
    };
}

function parseRequestedBpm(prompt: string) {
    const explicit = prompt.match(/\b(?:tempo\s*(?:to|=)?\s*|set\s+bpm\s*(?:to|=)?\s*|)(\d{2,3})\s*bpm\b/i);
    if (!explicit) return null;
    const bpm = Number(explicit[1]);
    if (!Number.isFinite(bpm)) return null;
    return Math.max(40, Math.min(240, Math.round(bpm)));
}

function buildIntent(params: Omit<MusicIntent, 'currentBpm' | 'isDrumOnly'>, context: MusicContext): MusicIntent {
    const targetsOnlyDrums = params.targetTracks.length === 1 && params.targetTracks[0] === 'drums';
    const preservesTonalTracks = params.preserveTracks.some((trackId) => trackId !== 'drums');
    return {
        ...params,
        currentBpm: context.currentBpm,
        isDrumOnly: targetsOnlyDrums && !preservesTonalTracks && (
            params.kind === 'track_only' ||
            params.kind === 'modify_current_track' ||
            params.kind === 'style_reference' ||
            params.kind === 'repair_current_context' ||
            params.clearTracks.some((trackId) => trackId !== 'drums')
        ),
    };
}

function hasBlinkReference(prompt: string) {
    return /\bblink\s*-?\s*182\b|\bblink182\b/.test(prompt);
}

function hasDrumReferenceIntent(prompt: string) {
    return /\bdrums?\b/.test(prompt);
}

function isComplaintPrompt(prompt: string) {
    return /^(?:come\s+on|come\s+one|cmon|wtf|no|nope|nah|not\s+that|wrong|try\s+again)$/i.test(prompt.trim())
        || /\b(?:come\s+on|come\s+one|not\s+that|wrong|try\s+again)\b/i.test(prompt);
}

function isTempoPrompt(prompt: string) {
    const cleaned = prompt
        .replace(/^(?:please\s+)?(?:(?:can|could|would)\s+you\s+)?/i, '')
        .replace(/\s*(?:[, ]\s*please)?[.!?]*$/i, '')
        .trim();
    const bpm = parseRequestedBpm(cleaned);
    const createsNew = /^(?:make|create|play|generate|give\s+me|build)\s+(?:a|an|some)\b/i.test(cleaned);
    const namesArrangement = Boolean(detectGenre(cleaned))
        || /\b(?:beat|beats|loop|song|drums?|bassline|track|riff|chords?|boom[- ]?bap|hip[- ]?hop|acid|house|techno|rock|jazz|funk|disco|trap|reggae|ambient|dnb|breakbeat)\b/i.test(cleaned);
    const requestsTempoOnly = !createsNew && (
        /^(?:set|change|adjust|raise|lower|up|bump|bring|make|speed\s+up|slow\s+down)\s+(?:(?:the|this|my|our)\s+)?(?:tempo|bpm|speed|song|track|music|beat|beats|it)\b/i.test(cleaned)
        && bpm !== null
    );
    const wholeMixSubject = '(?:it|this|that|everything|the\\s+(?:song|track|music|mix|tempo|bpm))';
    const degree = '(?:(?:go|play|sound)\\s+)?(?:(?:a\\s+(?:bit|little)|slightly|much|way|even|lot)\\s+)?';
    return (
        (bpm !== null && (!namesArrangement || requestsTempoOnly)) ||
        new RegExp(`^(?:(?:go|play)\\s+)?(?:(?:a\\s+(?:bit|little)|slightly|much|way)\\s+)?(faster|slower|quicker|speed\\s+(?:it\\s+)?up|slow\\s+(?:it\\s+)?down)$`, 'i').test(cleaned) ||
        new RegExp(`^(?:make|turn|get)\\s+${wholeMixSubject}\\s+${degree}(faster|slower|quicker)$`, 'i').test(cleaned) ||
        new RegExp(`^(?:speed\\s+up|slow\\s+down)\\s+${wholeMixSubject}$`, 'i').test(cleaned) ||
        /\b(make\s+it\s+faster|make\s+it\s+slower|increase\s+(?:the\s+)?tempo|decrease\s+(?:the\s+)?tempo|raise\s+(?:the\s+)?(?:bpm|tempo)|lower\s+(?:the\s+)?(?:bpm|tempo)|(?:faster|slower|higher|lower)\s+(?:tempo|bpm)|(?:up|bump)\s+(?:the\s+)?(?:tempo|bpm))\b/i.test(cleaned) ||
        /^(?:(?:hazlo|ponlo|ve|toca)\s+)?(?:un\s+poco\s+|mucho\s+)?m[aá]s\s+(?:r[aá]pido|lento)$|^(?:sube|baja)\s+(?:el\s+)?(?:tempo|bpm)$/i.test(cleaned)
    );
}

function getTempoTarget(prompt: string, currentBpm: number) {
    const explicit = parseRequestedBpm(prompt);
    if (explicit !== null) return explicit;
    const step = /\b(much|way|super|really|lot|mucho)\b/i.test(prompt)
        ? 20
        : /\b(a\s+bit|a\s+little|slightly|un\s+poco)\b/i.test(prompt)
            ? 6
            : 10;
    if (/\b(slower|slow\s+(?:it\s+)?down|decrease|lower|lento|baja)\b/i.test(prompt)) {
        return Math.max(40, currentBpm - step);
    }
    return Math.min(240, currentBpm + step);
}

function drumTemplateForPrompt(prompt: string): GenreKey {
    if (/\bsalsa\b/.test(prompt)) return 'salsa';
    if (/\b(?:i\s+said|actually|no,?|cleaner|very\s+clean|super\s+clean)\b/.test(prompt) && /\bclean\s+drums?\b/.test(prompt)) return 'tight_clean_drums';
    if (hasBlinkReference(prompt)) return 'pop_punk_drums';
    if (/^(?:low|lower|deeper)$/.test(prompt) || /\b(?:low|lower|deeper)\s+drums?\b/.test(prompt)) return 'low_drums';
    // "Samba drums" have a pattern of their own. "Add some swing to the drums" is about the feel.
    const recipe = findRecipe(prompt);
    if (recipe && GENRE_RECIPES[recipe.key].play.drums && (recipe.by === 'names' || recipe.key !== 'swing')) return recipe.key;
    if (/\bswing\b/.test(prompt)) return 'humanized_drums';
    if (/\bmetal\b|\bdouble\s*kick\b/.test(prompt)) return 'metal_double_kick';
    if (/\bboom\s*bap\b|\bhip\s*hop\b|\bhip-hop\b/.test(prompt)) return 'boom_bap_drums';
    if (/\bdnb\b|\bdrum\s*(?:and|&)\s*bass\b|\bjungle\b|\bbreakbeat\b/.test(prompt)) return 'dnb_breakbeat';
    if (/\bpunk\b|\bfast\s+hats?\b/.test(prompt)) return 'punk_fast_hats';
    if (/\bclean\b/.test(prompt)) return 'clean_drums';
    return 'drums';
}

function isVocalBedHipHopPrompt(prompt: string) {
    return /\b(hip\s*hop|hip-hop|rap|boom\s*bap|eminem|eminen|slim\s+shady)\b/.test(prompt)
        && !/\b(melod(?:y|ic)|hook|lead|topline|piano|sample|chords?|keys|arp|arpeggio)\b/.test(prompt);
}

function isRapArtistReferencePrompt(prompt: string) {
    return /\b(eminem|eminen|slim\s+shady)\b/.test(prompt);
}

// New artist/concept reference helpers added for 2.1 phase (patterned after isRapArtistReferencePrompt / isMichaelJacksonPrompt).
// These allow setting specific referenceStyle and BPM when routing, so that even if detectGenre maps the genre,
// we produce a more distinctive "Aether thought" and avoid pure generic.
function isTiestoPrompt(prompt: string) {
    // 2.6: improved to catch "like tiesto", "in the style of tiesto" etc.
    return /\b(tiesto|tiësto)\b/i.test(prompt) || /\b(like|style of|similar to)\s+(tiesto|tiësto)\b/i.test(prompt);
}

function isUfoOrCosmicConceptPrompt(prompt: string) {
    // 2.6 improved to catch "like ufo", "in the style of cosmic signals" etc.
    return /\b(ufo|alien.*(signal|communicat|transmission)|cosmic.*(signal|communicat)|ufo communication|space communication|alien signal)\b/i.test(prompt)
        || /\b(like|style of|similar to)\s+(ufo|alien|cosmic)\b/i.test(prompt);
}

function isDarkJamaicanRootsReggaePrompt(prompt: string) {
    return /\b(reggae|dub)\b/i.test(prompt) && /\b(dark|jamaican|roots|rootical)\b/i.test(prompt);
}

function isNinetiesBreakbeatPrompt(prompt: string) {
    return /\b(90s|nineties|old\s+school|rave)\b/i.test(prompt) && /\bbreakbeat\b/i.test(prompt);
}

function isKotoSpacesynthPrompt(prompt: string) {
    return /\bkoto\b/i.test(prompt) && /\b(space\s*synth|spacesynth|synthwave|spacewave)\b/i.test(prompt);
}

function isCinematicRelayCapacitorPrompt(prompt: string) {
    return /\b(cinematic|film|score|electronic)\b/i.test(prompt) && /\b(relay|capacitor)\b/i.test(prompt);
}

function contextLooksLikeItalo(context: MusicContext) {
    const joined = [context.currentCode, ...Object.values(context.tracks).filter(Boolean)]
        .join(' ')
        .toLowerCase();
    return /italo_80s|rolandtr808_hh\*8|c2 c3 c2 g1 bb1 g1|c5 eb5 g5 bb5/.test(joined);
}

function stemFromPrompt(prompt: string): InstrumentType | null {
    const p = prompt.toLowerCase();
    if (/\b(vocal|voice|choir|singing)\b/.test(p)) return 'voice';
    if (/\b(guitar|riff|melody|lead|keys?|piano|rhodes|synth|chord|pad)\b/.test(p)) return 'melody';
    if (/\b(bass|sub|low end|bassline)\b/.test(p)) return 'bass';
    if (/\b(drums?|beats?|kick|snare|hats?|hi-?hats?|fill|groove|rhythm|percussion)\b/.test(p)) return 'drums';
    if (/\b(fx|effects?|reverb|delay|atmosphere|texture)\b/.test(p)) return 'fx';
    return null;
}

function isStemRefinementPrompt(prompt: string) {
    const p = prompt.toLowerCase();
    if (!/\b(add|more|less|make|drop|lower|raise|higher|distort|delay|reverb|fill|octave|punchier|harder|softer|remove|mute|change|fix)\b/.test(p)) {
        return false;
    }
    if (!/\b(the|this|that|a|an|my)\b/.test(p) && !/^(?:more|less|add|drop|make|change|fix)\b/.test(p)) return false;
    return stemFromPrompt(p) !== null;
}

/** "Play some swing" names the music; "add some swing" and "make it swing" ask for a feel. */
function asksForSwingMusic(prompt: string) {
    const recipe = findRecipe(prompt);
    return (recipe?.key === 'swing' && recipe.by === 'names')
        || /^(?:please\s+)?(?:play|make|create|generate|write|give\s+me|toca|pon|haz)(?:\s+(?:me|us|some|a|an|un|una|algo\s+de))*\s+swing(?:\s+(?:song|track|tune|loop|groove|canci[oó]n|tema))?$/i.test(prompt)
        || /^swing$/i.test(prompt);
}

/** "Make it more cinematic" is about the song that is open. "Make a cinematic song" starts a new one. */
function asksToShiftTheMood(prompt: string) {
    return /^(?:please\s+)?(?:make|turn|get|keep)\s+(?:it|this|that|everything|(?:the|my|this)\s+(?:song|track|music|mix|tune))\s+(?:sound\s+|feel\s+)?(?:(?:a\s+)?(?:bit|little|lot)\s+|slightly\s+|much\s+|way\s+|even\s+)?(?:more|less)\b/i.test(prompt)
        || /^(?:hazlo|ponlo|que\s+(?:sea|suene))\s+(?:un\s+poco\s+|mucho\s+)?(?:m[aá]s|menos)\b/i.test(prompt);
}

export function routeMusicIntent(prompt: string, context: MusicContext): MusicIntent {
    const normalized = normalizePrompt(prompt);
    const activeOrAllTracks = context.activeTracks.length > 0 ? context.activeTracks : TRACK_IDS;
    const drumRateEdit = parseDrumRateEdit(normalized);

    if (drumRateEdit) {
        return buildIntent({
            kind: 'modify_current_track',
            targetTracks: ['drums'],
            preserveTracks: NON_DRUM_TRACKS,
            clearTracks: [],
            templateId: null,
            referenceStyle: null,
            nextBpm: context.currentBpm,
            drumRateEdit,
            reason: 'Change the drum pattern rate at the current session tempo.',
        }, context);
    }

    if (isTempoPrompt(normalized)) {
        return buildIntent({
            kind: 'tempo_change',
            targetTracks: [],
            preserveTracks: activeOrAllTracks,
            clearTracks: [],
            templateId: null,
            referenceStyle: null,
            nextBpm: getTempoTarget(normalized, context.currentBpm),
            reason: 'Tempo edit: preserve the current musical context and only adjust BPM.',
        }, context);
    }

    if (isAdditiveDrumEditPrompt(normalized) || (context.activeTracks.length > 0 && isStemRefinementPrompt(normalized) && !hasBlinkReference(normalized))) {
        const additiveDrums = isAdditiveDrumEditPrompt(normalized);
        const target = additiveDrums ? 'drums' : (stemFromPrompt(normalized) || 'drums');
        return buildIntent({
            kind: 'modify_current_track',
            targetTracks: [target],
            preserveTracks: TRACK_IDS.filter((trackId) => trackId !== target),
            clearTracks: [],
            templateId: additiveDrums ? drumTemplateForPrompt(normalized) : null,
            referenceStyle: null,
            nextBpm: context.currentBpm,
            reason: `Contextual ${target} edit: change only the requested stem and preserve every other active track.`,
        }, context);
    }

    if (hasBlinkReference(normalized) && hasDrumReferenceIntent(normalized)) {
        return buildIntent({
            kind: 'style_reference',
            targetTracks: ['drums'],
            preserveTracks: [],
            clearTracks: NON_DRUM_TRACKS,
            templateId: 'pop_punk_drums',
            referenceStyle: 'pop-punk drum traits',
            nextBpm: 176,
            reason: 'Artist reference mapped to safe pop-punk drum traits, not exact imitation.',
        }, context);
    }

    if (isMichaelJacksonPrompt(normalized)) {
        return buildIntent({
            kind: 'create_full_style',
            targetTracks: ['drums', 'bass', 'melody'],
            preserveTracks: [],
            clearTracks: [],
            templateId: 'pop_funk',
            referenceStyle: 'safe pop-funk dance traits',
            nextBpm: 116,
            reason: 'Artist reference mapped to safe pop-funk dance traits, not exact imitation.',
        }, context);
    }

    if (isRapArtistReferencePrompt(normalized)) {
        return buildIntent({
            kind: 'create_full_style',
            targetTracks: ['drums', 'bass'],
            preserveTracks: [],
            clearTracks: ['melody', 'voice'],
            templateId: 'hiphop',
            referenceStyle: 'safe rap vocal-bed traits',
            nextBpm: 92,
            reason: 'Artist reference mapped to safe rap vocal-bed traits, not exact imitation.',
        }, context);
    }

    // Artist/concept special cases (added 2.1) to ensure referenceStyle and differentiated params.
    // These run before the general detectGenre block so referenceStyle gets populated.
    // Tiesto -> trance with specific style note.
    if (isTiestoPrompt(normalized)) {
        return buildIntent({
            kind: 'create_full_style',
            targetTracks: ['drums', 'bass', 'melody'],
            preserveTracks: [],
            clearTracks: [],
            templateId: 'trance',
            referenceStyle: 'Tiesto-inspired uplifting trance traits (not exact imitation)',
            nextBpm: 138,
            reason: 'Artist reference mapped to trance for distinct output instead of generic C-minor template.',
        }, context);
    }

    // UFO / abstract cosmic -> ambient
    if (isUfoOrCosmicConceptPrompt(normalized)) {
        return buildIntent({
            kind: 'create_full_style',
            targetTracks: ['bass', 'fx'],
            preserveTracks: [],
            clearTracks: [],
            templateId: 'ambient',
            referenceStyle: 'UFO communication / cosmic ambient traits',
            nextBpm: 72,
            reason: 'Abstract concept mapped to ambient (ethereal pads/FX) instead of generic beat.',
        }, context);
    }

    if (isDarkJamaicanRootsReggaePrompt(normalized)) {
        return buildIntent({
            kind: 'create_full_style',
            targetTracks: ['drums', 'bass', 'melody', 'fx'],
            preserveTracks: [],
            clearTracks: [],
            templateId: 'reggae',
            referenceStyle: 'dark Jamaican roots reggae / dub traits',
            nextBpm: 74,
            reason: 'Prompt-specific reggae interpretation: slow one-drop, deep roots bass, offbeat skank, and dub delay.',
        }, context);
    }

    if (isNinetiesBreakbeatPrompt(normalized)) {
        return buildIntent({
            kind: 'create_full_style',
            targetTracks: ['drums', 'bass', 'melody', 'fx'],
            preserveTracks: [],
            clearTracks: [],
            templateId: 'breakbeat_90s',
            referenceStyle: '90s rave breakbeat traits',
            nextBpm: 132,
            reason: 'Prompt-specific breakbeat interpretation: broken drums, rave stabs, rolling bass, and filter FX.',
        }, context);
    }

    if (isKotoSpacesynthPrompt(normalized)) {
        return buildIntent({
            kind: 'create_full_style',
            targetTracks: ['drums', 'bass', 'melody', 'fx'],
            preserveTracks: [],
            clearTracks: [],
            templateId: 'spacesynth',
            referenceStyle: 'Koto-style spacesynth traits',
            nextBpm: 122,
            reason: 'Prompt-specific spacesynth interpretation: supported plucked pentatonic lead, retro octave bass, and cosmic pad FX.',
        }, context);
    }

    if (isCinematicRelayCapacitorPrompt(normalized)) {
        return buildIntent({
            kind: 'create_full_style',
            targetTracks: ['drums', 'bass', 'melody', 'fx'],
            preserveTracks: [],
            clearTracks: [],
            templateId: 'cinematic_electronic',
            referenceStyle: 'cinematic relay and capacitor sound-design traits',
            nextBpm: 96,
            reason: 'Prompt-specific cinematic interpretation: relay clicks, capacitor plucks, sparse pulse, dark bass, and wide tension FX.',
        }, context);
    }

    if (isComplaintPrompt(normalized) && context.activeTracks.length > 0) {
        if (context.isDrumOnly) {
            return buildIntent({
                kind: 'repair_current_context',
                targetTracks: ['drums'],
                preserveTracks: [],
                clearTracks: NON_DRUM_TRACKS,
                templateId: 'repaired_drums',
                referenceStyle: null,
                nextBpm: context.currentBpm,
                reason: 'Repair the active drum-only loop after a negative follow-up, without adding bass or melody.',
            }, context);
        }

        return buildIntent({
            kind: 'repair_current_context',
            targetTracks: context.activeTracks,
            preserveTracks: context.activeTracks,
            clearTracks: [],
            templateId: null,
            referenceStyle: null,
            nextBpm: context.currentBpm,
            reason: 'Keep the current context and make a safer correction instead of starting generic music.',
        }, context);
    }

    const clearTrackMatch = normalized.match(/\b(?:remove|delete|clear|mute)\s+(bass|melody|voice|fx)\b/);
    if (clearTrackMatch) {
        const trackId = clearTrackMatch[1] as InstrumentType;
        return buildIntent({
            kind: 'modify_current_track',
            targetTracks: [],
            preserveTracks: TRACK_IDS.filter((id) => id !== trackId),
            clearTracks: [trackId],
            templateId: null,
            referenceStyle: null,
            nextBpm: null,
            reason: `Clear ${trackId} while preserving the rest of the current context.`,
        }, context);
    }

    const wantsCleanDrumCreation = /\bclean\s+drums?\b/.test(normalized);
    if ((isRepairPrompt(normalized) && !wantsCleanDrumCreation) || /\bthat'?s\s+horrible\b/.test(normalized)) {
        if (context.isDrumOnly || isDrumOnlyPrompt(normalized)) {
            return buildIntent({
                kind: 'repair_current_context',
                targetTracks: ['drums'],
                preserveTracks: [],
                clearTracks: NON_DRUM_TRACKS,
                templateId: 'repaired_drums',
                referenceStyle: null,
                nextBpm: context.currentBpm,
                reason: 'Repair the active drum-only loop by simplifying it, not switching genres.',
            }, context);
        }

        const genre = detectGenre(normalized);
        return buildIntent({
            kind: 'repair_current_context',
            targetTracks: ['drums', 'bass', 'melody'],
            preserveTracks: [],
            clearTracks: [],
            templateId: genre === 'metal' ? 'metal' : 'clean_rock',
            referenceStyle: null,
            nextBpm: null,
            reason: 'Repair the current full-track context with a cleaner deterministic template.',
        }, context);
    }

    const explicitGenreBeforeHumanize = detectGenre(normalized);
    const explicitHumanizeLanguage = /\b(non\s*even|not\s+even|less\s+even|human|humanize|swing|syncop|too\s+straight|less\s+rigid|robotic|mechanical|stiff)\b/i.test(normalized);
    const startsNewMusic = Boolean(explicitGenreBeforeHumanize) && /^(?:please\s+)?(?:play|create|generate|write|compose|give\s+me|make(?:\s+me)?\s+(?:a|an|some)|toca|pon|haz(?:me)?\s+(?:un|una|algo)|crea|genera)\b/i.test(normalized)
        && !/\b(?:it|this|that|less|more|the\s+(?:drums|beat|groove|song|mix|track|loop))\b/i.test(normalized);
    if (isHumanizePrompt(normalized) && (!explicitGenreBeforeHumanize || (explicitHumanizeLanguage && !startsNewMusic)) && !asksForSwingMusic(normalized)) {
        if (context.isDrumOnly || isDrumOnlyPrompt(normalized)) {
            return buildIntent({
                kind: 'modify_current_track',
                targetTracks: ['drums'],
                preserveTracks: [],
                clearTracks: NON_DRUM_TRACKS,
                templateId: 'humanized_drums',
                referenceStyle: null,
                nextBpm: context.currentBpm,
                reason: 'Humanize the active drum-only loop with controlled syncopation.',
            }, context);
        }

        return buildIntent({
            kind: 'modify_current_track',
            targetTracks: ['drums', 'bass', 'melody'],
            preserveTracks: [],
            clearTracks: [],
            templateId: 'humanized_rock',
            referenceStyle: null,
            nextBpm: null,
            reason: 'Humanize the current full-track groove with controlled syncopation.',
        }, context);
    }

    if (/^(?:low|lower|deeper)$/.test(normalized) || /\b(?:make\s+it\s+lower|make\s+it\s+deeper|lower\s+drums?|deeper\s+drums?)\b/.test(normalized)) {
        if (context.isDrumOnly || isDrumOnlyPrompt(normalized)) {
            return buildIntent({
                kind: 'modify_current_track',
                targetTracks: ['drums'],
                preserveTracks: [],
                clearTracks: NON_DRUM_TRACKS,
                templateId: 'low_drums',
                referenceStyle: null,
                nextBpm: context.currentBpm,
                reason: 'Lower the current drum-only loop without adding tonal layers.',
            }, context);
        }

        return buildIntent({
            kind: 'modify_current_track',
            targetTracks: context.activeTracks,
            preserveTracks: context.activeTracks,
            clearTracks: [],
            templateId: null,
            referenceStyle: null,
            nextBpm: context.currentBpm,
            reason: 'Preserve the current tracks for a low-register adjustment instead of adding unrelated layers.',
        }, context);
    }

    if (/\b(?:triple\s*tap|triple|three\s*hit|3\s*hit)\b/.test(normalized) && isDrumOnlyPrompt(normalized)) {
        return buildIntent({
            kind: 'modify_current_track',
            targetTracks: ['drums'],
            preserveTracks: [],
            clearTracks: NON_DRUM_TRACKS,
            templateId: 'triple_tap_drums',
            referenceStyle: null,
            nextBpm: context.currentBpm,
            reason: 'Modify the current drums with three-hit triple taps.',
        }, context);
    }

    if (isDoubleTapDrumPrompt(normalized)) {
        return buildIntent({
            kind: 'modify_current_track',
            targetTracks: ['drums'],
            preserveTracks: [],
            clearTracks: NON_DRUM_TRACKS,
            templateId: 'double_tap_drums',
            referenceStyle: null,
            nextBpm: context.currentBpm,
            reason: 'Modify the current drums with subdivided double hits.',
        }, context);
    }

    if (isDrumOnlyPrompt(normalized)) {
        return buildIntent({
            kind: 'track_only',
            targetTracks: ['drums'],
            preserveTracks: [],
            clearTracks: NON_DRUM_TRACKS,
            templateId: drumTemplateForPrompt(normalized),
            referenceStyle: null,
            nextBpm: null,
            reason: 'Track-only drum request: create drums and clear tonal layers.',
        }, context);
    }

    if (context.activeTracks.length > 0 && asksToShiftTheMood(normalized)) {
        return buildIntent({
            kind: 'modify_current_track',
            targetTracks: context.activeTracks,
            preserveTracks: context.activeTracks,
            clearTracks: [],
            templateId: null,
            referenceStyle: null,
            nextBpm: context.currentBpm,
            reason: 'Keep the open song and shift its mood instead of starting a new one.',
        }, context);
    }

    const genre = detectGenre(normalized);
    if (genre) {
        const templateId = genre === 'italo_80s' && contextLooksLikeItalo(context)
            ? 'italo_80s_alt'
            : genre;
        const isHipHopVocalBed = genre === 'hiphop' && isVocalBedHipHopPrompt(normalized);
        return buildIntent({
            kind: 'create_full_style',
            targetTracks: isHipHopVocalBed ? ['drums', 'bass']
                : templateId in GENRE_RECIPES ? TRACK_IDS.filter(id => id in GENRE_RECIPES[templateId as keyof typeof GENRE_RECIPES].play) : ['drums', 'bass', 'melody'],
            preserveTracks: [],
            clearTracks: isHipHopVocalBed ? ['melody', 'voice'] : [],
            templateId,
            // Set referenceStyle based on detected genre so downstream (brief, grounding) can use it.
            // This helps non-artist "trance" etc. avoid feeling completely generic.
            referenceStyle: `safe ${templateId} traits`,
            nextBpm: null,
            reason: `Create a full ${templateId} style loop.`,
        }, context);
    }

    return buildIntent({
        kind: 'create_full_style',
        targetTracks: ['drums', 'bass', 'melody'],
        preserveTracks: [],
        clearTracks: [],
        templateId: 'generic',
        referenceStyle: null,
        nextBpm: null,
        reason: 'Default broad music request.',
    }, context);
}
