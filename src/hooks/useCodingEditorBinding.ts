import { useLayoutEffect, useRef, type RefObject } from 'react';
import { EditorView } from '@codemirror/view';
import { readWorkstationScore } from '@/lib/audio/workstationScore';
import { useWorkstationStore } from '@/store/useWorkstationStore';
import { createCodingEditorAdapter, type CodingEditorAdapter, type CodingEditorBinding } from '@/lib/studio/codingEditorAdapter';
import type { TrackMap } from '@/lib/music/genreTemplates';

export function writeHomeCodingSource(source: string, bpm?: number, tracks?: TrackMap) {
    const before = useWorkstationStore.getState();
    const parsed = readWorkstationScore(source);
    if (tracks) {
        for (const stem of Object.keys(parsed.tracks) as Array<keyof typeof parsed.tracks>) {
            parsed.tracks[stem] = tracks[stem] || 'silence';
        }
        parsed.customCode = '';
    }
    useWorkstationStore.setState({ code: source, appliedCode: source, ...parsed,
        ...(bpm === undefined ? {} : { bpm }), validationError: null });
    // An OLED draft can differ from the score already sounding on the deck.
    return () => useWorkstationStore.setState({ code: before.code, appliedCode: before.appliedCode,
        bpm: before.bpm, tracks: before.tracks, customCode: before.customCode, validationError: before.validationError });
}

function selectedRange(source: string, home: boolean) {
    if (home) {
        for (const node of document.querySelectorAll<HTMLElement>('[data-testid="turntable-oled"] .cm-content')) {
            if (!node.getClientRects().length) continue;
            const editor = EditorView.findFromDOM(node);
            if (editor?.state.doc.toString() !== source) continue;
            const selection = editor.state.selection.main;
            if (!selection.empty) return { start: selection.from, end: selection.to };
        }
    } else {
        const editor = document.querySelector<HTMLTextAreaElement>('#strudel-code-editor');
        if (editor?.getClientRects().length && editor.value === source && editor.selectionStart !== editor.selectionEnd) {
            return { start: editor.selectionStart, end: editor.selectionEnd };
        }
    }
    return undefined;
}

export function useCodingEditorBinding(ref: RefObject<CodingEditorAdapter | null>, home: boolean, studio: CodingEditorBinding) {
    const homeRevision = useRef(0);
    const stopPreview = useRef<(() => void) | undefined>(undefined);
    const current = useRef<CodingEditorBinding>(studio);
    useLayoutEffect(() => useWorkstationStore.subscribe((next, previous) => {
        if (previous.code !== next.code || previous.activeTakeId !== next.activeTakeId || previous.bpm !== next.bpm) homeRevision.current++;
    }), []);
    useLayoutEffect(() => {
        current.current = {
            read() {
                if (!home) {
                    const doc = studio.read();
                    return { ...doc, selection: selectedRange(doc.source, false) };
                }
                const take = useWorkstationStore.getState();
                return {
                    documentId: 'home/' + (take.activeTakeId ?? 'workspace'), revision: homeRevision.current,
                    source: take.code, selection: selectedRange(take.code, true), selectedStem: take.selectedStem ?? undefined,
                    bpm: take.bpm, musicalKey: take.musicalKey, playing: take.isPlaying,
                    lastError: take.validationError || take.audioError || undefined,
                };
            },
            write(source, bpm, tracks) {
                if (!home) return studio.write(source, bpm, tracks);
                return writeHomeCodingSource(source, bpm, tracks);
            },
            unlock: studio.unlock,
            updatePlaying: home ? undefined : studio.updatePlaying,
            async audition(source, bpm, fresh) {
                if (!home) return studio.audition(source, bpm, fresh);
                const take = useWorkstationStore.getState();
                const bridge = take.transportBridge;
                if (!bridge?.auditionCode) throw new Error('The Home audio engine is still loading.');
                const started = await bridge.auditionCode(source, bpm, fresh);
                if (started) stopPreview.current = () => {
                    if (useWorkstationStore.getState().transportBridge !== bridge) return;
                    bridge.stop();
                    if (take.isPlaying) void bridge.play();
                };
                return started;
            },
            stop() {
                const stop = stopPreview.current;
                stopPreview.current = undefined;
                if (stop) stop(); else studio.stop();
            },
            transport(action) {
                stopPreview.current = undefined;
                if (!home) { studio.transport?.(action); return; }
                const take = useWorkstationStore.getState();
                if (action === 'stop') take.stop();
                else if (!take.isPlaying && !take.isCueing) void take.play();
            },
        };
    }, [home, studio]);
    useLayoutEffect(() => {
        const adapter = createCodingEditorAdapter(() => current.current);
        ref.current = adapter;
        return () => { ref.current = null; };
    }, [ref]);
}
