import type { CodingDocument } from '@/lib/music-agent/codingContract';
import type { TrackMap } from '@/lib/music/genreTemplates';
import type { InstrumentType } from '@/types/sonic';
import { checkAssistantEdit, editorSourceHash, validateEditorCode } from './editorBridge';

export type CodingEditorDocument = CodingDocument & {
    selectedStem?: InstrumentType;
    lastError?: string;
    bpm?: number;
    musicalKey?: string;
    playing?: boolean;
    applyInWorkspace?: boolean;
};

type DocumentState = Omit<CodingEditorDocument, 'sourceHash'>;
export type CodingEditorBinding = {
    read(): DocumentState;
    write(source: string, bpm?: number, tracks?: TrackMap): void | (() => void);
    unlock(fromGesture: boolean): Promise<boolean>;
    audition(source: string, bpm: number | undefined, current: () => boolean): Promise<boolean>;
    updatePlaying?(source: string, bpm: number | undefined, current: () => boolean): Promise<void>;
    stop(): void;
    transport?(action: 'start' | 'stop'): void;
};

export function createCodingEditorAdapter(binding: () => CodingEditorBinding) {
    let ticket = 0;
    let undoEntry: { before: CodingEditorDocument; after: CodingEditorDocument; restore?: () => void } | undefined;
    const isCurrent = (base: DocumentState) => {
        const live = binding().read();
        return base.documentId === live.documentId && base.revision === live.revision && base.source === live.source
            && base.applyInWorkspace === live.applyInWorkspace;
    };
    const requireCurrent = (base: DocumentState) => {
        if (!isCurrent(base)) throw new Error('The open code changed. Retry against the current draft.');
    };
    const snapshot = async (): Promise<CodingEditorDocument> => {
        const document = binding().read();
        const sourceHash = await editorSourceHash(document.source);
        requireCurrent(document);
        return { ...document, sourceHash };
    };
    const apply = async (base: CodingEditorDocument, source: string, bpm?: number, tracks?: TrackMap, signal?: AbortSignal) => {
        requireCurrent(base);
        const checked = checkAssistantEdit(base.source, source);
        if (!checked.ok) throw new Error(checked.diagnostics.join(' '));
        const sourceHash = await editorSourceHash(source);
        signal?.throwIfAborted();
        requireCurrent(base);
        const restore = binding().write(source, bpm, tracks);
        const after = { ...binding().read(), sourceHash };
        if (after.source !== source) throw new Error('The editor could not apply this revision.');
        undoEntry = { before: base, after, restore: typeof restore === 'function' ? restore : undefined };
        return after;
    };
    const play = async (base: CodingEditorDocument, source: string, bpm?: number, fromGesture = false) => {
        requireCurrent(base);
        const checked = validateEditorCode(source);
        if (!checked.ok) throw new Error(checked.diagnostics.join(' '));
        const id = ++ticket;
        if (!await binding().unlock(fromGesture)) return false;
        requireCurrent(base);
        if (ticket !== id) return false;
        return binding().audition(source, bpm, () => ticket === id && isCurrent(base));
    };
    const undo = (applied: CodingEditorDocument) => {
        requireCurrent(applied);
        if (!undoEntry || !isCurrent(undoEntry.after) || undoEntry.after.sourceHash !== applied.sourceHash) {
            throw new Error('This edit can no longer be undone from chat.');
        }
        const { before, restore } = undoEntry;
        if (restore) restore();
        else binding().write(before.source, before.bpm);
        undoEntry = undefined;
        return { ...binding().read(), sourceHash: before.sourceHash };
    };
    const updatePlaying = async (base: CodingEditorDocument) => {
        if (!isCurrent(base)) return;
        const id = ++ticket;
        await binding().updatePlaying?.(base.source, base.bpm, () => ticket === id && isCurrent(base));
    };
    const stop = () => { ticket++; binding().stop(); };
    const transport = (action: 'start' | 'stop') => {
        const dispatch = binding().transport;
        if (!dispatch) return false;
        ticket++;
        dispatch(action);
        return true;
    };
    return { snapshot, isCurrent, apply, play, undo, updatePlaying, stop, transport };
}

export type CodingEditorAdapter = ReturnType<typeof createCodingEditorAdapter>;
