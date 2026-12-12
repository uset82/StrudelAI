import type { CodingContext, CodingResponse } from '@/lib/music-agent/codingContract';
import { TrackMapSchema } from '@/lib/music-agent/types';
import { buildDisplayCode } from '@/lib/music-agent/soundDesign';
import type { TrackMap } from '@/lib/music/genreTemplates';
import type { CodingEditorAdapter, CodingEditorDocument } from './codingEditorAdapter';
import { checkAssistantEdit } from './editorBridge';

// Check the wire response before any code can be applied to the live workspace.
export function isCodingReply(data: unknown): data is CodingResponse {
    if (!data || typeof data !== 'object') return false;
    const value = data as Record<string, unknown>;
    if (value.type === 'chat') return (value.author === 'studio' || value.author === 'openrouter')
        && typeof value.message === 'string' && (value.retry === undefined || value.retry === true)
        && (value.builtInAvailable === undefined || value.builtInAvailable === true);
    if (typeof value.thought !== 'string' || (value.disposition !== 'play' && value.disposition !== 'draft')) return false;
    const validTempo = typeof value.bpm === 'number' && Number.isInteger(value.bpm) && value.bpm >= 40 && value.bpm <= 240;
    if (value.type === 'code_proposal') return value.author === 'openrouter' && typeof value.source === 'string'
        && (value.bpm === undefined || validTempo);
    return value.type === 'update_tracks' && (value.author === 'openrouter' || value.author === 'builtin')
        && validTempo && TrackMapSchema.strict().safeParse(value.tracks).success;
}

export type CodingReview = {
    source: string;
    original: string;
    message: string;
    author: 'openrouter' | 'builtin';
    status: 'draft' | 'playing' | 'applied' | 'stale' | 'locked';
    previewing: boolean;
    canUndo: boolean;
    workspace?: boolean;
    problem?: string;
};
export const CODING_REQUEST_LIMIT_MS = 16_000;
export type CodingFailure = { message: string; builtInAvailable: boolean; requireChange?: true };
type ChatView = { review: CodingReview | null; failure: CodingFailure | null };
type Resend = (action?: 'builtin') => Promise<void>;
type Draft = {
    editor: CodingEditorAdapter;
    base: CodingEditorDocument;
    applied?: CodingEditorDocument;
    bpm?: number;
    tracks?: TrackMap;
    retry: Resend;
    projectTracks?: (tracks: TrackMap, bpm?: number) => () => void;
    undoTracks?: () => void;
};
const staleMessage = 'The editor changed. Regenerate this draft against the current source.';

/** One conversation per mounted studio. */
export class CodingConversation {
    private history: CodingContext['history'] = [];
    private state: ChatView = { review: null, failure: null };
    private readonly listeners = new Set<() => void>();
    private draft?: Draft;
    private retry?: Resend;
    private lastRequestError?: string;
    private busy = false;
    subscribe = (listener: () => void) => {
        this.listeners.add(listener);
        return () => { this.listeners.delete(listener); };
    };
    snapshot = () => this.state;
    private show(change: Partial<ChatView>) {
        this.state = { ...this.state, ...change };
        this.listeners.forEach(listener => listener());
    }
    private update(review: Partial<CodingReview>) {
        if (this.state.review) this.show({ review: { ...this.state.review, ...review } });
    }
    remember(prompt: string, answer: string) {
        this.history.push({ role: 'user', content: prompt.slice(0, 2048) }, { role: 'assistant', content: answer.slice(0, 2048) });
        this.history = this.history.slice(-12);
    }
    context(doc: CodingEditorDocument | undefined, action?: 'builtin'): CodingContext {
        const pending = this.draft;
        const review = this.state.review;
        return {
            document: doc ? { documentId: doc.documentId, revision: doc.revision, sourceHash: doc.sourceHash,
                source: doc.source, selection: doc.selection } : undefined,
            selectedStem: doc?.selectedStem, lastPlaybackError: doc?.lastError?.slice(0, 500),
            lastRequestError: this.lastRequestError, history: [...this.history], action,
            pendingDraft: pending && doc && review && !pending.applied && review.status !== 'stale'
                && pending.base.documentId === doc.documentId && pending.base.revision === doc.revision
                && pending.base.sourceHash === doc.sourceHash
                ? { source: review.source, bpm: pending.bpm } : undefined,
        };
    }
    clearFailure() { this.retry = undefined; if (this.state.failure) this.show({ failure: null }); }
    failed(message: string, retry: Resend, builtInAvailable = false, requireChange = false) {
        this.retry = retry;
        this.lastRequestError = message.slice(0, 500);
        this.show({ failure: { message, builtInAvailable, ...(requireChange && { requireChange: true }) } });
    }
    retryRequest = () => this.state.failure?.requireChange ? undefined : this.retry?.();
    tryBuiltIn = () => this.state.failure?.builtInAvailable ? this.retry?.('builtin') : undefined;
    stopped() {
        const review = this.state.review;
        if (review?.previewing || review?.status === 'playing') {
            this.update({ previewing: false, status: review.canUndo ? 'applied' : 'draft' });
        }
    }
    discard = () => {
        if (this.state.review?.previewing) this.draft?.editor.stop();
        this.draft = undefined;
        this.show({ review: null });
    };
    async receive(prompt: string, reply: CodingResponse, base: CodingEditorDocument | undefined,
        editor: CodingEditorAdapter, retry: Resend, log: (message: string) => void,
        projectTracks?: Draft['projectTracks'], signal?: AbortSignal) {
        if (signal?.aborted) return;
        this.clearFailure();
        if (base && !editor.isCurrent(base)) {
            log(staleMessage);
            this.failed(staleMessage, retry);
            return;
        }
        if (reply.type === 'chat') {
            log(reply.author === 'openrouter' ? 'OpenRouter · ' + reply.message : reply.message);
            if (reply.retry) this.failed(reply.message, retry, reply.builtInAvailable, base?.applyInWorkspace);
            else this.lastRequestError = undefined;
            this.remember(prompt, reply.message);
            return;
        }
        if (!base) { this.failed('Open the studio editor and retry to review this code.', retry); return; }
        if (reply.type === 'code_proposal' && (reply.documentId !== base.documentId
            || reply.baseRevision !== base.revision || reply.sourceHash !== base.sourceHash)) {
            this.failed(staleMessage, retry);
            return;
        }
        const source = reply.type === 'code_proposal' ? reply.source : buildDisplayCode(reply.tracks, { bpm: reply.bpm });
        const validation = checkAssistantEdit(base.source, source);
        if (!validation.ok) {
            const message = 'The proposed code failed editor validation: ' + validation.diagnostics.join(' ');
            this.failed(message, retry, false, base.applyInWorkspace);
            log(message);
            return;
        }
        if (this.state.review?.previewing) this.draft?.editor.stop();
        const draft: Draft = { editor, base, bpm: reply.bpm, retry, projectTracks,
            tracks: reply.type === 'update_tracks' ? reply.tracks : undefined };
        const author = reply.author === 'builtin' ? 'Built-in generator · ' : 'OpenRouter · ';
        if (base.applyInWorkspace) {
            try {
                draft.applied = await editor.apply(base, source, draft.bpm, draft.tracks, signal);
            } catch (error) {
                if (signal?.aborted) return;
                const message = editor.isCurrent(base) && error instanceof Error ? error.message : staleMessage;
                this.failed(message, retry);
                log(message);
                return;
            }
            if (draft.tracks) draft.undoTracks = projectTracks?.(draft.tracks, draft.bpm);
            this.draft = draft;
            this.lastRequestError = undefined;
            this.show({ review: { source, original: base.source, message: reply.thought, author: reply.author,
                status: 'applied', previewing: false, canUndo: true, workspace: true } });
            this.remember(prompt, reply.thought);
            log(author + reply.thought);
            void editor.updatePlaying(draft.applied).catch(error => {
                if (this.draft !== draft || !draft.applied || !editor.isCurrent(draft.applied)) return;
                const detail = error instanceof Error ? error.message : 'Press Run mix to try again.';
                this.update({ problem: 'The editor was updated. Playback could not be updated. ' + detail });
            });
            return;
        }
        this.draft = draft;
        this.lastRequestError = undefined;
        this.show({ review: { source, original: base.source, message: reply.thought, author: reply.author,
            status: 'draft', previewing: false, canUndo: false } });
        this.remember(prompt, reply.thought);
        log(author + reply.thought);
        if (reply.disposition === 'play') await this.perform('play', false, signal);
    }
    private async perform(action: 'preview' | 'apply' | 'play' | 'undo', fromGesture = true, signal?: AbortSignal) {
        const draft = this.draft, review = this.state.review;
        if (!draft || !review || this.busy) return;
        if (action === 'preview' && review.previewing) {
            draft.editor.stop();
            this.update({ previewing: false });
            return;
        }
        const stale = () => {
            this.update({ status: 'stale', previewing: false, canUndo: false, problem: staleMessage });
            this.failed(staleMessage, draft.retry);
        };
        if (!draft.editor.isCurrent(draft.applied ?? draft.base)) { stale(); return; }
        this.busy = true;
        try {
            if (action === 'undo' && draft.applied) {
                if (review.status === 'playing' || review.previewing) draft.editor.stop();
                const restored = draft.editor.undo(draft.applied);
                draft.undoTracks?.();
                if (this.draft === draft) this.discard();
                if (review.workspace) void draft.editor.updatePlaying(restored).catch(error => {
                    if (draft.editor.isCurrent(restored)) this.failed(
                        error instanceof Error ? error.message : 'Press Run mix to hear the restored code.', draft.retry);
                });
                return;
            }
            if (draft.applied && action === 'play') {
                const playing = await draft.editor.play(draft.applied, review.source, draft.bpm, fromGesture);
                if (this.draft === draft) this.update({ status: playing ? 'playing' : 'applied',
                    problem: playing ? undefined : 'Click Play to enable audio.' });
                return;
            }
            if (draft.applied || action === 'undo') return;
            if (action === 'preview' || (action === 'play' && !review.previewing)) {
                const playing = await draft.editor.play(draft.base, review.source, draft.bpm, fromGesture);
                if (this.draft !== draft || signal?.aborted) {
                    if (playing) draft.editor.stop();
                    return;
                }
                if (!draft.editor.isCurrent(draft.base)) { if (playing) draft.editor.stop(); stale(); return; }
                if (!playing) { this.update({ status: 'locked', problem: 'Click Play to enable audio.' }); return; }
                if (action === 'preview') { this.update({ status: 'draft', previewing: true, problem: undefined }); return; }
            }
            if (action === 'apply' && review.previewing) draft.editor.stop();
            if (signal?.aborted) return;
            draft.applied = await draft.editor.apply(draft.base, review.source, draft.bpm, draft.tracks);
            if (draft.tracks) draft.undoTracks = draft.projectTracks?.(draft.tracks, draft.bpm);
            if (this.draft === draft) this.update({ status: action === 'play' ? 'playing' : 'applied',
                canUndo: true, previewing: false, problem: undefined });
        } catch (error) {
            if (this.draft !== draft) return;
            if (!draft.editor.isCurrent(draft.applied ?? draft.base)) stale();
            else this.update({ problem: error instanceof Error ? error.message : 'The editor could not complete that action.' });
        } finally { this.busy = false; }
    }
    preview = () => this.perform('preview');
    apply = () => this.perform('apply');
    play = () => this.perform('play');
    undo = () => this.perform('undo');
}
