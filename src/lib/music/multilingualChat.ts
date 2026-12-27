/**
 * Multilingual Chat and Intent Detection for StrudelAI
 * Handles conversational queries, greetings, language checks, studio feature explanations
 * (DJ Mixer, SSNN, Arrangement Timeline, Sound Garden, Voice Lab, Code REPL),
 * and capability inquiries in Spanish, English, French, German, Portuguese, and Italian.
 */

export type SupportedLanguage = 'es' | 'en' | 'fr' | 'de' | 'pt' | 'it' | 'other';

export type ChatCategory =
    | 'greeting'
    | 'language_check'
    | 'identity'
    | 'capabilities'
    | 'help'
    | 'feature_dj'
    | 'feature_ssnn'
    | 'feature_arrange'
    | 'feature_garden'
    | 'feature_voice'
    | 'feature_code'
    | 'thanks'
    | 'affirmation'
    | 'general_chat';

export interface MultilingualChatResult {
    isChat: boolean;
    language: SupportedLanguage;
    category: ChatCategory;
    reply: string;
}

// Anchor check-ins so “hola, hazme un ritmo” can still reach the music generator.
const spanishCheckIn = /^(?:[¡¿]?hola[!,\s]+)?[¿¡]?\s*c[oó]mo\s+(?:vas|est[aá]s|te\s+va)[\s`'’!?.]*$/i;

const spanishNonMusicObject = /^(?:(?:un|una)\s+)?(?:breve\s+|cort[oa]\s+|r[aá]pid[oa]\s+|pequeñ[oa]\s+)?(?:comentario|resumen|opini[oó]n|cr[ií]tica|consejo|sugerencia|idea|explicaci[oó]n|an[aá]lisis|descripci[oó]n|reseña|pregunta|respuesta|chiste|broma|saludo|comment|feedback|opinion|review)\b/i;

/** Interpret the command verb separately from the requested genre and constraints. */
export function spanishMusicCommand(prompt: string) {
    const match = /^[¿¡]?\s*(?:por favor[,\s]+)?(?:(?:puedes|podr[ií]as)\s+)?(toca|tócame|tocar(?:me)?|pon(?:me)?|poner(?:me)?|reproduce|reproducir|escribe|escribir|genera|generar|crea|crear|comp[oó]n|componer|haz(?:me)?|lanza|suelta|tira|manda|m[eé]tele|ponle)\s+(.+?)[!?.]*$/i.exec(prompt.trim());
    if (!match) return undefined;
    if (spanishNonMusicObject.test(match[2].trim())) return undefined;
    return {
        play: /^(?:t[oó]c|pon|reproduc|lanza|suelta|tira|manda|m[eé]tele)/i.test(match[1]) && !/\b(?:sin\s+reproducir|no\s+(?:la\s+|lo\s+)?(?:toques|reproduzcas))\b/i.test(prompt),
        description: match[2].replace(/[,\s]+por favor$/i, '').replace(/^(?:(?:un|una)\s+(?:(?:tema|pista|canci[oó]n)\s+de\s+)?|algo\s+de\s+)/i, '').trim(),
    };
}

/**
 * Detect the likely language of a prompt.
 */
export function detectLanguage(text: string): SupportedLanguage {
    const lower = text.toLowerCase().trim();

    // 1. Inverted punctuation is uniquely Spanish
    if (/[¿¡]/.test(text) || spanishCheckIn.test(lower)) {
        return 'es';
    }

    // 2. Portuguese specific keywords & characters
    if (
        /(?:^|\s|[¿¡?!.,])(ol[aá]|oi|bom\s+dia|boa\s+tarde|boa\s+noite|voc[eê]\s+fala|portugu[eê]s|como\s+vai|tudo\s+bem|quem\s+[eé]\s+voc[eê]|o\s+que\s+voc[eê]\s+pode|como\s+funciona|obrigad[oa]|valeu|beleza)(?:$|\s|[¿¡?!.,])/iu.test(lower) ||
        /[ãõ]/i.test(lower)
    ) {
        return 'pt';
    }

    // 3. Spanish signals (greetings, slang, musical instructions, and unaccented follow-ups like "aun mas sabor")
    if (
        /(?:^|\s|[¿¡?!.,])(hola|holi|buenas|buen\s+d[ií]a|buenos\s+d[ií]as|buenas\s+tardes|buenas\s+noches|hablas?|espa[ñn]ol|castellano|qu[eé]\s+tal|qu[eé]\s+onda|qu[eé]\s+pasa|qu[eé]\s+hubo|c[oó]mo\s+est[aá]s|c[oó]mo\s+andas|qui[eé]n\s+eres|qu[eé]\s+puedes|c[oó]mo\s+funciona|ayuda|gracias|muchas\s+gracias|por\s+favor|amigo|amiga|perro|perri|perrito|causa|mano|hermano|pana|compa|compadre|wey|g[uü]ey|chamo|parce|parcero|lanza|suelta|tira|dale|dame|m[eé]tele|ponle|ponme|pon|toca|t[oó]came|vamos|wena|a[uú]n|m[aá]s|menos|sabor|sabroso|fuego|duro|bailable|movido|caliente|az[uú]car|salsa\s+cubana|cubana|cubano|tumbao|montuno|guajeo|campana|timbal(?:es)?|bajo|subbajo|metales|trompetas?|tromb[oó]n(?:es)?|acordes|melod[ií]a|percusi[oó]n|sube|s[uú]bele|baja|b[aá]jale|agrega|agr[eé]gale|a[ñn]ade|quita|qu[ií]tale|cambia|corrige|arregla|mejora|hazlo|hazme|m[uú]sica|canci[oó]n|ritmo|bater[ií]a|cumbia|peruana|per[uú]|puedes\s+hablar|idiomas?|entiendes|claro|vale|perfecto|genial|expl[ií]came|cu[eé]ntame|qu[eé]\s+es)(?:$|\s|[¿¡?!.,])/iu.test(lower) ||
        /[ñ]/i.test(lower)
    ) {
        return 'es';
    }

    // 4. French signals
    if (
        /\b(bonjour|salut|bonsoir|parles?-tu|tu\s+parles|fran[çc]ais|comment\s+[çc]a\s+va|qui\s+es-tu|que\s+peux-tu|merci|beaucoup|s'il\s+vous\s+pla[iî]t|musique|chanson|aide|explique|c'est\s+quoi)\b/i.test(lower) ||
        /[éèêëàâôûùç]/i.test(lower)
    ) {
        return 'fr';
    }

    // 5. German signals
    if (
        /\b(hallo|guten\s+tag|guten\s+morgen|guten\s+abend|sprichst\s+du|kannst\s+du|deutsch|wie\s+geht'?s|wer\s+bist\s+du|was\s+kannst\s+du|wie\s+funktioniert|danke|vielen\s+dank|bitte|musik|lied|hilfe|erkl[aä]re|was\s+ist)\b/i.test(lower) ||
        /[äöüß]/i.test(lower)
    ) {
        return 'de';
    }

    // 6. Italian signals
    if (
        /\b(ciao|buongiorno|buonasera|parli\s+italiano|come\s+stai|come\s+va|chi\s+sei|cosa\s+puoi\s+fare|come\s+funziona|grazie|mille\s+grazie|per\s+favore|musica|canzone|aiuto|spiega|cos'[eè])\b/i.test(lower)
    ) {
        return 'it';
    }

    return spanishMusicCommand(text) ? 'es' : 'en';
}

const EXPLICIT_ENGLISH_SIGNAL = /\b(please|make|write|compose|create|play|add|remove|change|replace|layer|turn|more|less|drums?|bass(?:line)?|melody|voice|vocals?|chords?|brighter|darker|warmer|louder|quieter|faster|slower|how|why|what)\b/i;

/**
 * Resolve the conversation language for a prompt, inheriting Spanish (or another non-English language)
 * from recent user turns when a short follow-up prompt has no explicit English markers.
 */
export function detectConversationLanguage(
    prompt: string,
    history: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }> = [],
): SupportedLanguage {
    const direct = detectLanguage(prompt);
    if (direct !== 'en' || EXPLICIT_ENGLISH_SIGNAL.test(prompt)) return direct;
    for (let i = history.length - 1; i >= 0; i--) {
        if (history[i].role !== 'user') continue;
        const prior = detectLanguage(history[i].content);
        if (prior !== 'en') return prior;
        if (EXPLICIT_ENGLISH_SIGNAL.test(history[i].content)) return 'en';
    }
    return direct;
}

// DJ Feature Regexes
const FEATURE_DJ_REGEXES = [
    // English
    /\b(how\s+(does|do|can|to)\s+.*\bdj\b.*\b(work|works|working|function|used|mix)|what\s+is\s+.*\bdj\b|explain\s+.*\bdj\b|tell\s+me\s+.*\bdj\b|dj\s+(feature|features|feautres|mixer|mode|view|tab)\b|how\s+to\s+mix\s+(tracks|decks|audio)|what\s+are\s+.*\bdj\b|dj\s+mixer\s+help)\b/i,
    /\b(dj\s*(mixer|decks?|performance|mode|tab|view)?)\s+(guide|help|instructions|tutorial)\b/i,
    // Spanish
    /\b(c[oó]mo\s+(funciona|usar|se\s+usa)\s+.*\bdj\b|qu[eé]\s+es\s+.*\bdj\b|expl[ií]came\s+.*\bdj\b|para\s+qu[eé]\s+sirve\s+.*\bdj\b|gu[ií]a\s+de(l)?\s+dj\b|c[oó]mo\s+mezclar\s+en\s+dj\b)\b/i,
    // French
    /\b(comment\s+(fonctionne|utiliser)\s+.*\bdj\b|c'est\s+quoi\s+.*\bdj\b|explique\s+.*\bdj\b)\b/i,
    // German
    /\b(wie\s+(funktioniert|benutzt\s+man)\s+.*\bdj\b|was\s+ist\s+.*\bdj\b|erkl[aä]re\s+.*\bdj\b)\b/i,
    // Portuguese
    /\b(como\s+(funciona|usar)\s+.*\bdj\b|o\s+que\s+[eé]\s+.*\bdj\b|explique\s+.*\bdj\b)\b/i,
    // Italian
    /\b(come\s+(funziona|si\s+usa)\s+.*\bdj\b|cos'[eè]\s+.*\bdj\b|spiega\s+.*\bdj\b)\b/i,
];

// SSNN Spiking Neural Network Regexes
const FEATURE_SSNN_REGEXES = [
    /\b(how\s+(does|do)\s+ssnn\s*(engine|tab|view)?\s*work|what\s+is\s+ssnn|explain\s+ssnn|spiking\s+neural\s+network|neuromorphic\s+engine|c[oó]mo\s+funciona\s+ssnn|qu[eé]\s+es\s+ssnn|expl[ií]came\s+ssnn|para\s+qu[eé]\s+sirve\s+ssnn)\b/i,
];

// Arrangement Timeline Regexes
const FEATURE_ARRANGE_REGEXES = [
    /\b(how\s+(does|do)\s+(the\s+)?(arrange|arrangement)(\s+tab|\s+view|\s+timeline)?\s*(work|function)|what\s+is\s+(the\s+)?(arrange|arrangement)|explain\s+(the\s+)?arrangement|c[oó]mo\s+funciona\s+(el\s+)?(arrange|arreglo|l[ií]nea\s+de\s+tiempo)|qu[eé]\s+es\s+(el\s+)?arrange)\b/i,
];

// Sound Garden Regexes
const FEATURE_GARDEN_REGEXES = [
    /\b(how\s+(does|do)\s+(the\s+)?(sound\s*)?garden(\s+tab|\s+view)?\s*(work|function)|what\s+is\s+(the\s+)?sound\s*garden|explain\s+(sound\s*)?garden|c[oó]mo\s+funciona\s+(el\s+)?(garden|jard[ií]n(\s+sonoro)?)|qu[eé]\s+es\s+(el\s+)?(sound\s*)?garden)\b/i,
];

// Voice Synthesizer Lab Regexes
const FEATURE_VOICE_REGEXES = [
    /\b(how\s+(does|do)\s+(the\s+)?voice(\s+lab|\s+synthesizer|\s+tab|\s+view)?\s*(work|function)|what\s+is\s+voice\s*lab|explain\s+voice\s*lab|c[oó]mo\s+funciona\s+(la\s+)?(voz|voice\s*lab)|qu[eé]\s+es\s+voice\s*lab)\b/i,
];

// Strudel Live Code REPL Regexes
const FEATURE_CODE_REGEXES = [
    /\b(how\s+(does|do)\s+(the\s+)?(code|strudel|repl)(\s+editor|\s+tab|\s+view)?\s*(work|function)|how\s+to\s+code\s+in\s+strudel|what\s+is\s+strudel|explain\s+strudel\s+syntax|c[oó]mo\s+funciona\s+el\s+c[oó]digo|c[oó]mo\s+programar\s+en\s+strudel|qu[eé]\s+es\s+strudel)\b/i,
];

// Conversational patterns categorized
const GREETING_REGEXES = [
    // Spanish (including casual/LatAm greetings and slang vocatives)
    /^(hola|holi|ey|buenas|buen\s*d[ií]a|buenos\s*d[ií]as|buenas\s*tardes|buenas\s*noches|qu[eé]\s*tal|qu[eé]\s*onda|qu[eé]\s*pasa|qu[eé]\s*hubo|qu[eé]\s*hay|wena|c[oó]mo\s*est[aá]s|c[oó]mo\s*te\s*va|c[oó]mo\s*andas|todo\s*bien|saludos)(\s+(amigo|amiga|perro|perri|perrito|bro|brah|mano|hermano|causa|pana|compa|compadre|wey|g[uü]ey|t[ií]o|crack|maestro|jefe|loco|che|boludo|chamo|parce|parcero|papi|mami|aether|strudel|strudelai|bot|asistente|todos))?[!?. ,]*$/i,
    // English
    /^(hi|hello|hey|yo|sup|hiya|howdy|greetings)(\s+(there|buddy|friend|bro|dawg|homie|mate|pal|fam|aether|strudel|strudelai|bot|assistant|everyone|all|man|dude))?[!?. ,]*$/i,
    /^(hi|hello|hey|yo|sup|hiya)?\s*(good\s+(morning|afternoon|evening|day|night))[!?. ,]*$/i,
    /^(hi|hello|hey|yo|sup|hiya)?\s*(what'?s\s+up|how'?s\s+it\s+going|how\s+are\s+you|how\s+are\s+ya|how\s+do\s+you\s+do|how's\s+everything|how\s+are\s+you\s+doing)[!?. ,]*$/i,
    // French
    /^(bonjour|salut|bonsoir|coucou|comment\s+[çc]a\s+va|comment\s+vas-tu)[!?. ,]*$/i,
    // German
    /^(hallo|guten\s+tag|guten\s+morgen|guten\s+abend|moin|servus|wie\s+geht'?s)[!?. ,]*$/i,
    // Portuguese
    /^(ol[aá]|oi|e\s+a[ií]|fala|bom\s+dia|boa\s+tarde|boa\s+noite|tudo\s+bem|como\s+vai)[!?. ,]*$/i,
    // Italian
    /^(ciao|buongiorno|buonasera|salve|come\s+stai|come\s+va)[!?. ,]*$/i,
];

const LANGUAGE_CHECK_REGEXES = [
    // Spanish
    /^(hablas?|puedes\s+hablar|entiendes?|sabes)\s*(en\s*)?(espa[ñn]ol|castellano|otros\s+idiomas|ingl[eé]s)[!?. ,]*$/i,
    /^(qu[eé]\s+idiomas?\s+(hablas|sabes|entiendes)|en\s+qu[eé]\s+idioma\s+puedes\s+hablar)[!?. ,]*$/i,
    // English
    /^(do\s+you\s+speak|can\s+you\s+speak|do\s+you\s+understand)\s+(spanish|english|french|german|portuguese|italian|multiple\s+languages|other\s+languages)[!?. ,]*$/i,
    /^(what\s+languages?\s+do\s+you\s+speak|which\s+languages?\s+can\s+you\s+speak)[!?. ,]*$/i,
    // French
    /^(parles?-tu|tu\s+parles|pouvez-vous\s+parler)\s*(le\s*)?(fran[çc]ais|espagnol|anglais)[!?. ,]*$/i,
    // German
    /^(sprichst\s+du|kannst\s+du\s+sprechen)\s*(deutsch|spanisch|englisch)[!?. ,]*$/i,
    // Portuguese
    /^(voc[eê]\s+fala|fala\s+a[ií])\s*(portugu[eê]s|espanhol|ingl[eê]s)[!?. ,]*$/i,
    // Italian
    /^(parli|puoi\s+parlare)\s*(italiano|spagnolo|inglese)[!?. ,]*$/i,
];

const IDENTITY_REGEXES = [
    // Spanish
    /^(qui[eé]n\s+eres|c[oó]mo\s+te\s+llamas|cu[aá]l\s+es\s+tu\s+nombre|qu[eé]\s+es\s+aether|qu[eé]\s+eres)[!?. ,]*$/i,
    // English
    /^(who\s+are\s+you|what\s+is\s+your\s+name|what\s+are\s+you|what\s+is\s+aether)[!?. ,]*$/i,
    // French
    /^(qui\s+es-tu|comment\s+t'appelles-tu|quel\s+est\s+ton\s+nom)[!?. ,]*$/i,
    // German
    /^(wer\s+bist\s+du|wie\s+hei[ßs]t\s+du|was\s+bist\s+du)[!?. ,]*$/i,
    // Portuguese
    /^(quem\s+[eé]\s+voc[eê]|qual\s+[eé]\s+o\s+seu\s+nome|como\s+voc[eê]\s+se\s+chama)[!?. ,]*$/i,
    // Italian
    /^(chi\s+sei|come\s+ti\s+chiami|qual\s+[eè]\s+il\s+tuo\s+nome)[!?. ,]*$/i,
];

const CAPABILITY_REGEXES = [
    // Spanish
    /^(qu[eé]\s+puedes\s+hacer|qu[eé]\s+sabes\s+hacer|c[oó]mo\s+funciona(\s+esto)?|de\s+qu[eé]\s+eres\s+capaz|para\s+qu[eé]\s+sirves|qu[eé]\s+haces|c[oó]mo\s+se\s+usa|puedes\s+ayudarme|ay[uú]dame|ayuda)[!?. ,]*$/i,
    // English
    /^(what\s+can\s+you\s+do|how\s+does\s+this\s+work|what\s+are\s+your\s+features|what\s+do\s+you\s+do|how\s+to\s+use|can\s+you\s+help\s+me|help|help\s+me|what\s+is\s+this)[!?. ,]*$/i,
    // French
    /^(que\s+peux-tu\s+faire|comment\s+[çc]a\s+marche|aide-moi|aide)[!?. ,]*$/i,
    // German
    /^(was\s+kannst\s+du|wie\s+funktioniert\s+das|hilfe|kannst\s+du\s+mir\s+helfen)[!?. ,]*$/i,
    // Portuguese
    /^(o\s+que\s+voc[eê]\s+pode\s+fazer|como\s+funciona|me\s+ajuda|ajuda)[!?. ,]*$/i,
    // Italian
    /^(cosa\s+puoi\s+fare|come\s+funziona|aiutami|aiuto)[!?. ,]*$/i,
];

const THANKS_REGEXES = [
    // Spanish
    /^(gracias|muchas\s+gracias|mil\s+gracias|te\s+lo\s+agradezco|excelente|genial|perfecto)[!?. ,]*$/i,
    // English
    /^(thanks?|thank\s+you|thx|cheers|appreciate\s+it|nice\s+one|thank\s+you\s+so\s+much)[!?. ,]*$/i,
    // French
    /^(merci|merci\s+beaucoup|super|parfait)[!?. ,]*$/i,
    // German
    /^(danke|vielen\s+dank|super|toll|perfekt)[!?. ,]*$/i,
    // Portuguese
    /^(obrigad[oa]|muito\s+obrigad[oa]|valeu|maravilha|perfeito)[!?. ,]*$/i,
    // Italian
    /^(grazie|mille\s+grazie|grazie\s+mille|perfetto|ottimo)[!?. ,]*$/i,
];

const AFFIRMATION_REGEXES = [
    // Spanish
    /^(ok|okay|vale|de\s+acuerdo|entendido|claro|por\s+supuesto|bien|est[aá]\s+bien|listo)[!?. ,]*$/i,
    // English
    /^(ok|okay|got\s+it|understood|sure\s+thing|no\s+problem|alright|all\s+right|yep|yeah|cool|nice|awesome|great|sweet|dope|lit|sure)[!?. ,]*$/i,
    // French
    /^(d'accord|compris|ouais|oui|bien\s+s[uû]r|c'est\s+bon)[!?. ,]*$/i,
    // German
    /^(alles\s+klar|verstanden|ja|genau|in\s+ordnung|gut)[!?. ,]*$/i,
    // Portuguese
    /^(beleza|entendi|combinado|fechado|t[aá]\s+bom|certo)[!?. ,]*$/i,
    // Italian
    /^(va\s+bene|capito|d'accordo|chiaro|certo)[!?. ,]*$/i,
    /^(really\??|what\??|huh\??|why\??|verdad\??|qu[eé]\??)$/i,
    /^\?+$/,
];

// Multilingual canned responses
const CHAT_RESPONSES: Record<SupportedLanguage, Record<ChatCategory, string>> = {
    es: {
        greeting: '¡Qué pasa! Todo bien por aquí — soy StrudelAI, tu compi de estudio. ¿Qué ritmo o estilo armamos hoy?',
        language_check: '¡Sí, hablo español perfectamente! También hablo inglés y otros idiomas. Puedo ayudarte a crear ritmos, sintetizar bajos, melodías, armonías y efectos en Strudel. ¿Qué estilo te gustaría crear?',
        identity: 'Soy StrudelAI, el asistente musical de este estudio. Puedo crear pistas con código Strudel o ayudarte a editar el patrón que tienes abierto.',
        capabilities: 'Puedo ayudarte a componer música en vivo en Strudel: generar patrones de batería (TR-909, TR-808, LinnDrum), bajos, melodías, armonías, efectos de sonido y mezclas completas separadas por canales. Dime un género (Rock, Techno, House, Lo-Fi, Reggaeton, etc.) o un cambio y lo programo para ti.',
        help: 'Para empezar, puedes pedirme cosas como:\n- "Crea un ritmo de Rock pesado a 132 BPM con batería acústica y bajo distorsionado"\n- "Haz una base de Lo-Fi hip hop relajante con acordes de piano y vinilo"\n- "Pon la melodía más rápida y añade reverberación"\n- "Aumenta el tempo a 128 BPM"',
        feature_dj: `🎧 **Guía del DJ Performance Mixer**:

La vista DJ es una consola de mezcla profesional para dos pistas (**Deck A** y **Deck B**) impulsada por Web Audio y bucles generativos:

1. **Decks Duales (Deck A y Deck B)**:
   - **Jog Wheels**: Platos de vinilo animados con visualización de onda en tiempo real y control de pitch.
   - **Carga de Pistas**: Carga pistas generativas (*Techno Tool, Hard Groove, Electro Pulse, Acid Driver*) o pulsa **"Audio"** para subir tus propios archivos \`.mp3\` / \`.wav\` / \`.flac\` con detección automática de BPM y golpes de compás (*downbeat*).

2. **Performance Pads (1 al 4)**:
   - **HOT CUE**: Salta a puntos de corte marcados en tiempo real.
   - **LOOP**: Bucles instantáneos cuantizados de 1, 2, 4 u 8 tiempos.
   - **FX**: Efectos al pulsar (Reverb, Eco/Delay, Roll/Stutter, Filtro Paso Bajo).
   - **SAMPLER**: Dispara sonidos de percusión sintética (Bombo, Caja, Charles, Clap).

3. **Mezcla y Transiciones**:
   - **EQ de 3 Bandas y Trim**: Control de Agudos (High), Medios (Mid) y Graves (Low) + ganancia por canal.
   - **Filtro de Color**: Barrido de filtro paso alto (HPF) y paso bajo (LPF).
   - **Crossfader y Pitch**: Deslizador de mezcla A ↔ B con ajuste de tono general.
   - **Sampler**: Los cuatro pads añaden bombo, caja, charles y palmas sobre la pista.
   - **Sync y Beat Match**: Sincronización automática de BPM y alineación de fase entre ambos platos.
   - **Echo Out y Cue**: Transición de salida con lavado de eco y pre-escucha con auriculares.`,
        feature_ssnn: `🧠 **SSNN (Spiking Neural Network Engine)**:

El motor SSNN es un sintetizador neuromórfico bio-inspirado basado en neuronas *Leaky Integrate-and-Fire* (LIF):
- **Columnas Neuronales**: Genera patrones rítmicos y melódicos emergentes a través de impulsos sinápticos espaciotemporales.
- **Filtros Comb y Resíntesis**: Procesa la salida mediante resonadores neuronales para crear texturas complejas y evolutivas.`,
        feature_arrange: `🎼 **Vista de Arreglo (Arrangement Timeline)**:

Te permite estructurar tus pistas en una línea de tiempo por bloques:
- Organiza secciones como *Intro, Verso, Drop, Breakdown y Outro*.
- Controla qué instrumentos suenan en cada compás con automatización dinámica.`,
        feature_garden: `🌿 **Sound Garden (Jardín Sonoro)**:

Un generador de paisajes sonoros orgánicos y ambientes generativos:
- Crea atmósferas vivas que evolucionan de forma autónoma con nodos polirrítmicos y texturas de lluvia, viento y sintetizadores ambientales.`,
        feature_voice: `🎙️ **Voice Synthesizer Lab**:

Laboratorio de síntesis vocal basado en formantes acústicos:
- Permite crear líneas vocales melódicas y transiciones de vocales (*.vowel('a e i o u')*) integradas con el motor de Strudel.`,
        feature_code: `💻 **Editor de Código Strudel REPL**:

El entorno de live coding de Strudel donde la música se genera mediante código:
- Código dividido en 5 canales: **Drums**, **Bass**, **Melody**, **Voice** y **FX**.
- Soporta notación mini (*mini-notation*), funciones de escala, filtros (\`.lpf()\`, \`.hpf()\`), efectos (\`.room()\`, \`.delay()\`) y patrones algorítmicos.`,
        thanks: '¡De nada! Si quieres cambiar algún instrumento, subir el tempo o probar un sonido diferente, dímelo.',
        affirmation: '¡Entendido! ¿Qué cambio o nueva idea musical te gustaría aplicar?',
        general_chat: '¡Claro! Cuéntame qué tipo de música, arreglo o síntesis tienes en mente.',
    },
    en: {
        greeting: 'Hey! I’m StrudelAI, your studio jam partner. What kind of groove should we cook up today?',
        language_check: 'Yes! I speak English, Spanish, and multiple other languages. I can help you compose beats, synthesize basslines, leads, chords, and live audio in Strudel. What style would you like to build?',
        identity: 'I’m StrudelAI, the music assistant in this studio. I can write playable Strudel tracks or help you edit the pattern you have open.',
        capabilities: 'I can compose live Strudel music for you: drum patterns (TR-909, TR-808, etc.), basslines, leads, chord progressions, and audio effects split across 5 studio channels. Just tell me any genre, artist vibe, or tweak you want!',
        help: 'You can ask me things like:\n- "Create a punchy 90s breakbeat at 134 bpm with sub bass"\n- "Make a chill lo-fi beat with vinyl crackle and piano chords"\n- "Add a distorted rock guitar riff in E minor"\n- "Speed up to 140 bpm"',
        feature_dj: `🎧 **DJ Performance Mixer Guide**:

The DJ view is a dual-deck live performance mixing console powered by Web Audio and algorithmic Strudel loops:

1. **Dual Decks (Deck A & Deck B)**:
   - **Interactive Jog Wheels**: Vinyl-style animated jog wheels with live circular waveforms and pitch bending.
   - **Track Loading**: Choose built-in generative loops (*Techno Tool, Hard Groove, Electro Pulse, Acid Driver*) or click **"Audio"** to upload your own \`.mp3\` / \`.wav\` / \`.flac\` tracks with automatic BPM and downbeat grid detection.

2. **Performance Pads (1 – 4)**:
   - **HOT CUE**: Jump to custom cue points instantly during playback.
   - **LOOP**: Quantized 1, 2, 4, or 8-beat instant looping.
   - **FX**: Punch-in live performance effects (Reverb, Echo/Delay, Beat-Roll/Stutter, Low-Pass Filter).
   - **SAMPLER**: Trigger live synthetic percussion one-shots (Kick, Snare, Hi-Hat, Clap).

3. **Mixing & Transitions**:
   - **3-Band EQ & Trim**: High, Mid, Low frequency isolators + Trim/Gain control on each channel.
   - **Color Filter**: Smooth High-Pass / Low-Pass sweep knob.
   - **Crossfader & Pitch**: Smooth A/B deck blending with master pitch transpose.
   - **Sampler**: Four pads add kick, snare, hi-hat, and clap over the playing track.
   - **Sync & Beat Match**: One-click tempo locking and phase alignment between Deck A and Deck B.
   - **Echo Out & Cue**: Dramatic echo-wash deck exits and headphone pre-cueing.`,
        feature_ssnn: `🧠 **SSNN (Spiking Neural Network Engine)**:

The SSNN engine is a neuromorphic, bio-inspired audio synthesizer powered by *Leaky Integrate-and-Fire* (LIF) neurons:
- **Neural Columns**: Generates emergent rhythmic and melodic patterns through spatio-temporal synaptic spikes.
- **Comb Filters & Resynthesis**: Routes neural spikes through resonant delay chains to produce organic, evolving soundscapes.`,
        feature_arrange: `🎼 **Arrangement Timeline**:

Lets you structure your multi-track patterns into complete compositions:
- Arrange song sections such as *Intro, Verse, Drop, Breakdown, and Outro*.
- Automate track mutes, solos, and density over multiple bars.`,
        feature_garden: `🌿 **Sound Garden**:

A generative, ambient audio canvas:
- Grows self-evolving audio ecologies with polyrhythmic wind, rain, harmonic nodes, and generative synthesizer textures.`,
        feature_voice: `🎙️ **Voice Synthesizer Lab**:

Formant-based vocal synthesizer lab:
- Craft singing melodic leads, robotic speech, and morphing vowel contours (*.vowel('a e i o u')*) directly in Strudel.`,
        feature_code: `💻 **Strudel Live Code REPL**:

The live coding workspace where algorithmic music is generated and edited:
- Separated into 5 dedicated studio channels: **Drums**, **Bass**, **Melody**, **Voice**, and **FX**.
- Full support for Strudel mini-notation, scales, filters (\`.lpf()\`, \`.hpf()\`), spatial effects (\`.room()\`, \`.delay()\`), and live live-coding transforms.`,
        thanks: "You're welcome! Let me know whenever you'd like to adjust the tempo, tweak the mix, or try a new style.",
        affirmation: 'Got it! What musical change or idea would you like to explore next?',
        general_chat: "Understood. Tell me what kind of musical vibe or changes you're after.",
    },
    fr: {
        greeting: "Bonjour ! Je suis StrudelAI. Par quel rythme aimeriez-vous commencer ?",
        language_check: "Oui, je parle français couramment ! Je peux vous aider à composer des rythmes, des lignes de basse, des mélodies et des synthétiseurs avec Strudel. Quel genre voulez-vous créer ?",
        identity: "Je suis StrudelAI, l’assistant musical de ce studio. Je peux créer des pistes avec Strudel ou vous aider à modifier le motif en cours.",
        capabilities: "Je peux générer et modifier du code Strudel en direct : batteries (TR-909, TR-808), basses, mélodies, accords et effets sonores. Demandez-moi n'importe quel genre musical !",
        help: 'Vous pouvez me demander par exemple :\n- "Crée un beat techno sombre à 135 bpm avec kick 909"\n- "Fais un morceau lo-fi avec du piano et du vinyle"\n- "Augmente le tempo à 140 bpm"',
        feature_dj: `🎧 **Guide du DJ Performance Mixer** :

La vue DJ est une console de mixage live à deux platines (**Deck A** et **Deck B**) :
1. **Double Platines** : Jog wheels tactiles avec forme d'onde, boucles génératives ou import de fichiers audio (\`.mp3\`, \`.wav\`).
2. **Pads de Performance** : Hot Cues, Boucles instantanées, Effets live (Reverb, Echo, Roll, Filtre) et Sampler.
3. **Mixage** : Égaliseur 3 bandes, filtre HPF/LPF, crossfader, pads Sampler (grosse caisse, caisse claire, charleston et claquement de mains) et synchronisation Beat Match.`,
        feature_ssnn: "🧠 **Moteur SSNN** : Synthétiseur neuromorphique à impulsions (réseaux de neurones spiking) pour générer des rythmes et textures évolutives.",
        feature_arrange: "🎼 **Arrangement** : Ligne temporelle pour structurer votre morceau (Intro, Couplet, Drop, Outro).",
        feature_garden: "🌿 **Sound Garden** : Générateur d'ambiances sonores organiques et évolutives.",
        feature_voice: "🎙️ **Voice Lab** : Synthétiseur vocal par formants pour créer des voix mélodiques.",
        feature_code: "💻 **Code Strudel** : Éditeur live coding pour manipuler la musique en 5 canaux (Drums, Bass, Melody, Voice, FX).",
        thanks: "De rien ! N'hésitez pas si vous voulez modifier le tempo, changer un instrument ou explorer un autre style.",
        affirmation: "Compris ! Quelle modification ou nouvelle idée musicale souhaitez-vous appliquer ?",
        general_chat: "Bien reçu. Dites-moi quel univers musical vous souhaitez explorer.",
    },
    de: {
        greeting: "Hallo! Ich bin StrudelAI. Mit welchem Rhythmus möchtest du anfangen?",
        language_check: "Ja, ich spreche Deutsch! Ich kann dir beim Erstellen von Beats, Basslines, Melodien und Sound-Synthese in Strudel helfen. Welchen Stil möchtest du ausprobieren?",
        identity: "Ich bin StrudelAI, dein Musikassistent in diesem Studio. Ich kann Tracks in Strudel schreiben oder dir helfen, dein aktuelles Pattern zu bearbeiten.",
        capabilities: "Ich kann Live-Strudel-Code generieren und steuern: Drums (TR-909, TR-808), Bässe, Melodien, Akkorde und Audioeffekte. Nenne mir einfach dein gewünschtes Genre!",
        help: 'Du kannst mir Befehle geben wie:\n- "Erstelle einen schnellen Drum & Bass Beat bei 174 BPM"\n- "Mach einen warmen Lo-Fi Chillhop Track mit E-Piano"\n- "Erhöhe das Tempo auf 130 BPM"',
        feature_dj: `🎧 **DJ Performance Mixer Anleitung**:

Die DJ-Ansicht ist eine 2-Deck-Live-Mixing-Konsole:
1. **Zwei Decks (Deck A & B)**: Jog-Wheels mit Wellenform, Strudel-Loops oder Audio-Uploads (\`.mp3\`, \`.wav\`).
2. **Performance Pads**: Hot Cue, Loops, Live-FX (Reverb, Echo, Roll, Filter) und Sampler.
3. **Mixer**: 3-Band-EQ, Filter, Crossfader, Sampler-Pads für Kick, Snare, Hi-Hat und Clap sowie Beat-Match-Sync.`,
        feature_ssnn: "🧠 **SSNN Engine**: Neuromorpher Spiking-Neural-Network-Synthesizer für organische Rhythmen und Klangstrukturen.",
        feature_arrange: "🎼 **Arrangement Timeline**: Kompositionen über Takte strukturieren (Intro, Drop, Outro).",
        feature_garden: "🌿 **Sound Garden**: Generativer Ambient-Klanggarten mit organischen Texturen.",
        feature_voice: "🎙️ **Voice Lab**: Formant-Vokalsynthesizer für Melodien und Sprache.",
        feature_code: "💻 **Strudel Code REPL**: Live-Coding-Editor aufgeteilt in Drums, Bass, Melody, Voice und FX.",
        thanks: "Gern geschehen! Sag mir einfach Bescheid, wenn du etwas anpassen oder einen neuen Stil ausprobieren möchtest.",
        affirmation: "Alles klar! Was möchtest du als Nächstes an der Musik verändern?",
        general_chat: "Verstanden. Was für eine musikalische Idee hast du im Kopf?",
    },
    pt: {
        greeting: "Olá! Sou o StrudelAI. Com que ritmo você quer começar?",
        language_check: "Sim, eu falo português fluentemente! Posso te ajudar a compor batidas, sintetizar linhas de baixo, melodias e efeitos no Strudel. Qual estilo você quer criar?",
        identity: "Sou o StrudelAI, o assistente musical deste estúdio. Posso criar faixas em Strudel ou ajudar você a editar o padrão que está aberto.",
        capabilities: "Posso compor e alterar música no Strudel em tempo real: baterias (TR-909, TR-808), baixos, melodias, acordes e efeitos. Peça qualquer gênero ou modificação!",
        help: 'Você pode me pedir coisas como:\n- "Crie um beat de Rock pesado a 132 BPM com baixo distorcido"\n- "Faça uma batida de Lo-Fi relaxante com piano e estalos de vinil"\n- "Aumente o tempo para 130 BPM"',
        feature_dj: `🎧 **Guia do DJ Performance Mixer**:

O modo DJ é uma mesa de mixagem ao vivo com dois decks (**Deck A** e **Deck B**):
1. **Decks Duplos**: Jog wheels com visualização de forma de onda, loops integrados ou upload de áudio (\`.mp3\`, \`.wav\`).
2. **Performance Pads**: Hot Cue, Loops de 1 a 8 tempos, FX (Reverb, Echo, Roll, Filtro) e Sampler.
3. **Mixagem**: EQ de 3 bandas, filtro HPF/LPF, crossfader, pads do Sampler (bumbo, caixa, chimbal e palmas) e sincronização Beat Match.`,
        feature_ssnn: "🧠 **Motor SSNN**: Sintetizador neuromórfico bio-inspirado baseado em redes neurais de disparo (spikes).",
        feature_arrange: "🎼 **Linha de Arranjo**: Estruture suas músicas em seções (Intro, Verso, Drop, Outro).",
        feature_garden: "🌿 **Sound Garden**: Gerador de paisagens sonoras ambientes e orgânicas.",
        feature_voice: "🎙️ **Voice Lab**: Sintetizador vocal baseado em formantes para vozes melódicas.",
        feature_code: "💻 **Editor de Código Strudel**: Live coding separado em 5 canais (Drums, Bass, Melody, Voice e FX).",
        thanks: "De nada! Se quiser ajustar o tempo, trocar algum instrumento ou tentar algo novo, é só falar.",
        affirmation: "Beleza! Que alteração musical você quer fazer agora?",
        general_chat: "Combinado. Conte-me qual vibe musical você quer explorar.",
    },
    it: {
        greeting: "Ciao! Sono StrudelAI. Da che ritmo vuoi cominciare?",
        language_check: "Sì, parlo italiano! Posso aiutarti a comporre ritmi, linee di basso, melodie ed effetti in Strudel. Che genere vorresti creare?",
        identity: "Sono StrudelAI, l’assistente musicale di questo studio. Posso creare tracce in Strudel o aiutarti a modificare il pattern che hai aperto.",
        capabilities: "Posso generare e modificare musica Strudel dal vivo: batterie (TR-909, TR-808), bassi, melodie, acordi ed effetti separati per canale. Chiedimi qualsiasi genere!",
        help: 'Puoi chiedermi ad esempio:\n- "Crea un ritmo Rock a 132 BPM con batteria e basso distorto"\n- "Fai una traccia Lo-Fi con pianoforte e rumore vinile"\n- "Aumenta il tempo a 130 BPM"',
        feature_dj: `🎧 **Guida al DJ Performance Mixer**:

La vista DJ è una console di mixaggio live a due deck (**Deck A** e **Deck B**):
1. **Doppio Deck**: Jog wheel animate con forme d'onda, loop generativi Strudel o caricamento di file audio (\`.mp3\`, \`.wav\`).
2. **Performance Pad**: Hot Cue, Loop, FX dal vivo (Reverb, Echo, Roll, Filtro) e Sampler.
3. **Mixer**: EQ a 3 bande, filtro HPF/LPF, crossfader, pad Sampler (cassa, rullante, hi-hat e battito di mani) e sincronizzazione Beat Match.`,
        feature_ssnn: "🧠 **Motore SSNN**: Sintetizzatore neuromorfico basato su reti neurali a impulsi (spiking).",
        feature_arrange: "🎼 **Arrangement Timeline**: Struttura le tue tracce in sezioni musicali.",
        feature_garden: "🌿 **Sound Garden**: Generatore di paesaggi sonori ambientali e generativi.",
        feature_voice: "🎙️ **Voice Lab**: Sintetizzatore vocale a formanti per melodie e voce.",
        feature_code: "💻 **Editor Strudel**: Live coding in 5 canali (Drums, Bass, Melody, Voice, FX).",
        thanks: "Prego! Fammi sapere se vuoi modificare il tempo, cambiare strumento o provare un nuovo stile.",
        affirmation: "Perfetto! Quale modifica musicale vorresti applicare adesso?",
        general_chat: "Ricevuto. Dimmi quale idea musicale hai in mente.",
    },
    other: {
        greeting: 'Hi! I’m StrudelAI. What kind of groove would you like to start with?',
        language_check: 'Yes, I understand multiple languages! How can I help with your music and sound synthesis today?',
        identity: 'I’m StrudelAI, the music assistant in this studio. I can write playable Strudel tracks or help you edit the pattern you have open.',
        capabilities: 'I can generate Strudel patterns for drums, bass, melody, voice, and effects across multiple genres.',
        help: 'Ask me to build a track, remix your current code, change tempo, or add effects!',
        feature_dj: 'The DJ Performance Mixer provides dual decks, vinyl jog wheels, 3-band EQ, Hot Cue, Loop, FX, four percussion Sampler pads per deck, and Beat Match sync.',
        feature_ssnn: 'The SSNN engine uses Spiking Neural Networks and LIF neurons for bio-inspired rhythm and timbre synthesis.',
        feature_arrange: 'The Arrangement view lets you organize tracks across timelines (Intro, Drop, Outro).',
        feature_garden: 'Sound Garden generates ambient, organic generative soundscapes.',
        feature_voice: 'Voice Lab offers formant-based vocal synthesis in Strudel.',
        feature_code: 'The Code REPL provides 5-track live coding with Strudel mini-notation.',
        thanks: "You're welcome! Let me know if you want to make any further musical changes.",
        affirmation: 'Got it! What would you like to create or tweak next?',
        general_chat: "Got it. Tell me what kind of music you'd like to create.",
    },
};

/**
 * Check if a prompt is a conversational query or feature explanation request
 * and return localized chat metadata and reply.
 */
export function analyzeMultilingualChat(prompt: string): MultilingualChatResult | null {
    const raw = prompt.trim();
    if (!raw) return null;

    const lower = raw.toLowerCase().replace(/[’‘]/g, "'").replace(/[“”]/g, '"').trim();
    const cleaned = lower.replace(/^[¿¡\s"'`]+|[?!.,"'`\s]+$/g, '').trim();
    const lang = detectLanguage(raw);

    const testMatch = (regex: RegExp) => regex.test(lower) || regex.test(cleaned);

    if (spanishCheckIn.test(lower)) {
        return { isChat: true, language: 'es', category: 'greeting', reply: '¡Todo bien! ¿Y tú? ¿Qué te apetece tocar hoy?' };
    }

    // 1. Check DJ Feature Queries
    for (const regex of FEATURE_DJ_REGEXES) {
        if (testMatch(regex)) {
            return {
                isChat: true,
                language: lang,
                category: 'feature_dj',
                reply: CHAT_RESPONSES[lang].feature_dj,
            };
        }
    }

    // 2. Check SSNN Feature Queries
    for (const regex of FEATURE_SSNN_REGEXES) {
        if (testMatch(regex)) {
            return {
                isChat: true,
                language: lang,
                category: 'feature_ssnn',
                reply: CHAT_RESPONSES[lang].feature_ssnn,
            };
        }
    }

    // 3. Check Arrangement Feature Queries
    for (const regex of FEATURE_ARRANGE_REGEXES) {
        if (testMatch(regex)) {
            return {
                isChat: true,
                language: lang,
                category: 'feature_arrange',
                reply: CHAT_RESPONSES[lang].feature_arrange,
            };
        }
    }

    // 4. Check Sound Garden Feature Queries
    for (const regex of FEATURE_GARDEN_REGEXES) {
        if (testMatch(regex)) {
            return {
                isChat: true,
                language: lang,
                category: 'feature_garden',
                reply: CHAT_RESPONSES[lang].feature_garden,
            };
        }
    }

    // 5. Check Voice Lab Feature Queries
    for (const regex of FEATURE_VOICE_REGEXES) {
        if (testMatch(regex)) {
            return {
                isChat: true,
                language: lang,
                category: 'feature_voice',
                reply: CHAT_RESPONSES[lang].feature_voice,
            };
        }
    }

    // 6. Check Code / Strudel Feature Queries
    for (const regex of FEATURE_CODE_REGEXES) {
        if (testMatch(regex)) {
            return {
                isChat: true,
                language: lang,
                category: 'feature_code',
                reply: CHAT_RESPONSES[lang].feature_code,
            };
        }
    }

    // 7. Check language checks
    for (const regex of LANGUAGE_CHECK_REGEXES) {
        if (testMatch(regex)) {
            return {
                isChat: true,
                language: lang,
                category: 'language_check',
                reply: CHAT_RESPONSES[lang].language_check,
            };
        }
    }

    // 8. Check identity queries
    for (const regex of IDENTITY_REGEXES) {
        if (testMatch(regex)) {
            return {
                isChat: true,
                language: lang,
                category: 'identity',
                reply: CHAT_RESPONSES[lang].identity,
            };
        }
    }

    // 9. Check capability and help queries
    for (const regex of CAPABILITY_REGEXES) {
        if (testMatch(regex)) {
            const cat = /ayuda|help|aide|hilfe|socorro/i.test(lower) ? 'help' : 'capabilities';
            return {
                isChat: true,
                language: lang,
                category: cat,
                reply: CHAT_RESPONSES[lang][cat],
            };
        }
    }

    // 10. Check gratitude
    for (const regex of THANKS_REGEXES) {
        if (testMatch(regex)) {
            return {
                isChat: true,
                language: lang,
                category: 'thanks',
                reply: CHAT_RESPONSES[lang].thanks,
            };
        }
    }

    // 11. Check greetings
    for (const regex of GREETING_REGEXES) {
        if (testMatch(regex)) {
            return {
                isChat: true,
                language: lang,
                category: 'greeting',
                reply: CHAT_RESPONSES[lang].greeting,
            };
        }
    }

    // 12. Check affirmations
    for (const regex of AFFIRMATION_REGEXES) {
        if (testMatch(regex)) {
            return {
                isChat: true,
                language: lang,
                category: 'affirmation',
                reply: CHAT_RESPONSES[lang].affirmation,
            };
        }
    }

    return null;
}

/**
 * Get a friendly localized chat reply for a conversational prompt.
 */
export function getMultilingualChatReply(prompt: string): string {
    const analysis = analyzeMultilingualChat(prompt);
    if (analysis) {
        return analysis.reply;
    }
    const lang = detectLanguage(prompt);
    return CHAT_RESPONSES[lang].general_chat;
}
