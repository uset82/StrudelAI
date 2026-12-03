import { useRef, useState, type ChangeEvent } from 'react';
import type { SsnnLabSession, SsnnLabSessionSource } from '@/lib/studio/ssnnSessionFile';
import type { SSNNState } from '@/types/ssnn';

type FileKind = 'session' | 'preset';
type FileNotice = { kind: 'success' | 'error'; message: string };

interface SsnnLabFileActions {
    readSession: () => SsnnLabSessionSource;
    restoreSession: (value: SsnnLabSession) => void;
    readPreset: () => SSNNState;
    restorePreset: (value: SSNNState) => void;
    duplicatePreset: () => void;
}

function downloadDocument(name: string, extension: string, json: string) {
    const stem = name.trim().replace(/[^\p{L}\p{N}_. -]/gu, '').replace(/[ .]+/g, '-').replace(/^-+|-+$/g, '');
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${stem.slice(0, 80) || 'strudelai'}.${extension}.json`;
    document.body.appendChild(link);
    try {
        link.click();
    } finally {
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    }
}

export function useSsnnLabFiles(actions: SsnnLabFileActions) {
    const fileInput = useRef<HTMLInputElement>(null);
    const fileKind = useRef<FileKind>('session');
    const openRequest = useRef(0);
    const [notice, setNotice] = useState<FileNotice | null>(null);
    const reportError = (error: unknown) => {
        setNotice({ kind: 'error', message: error instanceof Error ? error.message : 'The file operation failed.' });
    };

    const open = (kind: FileKind) => {
        if (!fileInput.current) return;
        fileKind.current = kind;
        openRequest.current += 1;
        setNotice(null);
        fileInput.current.value = '';
        fileInput.current.click();
    };

    const onChange = async (event: ChangeEvent<HTMLInputElement>) => {
        const input = event.currentTarget;
        const file = input.files?.[0];
        input.value = '';
        if (!file) return;
        const kind = fileKind.current;
        const request = ++openRequest.current;
        try {
            const model = await import('@/lib/studio/ssnnSessionFile');
            if (file.size > model.SSNN_LAB_FILE_LIMIT) throw new Error('Choose a session or preset file no larger than 2 MB.');
            const text = await file.text();
            if (openRequest.current !== request) return;
            if (kind === 'session') {
                const session = model.parseSsnnLabSession(text);
                actions.restoreSession(session);
                setNotice({ kind: 'success', message: `Opened session “${session.name}”.` });
            } else {
                const preset = model.parseSsnnLabPreset(text);
                actions.restorePreset(preset);
                setNotice({ kind: 'success', message: `Opened SSNN preset “${preset.presetName}”.` });
            }
        } catch (error) {
            if (openRequest.current === request) reportError(error);
        }
    };

    const saveSession = async () => {
        const session = actions.readSession();
        try {
            const { writeSsnnLabSession } = await import('@/lib/studio/ssnnSessionFile');
            downloadDocument(session.name, 'strudel-session', writeSsnnLabSession(session));
            setNotice({ kind: 'success', message: 'Session file saved.' });
        } catch (error) {
            reportError(error);
        }
    };

    const savePreset = async () => {
        const preset = actions.readPreset();
        try {
            const { writeSsnnLabPreset } = await import('@/lib/studio/ssnnSessionFile');
            downloadDocument(preset.presetName, 'strudel-ssnn', writeSsnnLabPreset(preset));
            setNotice({ kind: 'success', message: 'SSNN preset file saved.' });
        } catch (error) {
            reportError(error);
        }
    };

    return {
        openSession: () => open('session'), saveSession,
        openPreset: () => open('preset'), savePreset,
        duplicatePreset: actions.duplicatePreset,
        notice,
        fileInputProps: { ref: fileInput, type: 'file' as const, accept: '.json,application/json', onChange },
    };
}
