import type { LiveAppliedCheck, LiveTake, LiveBoundary, LiveReceipt } from './liveTake';
import { CODE_STEMS, readCodeMixerStack } from './codeMixerRouting';
import { sharedLiveTake } from './performanceProtocol';
import { checkAssistantEdit } from './editorBridge';
import { spliceHostedRange, toHostedDiagnostics, type StudioScoreState } from './hostedLanes';
import { validateStrudelDraft } from './strudelDraft';
import type { CodeMixerStrip } from '../audio/codePlaybackMixer';
import type { StudioTrack, StudioProject } from './commands';
import type { StudioMixerSnapshot } from './mixerPlan';
import type { StudioDirectAck, StudioPairedMixerEdit, StudioPairedTrackProposal } from './browser-pairing-types';
import type { LiveMixOperation } from './liveMixMoves';
import { CODE_CHANNELS, mixTone, type CodeChannel } from './stripControls';

type Tracks = StudioProject['tracks'];
type StripChanges = Partial<Record<StudioTrack, Partial<CodeMixerStrip>>>;
type Document = { id: string; source: string; bpm: number; rackPlaying?: boolean };
export type { LiveMixOperation };
type CueBoundary = LiveBoundary & { requestId: string };
export type BrowserPerformancePort = {
    take: LiveTake;
    scheduleSource(source: string, at: CueBoundary, current: () => boolean): void | Promise<void>;
    scheduleMix(operations: LiveMixOperation[], at: CueBoundary, current: () => boolean): void | Promise<void>;
    commitSource(source: string, requestId: string): LiveAppliedCheck;
    commitMix(operations: LiveMixOperation[], requestId: string): boolean;
    cancel?(requestId: string): void;
};
export type BrowserControlPort = {
    performance?: BrowserPerformancePort;
    read(): Document;
    write(source: string, current: () => boolean): void;
    targetStrip(track: CodeChannel): CodeMixerStrip;
    effectiveStrip(track: StudioTrack): CodeMixerStrip;
    setStrips(changes: StripChanges): void;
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

function wireLiveAck(receipt: LiveReceipt): StudioDirectAck {
    return {
        requestId: receipt.requestId,
        status: receipt.status,
        ...(receipt.targetBar !== undefined ? { targetBar: receipt.targetBar } : {}),
        ...(receipt.actualBar !== undefined ? { actualBar: receipt.actualBar } : {}),
        ...(receipt.reason !== undefined ? { reason: receipt.reason } : {}),
    };
}

/** A fresh instance belongs to exactly one browser pairing and its initially selected Code document. */
export function createBrowserStudioControl(port: () => BrowserControlPort) {
    const documentId = port().read().id;
    const history = new Map<number, Score>();
    const cues = new Map<string, {key: string; receipt: LiveReceipt}>();
    let unsubscribe: (() => void) | undefined;
    function cueKey(command: Command) {
        const {expiresAt, ...musicalInput} = command;
        void expiresAt;
        return JSON.stringify(musicalInput);
    }
    function rememberCue(command: Command, arm: () => LiveReceipt): Result {
        const take = port().performance!.take;
        if (take.receipt(command.requestId)) return {ack: {requestId: command.requestId, status: 'rejected',
            reason: 'This cue identifier already belongs to another change.'}};
        const receipt = arm();
        cues.set(command.requestId, {key: cueKey(command), receipt});
        // A second take can clear the live engine's receipts before the owner relay reconnects.
        unsubscribe ??= take.subscribe(() => {
            for (const [id, cue] of cues) {
                if (cue.receipt.status === 'armed') cue.receipt = take.receipt(id) ?? cue.receipt;
            }
        });
        return {ack: wireLiveAck(receipt)};
    }
    function close() {
        const take = port().performance?.take;
        for (const [id, cue] of cues) {
            if (cue.receipt.status === 'armed') take?.cancel(id, 'The studio pairing was closed.');
        }
        unsubscribe?.();
        unsubscribe = undefined;
    }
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
        const mixer = port();
        const key = JSON.stringify([mixer.read().bpm, score.routedTrackIds, ...CODE_CHANNELS.map(channel => mixer.targetStrip(channel))]);
        if (key !== lastMix) { mixerRevision++; lastMix = key; }
        return mixer;
    };
    const snapshot = () => {
        const score = readScore();
        const mixer = readMixer(score);
        const effective: NonNullable<StudioMixerSnapshot['effective']> = {};
        const tracks = Object.fromEntries(CODE_STEMS.map(id => {
            const target = mixer.targetStrip(id);
            const live = mixer.effectiveStrip(id);
            if (live.volume !== target.volume || live.muted !== target.muted || live.solo !== target.solo) {
                effective[id] = {gain: live.volume, muted: live.muted, solo: live.solo};
            }
            return [id, {gain: target.volume, muted: target.muted, solo: target.solo, fx: neutralFx}];
        })) as StudioMixerSnapshot['tracks'];
        const tone = mixTone(channel => mixer.targetStrip(channel));
        const take = port().performance?.take.snapshot();
        return {
            ...(take ? { performance: sharedLiveTake(take) } : {}),
            project: { revision: scoreRevision, tracks: score.tracks, scoreState: score.scoreState },
            mixer: { revision: mixerRevision, bpm: port().read().bpm, tracks, routedTrackIds: score.routedTrackIds,
                ...(Object.keys(effective).length ? {effective} : {}), ...(Object.keys(tone).length ? {tone} : {}) },
        };
    };

    function receive(command: Command, authorized: () => boolean, forReview = false): Result {
        const { requestId } = command;
        const reject = (reason: string): Result => ({ ack: { requestId, status: 'rejected', reason } });
        if (!authorized() || Date.now() >= command.expiresAt) return reject('The pairing or request expired.');
        try {
            const score = readScore();
            if (port().read().rackPlaying) return reject('The rack is playing. Stop its transport and use Run mix for the Code workspace.');
            const options = 'performance' in command ? command.performance : undefined;
            const runtime = port().performance;
            if (options && (!runtime || forReview)) return reject('Timed commands require direct control of a live take.');
            const prior = cues.get(requestId);
            if (prior) return prior.key === cueKey(command) ? {ack: wireLiveAck(prior.receipt)} : reject('This cue identifier already belongs to another change.');
            const validGrant = () => authorized() && port().read().id === documentId;
            if ('kind' in command && command.kind === 'mixer') {
                const mixer = readMixer(score);
                if (mixerRevision !== command.plan.baseRevision) return reject('The mixer changed. Read the current settings and try again.');
                const before: StripChanges = {}, after: StripChanges = {};
                for (const op of command.plan.operations) {
                    if (op.type !== 'set_gain' && op.type !== 'set_mute' && op.type !== 'set_solo') return reject('This grant allows gain, mute and solo only.');
                    const id = op.trackId;
                    if (!score.routedTrackIds.includes(id)) return reject('This score has no separately routed ' + id + ' stem.');
                    const current = mixer.targetStrip(id);
                    const was = before[id] ??= {};
                    const next = after[id] ??= {};
                    if (op.type === 'set_gain') { was.volume = current.volume; next.volume = op.gain; }
                    if (op.type === 'set_mute') { was.muted = current.muted; next.muted = op.muted; }
                    if (op.type === 'set_solo') { was.solo = current.solo; next.solo = op.solo; }
                }
                const matches = (expected: StripChanges) => Object.entries(expected).every(([id, strip]) => {
                    const current = port().targetStrip(id as StudioTrack);
                    return (Object.keys(strip) as (keyof CodeMixerStrip)[]).every(key => current[key] === strip[key]);
                });
                const apply = () => {
                    if (!authorized() || !matches(before) || port().read().id !== documentId) return false;
                    port().setStrips(after);
                    return true;
                };
                const undo = () => {
                    if (port().read().id !== documentId || !matches(after)) return false;
                    port().setStrips(before); return true;
                };
                if (options && runtime) {
                    const operations = command.plan.operations.flatMap((op): LiveMixOperation[] => {
                        if (op.type === 'set_mute' || op.type === 'set_solo') return [op];
                        if (op.type !== 'set_gain') return [];
                        const ramp = options.ramps?.find(item => item.trackId === op.trackId);
                        return [ramp ? { ...op, from: ramp.from, durationBars: ramp.durationBars } : op];
                    });
                    const changes = operations.flatMap((op): Array<{track:string;kind:string;value:number|boolean}> => {
                        if (op.type === 'set_mute') return [{track: op.trackId, kind: 'mute', value: op.muted}];
                        if (op.type === 'set_solo') return [{track: op.trackId, kind: 'solo', value: op.solo}];
                        if (op.type !== 'set_gain') return [];
                        return [
                            ...(op.from !== undefined ? [{track: op.trackId, kind: 'from', value: op.from},
                                {track: op.trackId, kind: 'durationBars', value: op.durationBars!}] : []),
                            {track: op.trackId, kind: 'gain', value: op.gain},
                        ];
                    });
                    return rememberCue(command, () => runtime.take.arm({requestId, timing: options.timing, label: 'Mix ' + Object.keys(after).join(', '), changes,
                        prepare: (at, current) => runtime.scheduleMix(operations, {...at, requestId}, () => validGrant() && current()),
                        applied: () => runtime.commitMix(operations, requestId),
                        cancel: () => runtime.cancel?.(requestId)}));
                }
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
            const conflict = needsFullReview || edits.some(e => base.tracks[e.trackId] !== score.tracks[e.trackId]);
            if (options && runtime) {
                if (conflict) return reject('The source changed. Read the score before arming a new cue.');
                const currentSource = () => validGrant() && port().read().source === score.source;
                return rememberCue(command, () => runtime.take.arm({requestId, timing: options.timing, label: 'Edit ' + edits.map(e => e.trackId).join(', '),
                    changes: edits.map(e => ({track: e.trackId, kind: 'source', value: e.source})),
                    prepare: (at, current) => runtime.scheduleSource(source, {...at, requestId}, () => currentSource() && current()),
                    applied: () => currentSource() && runtime.commitSource(source, requestId),
                    cancel: () => runtime.cancel?.(requestId)}));
            }
            if (forReview || conflict) {
                return { ack: { requestId, status: 'staged' }, review: { requestId, before: score.source, after: source, apply, undo } };
            }
            if (!apply()) return reject('The pairing or the visible score changed.');
            return { ack: { requestId, status: 'applied' }, undo };
        } catch (error) {
            return reject(error instanceof Error ? error.message.slice(0, 120) : 'The studio could not apply this change.');
        }
    }
    return { snapshot, receive, close, receipt: (id: string): StudioDirectAck | undefined => { const r = cues.get(id)?.receipt; return r ? wireLiveAck(r) : undefined; }, isOpen: () => port().read().id === documentId };
}
export type BrowserStudioControl = ReturnType<typeof createBrowserStudioControl>;
