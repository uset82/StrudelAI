'use client';

import { useEffect, useId, useMemo, useState, useSyncExternalStore } from 'react';
import type { InstrumentType } from '@/types/sonic';
import { livePlace, type LiveChange, type LiveTake } from '@/lib/studio/liveTake';
import type { TakeArchive, TakeCheckReport } from '@/lib/studio/takeArchive';
import { dropoutLabel } from '@/lib/studio/takeCheck';
import { barBeats } from '@/lib/strudel/meter';
import { cueLength, cuePlace, isCueBeat, isRampLength, isTempo, parseImportedSetlistJson, sortSetlistCues, tempoLabel, type LiveSetlist, type SetlistCue } from '@/lib/studio/liveSetlist';
import { triggerFileDownload } from '@/lib/arrangement/arrangementExport';
import { CODE_CHANNELS, controlRange, isMixValue, mixValueHint, STRIP_CONTROL_NAMES, STRIP_CONTROLS, SLICE_NAMES, STUTTER_SLICES, type CodeChannel, type MixControl } from '@/lib/studio/stripControls';
import { DJ_MACRO_IDS, DJ_MACROS, resolveDjMacroPlacement, type DjMacroId } from '@/lib/studio/djMacros';
import { operationCues } from '@/lib/studio/liveMixMoves';
import type { SetRehearsalSection } from '@/lib/studio/rehearse';
import type { HearingV3Summary } from '@/lib/dj/dj4Contracts';
import { DjFohEarsHud } from '@/components/dj/DjFohEarsHud';
import styles from './LiveTakePanel.module.css';

export type TakeSetup = {
    bars: number;
    tailSeconds: number;
    sections: { bar: number; name: string }[];
    checkTake?: boolean;
    recordShowcaseVideo?: boolean;
    setlistCues?: SetlistCue[];
};
export type TakeGrid = 'next_beat' | 'next_bar' | 'next_phrase';
/** `forBeats` puts the control back after that many beats. */
export type TakeMove = { grid: TakeGrid; targetBar?: number; beat?: number } & (
    /** `anyway` arms the score even when its rehearsal finds a problem. */
    | { type: 'edit'; label: string; source?: string; anyway?: boolean }
    | { type: 'gate'; track: InstrumentType; control: 'mute' | 'solo'; enabled: boolean; forBeats?: number }
    | { type: 'ramp'; track: CodeChannel; control?: MixControl; from: number; to: number; bars: number; forBeats?: number }
    | { type: 'tempo'; label?: string; bpm: number; bars: number }
    | { type: 'macro'; macroId: DjMacroId }
);
export type TakeMoveOutcome = { notice?: string; targetBar?: number; beat?: number; leadBars?: number } | void;

/** Some beats, then one, two and four bars. */
const moveLengths = (chosen: number) => [...new Set([.5, 1, 2, 3, ...[1, 2, 4].map(bars => bars * barBeats()), ...(chosen ? [chosen] : [])])].sort((a, b) => a - b);
/** What a move of each control starts out as: from, to, bars and length in beats. */
const firstMoves: Record<MixControl, [from: number, to: number, bars: number, beats: number]> = {
    volume: [.44, 1, 2, 0], low: [1, 0, 0, 0], mid: [1, 0, 0, 0], high: [1, 0, 0, 0],
    filter: [0, -.8, 4, 0], echo: [0, 1, 0, 1], reverb: [0, .5, 0, 0], stutter: [0, .25, 0, 1],
};
const moveProblem = ({ control = 'volume', from, to, bars }: { control?: MixControl; from: number; to: number; bars: number }) =>
    !isMixValue(control, from) || !isMixValue(control, to) ? mixValueHint(control)
        : !isRampLength(bars) ? 'A ramp takes up to 256 bars. 0 moves the control at once, .25 takes one beat.' : '';
const tempoProblem = ({ bpm, bars }: { bpm: number; bars: number }) => !isTempo(bpm) ? 'Choose a whole tempo from 40 to 240 BPM.'
    : !isRampLength(bars) ? 'The tempo glides over up to 256 bars. 0 changes it at once, .25 takes one beat.' : '';
const describeTempo = (bpm: unknown, bars: unknown) => `to ${bpm} BPM${bars ? ` (${bars}b)` : ''}`;
/** "bass low 1 → 0 (4b)", "drums stutter to 0.25" */
const describeMove = (track: string, control: MixControl | undefined, from: unknown, to: unknown, bars: unknown) =>
    `${track}${control && control !== 'volume' ? ` ${controlRange(control).label.toLowerCase()}` : ''} ${bars ? `${from} → ` : 'to '}${to}${bars ? ` (${bars}b)` : ''}`;

export function readSectionsText(text: string, endBar: number) {
    const result = text.split('\n').filter(line => line.trim()).map(line => {
        const match = line.trim().match(/^(\d+)\s+(.+)$/);
        if (!match) throw Error('Enter each section as its first bar followed by its name.');
        return { bar: Number(match[1]), name: match[2].trim() };
    });
    if (result.some((s, i) => s.bar < 1 || s.bar > endBar || (i > 0 && s.bar <= result[i - 1].bar))) {
        throw Error('Section bars must be in ascending order and within the take.');
    }
    return result;
}

function summarizeChanges(changes: readonly LiveChange[]): string {
    if (!changes.length) return '–';
    const tempo = changes.filter(c => c.track === 'tempo');
    if (tempo.length) {
        const others = changes.filter(c => c.track !== 'tempo');
        return describeTempo(tempo[0].value, tempo[1]?.value) + (others.length ? ', ' + summarizeChanges(others) : '');
    }
    const gainFrom = changes.find(c => c.kind === 'gainFrom')?.value;
    const gainTo = changes.find(c => c.kind === 'gainTo')?.value;
    const tone = STRIP_CONTROL_NAMES.find(name => changes.some(c => c.kind === name + 'From'));
    const dur = changes.find(c => c.kind === 'durationBars')?.value;
    const beats = changes.find(c => c.kind === 'forBeats')?.value;
    const length = typeof beats === 'number' ? ' ' + cueLength(beats) : '';
    if (gainFrom !== undefined && gainTo !== undefined) {
        return `${dur ? `${gainFrom} → ` : ''}${gainTo}${dur ? ` (${dur}b)` : ''}${length}`;
    }
    if (tone) {
        const value = (kind: string) => changes.find(c => c.kind === tone + kind)?.value;
        return describeMove(changes[0].track, tone, value('From'), value('To'), dur) + length;
    }
    const finalGain = changes.find(c => c.kind === 'finalGain');
    if (finalGain) {
        return changes.map(c => `${c.track}=${c.value}`).join(', ');
    }
    const sourceChange = changes.find(c => c.kind === 'source');
    if (sourceChange) {
        const tracks = changes.filter(c => c.kind === 'pattern').map(c => c.track);
        return tracks.length ? `code (${tracks.join(', ')})` : 'score snapshot';
    }
    return changes.filter(c => c.kind !== 'forBeats').map(c => `${c.track} ${c.kind}=${String(c.value)}`).join(', ') + length;
}

function describeSetlistCue(cue: SetlistCue): string {
    if (cue.kind === 'score') return 'score snapshot';
    if (cue.kind === 'tempo') return describeTempo(cue.bpm, cue.bars);
    const length = 'forBeats' in cue && cue.forBeats ? ' ' + cueLength(cue.forBeats) : '';
    if (cue.kind === 'ramp') return describeMove(cue.track, cue.control, cue.from, cue.to, cue.bars) + length;
    if (cue.kind === 'slot') {
        const parts = [`co-pilot slot (${cue.trackId})`];
        if (cue.fillBy) parts.push(`fill by bar ${cue.fillBy}`);
        if (cue.constraints?.key) parts.push(cue.constraints.key);
        if (cue.filledSource) parts.push('filled');
        return parts.join(' · ');
    }
    return `${cue.track} ${cue.control} ${cue.enabled ? 'on' : 'off'}${length}`;
}

function formatRemainingTime(expiresAt: number | null, nowMs: number): string {
    if (!expiresAt) return '–';
    const secs = Math.max(0, Math.ceil((expiresAt - nowMs) / 1000));
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
}

function formatByteSize(bytes?: number): string {
    if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '';
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${bytes} B`;
}

function formatDurationClock(sec?: number): string {
    if (typeof sec !== 'number' || !Number.isFinite(sec) || sec <= 0) return '';
    const total = Math.round(sec);
    const m = Math.floor(total / 60);
    return `${m}:${String(total % 60).padStart(2, '0')}`;
}

export function LiveTakePanel({
    take,
    archive,
    takeBpm,
    tempoUncommittedReason,
    tempoLockedMessage,
    currentEditorSource,
    setlist,
    onSetlistChange,
    autoDownloadMasters,
    onAutoDownloadMastersChange,
    recordShowcaseVideo = false,
    onRecordShowcaseVideoChange,
    resetMixerAfterTake = true,
    onResetMixerAfterTakeChange,
    editorDivergedFromLive = false,
    onSyncEditorToLive,
    onRestoreEditorSource,
    lastCheckReport,
    fohEars,
    agentLatencyBars = 0,
    meter = '4/4',
    timingHealth,
    pendingCopilot,
    performer,
    rehearsal,
    onRehearse,
    safeLoop,
    onSaveLoop,
    onGoBack,
    onStart,
    onMove,
    onCancelCue,
    onClearCues,
    onExport,
    masterRecording,
}: {
    take: LiveTake;
    archive: TakeArchive;
    takeBpm: number;
    tempoUncommittedReason?: string;
    tempoLockedMessage?: string;
    currentEditorSource: string;
    setlist: LiveSetlist;
    onSetlistChange: (next: LiveSetlist) => void;
    autoDownloadMasters: boolean;
    onAutoDownloadMastersChange: (enabled: boolean) => void;
    recordShowcaseVideo?: boolean;
    onRecordShowcaseVideoChange?: (enabled: boolean) => void;
    resetMixerAfterTake?: boolean;
    onResetMixerAfterTakeChange?: (enabled: boolean) => void;
    editorDivergedFromLive?: boolean;
    onSyncEditorToLive?: () => void;
    onRestoreEditorSource?: (source: string, bpm?: number) => void;
    lastCheckReport?: TakeCheckReport | null;
    /** DJ4.32: reads the FOH ears (`StudioEars.readV3`). Left out, the bar says the ears are not connected. */
    fohEars?: () => HearingV3Summary | null;
    agentLatencyBars?: number;
    meter?: string;
    timingHealth?: { pageVisible: boolean; workerClockActive: boolean; lateQueriesLastSec: number; timingRisk: boolean };
    pendingCopilot?: { label: string; nextPhraseBar: number; onArmNextPhrase: () => void } | null;
    performer?: { active: boolean; clientLabel: string; controlExpiresAt: number | null; onStopAi: () => void } | null;
    /** What the last score sounded like before anyone heard it. */
    rehearsal?: { requestId: string; bar: number | null; text: string; ok: boolean; sections?: SetRehearsalSection[] } | null;
    /** Before a take (`bar` is null) it goes through the whole setlist, and `progress` tells how far it is. */
    onRehearse(bar: number | null, progress: (text: string) => void): Promise<void>;
    /** Where the loop to come back to was saved. */
    safeLoop?: string;
    onSaveLoop(): string;
    onGoBack(): Promise<string>;
    onStart(config: TakeSetup, onStatus: (text: string) => void): Promise<void>;
    onMove(move: TakeMove): TakeMoveOutcome;
    onCancelCue(requestId: string): void;
    onClearCues(): void;
    onExport(): void;
    masterRecording: boolean;
}) {
    const snap = useSyncExternalStore(take.subscribe, take.snapshot, take.snapshot);
    const savedTakes = useSyncExternalStore(archive.subscribe, archive.snapshot, archive.snapshot);
    const sectionsErrorId = useId();
    const [panelOpen, setPanelOpen] = useState(false);
    const [nowMs, setNowMs] = useState(() => Date.now());
    const [savedId, setSavedId] = useState('');
    const selected = savedTakes.find(item => item.takeId === savedId) ?? savedTakes[0];
    const [gridMode, setGridMode] = useState<TakeGrid | 'at_bar'>('next_bar');
    const [cueBar, setCueBar] = useState(9);
    const [cueBeat, setCueBeat] = useState(1);
    const [forBeats, setForBeats] = useState(0);
    const onBeat = cueBeat === 1 ? {} : { beat: cueBeat };
    const held = forBeats ? { forBeats } : {};
    const beatInput = (
        <label>
            Beat
            <input
                id="live-take-cue-beat"
                name="live-take-cue-beat"
                type="number"
                min={1}
                max={barBeats() + .75}
                step=".25"
                data-live-cue-beat
                value={cueBeat}
                onChange={e => setCueBeat(e.target.valueAsNumber)}
            />
        </label>
    );
    const [track, setTrack] = useState<CodeChannel>('bass');
    const [moveKind, setMoveKind] = useState('ramp');
    const control: MixControl | null = moveKind === 'ramp' ? 'volume' : STRIP_CONTROL_NAMES.find(name => name === moveKind) ?? null;
    const [from, setFrom] = useState(0.44);
    const [to, setTo] = useState(1);
    const [rampBars, setRampBars] = useState(2);
    const [chosenBpm, setBpm] = useState<number>();
    const bpm = chosenBpm ?? Math.round(takeBpm);
    const chooseMove = (kind: string) => {
        const [first, last, ramp, beats] = firstMoves[(kind === 'ramp' ? 'volume' : kind) as MixControl] ?? [];
        setMoveKind(kind);
        if (kind === 'tempo') setRampBars(4);
        if (first === undefined) return;
        setFrom(first);
        setTo(last);
        setRampBars(ramp);
        setForBeats(beats);
    };
    const [label, setLabel] = useState('');
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');
    const [starting, setStarting] = useState(false);
    const [confirmStop, setConfirmStop] = useState(false);
    const [importOpen, setImportOpen] = useState(false);
    const [importJsonText, setImportJsonText] = useState('');

    useEffect(() => {
        if (!performer?.active) return;
        setNowMs(Date.now());
        const id = window.setInterval(() => setNowMs(Date.now()), 1000);
        return () => window.clearInterval(id);
    }, [performer?.active]);

    const active = snap.state === 'running' || snap.state === 'tail';
    const tempoNow = active ? snap.tempo ?? takeBpm : takeBpm;
    const cues = snap.cues ?? [];
    // "Armed for bar 6." no longer holds once a cue is held back.
    const dropped = cues.filter(cue => cue.status === 'expired').length, [seenDropped, setSeenDropped] = useState(0);
    if (dropped !== seenDropped) {
        setSeenDropped(dropped);
        if (notice.startsWith('Armed for')) setNotice('');
    }
    const armedCues = cues.filter(c => c.status === 'armed');
    const showCurrentLog = Boolean(snap.takeId && (active || !savedTakes.some(item => item.takeId === snap.takeId)));
    const bars = setlist.bars;
    const tail = setlist.tailSeconds;
    const sections = setlist.sectionsText;

    // F-032: Live inline validation for section map and length before Start is clicked.
    const sectionsError = useMemo(() => {
        if (!Number.isInteger(bars) || bars < 1 || bars > 4096) {
            return 'Take length must be an integer between 1 and 4096 bars.';
        }
        try {
            readSectionsText(sections, bars);
            return '';
        } catch (err) {
            return err instanceof Error ? err.message : 'Invalid section map.';
        }
    }, [sections, bars]);

    const updateSetlist = (patch: Partial<LiveSetlist>) => {
        onSetlistChange({ ...setlist, ...patch });
    };

    const downloadSaved = async (kind: 'master' | 'log' | 'wav' | 'video') => {
        if (!selected) return;
        try {
            const files = await archive.get(selected.takeId);
            if (kind === 'master' && files.audio) triggerFileDownload(files.audio, files.filename);
            else if (kind === 'wav' && files.wavAudio && files.wavFilename) triggerFileDownload(files.wavAudio, files.wavFilename);
            else if (kind === 'video' && files.videoBlob && files.videoFilename) triggerFileDownload(files.videoBlob, files.videoFilename);
            else if (kind === 'log') triggerFileDownload(JSON.stringify(files.log, null, 2), 'take-' + selected.takeId.slice(0, 8) + '-ledger.json', 'application/json');
            setError('');
        } catch (e) { setError(e instanceof Error ? e.message : 'Could not read the saved take.'); }
    };

    const exportSetlistJson = () => {
        const payload = {
            version: 1,
            bpm: Math.round(takeBpm),
            bars: setlist.bars,
            tailSeconds: setlist.tailSeconds,
            sectionsText: setlist.sectionsText,
            ...(setlist.openingSource ? { openingSource: setlist.openingSource } : {}),
            ...(setlist.startMix ? { startMix: setlist.startMix } : {}),
            cues: setlist.cues,
        };
        triggerFileDownload(JSON.stringify(payload, null, 2), 'strudelai-live-setlist.json', 'application/json');
        setNotice(`Exported setlist (${setlist.cues.length} cues).`);
    };

    const applyImportedSetlist = () => {
        setError('');
        setNotice('');
        const parsed = parseImportedSetlistJson(importJsonText, currentEditorSource);
        if (!parsed.ok) {
            setError(parsed.error);
            return;
        }
        const { bpm: importedBpm, ...rest } = parsed.setlist;
        onSetlistChange({
            ...setlist,
            ...rest,
        });
        if (rest.openingSource && onRestoreEditorSource) {
            onRestoreEditorSource(rest.openingSource, importedBpm);
        } else if (importedBpm !== undefined && onRestoreEditorSource) {
            onRestoreEditorSource(currentEditorSource, importedBpm);
        }
        setImportJsonText('');
        setImportOpen(false);
        setNotice(`Imported setlist with ${rest.cues.length} cues.`);
    };

    const triggerDjMacro = (macroId: DjMacroId) => {
        setError('');
        setNotice('');
        if (snap.state === 'running') {
            arm({ type: 'macro', grid: 'next_bar', macroId });
            return;
        }
        if (!checkCuePlace()) return;
        const resolved = resolveDjMacroPlacement(macroId, {
            barBeatsCount: barBeats(),
            targetBar: cueBar,
            ...(cueBeat !== 1 ? { beat: cueBeat } : {}),
        });
        const generated = operationCues(
            {
                id: `macro-${macroId}-${globalThis.crypto.randomUUID().slice(0, 6)}`,
                bar: resolved.targetBar,
                ...(resolved.beat !== 1 ? { beat: resolved.beat } : {}),
                ...(resolved.forBeats ? { forBeats: resolved.forBeats } : {}),
                label: resolved.spec.label,
                kind: 'mixer',
                operations: resolved.operations,
            },
            resolved.operations,
            (_ch, ctrl) => controlRange(ctrl).rest,
        );
        updateSetlist({ cues: sortSetlistCues([...setlist.cues, ...generated]) });
        setNotice(`Queued "${resolved.spec.shortLabel}" for ${livePlace(resolved.targetBar, resolved.beat)}.`);
    };

    const start = async () => {
        setError('');
        setNotice('');
        setConfirmStop(false);
        if (tempoUncommittedReason) {
            setError(tempoUncommittedReason);
            return;
        }
        setStarting(true);
        try {
            if (!Number.isInteger(bars) || bars < 1 || bars > 4096 || !Number.isFinite(tail) || tail < 0 || tail > 60) {
                throw Error('Use 1–4096 bars and a tail between 0 and 60 seconds.');
            }
            await onStart({
                bars,
                tailSeconds: tail,
                sections: readSectionsText(sections, bars),
                checkTake: Boolean(setlist.checkTake),
                recordShowcaseVideo,
                setlistCues: setlist.cues,
            }, setNotice);
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Could not start the take.');
        } finally {
            setStarting(false);
        }
    };

    const requestStop = () => {
        if (!active) return;
        if (masterRecording && !confirmStop) {
            setConfirmStop(true);
            return;
        }
        setConfirmStop(false);
        take.stop();
    };

    const resolveLiveMoveTarget = (): { grid: TakeGrid; targetBar?: number; beat?: number } => {
        if (gridMode === 'at_bar') {
            if (!isCueBeat(cueBeat, barBeats())) throw Error(`Choose a beat from 1 to ${barBeats() + .75}, in quarter steps.`);
            const minBar = Math.max(1, snap.bar + (cueBeat > (snap.beatInBar ?? 1) ? 0 : 1));
            if (!Number.isInteger(cueBar) || cueBar < minBar || cueBar > bars) {
                throw Error(`Choose an exact cue bar between ${minBar} and ${bars}.`);
            }
            return { grid: 'next_bar', targetBar: cueBar, ...onBeat };
        }
        return { grid: gridMode };
    };

    const say = async (act: () => string | Promise<string>) => {
        setError('');
        setNotice('');
        try { setNotice(await act()); } catch (e) { setError(e instanceof Error ? e.message : 'That did not work.'); }
    };

    const [rehearsing, setRehearsing] = useState('');
    const rehearse = async () => {
        setError('');
        setRehearsing('Rehearsing…');
        try { await onRehearse(snap.state === 'running' ? resolveLiveMoveTarget().targetBar ?? snap.bar + 1 : null, setRehearsing); }
        catch (e) { setError(e instanceof Error ? e.message : 'The score could not be rehearsed.'); }
        setRehearsing('');
    };
    const rehearsesSet = snap.state !== 'running' && setlist.cues.some(cue => cue.kind === 'score');
    /** The musician has heard the warning and wants the score all the same, on its bar if that is still ahead. */
    const armAnyway = ({ label, targetBar, beat, changes }: { label: string; targetBar: number; beat?: number; changes?: { track: string; kind: string; value: unknown }[] }) => {
        const source = changes?.find(change => change.track === 'editor' && change.kind === 'source')?.value;
        if (typeof source !== 'string') return;
        arm({ type: 'edit', grid: 'next_bar', ...(take.isAhead(targetBar, beat) ? { targetBar, beat } : {}), label, source, anyway: true });
    };

    const arm = (move: TakeMove) => {
        setError('');
        setNotice('');
        try {
            const problem = move.type === 'ramp' ? moveProblem(move) : move.type === 'tempo' ? tempoProblem(move) : '';
            if (problem) throw Error(problem);
            const outcome = onMove(move);
            if (outcome?.notice) setNotice(outcome.notice);
            else if (outcome?.targetBar) setNotice(`Armed for ${livePlace(outcome.targetBar, outcome.beat)}.`);
            if (move.type === 'edit') setLabel('');
        } catch (e) { setError(e instanceof Error ? e.message : 'Could not arm the change.'); }
    };

    const checkCuePlace = () => {
        setError('');
        setNotice('');
        const wrong = !Number.isInteger(cueBar) || cueBar < 1 || cueBar > bars ? `Choose a cue bar between 1 and ${bars}.`
            : !isCueBeat(cueBeat, barBeats()) ? `Choose a beat from 1 to ${barBeats() + .75}, in quarter steps.` : '';
        if (wrong) setError(wrong);
        return !wrong;
    };
    const queueCue = (cue: SetlistCue) => {
        updateSetlist({ cues: sortSetlistCues([...setlist.cues, cue]) });
        setLabel('');
        setNotice(`Queued "${cue.label}" for ${livePlace(cue.bar, cue.beat)}.`);
    };

    const addSetlistScoreCue = () => {
        if (!checkCuePlace()) return;
        if (!currentEditorSource.trim()) {
            setError('Enter Strudel code in the editor before capturing a score cue.');
            return;
        }
        const cue: SetlistCue = {
            id: globalThis.crypto.randomUUID(),
            bar: cueBar,
            ...onBeat,
            label: label.trim() || `Score @ ${livePlace(cueBar, cueBeat)}`,
            kind: 'score',
            source: currentEditorSource,
            origin: 'user',
        };
        queueCue(cue);
    };

    const addSetlistMixCue = () => {
        if (!checkCuePlace()) return;
        const length = forBeats ? ' ' + cueLength(forBeats) : '';
        if (moveKind === 'tempo') {
            const change = { bpm, bars: rampBars }, problem = tempoProblem(change);
            if (problem) setError(problem);
            else queueCue({ id: globalThis.crypto.randomUUID(), bar: cueBar, ...onBeat, label: label.trim() || tempoLabel(change), kind: 'tempo', ...change, origin: 'user' });
            return;
        }
        if (control) {
            const problem = moveProblem({ control, from, to, bars: rampBars });
            if (problem) {
                setError(problem);
                return;
            }
            const cue: SetlistCue = {
                id: globalThis.crypto.randomUUID(),
                bar: cueBar,
                ...onBeat,
                ...held,
                label: label.trim() || describeMove(track, control, from, to, rampBars).replace(' → ', '→') + length,
                kind: 'ramp',
                track,
                ...(control === 'volume' ? {} : { control }),
                from,
                to,
                bars: rampBars,
                origin: 'user',
            };
            queueCue(cue);
            return;
        }
        if (track === 'master') return;
        const gate = moveKind === 'mute' || moveKind === 'unmute' ? 'mute' : 'solo';
        const enabled = moveKind === 'mute' || moveKind === 'solo';
        const cue: SetlistCue = {
            id: globalThis.crypto.randomUUID(),
            bar: cueBar,
            ...onBeat,
            ...held,
            label: label.trim() || `${track} ${gate} ${enabled ? 'on' : 'off'}${length}`,
            kind: 'gate',
            track,
            control: gate,
            enabled,
            origin: 'user',
        };
        queueCue(cue);
    };

    const removeSetlistCue = (id: string) => {
        updateSetlist({ cues: setlist.cues.filter(c => c.id !== id) });
    };

    return (
        <>
        {performer?.active && (
            <div className={styles.performerBanner} role="region" aria-label="AI Performer mode active" data-performer-banner="true">
                <div className={styles.performerInfo}>
                    <i className={styles.performerDot} aria-hidden="true" />
                    <strong>AI performing</strong>
                    <span>· {performer.clientLabel}</span>
                    <span data-performer-countdown>· {formatRemainingTime(performer.controlExpiresAt, nowMs)} left</span>
                    <span>· Press Esc to revoke</span>
                </div>
                <button
                    type="button"
                    className={styles.stopAiBtn}
                    data-performer-stop-ai="true"
                    onClick={performer.onStopAi}
                >
                    Stop AI
                </button>
            </div>
        )}
        <details
            className={styles.panel}
            data-live-take={snap.state}
            open={panelOpen}
            onToggle={event => setPanelOpen(event.currentTarget.open)}
        >
            <summary aria-label="Live take controls" data-live-summary>
                <strong>Live take</strong>
                <span className={styles.tempoBadge} data-live-take-tempo={tempoNow}>Take tempo {tempoNow} BPM{meter === '4/4' ? '' : ` in ${meter}`}</span>
                {snap.takeId && <>
                    <span data-live-bar>Bar {snap.bar} / {snap.endBar}</span>
                    {active && <span data-live-phrase>Phrase {snap.phrase ?? Math.max(1, Math.floor(Math.max(0, snap.bar - 1) / 8) + 1)}</span>}
                    {snap.section && <span data-live-section>{snap.section}</span>}
                </>}
                <span data-recording={masterRecording || undefined} data-live-status>
                    {masterRecording ? 'Recording' : snap.state === 'ended' ? 'Ended' : active ? 'Running' : 'Standby'}
                </span>
                {timingHealth && active && (
                    <span
                        className={styles.timingBadge}
                        data-live-timing-health
                        data-risk={timingHealth.timingRisk ? 'true' : 'false'}
                        data-worker-clock={timingHealth.workerClockActive ? 'true' : 'false'}
                    >
                        {timingHealth.workerClockActive
                            ? (timingHealth.pageVisible ? 'Worker clock' : 'Worker clock · tab hidden')
                            : (timingHealth.pageVisible ? 'Main clock' : 'Keep this window visible')}
                    </span>
                )}
                {pendingCopilot && snap.state === 'running' && (
                    <button
                        type="button"
                        className={styles.copilotChip}
                        data-live-copilot-chip="true"
                        onClick={(event) => {
                            event.preventDefault();
                            event.stopPropagation();
                            pendingCopilot.onArmNextPhrase();
                        }}
                    >
                        Co-pilot ready · A to arm at next phrase (bar {pendingCopilot.nextPhraseBar})
                    </button>
                )}
                {snap.next && (
                    <span data-live-next>
                        Armed · {snap.next.label} · {livePlace(snap.next.targetBar, snap.next.beat)}
                        {typeof snap.beatsToNextCue === 'number' && active ? ` · in ${snap.beatsToNextCue} beats` : ''}
                    </span>
                )}
            </summary>

            <div className={styles.controls}>
                <div className={styles.row}>
                    <label>
                        Length (bars)
                        <input
                            id="live-take-length"
                            name="live-take-length"
                            type="number"
                            min={1}
                            max={4096}
                            data-live-length
                            value={bars}
                            disabled={active || starting}
                            onChange={e => updateSetlist({ bars: e.target.valueAsNumber })}
                        />
                    </label>
                    <label>
                        Echo tail (s)
                        <input
                            id="live-take-tail"
                            name="live-take-tail"
                            type="number"
                            min={0}
                            max={60}
                            step={0.1}
                            data-live-tail
                            value={tail}
                            disabled={active || starting}
                            onChange={e => updateSetlist({ tailSeconds: e.target.valueAsNumber })}
                        />
                    </label>
                    <label>
                        Section map
                        <textarea
                            id="live-take-sections"
                            name="live-take-sections"
                            rows={2}
                            data-live-sections
                            aria-invalid={sectionsError ? true : undefined}
                            aria-describedby={sectionsError ? sectionsErrorId : undefined}
                            placeholder={'1 Intro\n17 First drop'}
                            value={sections}
                            disabled={active || starting}
                            onChange={e => updateSetlist({ sectionsText: e.target.value })}
                        />
                    </label>
                    <label className={styles.checkLabel}>
                        <input
                            id="live-take-check"
                            name="live-take-check"
                            type="checkbox"
                            data-live-check-take
                            checked={Boolean(setlist.checkTake)}
                            disabled={active || starting}
                            onChange={e => updateSetlist({ checkTake: e.target.checked })}
                        />
                        <span>Check take</span>
                    </label>
                    <label className={styles.checkLabel}>
                        <input
                            id="live-take-auto-download"
                            name="live-take-auto-download"
                            type="checkbox"
                            data-live-auto-download
                            checked={autoDownloadMasters}
                            onChange={e => onAutoDownloadMastersChange(e.target.checked)}
                        />
                        <span>Auto-download masters</span>
                    </label>
                    {onRecordShowcaseVideoChange && (
                        <label className={styles.checkLabel}>
                            <input
                                id="live-take-record-video"
                                name="live-take-record-video"
                                type="checkbox"
                                data-live-record-video
                                checked={recordShowcaseVideo}
                                disabled={active || starting}
                                onChange={e => onRecordShowcaseVideoChange(e.target.checked)}
                            />
                            <span>Record showcase video (with audio)</span>
                        </label>
                    )}
                    {onResetMixerAfterTakeChange && (
                        <label className={styles.checkLabel}>
                            <input
                                id="live-take-reset-mixer"
                                name="live-take-reset-mixer"
                                type="checkbox"
                                data-live-reset-mixer
                                checked={resetMixerAfterTake}
                                onChange={e => onResetMixerAfterTakeChange(e.target.checked)}
                            />
                            <span>Reset mixer after take</span>
                        </label>
                    )}
                    <button
                        type="button"
                        data-live-start
                        className="optical-key optical-key--commit"
                        disabled={active || starting || masterRecording || Boolean(tempoUncommittedReason) || Boolean(sectionsError)}
                        aria-describedby={sectionsError ? sectionsErrorId : undefined}
                        title={sectionsError || tempoUncommittedReason || 'Start recorded take'}
                        onClick={() => void start()}
                    >
                        Start recorded take
                    </button>
                    {!confirmStop ? (
                        <button
                            type="button"
                            data-live-stop
                            className={'optical-key ' + (active ? 'optical-key--alive' : 'optical-key--secondary')}
                            disabled={!active}
                            onClick={requestStop}
                        >
                            Stop take
                        </button>
                    ) : (
                        <>
                            <button
                                type="button"
                                data-live-confirm-stop
                                className="optical-key optical-key--commit"
                                onClick={requestStop}
                            >
                                Confirm stop &amp; save
                            </button>
                            <button
                                type="button"
                                data-live-keep-recording
                                className="optical-key optical-key--secondary"
                                onClick={() => setConfirmStop(false)}
                            >
                                Keep recording
                            </button>
                        </>
                    )}
                    {showCurrentLog && (
                        <button
                            type="button"
                            data-live-export-log
                            className="optical-key optical-key--secondary"
                            onClick={onExport}
                        >
                            Download take log
                        </button>
                    )}
                </div>

                <DjFohEarsHud read={fohEars} active={panelOpen} />

                <div className={styles.row}>
                    <button type="button" data-live-rehearse className="optical-key optical-key--secondary" disabled={Boolean(rehearsing)}
                        title={`Play the first bars of ${rehearsesSet ? 'every score in the setlist' : "the editor's score"} into memory, without a sound, and check them`} onClick={() => void rehearse()}>
                        {rehearsing || (rehearsesSet ? 'Rehearse set' : 'Rehearse score')}
                    </button>
                    <span className={rehearsal && !rehearsal.ok ? styles.error : styles.loopPlace} role="status"
                        data-live-rehearsal={rehearsal ? rehearsal.ok ? 'ok' : 'problem' : ''}>
                        {rehearsal ? `${rehearsal.bar ? `Bar ${rehearsal.bar}: ` : ''}${rehearsal.text}` : 'Checks sounds, level and key without a sound. An armed score is always rehearsed.'}
                    </span>
                </div>
                {rehearsal?.sections && rehearsal.sections.length > 1 && (
                    <table className={styles.ledgerTable} data-live-rehearsal-table aria-label="Per-section rehearsal gain staging">
                        <thead>
                            <tr>
                                <th>Bar</th>
                                <th>Section / Cue</th>
                                <th>Loudness</th>
                                <th>Step</th>
                                <th>Peak</th>
                                <th>Key</th>
                            </tr>
                        </thead>
                        <tbody>
                            {rehearsal.sections.map((sec) => (
                                <tr key={`${sec.bar}-${sec.label}`}>
                                    <td>{sec.bar}</td>
                                    <td>{sec.label}</td>
                                    <td>{sec.loudness} LUFS</td>
                                    <td>{sec.deltaLufs === null ? '–' : `${sec.deltaLufs >= 0 ? '+' : ''}${sec.deltaLufs} dB`}</td>
                                    <td>{sec.peak} dBFS</td>
                                    <td>{sec.key ?? '–'}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                )}
                <div className={styles.row} data-live-safe-loop={safeLoop ?? ''}>
                    <button type="button" data-live-save-loop className="optical-key optical-key--secondary"
                        title="Keep what plays now, with the mixer, as the loop to come back to (Shift+F7)" onClick={() => void say(onSaveLoop)}>
                        Save loop
                    </button>
                    <button type="button" data-live-go-back className="optical-key optical-key--secondary" disabled={!safeLoop}
                        title="Bring the saved loop back on the next bar, score and mixer (F7)" onClick={() => void say(onGoBack)}>
                        Back to loop
                    </button>
                    {!active && (
                        <>
                            <button
                                type="button"
                                data-live-lock-opening
                                className="optical-key optical-key--secondary"
                                disabled={!currentEditorSource.trim() && !setlist.openingSource}
                                title="Lock the current editor score as Bar 1 so staging later score cues never overwrites the intro"
                                onClick={() => {
                                    if (setlist.openingSource) {
                                        updateSetlist({ openingSource: undefined });
                                        setNotice('Unlocked Bar 1 opening score.');
                                    } else {
                                        updateSetlist({ openingSource: currentEditorSource });
                                        setNotice('Locked current editor score as Bar 1 opening.');
                                    }
                                }}
                            >
                                {setlist.openingSource ? 'Unlock Bar 1 score' : 'Lock Bar 1 score'}
                            </button>
                            {setlist.openingSource && onRestoreEditorSource && (
                                <button
                                    type="button"
                                    data-live-restore-opening
                                    className="optical-key optical-key--secondary"
                                    onClick={() => {
                                        onRestoreEditorSource(setlist.openingSource!);
                                        setNotice('Restored Bar 1 opening score to editor.');
                                    }}
                                >
                                    Restore Bar 1 score
                                </button>
                            )}
                            <button
                                type="button"
                                data-live-import-setlist-toggle
                                className="optical-key optical-key--secondary"
                                onClick={() => setImportOpen(prev => !prev)}
                            >
                                {importOpen ? 'Close setlist import' : 'Import setlist JSON'}
                            </button>
                            {setlist.cues.length > 0 && (
                                <button
                                    type="button"
                                    data-live-export-setlist
                                    className="optical-key optical-key--secondary"
                                    onClick={exportSetlistJson}
                                >
                                    Export setlist JSON
                                </button>
                            )}
                        </>
                    )}
                    <span className={styles.loopPlace}>{safeLoop ? `Safe loop: ${safeLoop}. F7 brings it back on the next bar.` : setlist.openingSource ? 'Bar 1 score locked for take start.' : 'Shift+F7 saves what plays now as your safe loop.'}</span>
                </div>
                {!active && importOpen && (
                    <div className={styles.importBox} data-live-import-setlist-box>
                        <label htmlFor="live-take-import-json">Paste Live Setlist or MCP Setlist Plan JSON</label>
                        <textarea
                            id="live-take-import-json"
                            data-live-import-setlist-input
                            className={styles.importTextarea}
                            placeholder='{"version":1,"bars":64,"cues":[...]}'
                            value={importJsonText}
                            onChange={e => setImportJsonText(e.target.value)}
                        />
                        <div className={styles.row}>
                            <button
                                type="button"
                                data-live-import-setlist-apply
                                className="optical-key optical-key--commit"
                                disabled={!importJsonText.trim()}
                                onClick={applyImportedSetlist}
                            >
                                Load setlist JSON
                            </button>
                        </div>
                    </div>
                )}

                <div className={styles.macroStrip} role="group" aria-label="Live DJ performance macros" data-live-macros>
                    <span className={styles.macroTitle}>DJ Macros</span>
                    {DJ_MACRO_IDS.map((macroId) => {
                        const spec = DJ_MACROS[macroId];
                        return (
                            <button
                                key={macroId}
                                type="button"
                                data-live-macro={macroId}
                                className={`optical-key optical-key--secondary ${styles.macroPad}`}
                                disabled={snap.state === 'tail'}
                                title={spec.description}
                                onClick={() => triggerDjMacro(macroId)}
                            >
                                {spec.shortLabel}
                            </button>
                        );
                    })}
                </div>

                <div className={styles.row} data-live-cue-controls>
                    {snap.state === 'running' ? (
                        <>
                            <label>
                                Change on
                                <select
                                    id="live-take-grid"
                                    name="live-take-grid"
                                    data-live-grid
                                    value={gridMode}
                                    onChange={e => {
                                        const nextMode = e.target.value as TakeGrid | 'at_bar';
                                        setGridMode(nextMode);
                                        if (nextMode === 'at_bar' && cueBar <= snap.bar) {
                                            setCueBar(Math.min(bars, Math.max(1, snap.bar + 1)));
                                        }
                                    }}
                                >
                                    <option value="next_beat">Next beat</option>
                                    <option value="next_bar">Next bar</option>
                                    <option value="next_phrase">Next 8-bar phrase</option>
                                    <option value="at_bar">At bar</option>
                                </select>
                            </label>
                            {gridMode === 'at_bar' && (
                                <>
                                    <label>
                                        Cue bar
                                        <input
                                            id="live-take-cue-bar"
                                            name="live-take-cue-bar"
                                            type="number"
                                            min={Math.max(1, snap.bar)}
                                            max={bars}
                                            data-live-cue-bar
                                            value={cueBar}
                                            onChange={e => setCueBar(e.target.valueAsNumber)}
                                        />
                                    </label>
                                    {beatInput}
                                </>
                            )}
                        </>
                    ) : (
                        <label>
                            Cue bar
                            <input
                                id="live-take-cue-bar"
                                name="live-take-cue-bar"
                                type="number"
                                min={1}
                                max={bars}
                                data-live-cue-bar
                                value={cueBar}
                                disabled={active}
                                onChange={e => setCueBar(e.target.valueAsNumber)}
                            />
                        </label>
                    )}
                    {snap.state !== 'running' && beatInput}
                    <label>
                        Edit label
                        <input
                            id="live-take-label"
                            name="live-take-label"
                            type="text"
                            maxLength={80}
                            data-live-label
                            placeholder="Tunnel answer"
                            value={label}
                            onChange={e => setLabel(e.target.value)}
                        />
                    </label>
                    {snap.state === 'running' ? (
                        <button
                            type="button"
                            data-live-arm-edit
                            className="optical-key optical-key--secondary"
                            onClick={() => {
                                try {
                                    const target = resolveLiveMoveTarget();
                                    arm({ type: 'edit', ...target, label: label.trim() || 'Editor change' });
                                } catch (e) {
                                    setError(e instanceof Error ? e.message : 'Invalid cue bar.');
                                }
                            }}
                        >
                            Arm editor change
                        </button>
                    ) : (
                        <button
                            type="button"
                            data-live-add-score-cue
                            className="optical-key optical-key--secondary"
                            disabled={active}
                            onClick={addSetlistScoreCue}
                        >
                            Add score cue
                        </button>
                    )}
                    {moveKind !== 'tempo' && <label>
                        Channel
                        <select id="live-take-track" name="live-take-track" data-live-track value={track} onChange={e => {
                            setTrack(e.target.value as CodeChannel);
                            // The master has a fader and tone controls, but no mute or solo.
                            if (e.target.value === 'master' && !control) chooseMove('ramp');
                        }}>
                            {CODE_CHANNELS.map(id => <option key={id} value={id}>{id}</option>)}
                        </select>
                    </label>}
                    <label>
                        Mix change
                        <select id="live-take-move-kind" name="live-take-move-kind" data-live-move-kind value={moveKind}
                            title={control && control !== 'volume' ? STRIP_CONTROLS[control].hint : undefined} onChange={e => chooseMove(e.target.value)}>
                            <option value="ramp">Fader ramp</option>
                            {track !== 'master' && <>
                                <option value="mute">Mute</option>
                                <option value="unmute">Unmute</option>
                                <option value="solo">Solo</option>
                                <option value="unsolo">Clear solo</option>
                            </>}
                            {STRIP_CONTROL_NAMES.map(name => <option key={name} value={name}>{STRIP_CONTROLS[name].label}</option>)}
                            <option value="tempo">Tempo</option>
                        </select>
                    </label>
                    {moveKind !== 'tempo' && <label>
                        Length
                        <select
                            id="live-take-hold"
                            name="live-take-hold"
                            data-live-hold
                            value={forBeats}
                            onChange={e => setForBeats(Number(e.target.value))}
                        >
                            <option value={0}>Stays</option>
                            {moveLengths(forBeats).map(beats => <option key={beats} value={beats}>{cueLength(beats).replace('for ', '').replace('0.5 beats', '½ beat')}, then back</option>)}
                        </select>
                    </label>}
                    {moveKind === 'tempo' ? (
                        <>
                            <label>
                                BPM
                                <input id="live-take-bpm" name="live-take-bpm" type="number" min={40} max={240} step={1} data-live-bpm value={bpm} onChange={e => setBpm(e.target.valueAsNumber)} />
                            </label>
                            <label>
                                Over bars
                                <input id="live-take-ramp-bars" name="live-take-ramp-bars" type="number" min={0} max={256} step=".25" data-live-ramp-bars value={rampBars} onChange={e => setRampBars(e.target.valueAsNumber)} />
                            </label>
                            <button
                                type="button"
                                {...(snap.state === 'running' ? { 'data-live-arm-mix': true } : { 'data-live-add-mix-cue': true })}
                                className="optical-key optical-key--secondary"
                                disabled={snap.state === 'tail'}
                                onClick={() => {
                                    if (snap.state !== 'running') return addSetlistMixCue();
                                    try {
                                        arm({ type: 'tempo', ...resolveLiveMoveTarget(), bpm, bars: rampBars });
                                    } catch (e) {
                                        setError(e instanceof Error ? e.message : 'Invalid cue bar.');
                                    }
                                }}
                            >
                                {snap.state === 'running' ? 'Arm tempo' : 'Add tempo cue'}
                            </button>
                        </>
                    ) : control ? (
                        <>
                            {control === 'stutter' ? (
                                <label>
                                    Slice
                                    <select id="live-take-slice" name="live-take-slice" data-live-slice value={to} onChange={e => setTo(Number(e.target.value))}>
                                        {STUTTER_SLICES.map(beats => <option key={beats} value={beats}>{SLICE_NAMES[beats]} beat</option>)}
                                        <option value={0}>Off</option>
                                    </select>
                                </label>
                            ) : <>
                                <label>
                                    From
                                    <input id="live-take-from" name="live-take-from" type="number" min={controlRange(control).min} max={controlRange(control).max} step=".01" data-live-from value={from} onChange={e => setFrom(e.target.valueAsNumber)} />
                                </label>
                                <label>
                                    To
                                    <input id="live-take-to" name="live-take-to" type="number" min={controlRange(control).min} max={controlRange(control).max} step=".01" data-live-to value={to} onChange={e => setTo(e.target.valueAsNumber)} />
                                </label>
                                <label>
                                    Ramp bars
                                    <input id="live-take-ramp-bars" name="live-take-ramp-bars" type="number" min={0} max={256} step=".25" data-live-ramp-bars value={rampBars} onChange={e => setRampBars(e.target.valueAsNumber)} />
                                </label>
                            </>}
                            {snap.state === 'running' ? (
                                <button
                                    type="button"
                                    data-live-arm-mix
                                    className="optical-key optical-key--secondary"
                                    onClick={() => {
                                        try {
                                            const target = resolveLiveMoveTarget();
                                            arm({ type: 'ramp', ...target, ...held, track, ...(control === 'volume' ? {} : { control }), from, to, bars: rampBars });
                                        } catch (e) {
                                            setError(e instanceof Error ? e.message : 'Invalid cue bar.');
                                        }
                                    }}
                                >
                                    Arm {control === 'volume' ? 'fader ramp' : STRIP_CONTROLS[control].label.toLowerCase()}
                                </button>
                            ) : (
                                <button
                                    type="button"
                                    data-live-add-mix-cue
                                    className="optical-key optical-key--secondary"
                                    disabled={active}
                                    onClick={addSetlistMixCue}
                                >
                                    Add {control === 'volume' ? 'ramp' : STRIP_CONTROLS[control].label.toLowerCase()} cue
                                </button>
                            )}
                        </>
                    ) : snap.state === 'running' ? (
                        <button
                            type="button"
                            data-live-arm-mix
                            className="optical-key optical-key--secondary"
                            onClick={() => {
                                if (track === 'master') return;
                                try {
                                    const target = resolveLiveMoveTarget();
                                    arm({
                                        type: 'gate',
                                        ...target,
                                        ...held,
                                        track,
                                        control: moveKind === 'mute' || moveKind === 'unmute' ? 'mute' : 'solo',
                                        enabled: moveKind === 'mute' || moveKind === 'solo',
                                    });
                                } catch (e) {
                                    setError(e instanceof Error ? e.message : 'Invalid cue bar.');
                                }
                            }}
                        >
                            Arm {moveKind === 'unsolo' ? 'clear solo' : moveKind}
                        </button>
                    ) : (
                        <button
                            type="button"
                            data-live-add-mix-cue
                            className="optical-key optical-key--secondary"
                            disabled={active}
                            onClick={addSetlistMixCue}
                        >
                            Add {moveKind === 'unsolo' ? 'clear solo' : moveKind} cue
                        </button>
                    )}
                </div>

                {editorDivergedFromLive && onSyncEditorToLive && (
                    <div className={styles.syncBanner} role="status" data-live-editor-diverged="true">
                        <span>A queued score cue is now playing; your unsaved editor draft was preserved.</span>
                        <button
                            type="button"
                            data-live-sync-editor
                            className="optical-key optical-key--secondary"
                            onClick={onSyncEditorToLive}
                        >
                            Sync editor to live score
                        </button>
                    </div>
                )}

                {snap.state === 'ended' && lastCheckReport && (
                    <div className={styles.checkReport} data-live-check-report={lastCheckReport.verdict} role="region" aria-label="Take check summary">
                        <div className={styles.cueHeader}>
                            <h4>Check take verdict</h4>
                            <span className={styles.cueStatus} data-verdict={lastCheckReport.verdict}>
                                {lastCheckReport.verdict.toUpperCase()}
                            </span>
                        </div>
                        <div className={styles.checkMetrics}>
                            <span>Cues: {lastCheckReport.cuesApplied}/{lastCheckReport.cuesTotal} landed{lastCheckReport.cuesExpired > 0 ? ` · ${lastCheckReport.cuesExpired} expired` : ''}</span>
                            <span>Max late: {lastCheckReport.maxLateMs} ms</span>
                            <span>Peak: {lastCheckReport.peakDbfs !== null ? `${lastCheckReport.peakDbfs.toFixed(2)} dBFS` : '–'}{lastCheckReport.clipped ? ' (clipped)' : ' (0 clips)'}</span>
                            <span>Late queries: {lastCheckReport.lateQueriesLastSec}</span>
                            <span data-live-dropouts>Dropouts: {dropoutLabel(lastCheckReport)}</span>
                            <span>Drums: {lastCheckReport.drumSampleStatus}</span>
                        </div>
                    </div>
                )}

                {!active && setlist.cues.length > 0 && (
                    <div className={styles.cueBlock} data-live-setlist>
                        <div className={styles.cueHeader}>
                            <h4>Setlist cues ({setlist.cues.length})</h4>
                            <button
                                type="button"
                                data-live-clear-setlist
                                className="optical-key optical-key--secondary"
                                onClick={() => updateSetlist({ cues: [] })}
                            >
                                Clear setlist
                            </button>
                        </div>
                        <ul className={styles.cueList}>
                            {setlist.cues.map(cue => (
                                <li key={cue.id} className={styles.cueItem} data-live-setlist-cue={cue.id}>
                                    <strong>{cuePlace(cue.bar, cue.beat)}</strong>
                                    <span>{cue.label}</span>
                                    <span>{describeSetlistCue(cue)}</span>
                                    {cue.origin === 'ai' && <span className={styles.cueStatus}>AI approved</span>}
                                    <button
                                        type="button"
                                        className={`optical-key optical-key--secondary ${styles.cueCancel}`}
                                        aria-label={`Remove ${cue.label}`}
                                        onClick={() => removeSetlistCue(cue.id)}
                                    >
                                        ✕
                                    </button>
                                </li>
                            ))}
                        </ul>
                    </div>
                )}

                {cues.length > 0 && (
                    <div className={styles.cueBlock} data-live-cue-list>
                        <div className={styles.cueHeader}>
                            <h4>Cue queue ({armedCues.length} armed · {cues.length} total)</h4>
                            {armedCues.length > 0 && (
                                <button
                                    type="button"
                                    data-live-clear-cues
                                    className="optical-key optical-key--secondary"
                                    onClick={onClearCues}
                                >
                                    Clear cues
                                </button>
                            )}
                        </div>
                        <ul className={styles.cueList}>
                            {cues.map(cue => (
                                <li key={cue.requestId} className={styles.cueItem} data-status={cue.status} data-live-cue-item={cue.requestId}>
                                    <strong>{cuePlace(cue.targetBar, cue.beat)}</strong>
                                    <span>{cue.label}</span>
                                    <span className={styles.cueStatus}>{cue.status}</span>
                                    {typeof cue.lateMs === 'number' && cue.lateMs > 0 && (
                                        <span className={styles.warnTag} data-live-cue-late-ms={cue.lateMs}>+{cue.lateMs} ms</span>
                                    )}
                                    <span>lead +{cue.leadBars}b</span>
                                    {cue.status === 'armed' && agentLatencyBars > 0 && cue.leadBars < agentLatencyBars && (
                                        <span className={styles.warnTag} data-live-lead-warning>
                                            Lead shorter than agent RTT ({agentLatencyBars}b)
                                        </span>
                                    )}
                                    {cue.notice && <span className={styles.notice}>{cue.notice}</span>}
                                    {cue.reason && <span className={styles.error}>{cue.reason}</span>}
                                    {cue.status === 'expired' && cue.reason?.includes('Held back:') && snap.state === 'running' && (
                                        <button
                                            type="button"
                                            data-live-arm-anyway={cue.requestId}
                                            className={`optical-key optical-key--secondary ${styles.cueCancel}`}
                                            aria-label={`Arm ${cue.label} anyway`}
                                            onClick={() => armAnyway(cue)}
                                        >
                                            Arm anyway
                                        </button>
                                    )}
                                    {cue.status === 'armed' && (
                                        <button
                                            type="button"
                                            data-live-cancel-cue={cue.requestId}
                                            className={`optical-key optical-key--secondary ${styles.cueCancel}`}
                                            aria-label={`Cancel ${cue.label}`}
                                            onClick={() => onCancelCue(cue.requestId)}
                                        >
                                            ✕
                                        </button>
                                    )}
                                </li>
                            ))}
                        </ul>
                    </div>
                )}

                {(cues.length > 0 || snap.ledger.length > 0) && (
                    <div className={styles.cueBlock}>
                        <div className={styles.cueHeader}>
                            <h4>Take ledger ({snap.ledger.length} confirmed)</h4>
                        </div>
                        <table className={styles.ledgerTable} data-live-ledger>
                            <thead>
                                <tr>
                                    <th>Bar</th>
                                    <th>Cue</th>
                                    <th>Planned → Actual</th>
                                    <th>Status</th>
                                    <th>Value</th>
                                </tr>
                            </thead>
                            <tbody>
                                {(cues.length > 0 ? cues : snap.ledger.map(entry => ({
                                    requestId: entry.requestId,
                                    label: entry.label,
                                    plannedBar: entry.plannedBar ?? entry.bar,
                                    targetBar: entry.bar,
                                    beat: entry.beat,
                                    actualBar: entry.bar,
                                    lateMs: entry.lateMs,
                                    leadBars: 0,
                                    status: 'applied' as const,
                                    changes: entry.changes,
                                    reason: undefined,
                                    notice: undefined,
                                }))).map(row => (
                                    <tr key={row.requestId} data-live-ledger-row={row.status}>
                                        <td>{cuePlace(row.actualBar ?? row.targetBar, row.beat).replace('Bar ', '')}</td>
                                        <td>{row.label}</td>
                                        <td>
                                            {row.plannedBar} → {row.actualBar ?? '–'}
                                            {typeof row.lateMs === 'number' && row.lateMs > 0 ? ` (+${row.lateMs} ms)` : ''}
                                        </td>
                                        <td>{row.status}{row.reason ? `: ${row.reason}` : ''}</td>
                                        <td>{summarizeChanges(row.changes)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}

                {selected && (
                    <div className={styles.row} data-live-archive>
                        <label>
                            Saved take
                            <select id="live-take-saved" name="live-take-saved" aria-label="Saved take" value={selected.takeId} onChange={event => setSavedId(event.target.value)}>
                                {savedTakes.map(item => {
                                    const durLabel = formatDurationClock(item.durationSec);
                                    const sizeLabel = formatByteSize(item.wavBytes ?? item.audioBytes);
                                    const parts = [
                                        new Date(item.savedAt).toLocaleString(),
                                        ...(durLabel ? [durLabel] : []),
                                        ...(sizeLabel ? [`${sizeLabel}${item.wavFilename ? ' WAV' : ''}${item.videoFilename ? ' + Video' : ''}`] : []),
                                        `#${item.takeId.slice(0, 8)}`,
                                    ];
                                    return (
                                        <option value={item.takeId} key={item.takeId}>
                                            {parts.join(' · ')}
                                        </option>
                                    );
                                })}
                            </select>
                        </label>
                        <button type="button" data-live-download-log className="optical-key optical-key--secondary" onClick={() => void downloadSaved('log')}>
                            {showCurrentLog ? 'Download saved log' : 'Download take log'}
                        </button>
                        <button type="button" data-live-download-master className="optical-key optical-key--secondary" disabled={!selected.filename} onClick={() => void downloadSaved('master')}>
                            Download master
                        </button>
                        <button type="button" data-live-download-wav className="optical-key optical-key--secondary" disabled={!selected.wavFilename} onClick={() => void downloadSaved('wav')}>
                            Download WAV master
                        </button>
                        {selected.videoFilename && (
                            <button type="button" data-live-download-video className="optical-key optical-key--secondary" onClick={() => void downloadSaved('video')}>
                                Download video (with audio)
                            </button>
                        )}
                        {!selected.filename && <span>The audio is unavailable for this take.</span>}
                        {archive.isTemporary(selected.takeId) && (
                            <p role="status">Browser storage is unavailable. Download this take before closing the tab.</p>
                        )}
                    </div>
                )}

                {sectionsError && <p id={sectionsErrorId} role="alert" className={styles.error} data-live-sections-error>{sectionsError}</p>}
                {timingHealth && !timingHealth.pageVisible && (
                    <p role="status" className={styles.notice} data-live-keep-visible>
                        Keep this window visible for lowest jitter{timingHealth.workerClockActive ? ' (worker clock is keeping time in background)' : ''}.
                    </p>
                )}
                {tempoUncommittedReason && <p role="alert" className={styles.error} data-live-tempo-uncommitted>{tempoUncommittedReason}</p>}
                {tempoLockedMessage && <p role="alert" className={styles.error} data-live-tempo-locked>{tempoLockedMessage}</p>}
                {notice && <p role="status" className={styles.notice} data-live-notice>{notice}</p>}
                {error && <p role="alert" className={styles.error} data-live-error>{error}</p>}
            </div>
        </details>
        </>
    );
}
