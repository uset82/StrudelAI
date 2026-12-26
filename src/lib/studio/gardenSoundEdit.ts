import { parse, type Expression } from 'acorn';
import { gardenControlPointSchema, gardenPatchControlsSchema, gardenTargetSchema, gardenTimbreSchema, type GardenOriginalControlsRequest, type GardenPhraseEvent, type GardenTarget, type GardenTimbre } from './gardenComparison';
import { validateStrudelDraft } from './strudelDraft';
import { resolveGardenPatchControls } from '@/lib/synplant/gardenPatchControls';
import { gardenHitFrequency } from './strudelDraftRuntime';
import { parseGardenEventPatch, serializeGardenEventPatch, transformGardenHit, type GardenEventPatch } from './gardenEventPatch';

export type GardenSoundEdit =
    | { status: 'edited'; source: string }
    | { status: 'review'; reason: string };

const NO_ANCHOR: GardenSoundEdit = { status: 'review', reason: 'The Garden could not isolate this sound in the live code. Review the variation separately.' };
const SYNTHS = new Set(['sine', 'triangle', 'sawtooth', 'square', 'supersaw', 'pink', 'white', 'brown']);
const AUDIO_NUMBERS = new Set((
    'attack decay sustain release cutoff resonance lpenv lpattack lpdecay lpsustain lprelease ' +
    'hcutoff hresonance hpenv hpattack hpdecay hpsustain hprelease bandf bandq bpenv bpattack bpdecay bpsustain bprelease ' +
    'freq postgain pan speed begin end loop loopBegin loopEnd unit accelerate detune unison spread ' +
    'penv pattack pdecay psustain prelease vibrato vibratomod fm fmh fmenv fmattack fmdecay fmsustain fmrelease ' +
    'tremolo tremolosync tremolodepth tremoloskew tremolophase phaserrate phaserdepth phasersweep phasercenter ' +
    'coarse crush shape shapevol distort distortvol drive room roomsize roomfade roomlp roomdim delay delaysync ' +
    'delaytime delayfeedback dry density fanchor ftype pw pwrate pwsweep compressor compressorRatio ' +
    'compressorKnee compressorAttack compressorRelease'
).split(' '));
const AUDIO_NAMES = new Set(['vowel', 'ftype', 'unit', 'fanchor', 'distorttype', 'tremoloshape', 'fmwave', 'pwmode']);

/** Copy resolved sound parameters only. Routing, callbacks, URLs and device commands stay out of a take. */
export function captureGardenControls(value: Readonly<Record<string, unknown>>): Readonly<Record<string, number | string>> | undefined {
    const result: Record<string, number | string> = {};
    for (const [key, control] of Object.entries(value)) {
        if (AUDIO_NUMBERS.has(key) && typeof control === 'number' && Number.isFinite(control)) result[key] = control;
        else if (AUDIO_NAMES.has(key) && typeof control === 'string' && /^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/.test(control)) result[key] = control;
    }
    return Object.keys(result).length ? Object.freeze(result) : undefined;
}

type ControlsSelection = Pick<GardenTimbre, 'controlPoint' | 'controls'>;

function controlPatch(target: GardenTarget, {controls, controlPoint}: ControlsSelection): GardenEventPatch {
    if (!controls) return {};
    const point = controlPoint;
    const {pitchCents, gain, pan, room, release} = resolveGardenPatchControls(controls, point?.seed ?? '',
        point?.branch, point?.growth);
    const patch: GardenEventPatch = {};
    if (pitchCents) patch[target.trackId === 'drums' ? 'speed' : 'freq'] = Number((2 ** (pitchCents / 1200)).toFixed(9));
    if (gain !== 1) patch.postgain = gain;
    if (room !== undefined) patch.room = room;
    if (pan !== undefined) patch.pan = pan;
    if (release !== undefined) patch.release = release;
    return patch;
}

/** The exact Strudel event value sent to SuperDough for Original or a chosen variation. */
export function projectGardenEvent(event: GardenPhraseEvent, target: GardenTarget, timbre?: GardenTimbre): Record<string, string | number> {
    const hit: Record<string, string | number> = { ...captureGardenControls(event.controls ?? {}), gain: event.gain, velocity: event.velocity };
    if (event.sound !== undefined) hit.s = event.sound;
    if (event.note !== undefined) hit.note = event.note;
    if (event.sampleIndex !== undefined) hit.n = event.sampleIndex;
    if (!timbre || (target.trackId === 'drums' && (!target.drumVoice || event.sound !== target.drumVoice))) return hit;
    if (target.trackId !== 'drums') hit.s = timbre.synth;
    return transformGardenHit({ ...hit, cutoff: timbre.cutoffHz, resonance: timbre.resonance, attack: timbre.attack, decay: timbre.decay },
        controlPatch(target, timbre), gardenHitFrequency) as Record<string, string | number>;
}
const LEAVES = new Set(['s', 'sound', 'note', 'n']);
const GROUPS = new Set(['stack', 'slowcat', 'fastcat', 'cat', 'seq']);
const FILTER_ENVELOPE = new Set(['cutoff', 'ctf', 'lpf', 'lp', 'resonance', 'lpq', 'attack', 'att', 'decay', 'dec', 'adsr']);
const METHODS = new Set((
    's sound note n scale transpose add sub mul div gain postgain velocity amp pan orbit ' +
    'clip legato sustain sus release rel attack att decay dec adsr ' +
    'cutoff ctf lpf lp resonance lpq lpenv lpdecay hpf hpq bpf bpq ' +
    'fast slow late early rev palindrome every sometimes sometimesBy rarely often ' +
    'jux superimpose layer mask struct euclid euclidRot degrade degradeBy ' +
    'room roomsize delay delaytime delayfeedback distort crush coarse vowel vibrato ' +
    'speed begin end bank shape lfo ftype drive fm fmh fmenv penv pdec patt'
).split(' '));

// Only a suffix emitted here may be replaced on a subsequent Apply.
const NUMBER = String.raw`(?:\d+(?:\.\d+)?(?:e[+-]?\d+)?)`;
const MELODIC_SUFFIX = new RegExp(String.raw`\.s\('[a-z]+'\)\.lpf\(${NUMBER}\)\.resonance\(${NUMBER}\)\.attack\(${NUMBER}\)\.decay\(${NUMBER}\)$`);
type SourceInfo = { sounds: Set<string>; banked?: boolean; previousEdit?: { start: number; end: number; patch: GardenEventPatch } };

function soundIds(argument: Expression | undefined): string[] {
    if (argument?.type === 'CallExpression' && argument.callee.type === 'Identifier' && ['m', 'mini'].includes(argument.callee.name)) {
        const first = argument.arguments[0];
        if (first?.type === 'Literal') argument = first;
    }
    if (argument?.type !== 'Literal' || typeof argument.value !== 'string') return [];
    return argument.value.match(/[a-zA-Z_][a-zA-Z0-9_-]*/g) ?? [];
}

function fixedSound(argument: Expression): boolean {
    return argument.type === 'Literal' && typeof argument.value === 'string' && /^[a-zA-Z][a-zA-Z0-9_-]*$/.test(argument.value);
}

function inspectPattern(node: Expression, code: string, target: GardenTarget, info: SourceInfo, outerChain: boolean,
    collectSounds = true, bank = '', controlsOnly = false): boolean {
    if (node.type !== 'CallExpression' || node.optional) return false;
    const fn = node.callee;
    if (fn.type === 'Identifier') {
        if (GROUPS.has(fn.name)) {
            return node.arguments.length > 0 && node.arguments.every(arg =>
                arg.type !== 'SpreadElement' && inspectPattern(arg, code, target, info, false, collectSounds, bank, controlsOnly));
        }
        if (!LEAVES.has(fn.name) || node.arguments.length !== 1) return false;
        const arg = node.arguments[0];
        if (arg.type === 'SpreadElement') return false;
        if (collectSounds && (fn.name === 's' || fn.name === 'sound')) {
            if (!target.drumVoice && !fixedSound(arg)) return false;
            soundIds(arg).forEach(id => info.sounds.add(bank ? bank + '_' + id : id));
        }
        return true;
    }
    if (fn.type !== 'MemberExpression' || fn.optional || fn.computed || fn.property.type !== 'Identifier' || fn.object.type === 'Super') return false;
    const name = fn.property.name;
    if (name === 'withValue') {
        const suffix = code.slice(fn.object.end, node.end);
        const generated = parseGardenEventPatch(suffix);
        if (!generated || generated.length !== suffix.length) return false;
        if (outerChain && generated.patch.sample === target.drumVoice) info.previousEdit = { start: fn.object.end, end: node.end, patch: generated.patch };
    } else {
        if (!METHODS.has(name) && !AUDIO_NUMBERS.has(name) && !AUDIO_NAMES.has(name)) return false;
        const arg = node.arguments[0];
        // A fixed preset would flatten the musician's existing timbre automation.
        // Leave the live expression alone and expose the independently reviewable draft.
        if (!controlsOnly && FILTER_ENVELOPE.has(name) && !node.arguments.every(a => a.type === 'Literal' && typeof a.value === 'number')) return false;
        if (target.drumVoice && name === 'bank') {
            if (!arg || arg.type !== 'Literal' || typeof arg.value !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(arg.value)) return false;
            bank ||= arg.value;
            info.banked = true;
        }
        if (name === 's' || name === 'sound') {
            if (!target.drumVoice && (!arg || arg.type === 'SpreadElement' || !fixedSound(arg))) return false;
            if (collectSounds && arg?.type !== 'SpreadElement') soundIds(arg).forEach(id => info.sounds.add(bank ? bank + '_' + id : id));
            collectSounds = false;
        }
    }
    return inspectPattern(fn.object, code, target, info, outerChain && name === 'withValue', collectSounds, bank, controlsOnly);
}

function validateSelection(target: GardenTarget, timbre: GardenTimbre): GardenSoundEdit | undefined {
    if (!gardenTargetSchema.safeParse(target).success || !gardenTimbreSchema.safeParse(timbre).success || !SYNTHS.has(timbre.synth)) {
        return { status: 'review', reason: 'Choose a supported Garden sound and target.' };
    }
    if (target.trackId === 'drums' && !target.drumVoice) {
        return { status: 'review', reason: 'Choose the individual drum sound to change.' };
    }
}

function filterAndEnvelope({ cutoffHz, resonance, attack, decay }: GardenTimbre): string {
    return `.lpf(${cutoffHz}).resonance(${resonance}).attack(${attack}).decay(${decay})`;
}

/** A standalone one-note/one-hit draft. It never embeds or replaces the musician's live source. */
export function buildGardenSoundReview(target: GardenTarget, timbre: GardenTimbre): GardenSoundEdit {
    const invalid = validateSelection(target, timbre);
    if (invalid) return invalid;
    const reference = target.drumVoice ? `s('${target.drumVoice}')` : `note('c3').s('${timbre.synth}')`;
    return { status: 'edited', source: reference + filterAndEnvelope(timbre) + serializeGardenEventPatch(controlPatch(target, timbre)) };
}

/** Edits an identified pattern expression by source range. No part of the musician's program is evaluated here. */
export function editGardenSound(source: string, target: GardenTarget, timbre: GardenTimbre): GardenSoundEdit {
    const invalid = validateSelection(target, timbre);
    if (invalid) return invalid;
    return editExpression(source, target, timbre, timbre);
}

export function editGardenOriginalControls(source: string, target: GardenTarget,
    controls: GardenOriginalControlsRequest['controls'], controlPoint: GardenOriginalControlsRequest['controlPoint']): GardenSoundEdit {
    if (!gardenPatchControlsSchema.safeParse(controls).success || !gardenControlPointSchema.safeParse(controlPoint).success
        || !gardenTargetSchema.safeParse(target).success || (target.trackId === 'drums' && !target.drumVoice)) return NO_ANCHOR;
    return editExpression(source, target, {controls, controlPoint});
}

function editExpression(source: string, target: GardenTarget, selection: ControlsSelection, timbre?: GardenTimbre): GardenSoundEdit {
    if (typeof source !== 'string' || !source.trim() || source.length > 32_768) return NO_ANCHOR;
    const prefix = source.match(/^\s*expr:/)?.[0] ?? '';
    let code = source.slice(prefix.length);
    let outputPrefix = prefix || (/^\s*(?:s|note|stack|sound|n)\(/.test(code) ? '' : 'expr:');
    if (!prefix && !/[()]/.test(code)) {
        const ctor = target.trackId === 'drums' ? 's' : 'note';
        const literal = JSON.stringify(code.trim());
        if (!validateStrudelDraft(`${ctor}(${literal})`).ok) return NO_ANCHOR;
        code = ctor === 's' ? `s(${literal})` : `note(m(${literal}))`;
        outputPrefix = 'expr:';
    }
    try {
        const { body } = parse(code, { ecmaVersion: 'latest' });
        if (body.length !== 1 || body[0].type !== 'ExpressionStatement') return NO_ANCHOR;
        const expression = body[0].expression;
        const info: SourceInfo = { sounds: new Set() };
        if (!inspectPattern(expression, code, target, info, true, true, '', !timbre)) return NO_ANCHOR;
        const controls = controlPatch(target, selection);
        let start = expression.end;
        let end = expression.end;
        let edit: string;
        if (target.drumVoice && !info.sounds.has(target.drumVoice)) return NO_ANCHOR;
        if (!timbre) {
            const prior = info.previousEdit;
            if (prior) ({start, end} = prior);
            // Keep a previously applied drum variation's filter and envelope when turning an Original control.
            const {cutoff, resonance, attack, decay} = prior?.patch ?? {};
            edit = serializeGardenEventPatch({sample:target.drumVoice, banked:info.banked, cutoff, resonance, attack, decay, ...controls});
            if (!edit && !prior) return {status:'edited', source};
        } else if (target.drumVoice) {
            // Filter finished events by exact sample ID. The kit's rests, sample indices,
            // accents and polyphonic subdivisions remain in the original pattern.
            const {cutoffHz, resonance, attack, decay} = timbre;
            edit = serializeGardenEventPatch({sample:target.drumVoice, banked:info.banked, cutoff:cutoffHz, resonance, attack, decay, ...controls});
            if (info.previousEdit) ({ start, end } = info.previousEdit);
        } else {
            edit = `.s('${timbre.synth}')` + filterAndEnvelope(timbre) + serializeGardenEventPatch(controls);
            if (info.previousEdit) start = info.previousEdit.start;
            const previous = MELODIC_SUFFIX.exec(code.slice(expression.start, start));
            if (previous) start -= previous[0].length;
        }
        return { status: 'edited', source: outputPrefix + code.slice(0, start) + edit + code.slice(end) };
    } catch {
        return NO_ANCHOR;
    }
}
