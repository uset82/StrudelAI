import type { DjTransitionIntent } from '../dj/transition';
import type { StudioDjSetPlan } from './djSetPlan';
import { djSmartActionSchema, type DjDeckControl, type DjListenPreview, type DjMixerEqFx, type DjSmartAction } from './djSmartMixPlan';
import bundledDemos from '../dj/demo-tracks.json';

export const DEFAULT_DJ_SET: StudioDjSetPlan = {
    version: 1, decks: { A: 'dj-demo-extended', B: 'dj-demo-drama' }, transition: { from: 'A', bars: 8 },
};
export type DjLocalAction = { type: 'grids' | 'preview' | 'perform' | 'stop' | 'export' }
    | { type: 'edit' | 'deck'; json: string }
    | { type: 'play' | 'cue' | 'load_live'; deck: 'A' | 'B' }
    | { type: 'grid'; deck: 'A' | 'B'; downbeatSec: number };
export type DjLocalActions = import('./browser-dj-session').DjBrowserPort & {
    run(action: DjLocalAction): string;
    isAudioUnlocked(): boolean;
    play(deck: 'A' | 'B', allowUnlock: boolean): boolean;
    perform(intent: DjTransitionIntent): boolean;
    stop(): void;
    listenPreview?(action: DjListenPreview): DjHardwareReply | Promise<DjHardwareReply>;
    playPreview?(wav: Blob, onEnded?: () => void): Promise<DjPreviewPlaybackResult>;
    stopPreview?(): void;
    setMixerEqFx?(action: DjMixerEqFx): DjHardwareReply | Promise<DjHardwareReply>;
    controlTurntable?(action: DjDeckControl): DjHardwareReply | Promise<DjHardwareReply>;
};
export type DjPreviewPlaybackResult = { ok: boolean; message: string };
export type DjActionResult = DjPreviewPlaybackResult & { audioUrl?: string; wavBlob?: Blob; peakDbfs?: number | null };
export type DjHardwareReply = DjActionResult | boolean | string | void;

/** Explicit local chat verbs only. Remote clients do not dispatch chat strings. */
export function parseDjLocalAction(command: string): DjLocalAction | null {
    if (/^edit(?:\s|$)/i.test(command.trim())) return { type: 'edit', json: command.trim().slice(4).trim() };
    if (/^deck(?:\s|$)/i.test(command.trim())) return { type: 'deck', json: command.trim().slice(4).trim() };
    const text = command.trim().toLowerCase();
    const grid = /^grid ([ab]) (\d+(?:\.\d+)?)$/.exec(text);
    if (grid) return { type: 'grid', deck: grid[1].toUpperCase() as 'A' | 'B', downbeatSec: Number(grid[2]) };
    const loadLive = /^load live(?: (?:track|score|mix|pattern|session))? (?:to |into |on )?(?:deck )?([ab])$/.exec(text);
    if (loadLive) return { type: 'load_live', deck: loadLive[1].toUpperCase() as 'A' | 'B' };
    const match = /^(play|cue) (?:deck )?([ab])(?: at cue 1)?$/.exec(text);
    if (match) return { type: match[1] as 'play' | 'cue', deck: match[2].toUpperCase() as 'A' | 'B' };
    if (/^(?:see |show )?grids$/.test(text)) return { type: 'grids' };
    if (/^preview(?: 8[ -]bars?)?$/.test(text)) return { type: 'preview' };
    if (/^perform(?: next phrase)?$/.test(text)) return { type: 'perform' };
    if (text === 'stop' || text === 'export') return { type: text };
    return null;
}

const phrase = /^(?:please\s+)?(?:plan|prepare|preview|schedule)\s+(?:(?:a|an|the)\s+)?(?:(4|8|16|four|eight|sixteen)(?:[ -]?bars?)?\s+)?(?:dj\s+)?(?:transition|crossfade)(?:\s+from\s+(?:deck\s+)?([ab])(?:\s+to\s+(?:deck\s+)?([ab]))?)?[.!]?$/i;
const namedBars = { four: 4, eight: 8, sixteen: 16 } as const;

export function parseDjChatProposal(message: string): Pick<DjTransitionIntent, 'bars' | 'from'> | null {
    const match = phrase.exec(message.trim());
    if (!match) return null;
    const term = match[1]?.toLowerCase();
    const bars = term ? namedBars[term as keyof typeof namedBars] ?? Number(term) : 8;
    if (bars !== 4 && bars !== 8 && bars !== 16) return null;
    const from = match[2]?.toUpperCase() === 'B' ? 'B' : 'A';
    if (match[3]?.toUpperCase() === from) return null;
    return { from, bars };
}

type Deck = 'A' | 'B';
function other(deck: Deck): Deck { return deck === 'A' ? 'B' : 'A'; }
const styles = {
    'bass swap': 'bass_swap', 'filter sweep': 'filter_sweep', 'echo out': 'echo_out',
    'smooth blend': 'smooth_blend', crossfade: 'smooth_blend', transition: 'smooth_blend',
} as const;

/** Recognize complete requests only. Unrelated music prompts still go to the Strudel assistant. */
export function parseDjSmartActions(message: string): DjSmartAction[] | null {
    if (message.length > 4096) return null;
    const request = message.trim().replace(/^\/dj\s+/i, '');
    if (/^review\s+\{/i.test(request)) {
        try {
            const action = djSmartActionSchema.safeParse(JSON.parse(request.replace(/^review\s+/i, '')));
            return action.success ? [action.data] : null;
        } catch { return null; }
    }
    let text = request.toLowerCase().replace(/[.!?]+$/, '').replace(/[-‐‑]/g, ' ')
        .replace(/\b(two|four|eight|sixteen)\b/g, term => term === 'two' ? '2' : String(namedBars[term as keyof typeof namedBars]))
        .replace(/\s+/g, ' ').replace(/^please /, '');
    const listen = /^(?:listen first|preview|pre listen|audition)\b/.test(text);
    text = text.replace(/^(?:listen first(?: to)?|preview|pre listen(?: to)?|audition|apply|perform)\s+/, '')
        .replace(/^(?:a |an |the )/, '').replace(/ before applying it$/, '');
    const solo = /^deck ([ab])(?: (?:for|over) (2|4|8) bars?)?$/.exec(text);
    if (listen && solo) return [{ type: 'dj_listen_preview', target: solo[1].toUpperCase() as Deck, bars: Number(solo[2] ?? 4) as 2|4|8, style: 'smooth_blend' }];

    const transition = /^(?:(\d+) bars? )?(?:short |low pass )?(bass swap|filter sweep|echo out|smooth blend|crossfade|transition)(?: from (?:deck )?([ab])| (?:on )?deck ([ab]))?(?: (?:to|into) (?:deck )?([ab]))?(?: (?:over|for) (\d+) bars?)?(?: and return to dry)?$/.exec(text);
    if (transition) {
        const [, prefixBars, styleName, source, namedDeck, destination, suffixBars] = transition;
        const to = destination?.toUpperCase() as Deck | undefined;
        const from = (source ?? namedDeck)?.toUpperCase() as Deck | undefined ?? (to ? other(to) : 'A');
        if (to === from || (prefixBars && suffixBars)) return null;
        const style = styles[styleName as keyof typeof styles];
        const bars = Number(prefixBars ?? suffixBars ?? (style === 'echo_out' ? 4 : 8));
        const action = djSmartActionSchema.safeParse(listen
            ? { type: 'dj_listen_preview', target: 'transition', from, bars, style }
            : { type: 'dj_smart_transition', from, bars, style });
        return action.success ? [action.data] : null;
    }
    if (listen) return null;
    const control = /^(play|pause|sync|spinback|spin back|seek|hotcue|loop) (?:deck )?([ab])(?: (?:to |at )?(\d+(?:\.\d+)?)(?: seconds?| beats?)?)?(?: (?:tempo and phase )?to (?:deck )?([ab]))?(?: and (cut|kill|restore) (?:the )?(low|mid|high)(?: eq)?)?$/.exec(text);
    if (control) {
        const [, verb, name, value, destination, cut, band] = control;
        if (destination && (verb !== 'sync' || destination === name)) return null;
        const deck = name.toUpperCase() as Deck;
        const result = djSmartActionSchema.safeParse({ type: 'dj_deck_control', deck, command: verb.replace(' ', ''), ...(value === undefined ? {} : { value: Number(value) }) });
        if (!result.success) return null;
        const actions = [result.data];
        if (band) actions.push({ type: 'dj_mixer_eq_fx', deck, [band === 'low' ? 'killLow' : band === 'mid' ? 'killMid' : 'killHigh']: cut !== 'restore' });
        return actions;
    }
    const eq = /^(cut|kill|restore) (?:the )?(low|mid|high)(?: eq)? (?:on |of )?deck ([ab])$/.exec(text);
    if (eq) return [{ type: 'dj_mixer_eq_fx', deck: eq[3].toUpperCase() as Deck, [eq[2] === 'low' ? 'killLow' : eq[2] === 'mid' ? 'killMid' : 'killHigh']: eq[1] !== 'restore' }];
    const roll = /^set (?:deck )?([ab]) roll (?:to )?(on|off)$/.exec(text);
    if (roll) return [{ type: 'dj_mixer_eq_fx', deck: roll[1].toUpperCase() as Deck, roll: roll[2] === 'on' }];
    const knob = /^set (?:deck )?([ab]) (low|mid|high|filter|fader|echo|reverb|flanger) to (\d+(?:\.\d+)?)(%)?$/.exec(text);
    if (!knob) return null;
    const action = djSmartActionSchema.safeParse({ type: 'dj_mixer_eq_fx', deck: knob[1].toUpperCase(), [knob[2]]: Number(knob[3]) / (knob[4] ? 100 : 1) });
    return action.success ? [action.data] : null;
}

/** Old deck ports expose only bundled asset IDs, never private audio buffers. */
async function previewBundledDecks(port: DjLocalActions, action: DjListenPreview): Promise<DjActionResult> {
    const { decks } = port.view();
    const targets: Deck[] = action.target === 'transition' ? ['A', 'B'] : [action.target];
    const source = (id: Deck) => bundledDemos.find(track => track.id === decks[id].assetId);
    if (targets.some(id => !source(id))) return { ok: false, message: 'Load a bundled recording on each deck you want to preview, or use the deck’s Listen First control for local audio.' };
    if (typeof OfflineAudioContext === 'undefined') return { ok: false, message: 'This browser cannot render an offline audio preview.' };
    const { renderDjPreviewWav } = await import('../dj/preListenRender');
    const sampleRate = 24000;
    const decoder = new OfflineAudioContext(2, 1, sampleRate);
    async function readDeck(id: Deck) {
        const track = source(id);
        if (!targets.includes(id) || !track) return { name: id, bpm: null, buffer: null };
        const response = await fetch(track.path);
        if (!response.ok) throw new Error('The bundled recording could not be loaded.');
        const buffer = await decoder.decodeAudioData(await response.arrayBuffer());
        return { name: track.title, bpm: decks[id].bpm ?? track.bpm, buffer };
    }
    const [deckA, deckB] = await Promise.all([readDeck('A'), readDeck('B')]);
    const rendered = await renderDjPreviewWav({ ...action, deckA, deckB, sampleRate });
    return { ok: rendered.ok, message: rendered.ok ? 'Preview of the opening bars of the loaded recordings.' : rendered.message, audioUrl: rendered.audioUrl, wavBlob: rendered.wavBlob, peakDbfs: rendered.peakDbfs };
}

/** Only a local user gesture should call this dispatcher. Remote plans never execute it. */
export async function dispatchDjSmartAction(port: DjLocalActions | null, request: DjSmartAction): Promise<DjActionResult> {
    const result = djSmartActionSchema.safeParse(request);
    if (!result.success) return { ok: false, message: 'Check the deck, bar count, and control values.' };
    if (!port) return { ok: false, message: 'Open the DJ workspace to use the decks.' };
    const action = result.data;
    try {
        let reply: DjHardwareReply;
        if (action.type === 'dj_listen_preview') {
            if (!port.listenPreview) return await previewBundledDecks(port, action);
            reply = await port.listenPreview(action);
            if (typeof reply !== 'object' || !reply?.audioUrl) return { ok: false, message: typeof reply === 'object' && reply?.message || 'The deck did not return a playable preview. Load a source and retry.' };
        } else if (action.type === 'dj_smart_transition') {
            if (port.runSmartTransition) reply = await port.runSmartTransition(action);
            else if (action.style === 'smooth_blend') reply = port.perform({ version: 1, from: action.from, bars: action.bars });
            else return { ok: false, message: 'This deck cannot automate that transition style. Use the deck EQ and FX controls to perform it.' };
        } else if (action.type === 'dj_mixer_eq_fx') {
            if (!port.setMixerEqFx) return { ok: false, message: 'Use the EQ and FX controls on Deck ' + action.deck + ' for this edit.' };
            reply = await port.setMixerEqFx(action);
        } else {
            if (port.controlTurntable) reply = await port.controlTurntable(action);
            else if (action.command === 'play') reply = port.play(action.deck, true);
            else return { ok: false, message: 'Use the ' + action.command + ' control on Deck ' + action.deck + '.' };
        }
        if (typeof reply === 'object') return reply;
        if (typeof reply === 'string') return { ok: true, message: reply };
        return reply === false ? { ok: false, message: 'The decks are not ready. Check the audio, loaded sources, and beatgrids.' }
            : { ok: true, message: action.type === 'dj_smart_transition' ? 'Transition scheduled.' : 'DJ control applied.' };
    } catch {
        return { ok: false, message: action.type === 'dj_listen_preview' ? 'The preview could not be rendered. Check the deck sources and retry.' : 'The deck could not apply this control. Check its source and retry.' };
    }
}
