'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { audioBufferToWav, decodeVoiceClip } from '@/lib/voice-synthesizer/audioExport';
import { editVoiceTake, renderTakeChannel, takeDuration, type SpeechProvenance, type TakeOperation, type TakeSelection, type VoiceTake } from '@/lib/voice-synthesizer/takeEdits';
import { commitCatalog, emptyDocument, getVoiceMedia, loadVoiceDocument, saveVoiceDocument, stepHistory, type VoiceDocument } from '@/lib/voice-synthesizer/voiceProject';

export function useVoiceTakeEditor(project: string, active: boolean, reportError: (message: string) => void) {
    const [doc, setDoc] = useState(emptyDocument);
    const [ready, setReady] = useState(false);
    const [busy, setBusy] = useState(false);
    const [selection, setSelection] = useState<TakeSelection>(null);
    const [audio, setAudio] = useState<{ take: VoiceTake; blob: Blob; url: string } | null>(null);
    const current = useRef(doc);
    const generation = useRef(0);
    const locked = useRef(false);
    const selected = doc.catalog.takes.find(t => t.id === doc.catalog.selected);
    const selectedClip = selected && audio?.take === selected ? { ...selected, ...audio, duration: takeDuration(selected) } : null;

    useEffect(() => {
        const version = ++generation.current;
        setReady(false); setBusy(false); locked.current = false;
        current.current = emptyDocument(); setDoc(current.current);
        loadVoiceDocument(project).then(saved => {
            if (version === generation.current) {
                current.current = saved; setDoc(saved); setReady(true);
            }
        }).catch(err => { if (version === generation.current) reportError(err.message); });
        return () => { ++generation.current; };
    }, [project, reportError]);

    useEffect(() => {
        setAudio(null); setSelection(null);
        if (!selected || !ready || !active) return;
        let stopped = false;
        let url: string | undefined;
        void (async () => {
            let blob = await getVoiceMedia(project, selected.sourceId);
            if (stopped) return;
            if (selected.from || selected.to !== selected.frames || selected.envelopes.length) {
                const original = await decodeVoiceClip(blob);
                if (stopped) return;
                if (original.length !== selected.frames || original.sampleRate !== selected.sampleRate) throw Error('Take source and edit timebase differ.');
                const result = new AudioBuffer({ length: selected.to - selected.from, numberOfChannels: original.numberOfChannels, sampleRate: original.sampleRate });
                for (let i = 0; i < result.numberOfChannels; i++) result.copyToChannel(renderTakeChannel(original.getChannelData(i), selected), i);
                blob = audioBufferToWav(result);
            }
            url = URL.createObjectURL(blob);
            setAudio({ take: selected, blob, url });
        })().catch(err => { if (!stopped) reportError(err.message); });
        return () => { stopped = true; if (url) URL.revokeObjectURL(url); };
    }, [active, selected, ready, project, reportError]);

    const mutate = useCallback(async (make: (base: VoiceDocument) => Promise<{
        next: VoiceDocument; media?: Map<string, Blob>; drafts?: unknown;
    }>) => {
        if (!ready || locked.current) throw Error('Wait for the current take operation to finish.');
        const ticket = generation.current;
        const base = current.current;
        locked.current = true; setBusy(true);
        try {
            const { next, media, drafts } = await make(base);
            if (ticket !== generation.current) throw Error('The active project changed.');
            if (next === base) return;
            await saveVoiceDocument(project, base.revision, next, media, drafts);
            if (ticket !== generation.current) throw Error('The active project changed.');
            current.current = next; setDoc(next);
        } finally {
            if (ticket === generation.current) { locked.current = false; setBusy(false); }
        }
    }, [ready, project]);
    const add = (blob: Blob, source: VoiceTake['source'], name: string, speech?: SpeechProvenance, valid = () => true) =>
        mutate(async base => {
            if (base.catalog.takes.length >= 12) throw Error('Remove a take before adding more than 12.');
            const decoded = await decodeVoiceClip(blob);
            if (!valid()) throw Error('The active Voice view changed.');
            const id = crypto.randomUUID();
            const take: VoiceTake = { id, sourceId: id, name: name.slice(0, 160), source, createdAt: Date.now(), speech,
                revision: 0, from: 0, to: decoded.length, frames: decoded.length, sampleRate: decoded.sampleRate, channels: decoded.numberOfChannels, envelopes: [] };
            return { next: commitCatalog(base, { takes: [take, ...base.catalog.takes], selected: id }), media: new Map([[id, blob]]) };
        });
    const applyEdit = (op: TakeOperation, cursor: number) => mutate(async base => {
        let boost = 1;
        if (op === 'normalize') {
            if (!selectedClip) throw Error('Wait for the selected take to load.');
            const decoded = await decodeVoiceClip(selectedClip.blob);
            const start = Math.max(0, Math.round((selection?.[0] ?? 0) * decoded.sampleRate));
            const end = Math.min(decoded.length, Math.round((selection?.[1] ?? decoded.duration) * decoded.sampleRate));
            let max = 0;
            for (let ch = 0; ch < decoded.numberOfChannels; ch++) {
                const data = decoded.getChannelData(ch);
                for (let i = start; i < end; i++) max = Math.max(max, Math.abs(data[i]));
            }
            if (max < 0.00001) throw Error('The selection is silent.');
            boost = Math.pow(10, -1 / 20) / max;
        }
        return { next: commitCatalog(base, editVoiceTake(base.catalog, op, selection, cursor, boost)) };
    });
    const select = (id: string) => mutate(async base => ({ next: id === base.catalog.selected ? base : { ...base, revision: base.revision + 1, catalog: { ...base.catalog, selected: id } } }));
    const remove = (id: string) => mutate(async base => {
        const takes = base.catalog.takes.filter(t => t.id !== id);
        return { next: commitCatalog(base, { takes, selected: base.catalog.selected === id ? takes[0]?.id ?? null : base.catalog.selected }) };
    });
    const history = (key: 'undo' | 'redo') => mutate(async base => ({ next: stepHistory(base, key) }));
    return { doc, ready, busy, selectedClip, selection, setSelection, add, select, remove, history, applyEdit, mutate };
}
