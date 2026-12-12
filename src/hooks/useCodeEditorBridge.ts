import { useLayoutEffect, useRef, useState } from 'react';
import {
    EDITOR_SOURCE_LIMIT, approvalIdFor, checkAssistantEdit, checkEditorUndo, editorError,
    editorSourceHash, editorStopError, editorTargetError, lineDiff, normalizeEditorSource, validateEditorCode,
    type EditorCommand, type EditorCommandResult, type EditorPlayback, type EditorSnapshot,
} from '@/lib/studio/editorBridge';

type EditorDocument = Pick<EditorSnapshot, 'room' | 'documentId' | 'source' | 'revision'>;
type EditorWrite = Omit<EditorDocument, 'source'>;
type EditorOptions = EditorDocument & Pick<EditorSnapshot, 'label' | 'view' | 'visible' | 'bpm' | 'key'> & {
    editorPlayback: EditorPlayback['editor'];
    playingSource?: string | null;
    transport: EditorPlayback['transport'];
    audioUnlocked: () => boolean;
    write: (source: string) => EditorWrite;
    cancelStart?: (authorized: () => boolean) => void;
    run: (source: string, authorized?: () => boolean) => Promise<'playing' | 'idle' | 'superseded'>;
    stop: () => void;
    meter: () => { peakDbfs: number; rmsDbfs: number } | undefined;
};

type EditorConsent = {
    sessionId: string;
    shareEditor: boolean;
    allowEdit: boolean;
    allowPerform: boolean;
    expiresAt?: number;
    stillAuthorized: () => boolean;
};

type HistoryEntry = {
    before: EditorDocument & { sourceHash: string };
    revision: number;
    sourceHash: string;
};

function sameDocument(a: EditorDocument, b: EditorDocument) {
    return a.room === b.room && a.documentId === b.documentId && a.revision === b.revision
        && normalizeEditorSource(a.source) === normalizeEditorSource(b.source);
}

function historyKey({ room, documentId }: EditorWrite) {
    return JSON.stringify([room, documentId]);
}

// Audio engine exceptions may contain a private sample URL, request details or credentials.
function errorMessage(error: unknown) {
    const message = error instanceof Error ? error.message : '';
    if (/suspend|locked|audio could not start/i.test(message)) return 'Audio is unavailable. Click Run mix to enable audio again.';
    if (/sample|decode/i.test(message)) return 'A sound could not load. Check the sample names and run the code again.';
    return 'The Code editor could not play this source. Check the pattern and try Run mix again.';
}

function documentOf({ room, documentId, revision, source }: EditorDocument): EditorDocument {
    return { room, documentId, revision, source: normalizeEditorSource(source) };
}

function measuredLevels(options: EditorOptions) {
    const levels = options.meter();
    return levels && Number.isFinite(levels.peakDbfs) && Number.isFinite(levels.rmsDbfs) &&
        levels.peakDbfs >= levels.rmsDbfs ? levels : undefined;
}

export function useCodeEditorBridge(options: EditorOptions) {
    const latest = useRef(options);
    const hashCache = useRef<{ source: string; digest: Promise<string> } | null>(null);
    const history = useRef(new Map<string, HistoryEntry[]>());
    const errors = useRef<string[]>([]);
    const running = useRef<EditorDocument | null>(null);
    const [needsAudio, setNeedsAudio] = useState(false);

    useLayoutEffect(() => {
        latest.current = options;
        if (options.editorPlayback === 'idle') running.current = null;
    }, [options]);

    const recordError = (message: string) => {
        errors.current = [message, ...errors.current].slice(0, 5);
    };

    const playingRevision = (current: EditorOptions) => {
        const active = running.current;
        if (!active || current.editorPlayback !== 'playing' || active.room !== current.room ||
            active.documentId !== current.documentId || current.playingSource === null ||
            (current.playingSource !== undefined && normalizeEditorSource(current.playingSource) !== active.source)) return null;
        return active.revision;
    };

    const playback = (current: EditorOptions): EditorPlayback => ({
        editor: current.editorPlayback,
        transport: current.transport,
        runningRevision: playingRevision(current),
        audioUnlocked: current.audioUnlocked(),
    });

    const snapshot = async (): Promise<EditorSnapshot | undefined> => {
        const source = normalizeEditorSource(latest.current.source);
        if (source.length > EDITOR_SOURCE_LIMIT) return;
        if (hashCache.current?.source !== source) hashCache.current = { source, digest: editorSourceHash(source) };
        const sourceHash = await hashCache.current.digest;
        const current = latest.current;
        if (normalizeEditorSource(current.source) !== source || current.room.length > 200 || current.documentId.length > 240) return;
        return {
            room: current.room, documentId: current.documentId, revision: current.revision, source, sourceHash,
            label: current.label.slice(0, 200), view: current.view, visible: current.visible,
            bpm: current.bpm, key: current.key?.slice(0, 80) ?? null, playback: playback(current),
            errors: errors.current, undoDepth: history.current.get(historyKey(current))?.length ?? 0,
        };
    };

    const undo = (state: EditorSnapshot): EditorCommandResult => {
        const stack = history.current.get(historyKey(state));
        const top = stack?.at(-1);
        const conflict = checkEditorUndo(state, top);
        if (conflict || !stack || !top) return conflict ?? editorError('nothing_to_undo');
        const { before } = top;
        const written = latest.current.write(before.source);
        stack.pop();
        const earlier = stack.at(-1);
        if (earlier && earlier.revision === before.revision && earlier.sourceHash === before.sourceHash) {
            earlier.revision = written.revision;
        }
        return { ok: true, status: 'undone', ...written, source: before.source, sourceHash: before.sourceHash };
    };

    const execute = async (command: EditorCommand, consent: EditorConsent): Promise<EditorCommandResult> => {
        const checkAuthorization = () => {
            if (consent.expiresAt !== undefined && Date.now() >= consent.expiresAt) return editorError('browser_timeout');
            return consent.stillAuthorized() ? null : editorError('pairing_revoked');
        };
        const expired = checkAuthorization();
        if (expired) return expired;
        if (!consent.shareEditor) return editorError('editor_not_shared');
        const editing = command.action === 'apply' || command.action === 'undo';
        if (!(editing ? consent.allowEdit : consent.allowPerform)) return editorError('insufficient_scope');
        if (command.action === 'stop') {
            const current = latest.current;
            const conflict = editorStopError(current, command.target);
            if (conflict) return conflict;
            const active = current.editorPlayback !== 'idle';
            if (active) current.stop();
            running.current = null;
            return { ok: true, status: 'stopped', playback: {
                ...playback(current), editor: 'idle', runningRevision: null, transport: active ? 'idle' : current.transport,
            } };
        }

        const requested = latest.current;
        const state = await snapshot();
        if (!state) return editorError(sameDocument(requested, latest.current) ? 'editor_not_shared' : 'revision_conflict');
        const conflict = editorTargetError(state, command);
        if (conflict) return conflict;
        const checkCurrent = () => {
            const revoked = checkAuthorization();
            if (revoked) return revoked;
            const current = latest.current;
            if (!current.visible) return editorError('editor_not_visible');
            if (current.room !== state.room || current.documentId !== state.documentId) return editorError('document_changed');
            if (!sameDocument(current, state)) return editorError('revision_conflict');
            return null;
        };
        const freshness = checkCurrent();
        if (freshness) return freshness;
        if (command.action === 'undo') return undo(state);
        if (command.action === 'apply') {
            const checked = checkAssistantEdit(state.source, command.newSource);
            const newSourceHash = await editorSourceHash(command.newSource);
            if (!checked.ok || newSourceHash !== command.newSourceHash || normalizeEditorSource(command.newSource) !== command.newSource) {
                const diagnostics = checked.ok ? ['The source does not match its approved fingerprint.'] : checked.diagnostics;
                return editorError('invalid_code', undefined, diagnostics);
            }
            if (await approvalIdFor({ sessionId: consent.sessionId, ...command }, editorSourceHash) !== command.approvalId ||
                lineDiff(state.source, command.newSource).diff !== command.diff) return editorError('approval_mismatch');
            const stale = checkCurrent();
            if (stale) return stale;
            const written = latest.current.write(command.newSource);
            const key = historyKey(written);
            const stack = history.current.get(key) ?? [];
            // After a manual edit earlier undo entries are no longer reachable.
            if (checkEditorUndo(state, stack.at(-1))) stack.length = 0;
            stack.push({ before: { ...documentOf(state), sourceHash: state.sourceHash }, revision: written.revision, sourceHash: newSourceHash });
            if (stack.length > 40) stack.shift();
            history.current.set(key, stack);
            return { ok: true, status: 'applied', ...written, source: command.newSource, sourceHash: newSourceHash };
        }

        const current = latest.current;
        const checked = validateEditorCode(state.source);
        if (!checked.ok) return editorError('invalid_code', undefined, checked.diagnostics);
        const audioRequired = () => {
            setNeedsAudio(true);
            return editorError('user_action_required');
        };
        if (!current.audioUnlocked()) return audioRequired();
        if (current.editorPlayback === 'starting') return editorError('run_failed', 'The editor is already starting. Check playback before retrying.');
        if (!state.source.trim() || state.source.trim() === 'silence') return editorError('invalid_code', 'Enter a playable pattern before running the editor.');
        try {
            // Repeating Run for the same take must not restart the clock or cut a playing phrase.
            if (playingRevision(current) !== state.revision || !running.current || !sameDocument(running.current, state)) {
                // Reserve time for the PCM window and owner acknowledgement.
                const deadline = Math.min(Date.now() + 5_000, consent.expiresAt ?? Infinity);
                let pending = true;
                const allowed = () => pending && Date.now() < deadline && checkCurrent() === null && latest.current.audioUnlocked();
                let timer: ReturnType<typeof setTimeout> | undefined;
                const timeout = new Promise<'timeout'>(resolve => {
                    timer = setTimeout(() => {
                        current.cancelStart?.(allowed);
                        resolve('timeout');
                    }, Math.max(0, deadline - Date.now()));
                });
                try {
                    const status = await Promise.race([current.run(state.source, allowed), timeout]);
                    const stale = checkCurrent();
                    if (stale) return stale;
                    if (status === 'timeout' || Date.now() >= deadline) return editorError('browser_timeout');
                    if (!latest.current.audioUnlocked()) return audioRequired();
                    if (status !== 'playing') return editorError('run_failed', 'The requested editor revision did not start.');
                    running.current = documentOf(state);
                } finally {
                    pending = false;
                    clearTimeout(timer);
                }
            }
            setNeedsAudio(false);
            // The first read attaches a lazy master tap. Keep one complete PCM window
            // from the next 1.5 seconds so a beat rest cannot hide measured output.
            let levels = measuredLevels(latest.current);
            for (let sample = 0; sample < 4; sample++) {
                await new Promise<void>((resolve) => setTimeout(resolve, 375));
                const stale = checkCurrent();
                if (stale) return stale;
                if (!latest.current.audioUnlocked()) return audioRequired();
                if (playingRevision(latest.current) !== state.revision) {
                    return editorError('run_failed', 'Editor playback was interrupted.');
                }
                const reading = measuredLevels(latest.current);
                if (reading && (!levels || reading.rmsDbfs > levels.rmsDbfs)) levels = reading;
            }
            return { ok: true, status: 'running', playback: playback(latest.current), levels: levels ?? null, heard: 'unknown' };
        } catch (error) {
            const stale = checkCurrent();
            if (stale) return stale;
            const message = errorMessage(error);
            recordError(message);
            return editorError('run_failed', message);
        }
    };

    const runFromEditor = async (source: string) => {
        const current = latest.current;
        setNeedsAudio(false);
        try {
            const status = await current.run(source);
            if (status === 'playing') {
                running.current = normalizeEditorSource(source) === normalizeEditorSource(current.source) ? documentOf(current) : null;
            }
        } catch (error) {
            const message = errorMessage(error);
            recordError(message);
            throw new Error(message);
        }
    };

    const undoFromPanel = async (applied: Pick<EditorSnapshot, 'room' | 'documentId' | 'revision' | 'sourceHash'>) => {
        const state = await snapshot();
        if (!state?.visible || !latest.current.visible) return editorError('editor_not_visible');
        if (state.room !== applied.room || state.documentId !== applied.documentId) return editorError('document_changed');
        if (!sameDocument(latest.current, state) || state.revision !== applied.revision || state.sourceHash !== applied.sourceHash) {
            return editorError('undo_conflict');
        }
        return undo(state);
    };

    return { snapshot, execute, runFromEditor, undoFromPanel, needsAudio, lastError: () => errors.current[0] };
}

export type CodeEditorBridge = ReturnType<typeof useCodeEditorBridge>;
