import { javascriptLanguage } from '@codemirror/lang-javascript';
import { z } from 'zod';
import { createDefaultSSNNState } from '../ssnn/engine';
import { sanitizeIncomingSsnnConfig } from '../ssnn/safeConfig';
import type { ArrangementState, SonicSessionState } from '../../types/sonic';
import type { SSNNState } from '../../types/ssnn';
import { createDefaultTracks } from './defaultTracks';
import { validateStrudelDraft } from './strudelDraft';

export const SSNN_LAB_FILE_LIMIT = 2 * 1024 * 1024;
const SOURCE_LIMIT = 16_384;
const SESSION_KIND = 'strudelai-session';
const PRESET_KIND = 'strudelai-ssnn-preset';

type SyntaxNode = ReturnType<typeof javascriptLanguage.parser.parse>['topNode'];
const patternFactories = new Set([
    's', 'sound', 'sample', 'note', 'n', 'm', 'mini', 'pure', 'cat', 'fastcat', 'slowcat',
    'stack', 'sequence', 'seq', 'polyrhythm', 'timeCat', 'stepCat', 'choose', 'chooseCycles',
    'irand', 'euclid', 'silence',
]);
const patternTransforms = new Set([
    'rev', 'palindrome', 'fast', 'slow', 'early', 'late', 'degrade', 'degradeBy', 'transpose',
    'add', 'mul', 'gain', 'pan', 'struct', 'mask',
]);
const signals = new Set(['silence', 'sine', 'saw', 'square', 'tri', 'cosine', 'rand', 'perlin', 'time']);
const patternMethods = new Set([
    's', 'sound', 'n', 'note', 'freq', 'gain', 'postgain', 'pan', 'velocity',
    'fast', 'slow', 'early', 'late', 'ribbon', 'rev', 'palindrome', 'segment', 'range', 'range2',
    'add', 'sub', 'mul', 'div', 'mod', 'pow', 'round', 'floor', 'ceil', 'transpose',
    'att', 'attack', 'dec', 'decay', 'sus', 'sustain', 'rel', 'release', 'clip', 'legato',
    'lpf', 'lpq', 'hpf', 'hpq', 'bpf', 'bpq', 'resonance',
    'lpenv', 'lpattack', 'lpdecay', 'lpsustain', 'lprelease', 'lpa', 'lpd', 'lps', 'lpr',
    'hpenv', 'hpattack', 'hpdecay', 'hpsustain', 'hprelease', 'hpa', 'hpd', 'hps', 'hpr',
    'bpenv', 'bpattack', 'bpdecay', 'bpsustain', 'bprelease', 'bpa', 'bpd', 'bps', 'bpr',
    'penv', 'pattack', 'pdecay', 'patt', 'pdec', 'slide', 'vowel', 'room', 'roomsize',
    'delay', 'delaytime', 'delayfeedback', 'distort', 'distortvol', 'coarse', 'crush',
    'cut', 'speed', 'begin', 'end', 'loop', 'loopbegin', 'loopend', 'loopBegin', 'loopEnd',
    'chop', 'slice', 'splice', 'striate', 'fit', 'struct', 'mask', 'euclid', 'euclidRot',
    'orbit', 'bank', 'scale', 'scaleTranspose', 'anchor', 'rootNotes', 'voicing',
    'jux', 'layer', 'superimpose', 'every', 'sometimes', 'sometimesBy', 'often', 'rarely',
    'almostNever', 'almostAlways', 'when', 'off', 'echo', 'echoWith', 'degrade', 'degradeBy',
    'undegradeBy', 'stutter', 'swing', 'swingBy', 'linger', 'ply', 'color',
]);
const comment = new Set(['LineComment', 'BlockComment']);
const syntaxChildren = (node: SyntaxNode) => {
    const children: SyntaxNode[] = [];
    for (let child = node.firstChild; child; child = child.nextSibling) {
        if (!comment.has(child.name)) children.push(child);
    }
    return children;
};

/* Portable sessions contain music expressions. They never load general JavaScript into the audio evaluator. */
function supportsSessionSource(raw: string, miniAllowed = false): boolean {
    const trimmed = raw.trim();
    const explicitExpression = trimmed.startsWith('expr:');
    const source = trimmed.replace(/^expr:\s*/, '');
    if (!source) return true;
    if (miniAllowed && !explicitExpression && !/^silence\b/.test(source)
        && /^[\w\s#~\[\]<>,*\/!.:%?@|^-]+$/u.test(source)) return true;
    // The draft grammar covers the exact serialized Garden event transform.
    if (source.includes('.withValue(') && validateStrudelDraft(source).ok) return true;
    try {
        const text = (node: SyntaxNode) => source.slice(node.from, node.to);
        let budget = 1024;
        const check = (node: SyntaxNode, boundName?: string, depth = 0): boolean => {
            if (--budget < 0 || depth >= 85 || node.type.isError) return false;
            const parts = syntaxChildren(node);
            const nested = (child: SyntaxNode) => check(child, boundName, depth + 1);
            switch (node.name) {
                case 'Number':
                    return Number.isFinite(Number(text(node)));
                case 'String':
                case 'TemplateString':
                    return parts.length === 0 && !/\/\/|\/\*/.test(text(node));
                case 'VariableName':
                    return signals.has(text(node)) || patternTransforms.has(text(node)) || text(node) === boundName;
                case 'BooleanLiteral':
                    return true;
                case 'ParenthesizedExpression':
                    return parts.length === 3 && parts[0].name === '(' && parts[2].name === ')' && nested(parts[1]);
                case 'ArrayExpression':
                    return parts.every(part => ['[', ']', ','].includes(part.name) || nested(part));
                case 'UnaryExpression':
                    return parts.length === 2 && /^[+-]$/.test(text(parts[0])) && nested(parts[1]);
                case 'BinaryExpression':
                    return parts.length === 3 && /^[+*/%^-]$/.test(text(parts[1])) && nested(parts[0]) && nested(parts[2]);
                case 'ArrowFunction': {
                    if (parts.length !== 3 || parts[0].name !== 'ParamList' || parts[1].name !== 'Arrow') return false;
                    const params = syntaxChildren(parts[0]).filter(part => part.name !== '(' && part.name !== ')');
                    return params.length === 1 && params[0].name === 'VariableDefinition'
                        && check(parts[2], text(params[0]), depth + 1);
                }
                case 'CallExpression': {
                    if (parts.length !== 2 || parts[1].name !== 'ArgList') return false;
                    const callable = parts[0];
                    if (callable.name === 'VariableName') {
                        const name = text(callable);
                        if (!(patternFactories.has(name) || patternTransforms.has(name)) || name === boundName) return false;
                    } else if (callable.name === 'MemberExpression') {
                        const member = syntaxChildren(callable);
                        if (member.length !== 3 || member[1].name !== '.' || member[2].name !== 'PropertyName'
                            || !patternMethods.has(text(member[2])) || !nested(member[0])) return false;
                    } else {
                        return false;
                    }
                    return syntaxChildren(parts[1]).every(part => ['(', ')', ','].includes(part.name) || nested(part));
                }
                default:
                    return false;
            }
        };
        const statements = syntaxChildren(javascriptLanguage.parser.parse(source).topNode);
        if (statements.length !== 1 || statements[0].name !== 'ExpressionStatement') return false;
        const expression = syntaxChildren(statements[0]).filter(part => part.name !== ';');
        return expression.length === 1 && ['CallExpression', 'VariableName', 'ParenthesizedExpression'].includes(expression[0].name) && check(expression[0]);
    } catch {
        return false;
    }
}

const bpm = z.number().min(40).max(240);
const label = z.string().max(120);
const id = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);
const color = z.string().regex(/^#[0-9A-Fa-f]{6}$/);
const bar = z.number().int().min(0).max(1024);
const unit = z.number().min(0).max(1);
const track = z.strictObject({
    name: label,
    pattern: z.string().max(SOURCE_LIMIT),
    muted: z.boolean(),
    solo: z.boolean().optional(),
    volume: z.number().min(0).max(1.5),
    fx: z.strictObject({ lpf: unit, reverb: unit, delay: unit, distortion: unit, speed: unit, pitch: unit }).partial().optional(),
});
const sessionState = z.strictObject({
    bpm,
    scale: label,
    tracks: z.strictObject({ drums: track, bass: track, melody: track, voice: track, fx: track }),
    trackDescription: z.string().max(2_000).optional(),
    useArrangement: z.boolean().optional(),
});
const clip = z.strictObject({
    id, name: label, pattern: z.string().max(SOURCE_LIMIT), startBar: bar, lengthBars: bar.min(1), color, muted: z.boolean(),
    gain: z.number().min(0).max(1.5).optional(), phaseInverted: z.boolean().optional(),
});
const lane = z.strictObject({
    id, name: label, type: z.enum(['synth', 'drums', 'bass', 'melody', 'fx', 'voice', 'audio']),
    synthType: label, clips: z.array(clip).max(256), volume: z.number().min(0).max(1.5), pan: z.number().min(-1).max(1),
    muted: z.boolean(), solo: z.boolean(), color,
    fx: z.strictObject({
        reverb: unit.optional(), delay: unit.optional(),
        filter: z.strictObject({
            type: z.enum(['lpf', 'hpf', 'bpf']), cutoff: z.number().min(20).max(20_000), q: z.number().min(0).max(24).optional(),
        }).optional(),
    }).optional(),
});
const group = z.strictObject({
    id, name: label, lanes: z.array(lane).max(64), collapsed: z.boolean(), color, muted: z.boolean(), solo: z.boolean(),
    volume: z.number().min(0).max(1.5),
});
const playlist = z.strictObject({
    bpm, timeSignature: z.strictObject({ beats: z.number().int().min(1).max(32), noteValue: z.number().int().min(1).max(32) }),
    totalBars: bar.min(1), loopStart: bar, loopEnd: bar.min(1), loopEnabled: z.boolean(), groups: z.array(group).max(32),
    markers: z.array(z.strictObject({ id, name: label, bar, color: color.optional() })).max(128), scale: label,
});
const sessionFile = z.strictObject({
    kind: z.literal(SESSION_KIND), version: z.literal(1), name: label.min(1), transportMode: z.enum(['PAT', 'SONG']),
    state: sessionState, arrangement: playlist, preset: z.record(z.string(), z.unknown()),
});
const presetFile = z.strictObject({
    kind: z.literal(PRESET_KIND), version: z.literal(1), preset: z.record(z.string(), z.unknown()),
});
const stoppedPreset = (state: SSNNState) => Object.fromEntries(
    Object.entries(state).filter(([field]) => field !== 'isEnabled' && field !== 'specListen'),
);
const presetKeys = Object.keys(stoppedPreset(createDefaultSSNNState()));

function readPortablePreset(value: Record<string, unknown>): SSNNState {
    const validated = sanitizeIncomingSsnnConfig(value);
    const { activePreset, presetName } = value;
    if (Object.keys(value).length !== presetKeys.length || !presetKeys.every(key => Object.hasOwn(value, key))
        || Object.keys(validated).length !== presetKeys.length - 2
        || typeof activePreset !== 'number' || !Number.isInteger(activePreset) || activePreset < 1 || activePreset > 12
        || typeof presetName !== 'string' || !presetName.trim() || presetName.length > 120
        || ![validated.buffLen, validated.spectralShift, validated.envStq, validated.qntRnd].every(Number.isInteger)) {
        throw new Error('The SSNN preset contains missing or invalid settings.');
    }
    return { ...createDefaultSSNNState(), ...validated, activePreset, presetName };
}

function checkGeometry(arrangement: z.infer<typeof playlist>) {
    const { groups, markers, totalBars, loopStart, loopEnd } = arrangement;
    const groupIds = new Set(groups.map(group => group.id));
    const markerIds = new Set(markers.map(marker => marker.id));
    const lanes = groups.flatMap(group => group.lanes);
    const laneIds = new Set(lanes.map(lane => lane.id));
    const clipIds = new Set<string>();
    if (loopStart >= loopEnd || loopEnd > totalBars || groupIds.size !== groups.length || laneIds.size !== lanes.length
        || markerIds.size !== markers.length || markers.some(marker => marker.bar >= totalBars)) return false;
    return lanes.every(lane => {
        let previousEnd = 0;
        const sorted = lane.clips.slice().sort((a, b) => a.startBar - b.startBar);
        for (const clip of sorted) {
            if (clipIds.has(clip.id) || clip.startBar < previousEnd || clip.startBar + clip.lengthBars > totalBars) return false;
            clipIds.add(clip.id);
            previousEnd = clip.startBar + clip.lengthBars;
        }
        return true;
    });
}

const checkedJson = (text: string): unknown => {
    if (new TextEncoder().encode(text).byteLength > SSNN_LAB_FILE_LIMIT) throw new Error('Choose a session or preset file no larger than 2 MB.');
    try {
        return JSON.parse(text);
    } catch {
        throw new Error('This file does not contain valid JSON.');
    }
};

export interface SsnnLabSessionSource {
    name: string;
    state: SonicSessionState | null;
    arrangement: ArrangementState;
    ssnn: SSNNState;
    transportMode?: 'PAT' | 'SONG';
}

export interface SsnnLabSession {
    name: string;
    state: SonicSessionState;
    arrangement: ArrangementState;
    ssnn: SSNNState;
    transportMode: 'PAT' | 'SONG';
}

export function parseSsnnLabSession(text: string): SsnnLabSession {
    const parsed = sessionFile.safeParse(checkedJson(text));
    if (!parsed.success) throw new Error('Choose a valid StrudelAI session file.');
    const { name, state, arrangement, preset, transportMode } = parsed.data;
    const ssnn = readPortablePreset(preset);
    if (!checkGeometry(arrangement)) throw new Error('The session contains an invalid playlist or loop.');
    const tracks = createDefaultTracks();
    for (const id of Object.keys(tracks) as (keyof typeof tracks)[]) {
        const saved = state.tracks[id];
        if (!supportsSessionSource(saved.pattern, true)) throw new Error(`The ${saved.name} track contains an unsupported Strudel expression.`);
        tracks[id] = { ...saved, id };
    }
    for (const group of arrangement.groups) {
        for (const lane of group.lanes) {
            if (!lane.clips.every(clip => supportsSessionSource(clip.pattern))) throw new Error(`The ${lane.name} lane contains an unsupported Strudel expression.`);
        }
    }
    const stoppedArrangement: ArrangementState = { ...arrangement, isPlaying: false, currentBar: 0 };
    return {
        name, transportMode, ssnn, arrangement: stoppedArrangement,
        state: { ...state, tracks, isPlaying: false, arrangement: stoppedArrangement },
    };
}

export function parseSsnnLabPreset(text: string): SSNNState {
    const parsed = presetFile.safeParse(checkedJson(text));
    if (!parsed.success) throw new Error('Choose a valid StrudelAI SSNN preset file.');
    return readPortablePreset(parsed.data.preset);
}

export function writeSsnnLabSession({ name, state, arrangement, ssnn, transportMode = 'SONG' }: SsnnLabSessionSource): string {
    const tracks = state?.tracks ?? createDefaultTracks();
    const trackDocument = ({ name, pattern, muted, solo, volume, fx }: SonicSessionState['tracks']['drums']) => ({
        name, pattern, muted, solo, volume, fx,
    });
    const { bpm, timeSignature, totalBars, loopStart, loopEnd, loopEnabled, groups, markers, scale } = arrangement;
    const document = JSON.stringify({
        kind: SESSION_KIND,
        version: 1,
        name: name.trim() || 'Untitled session',
        transportMode,
        state: {
            bpm: state?.bpm ?? arrangement.bpm,
            scale: state?.scale ?? arrangement.scale,
            tracks: {
                drums: trackDocument(tracks.drums), bass: trackDocument(tracks.bass), melody: trackDocument(tracks.melody),
                voice: trackDocument(tracks.voice), fx: trackDocument(tracks.fx),
            },
            trackDescription: state?.trackDescription,
            useArrangement: state?.useArrangement,
        },
        arrangement: { bpm, timeSignature, totalBars, loopStart, loopEnd, loopEnabled, groups, markers, scale },
        preset: stoppedPreset(ssnn),
    }, null, 2);
    parseSsnnLabSession(document);
    return document;
}

export function writeSsnnLabPreset(state: SSNNState): string {
    const document = JSON.stringify({ kind: PRESET_KIND, version: 1, preset: stoppedPreset(state) }, null, 2);
    parseSsnnLabPreset(document);
    return document;
}
