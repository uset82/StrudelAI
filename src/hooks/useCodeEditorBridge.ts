import { useLayoutEffect, useRef, useState } from 'react';
import {
    EDITOR_SOURCE_LIMIT, approvalIdFor, checkAssistantEdit, checkEditorUndo, editorError,
    editorSourceHash, editorTargetError, lineDiff, normalizeEditorSource, validateEditorCode,
    type EditorCommand, type EditorCommandResult, type EditorPlayback, type EditorSnapshot,
} from '@/lib/studio/editorBridge';

type EditorDocument = Pick<EditorSnapshot, 'room' | 'documentId' | 'source' | 'revision'>;
type EditorWrite = Omit<EditorDocument, 'source'>;
type EditorOptions = EditorDocument & Pick<EditorSnapshot, 'label' | 'view' | 'visible' | 'bpm' | 'key'> & {
    editorPlayback: EditorPlayback['editor'];
    transport: EditorPlayback['transport'];
    audioUnlocked: () => boolean;
    write: (source: string) => EditorWrite;
    run: (source: string, authorized?: () => boolean) => Promise<'playing' | 'idle' | 'superseded'>;
    stop: () => void;
    meter: () => { peakDbfs: number; rmsDbfs: number } | undefined;
};

type EditorConsent = {
    sessionId: string;
    shareEditor: boolean;
    allowEdit: boolean;
    allowPerform: boolean;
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

function errorMessage(error: unknown) {
    return error instanceof Error ? error.message.slice(0, 500) : 'The Code editor could not play this source.';
}

export function useCodeEditorBridge(options: EditorOptions) {
    const latest = useRef(options);
    const hashCache = useRef<{ source: string; digest: Promise<string> } | null>(null);
    const history = useRef(new Map<string, HistoryEntry[]>());
    const errors = useRef<string[]>([]);
    const runningRevision = useRef<number | null>(null);
    const [needsAudio, setNeedsAudio] = useState(false);

    useLayoutEffect(() => {
        latest.current = options;
        if (options.editorPlayback === 'idle') runningRevision.current = null;
    }, [options]);

    const recordError = (message: string) => {
        errors.current = [message, ...errors.current].slice(0, 5);
    };

    const playback = (current: EditorOptions): EditorPlayback => ({
        editor: current.editorPlayback,
        transport: current.transport,
        runningRevision: current.editorPlayback === 'playing' ? runningRevision.current : null,
        audioUnlocked: current.audioUnlocked(),
    });

    const snapshot = async (): Promise<EditorSnapshot | undefined> => {
        const current = latest.current;
        const source = normalizeEditorSource(current.source);
        if (source.length > EDITOR_SOURCE_LIMIT || current.room.length > 200 || current.documentId.length > 240) return;
        if (hashCache.current?.source !== source) hashCache.current = { source, digest: editorSourceHash(source) };
        const sourceHash = await hashCache.current.digest;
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
        if (!consent.stillAuthorized()) return editorError('pairing_revoked');
        if (!consent.shareEditor) return editorError('editor_not_shared');
        const editing = command.action === 'apply' || command.action === 'undo';
        if (!(editing ? consent.allowEdit : consent.allowPerform)) return editorError('insufficient_scope');
        if (command.action === 'stop') {
            const current = latest.current;
            current.stop();
            runningRevision.current = null;
            return { ok: true, status: 'stopped', playback: { ...playback(current), editor: 'idle', runningRevision: null, transport: 'idle' } };
        }

        const state = await snapshot();
        if (!state) return editorError('editor_not_shared');
        const conflict = editorTargetError(state, command);
        if (conflict) return conflict;
        const checkCurrent = () => {
            if (!consent.stillAuthorized()) return editorError('pairing_revoked');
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
            stack.push({ before: state, revision: written.revision, sourceHash: newSourceHash });
            history.current.set(key, stack);
            return { ok: true, status: 'applied', ...written, source: command.newSource, sourceHash: newSourceHash };
        }

        const current = latest.current;
        const checked = validateEditorCode(state.source);
        if (!checked.ok) return editorError('invalid_code', undefined, checked.diagnostics);
        if (!current.audioUnlocked()) {
            setNeedsAudio(true);
            return editorError('user_action_required', 'Click Run mix in the Code editor once to enable audio.');
        }
        try {
            const status = await current.run(state.source, () => checkCurrent() === null && latest.current.audioUnlocked());
            if (status !== 'playing') return checkCurrent() ?? editorError('run_failed', 'The requested editor revision did not start.');
            runningRevision.current = state.revision;
            setNeedsAudio(false);
            // The first read attaches a lazy master tap. Keep one complete PCM window
            // from the next 1.5 seconds so a beat rest cannot hide measured output.
            let levels = latest.current.meter();
            for (let sample = 0; sample < 4; sample++) {
                await new Promise<void>((resolve) => setTimeout(resolve, 375));
                const reading = latest.current.meter();
                if (reading && (!levels || reading.rmsDbfs > levels.rmsDbfs)) levels = reading;
            }
            const after = latest.current;
            if (after.editorPlayback !== 'playing' || runningRevision.current !== state.revision) {
                return editorError('run_failed', 'Editor playback was interrupted.');
            }
            return { ok: true, status: 'running', playback: playback(after), levels: levels ?? null, heard: 'unknown' };
        } catch (error) {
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
                runningRevision.current = normalizeEditorSource(source) === normalizeEditorSource(current.source) ? current.revision : null;
            }
        } catch (error) {
            recordError(errorMessage(error));
            throw error;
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
