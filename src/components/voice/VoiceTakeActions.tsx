'use client';

import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import type { ArrangementState } from '@/types/sonic';
import type { useVoiceTakeEditor } from '@/hooks/useVoiceTakeEditor';
import type { TakeOperation } from '@/lib/voice-synthesizer/takeEdits';
import { exportVoiceBundle, getVoiceDrafts, parseVoiceBundle, putVoiceDrafts } from '@/lib/voice-synthesizer/voiceProject';
import { downloadBlob } from '@/lib/voice-synthesizer/audioExport';
import styles from '../VoiceLab.module.css';

interface Props {
    editor: ReturnType<typeof useVoiceTakeEditor>;
    projectId: string;
    cursorSeconds: number;
    getArrangement?: () => ArrangementState;
    onRestoreArrangement?: (arrangement: ArrangementState) => void;
    drafts: unknown;
    validateDrafts?: (drafts: unknown) => unknown;
    restoreDrafts?: (drafts: unknown) => void;
    onClearSamples: () => void;
    onNotice: (message: string) => void;
    onError: (message: string) => void;
}
const edits: [TakeOperation, string][] = [['trim', 'Trim'], ['split', 'Split'], ['fade-in', 'Fade in'], ['fade-out', 'Fade out'], ['normalize', 'Normalize']];

export function VoiceTakeActions({ editor, projectId, cursorSeconds, getArrangement, onRestoreArrangement,
    drafts, validateDrafts, restoreDrafts, onClearSamples, onNotice, onError }: Props) {
    const fileInput = useRef<HTMLInputElement>(null);
    const [pending, setPending] = useState(false);
    const [draftProject, setDraftProject] = useState<string | null>(null);
    const callbacks = useRef({ validateDrafts, restoreDrafts, onError });
    useEffect(() => { callbacks.current = { validateDrafts, restoreDrafts, onError }; }, [validateDrafts, restoreDrafts, onError]);
    useEffect(() => {
        let cancelled = false;
        void getVoiceDrafts(projectId).then(saved => {
            if (cancelled) return;
            if (saved !== undefined) {
                const normalized = callbacks.current.validateDrafts ? callbacks.current.validateDrafts(saved) : saved;
                callbacks.current.restoreDrafts?.(normalized);
            }
            setDraftProject(projectId);
        }).catch(err => { if (!cancelled) callbacks.current.onError(err.message); });
        return () => { cancelled = true; };
    }, [projectId]);
    useEffect(() => {
        if (draftProject !== projectId || drafts === undefined) return;
        void putVoiceDrafts(projectId, drafts).catch(err => callbacks.current.onError(err.message));
    }, [draftProject, drafts, projectId]);

    const run = async (operation: () => Promise<void>) => {
        if (pending) return;
        setPending(true);
        try { await operation(); }
        catch (err) { onError(err instanceof Error ? err.message : 'Voice project operation failed.'); }
        finally { setPending(false); }
    };
    const importFile = async (event: ChangeEvent<HTMLInputElement>) => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (!file || !onRestoreArrangement) return;
        await run(async () => {
            const bundle = await parseVoiceBundle(file);
            const settings = bundle.drafts !== undefined && validateDrafts ? validateDrafts(bundle.drafts) : bundle.drafts;
            await editor.mutate(async before => ({ next: { ...bundle.document, revision: before.revision + 1 }, media: bundle.media, drafts: settings }));
            onClearSamples();
            if (settings !== undefined) restoreDrafts?.(settings);
            onRestoreArrangement(bundle.arrangement);
            onNotice('Restored takes, edits and Arrange placements.');
        });
    };
    const locked = pending || !editor.ready || editor.busy;
    return <div role="group" aria-label="Take edits and portable project" className={styles.edisonToolbar}>
        {edits.map(([op, label]) => <button type="button" className={styles.btnSecondaryAction} key={op}
            disabled={locked || !editor.selectedClip || (op === 'trim' && !editor.selection)}
            onClick={() => void run(() => editor.applyEdit(op, cursorSeconds))}>{label}</button>)}
        {(['undo', 'redo'] as const).map(op => <button type="button" key={op} className={styles.btnSecondaryAction}
            disabled={locked || !editor.doc[op].length} onClick={() => void run(() => editor.history(op))}>
            {op === 'undo' ? 'Undo edit' : 'Redo edit'}</button>)}
        {getArrangement && <button type="button" className={styles.btnSecondaryAction} disabled={locked}
            onClick={() => void run(async () => {
                const file = await exportVoiceBundle(projectId, editor.doc, getArrangement(), drafts);
                downloadBlob(file, 'voice-lab.voiceproj');
            })}>Save portable project</button>}
        {onRestoreArrangement && <>
            <button type="button" className={styles.btnSecondaryAction} disabled={locked}
                onClick={() => fileInput.current?.click()}>Open portable project</button>
            <input type="file" ref={fileInput} hidden accept=".voiceproj" aria-label="Open portable Voice project file" onChange={importFile}/>
        </>}
    </div>;
}
