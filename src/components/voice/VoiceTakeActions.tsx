'use client';

import { useState } from 'react';
import type { useVoiceTakeEditor } from '@/hooks/useVoiceTakeEditor';
import type { TakeOperation } from '@/lib/voice-synthesizer/takeEdits';
import styles from '../VoiceLab.module.css';

const edits: [TakeOperation, string][] = [['trim', 'Trim'], ['split', 'Split'], ['fade-in', 'Fade in'], ['fade-out', 'Fade out'], ['normalize', 'Normalize']];

export function VoiceTakeActions({ editor, cursorSeconds, onError }: {
    editor: ReturnType<typeof useVoiceTakeEditor>; cursorSeconds: number; onError: (message: string) => void;
}) {
    const [pending, setPending] = useState(false);
    const run = async (operation: () => Promise<void>) => {
        if (pending) return;
        setPending(true);
        try { await operation(); }
        catch (err) { onError(err instanceof Error ? err.message : 'That edit did not work.'); }
        finally { setPending(false); }
    };
    const locked = pending || !editor.ready || editor.busy;
    return <div role="group" aria-label="Take edits" className={styles.edisonToolbar}>
        {edits.map(([op, label]) => <button type="button" className={styles.btnSecondaryAction} key={op}
            disabled={locked || !editor.selectedClip || (op === 'trim' && !editor.selection)}
            title={op === 'trim' && !editor.selection ? 'First choose a time range on the waveform' : undefined}
            onClick={() => void run(() => editor.applyEdit(op, cursorSeconds))}>{label}</button>)}
        {(['undo', 'redo'] as const).map(op => <button type="button" key={op} className={styles.btnSecondaryAction}
            disabled={locked || !editor.doc[op].length} onClick={() => void run(() => editor.history(op))}>
            {op === 'undo' ? 'Undo edit' : 'Redo edit'}</button>)}
    </div>;
}
