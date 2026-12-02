'use client';

import { useEffect, useRef, useState, type RefObject } from 'react';
import type { EditorView } from '@codemirror/view';
import { SCORE_STEMS, printWorkstationScore, readWorkstationScore } from '@/lib/audio/workstationScore';
import { checkWorkstationCodeSandbox } from '@/lib/audio/workstationMasterBus';
import { useWorkstationStore } from '@/store/useWorkstationStore';
import { inspectStrudel } from './strudelCodeAssist';
import styles from './TurntableOledScreen.module.css';

interface Suggestion { source: string; from: number; to: number; insert: string }

export function OledCodeAssistant({ editorRef, onClose }: { editorRef: RefObject<EditorView | null>; onClose: () => void }) {
    const [prompt, setPrompt] = useState('');
    const [message, setMessage] = useState('');
    const [pending, setPending] = useState(false);
    const [proposal, setProposal] = useState<Suggestion | null>(null);
    const request = useRef<AbortController | null>(null);
    const input = useRef<HTMLInputElement>(null);
    const code = useWorkstationStore(state => state.code);
    useEffect(() => {
        input.current?.focus();
        return () => request.current?.abort();
    }, []);

    async function generate(mode: 'generate' | 'complete') {
        const editor = editorRef.current;
        if (!editor || (mode === 'generate' && !prompt.trim())) return;
        request.current?.abort();
        const controller = new AbortController();
        request.current = controller;
        const source = editor.state.doc.toString();
        const selection = editor.state.selection.main;
        const portion = source.slice(selection.from, selection.to);
        const score = readWorkstationScore(portion || source);
        setPending(true);
        setMessage('Generating…');
        setProposal(null);
        const timer = window.setTimeout(() => controller.abort(), 90_000);
        try {
            const { bpm, musicalKey } = useWorkstationStore.getState();
            const completing = mode === 'complete';
            const response = await fetch(completing ? '/api/complete' : '/api/agent', {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
                body: JSON.stringify(completing ? { code: source, cursorPosition: selection.from }
                    : { prompt: prompt.trim(), currentCode: portion || source, currentState: { bpm, scale: musicalKey, tracks: score.tracks }, frequencyData: null }),
            });
            if (!response.ok) throw new Error('The code assistant is unavailable. Local completions are ready in the editor.');
            const data = await response.json();
            let insert: string;
            if (completing) insert = typeof data.completion === 'string' ? data.completion : '';
            else if (data.type === 'code' && typeof data.code === 'string') insert = data.code;
            else if (data.type === 'update_tracks' && data.tracks) {
                const next = { ...score.tracks };
                let changed = false;
                for (const stem of SCORE_STEMS) {
                    if (typeof data.tracks[stem] === 'string' && data.tracks[stem].trim()) {
                        next[stem] = data.tracks[stem];
                        changed = true;
                    }
                }
                insert = changed ? printWorkstationScore(next, score.customCode) : '';
            } else insert = '';
            if (!insert.trim()) throw new Error(typeof data.message === 'string' ? data.message : 'No suggestion returned. Try a more specific music request.');
            const from = completing || portion ? selection.from : 0;
            const to = completing || portion ? selection.to : source.length;
            const nextSource = source.slice(0, from) + insert + source.slice(to);
            const checked = checkWorkstationCodeSandbox(nextSource);
            if (!checked.ok) throw new Error(checked.error);
            const issue = inspectStrudel(nextSource)[0];
            if (issue) throw new Error('Suggestion needs revision: ' + issue.message);
            if (request.current !== controller) return;
            setProposal({ source, from, to, insert });
            setMessage(completing ? 'Suggested completion' : portion ? 'Suggested replacement for selection' : 'Suggested score');
        } catch (error) {
            if (request.current === controller) setMessage(controller.signal.aborted ? 'Request timed out. Try again.' : error instanceof Error ? error.message : 'Could not generate code.');
        } finally {
            window.clearTimeout(timer);
            if (request.current === controller) setPending(false);
        }
    }

    const apply = () => {
        const editor = editorRef.current;
        if (!editor || !proposal || editor.state.doc.toString() !== proposal.source) return;
        editor.dispatch({ changes: { from: proposal.from, to: proposal.to, insert: proposal.insert }, userEvent: 'input.apply' });
        onClose();
        editor.focus();
    };

    return <div className={styles.assistant} role="region" aria-label="Strudel code assistant">
        <form onSubmit={e => { e.preventDefault(); void generate('generate'); }}>
            <input ref={input} value={prompt} onChange={e => setPrompt(e.target.value)} placeholder="Add a syncopated bass line…" aria-label="Describe the Strudel code to generate"/>
            <button type="submit" disabled={!prompt.trim() || pending}>Generate</button>
            <button type="button" disabled={!code.trim() || pending} onClick={() => void generate('complete')}>Complete at cursor</button>
            <button type="button" onClick={onClose}>Close</button>
        </form>
        {message && <span role="status">{proposal && proposal.source !== code ? 'Code changed. Generate a new suggestion.' : message}</span>}
        {proposal && <><pre aria-label="Suggested Strudel code">{proposal.insert}</pre><div>
            <button type="button" disabled={proposal.source !== code} onClick={apply}>Apply to editor</button>
            <button type="button" onClick={() => { setProposal(null); setMessage(''); }}>Discard</button>
        </div></>}
    </div>;
}
