import { CODE_STEMS, readCodeMixerStack } from './codeMixerRouting';
import { checkAssistantEdit } from './editorBridge';
import { spliceHostedRange, toHostedDiagnostics, type StudioScoreState } from './hostedLanes';
import { validateStrudelDraft } from './strudelDraft';
import type { CodeMixerStrip } from '../audio/codePlaybackMixer';
import type { StudioTrack, StudioProject } from './commands';
import type { StudioMixerSnapshot } from './mixerPlan';
import type { StudioDirectAck, StudioPairedMixerEdit, StudioPairedTrackProposal } from './browser-pairing-types';

type Tracks = StudioProject['tracks'];
type Strips = Record<StudioTrack, CodeMixerStrip>;
type Document = { id: string; source: string; bpm: number; rackPlaying?: boolean };
export type BrowserControlPort = {
    read(): Document;
    write(source: string, current: () => boolean): void;
    strips(): Strips;
    setStrips(changes: Partial<Strips>): void;
};
type Edit = { trackId: StudioTrack; source: string };
type Command = StudioPairedTrackProposal | StudioPairedMixerEdit;
type Score = ReturnType<typeof inspectScore>;
export type ControlReview = { requestId: string; before: string; after: string; apply(): boolean; undo?: () => boolean };
type Result = { ack: StudioDirectAck; review?: ControlReview; undo?: () => boolean };

function inspectScore(doc: Document) {
    const stack = readCodeMixerStack(doc.source);
    const tracks: Tracks = { drums: '', bass: '', melody: '', voice: '', fx: '' };
    const roles = new Set<StudioTrack>();
    for (const part of stack?.parts ?? []) {
        roles.add(part.stem);
        tracks[part.stem] = doc.source.slice(part.start, part.end);
    }
    const blank = !doc.source.trim() || doc.source.trim() === 'silence';
    const uniquelyLabelled = stack && roles.size > 0 && stack.parts.length === roles.size;
    const scoreState: StudioScoreState = blank ? 'blank' : uniquelyLabelled ? 'labelled' : 'unmapped';
    const routedTrackIds = CODE_STEMS.filter(id => roles.has(id));
    return { ...doc, tracks, stack, scoreState, routedTrackIds };
}

function replacePatterns(score: Score, edits: Edit[]) {
    if (score.scoreState === 'unmapped') throw Error('Use a stack with one labelled section for each track to edit this score.');
    const lines = (items: Edit[]) => items.map(e => '// ' + e.trackId.toUpperCase() + '\n  ' + e.source).join(',\n  ');
    if (score.scoreState === 'blank') return 'stack(\n  ' + lines(edits) + '\n)';
    const stack = score.stack!;
    let next = score.source;
    for (const part of stack.parts.slice().reverse()) {
        const edit = edits.find(e => e.trackId === part.stem);
        if (edit) next = next.slice(0, part.start) + edit.source + next.slice(part.end);
    }
    const added = edits.filter(e => !stack.parts.some(part => part.stem === e.trackId));
    return added.length ? next.slice(0, stack.firstHeader) + lines(added) + ',\n  ' + next.slice(stack.firstHeader) : next;
}

function trackEdits(base: Score, cmd: StudioPairedTrackProposal): Edit[] {
    if (!('kind' in cmd)) return [{ trackId: cmd.trackId, source: cmd.source }];
    if (cmd.kind === 'multi_track') return cmd.edits;
    const splice = spliceHostedRange(base.tracks[cmd.trackId], cmd);
    if (!splice.ok) throw Error('The selected range has changed.');
    return [{ trackId: cmd.trackId, source: splice.source }];
}

const neutralFx = { lpf: 0, reverb: 0, delay: 0, distortion: 0, speed: .5, pitch: .5 };

/** A fresh instance belongs to exactly one browser pairing and its initially selected Code document. */
export function createBrowserStudioControl(port: () => BrowserControlPort) {
    const documentId = port().read().id;
    const history = new Map<number, Score>();
    let scoreRevision = -1;
    let lastMix = '';
    let mixerRevision = -1;
    const readScore = () => {
        const doc = port().read();
        if (doc.id !== documentId) throw Error('The paired Code document was closed. Pair the new document to continue.');
        const previous = history.get(scoreRevision);
        if (previous?.source === doc.source) return previous;
        const score = inspectScore(doc);
        history.set(++scoreRevision, score);
        history.delete(scoreRevision - 40);
        return score;
    };
    const readMixer = (score: Score) => {
        const strips = port().strips();
        const key = JSON.stringify([port().read().bpm, score.routedTrackIds, ...CODE_STEMS.map(stem => strips[stem])]);
        if (key !== lastMix) { mixerRevision++; lastMix = key; }
        return strips;
    };
    const snapshot = () => {
        const score = readScore();
        const strips = readMixer(score);
        const tracks = Object.fromEntries(CODE_STEMS.map(id => [id, {
            gain: strips[id].volume, muted: strips[id].muted, solo: strips[id].solo, fx: neutralFx,
        }])) as StudioMixerSnapshot['tracks'];
        return {
            project: { revision: scoreRevision, tracks: score.tracks, scoreState: score.scoreState },
            mixer: { revision: mixerRevision, bpm: port().read().bpm, tracks, routedTrackIds: score.routedTrackIds },
        };
    };

    function receive(command: Command, authorized: () => boolean, forReview = false): Result {
        const { requestId } = command;
        const reject = (reason: string): Result => ({ ack: { requestId, status: 'rejected', reason } });
        if (!authorized() || Date.now() >= command.expiresAt) return reject('The pairing or request expired.');
        try {
            const score = readScore();
            if (port().read().rackPlaying) return reject('The rack is playing. Stop its transport and use Run mix for the Code workspace.');
            if ('kind' in command && command.kind === 'mixer') {
                const strips = readMixer(score);
                if (mixerRevision !== command.plan.baseRevision) return reject('The mixer changed. Read the current settings and try again.');
                const before: Partial<Strips> = {}, after: Partial<Strips> = {};
                for (const op of command.plan.operations) {
                    if (op.type !== 'set_gain' && op.type !== 'set_mute' && op.type !== 'set_solo') return reject('This grant allows gain, mute and solo only.');
                    const id = op.trackId;
                    if (!score.routedTrackIds.includes(id)) return reject('This score has no separately routed ' + id + ' stem.');
                    before[id] = strips[id];
                    const strip = after[id] ?? strips[id];
                    after[id] = op.type === 'set_gain' ? { ...strip, volume: op.gain }
                        : op.type === 'set_mute' ? { ...strip, muted: op.muted } : { ...strip, solo: op.solo };
                }
                const matches = (expected: Partial<Strips>) => Object.entries(expected).every(([id, strip]) =>
                    JSON.stringify(port().strips()[id as StudioTrack]) === JSON.stringify(strip));
                const apply = () => {
                    if (!authorized() || !matches(before) || port().read().id !== documentId) return false;
                    port().setStrips(after);
                    return true;
                };
                const undo = () => {
                    if (port().read().id !== documentId || !matches(after)) return false;
                    port().setStrips(before); return true;
                };
                if (forReview) return { ack: { requestId, status: 'staged' },
                    review: { requestId, before: JSON.stringify(before, null, 2), after: JSON.stringify(after, null, 2), apply, undo } };
                if (!apply()) return reject('The grant or mixer settings changed.');
                return { ack: { requestId, status: 'applied' }, undo };
            }

            const base = history.get(command.baseRevision);
            if (!base) return reject('Read the current score and propose the edit again.');
            const edits = trackEdits(base, command);
            const failures = edits.flatMap(e => {
                const check = validateStrudelDraft(e.source);
                return check.ok ? [] : [{ trackId: e.trackId, diagnostics: check.diagnostics }];
            });
            if (failures.length) return { ack: { requestId, status: 'rejected', reason: 'Invalid pattern.', diagnostics: toHostedDiagnostics(failures) } };
            // The draft protocol accepts an expr: prefix and a trailing semicolon.
            // Inside the editor's stack each entry must be a JavaScript expression.
            const expressions = edits.map(edit => ({ ...edit, source: edit.source.trim().replace(/^expr:\s*/, '').replace(/;\s*$/, '') }));
            const needsFullReview = base.scoreState !== 'unmapped' && score.scoreState === 'unmapped' && base.source !== score.source;
            const source = replacePatterns(needsFullReview ? base : score, expressions);
            const checked = checkAssistantEdit(score.source, source);
            if (!checked.ok) return reject(checked.diagnostics[0].slice(0, 120));
            const apply = () => {
                const fresh = port().read();
                if (!authorized() || fresh.id !== documentId || fresh.source !== score.source) return false;
                port().write(source, authorized);
                return port().read().source === source;
            };
            const undo = () => {
                const current = port().read();
                if (current.id !== documentId || current.source !== source) return false;
                port().write(score.source, () => true);
                return true;
            };
            if (forReview || needsFullReview || edits.some(e => base.tracks[e.trackId] !== score.tracks[e.trackId])) {
                return { ack: { requestId, status: 'staged' }, review: { requestId, before: score.source, after: source, apply, undo } };
            }
            if (!apply()) return reject('The pairing or the visible score changed.');
            return { ack: { requestId, status: 'applied' }, undo };
        } catch (error) {
            return reject(error instanceof Error ? error.message.slice(0, 120) : 'The studio could not apply this change.');
        }
    }
    return { snapshot, receive, isOpen: () => port().read().id === documentId };
}
export type BrowserStudioControl = ReturnType<typeof createBrowserStudioControl>;
