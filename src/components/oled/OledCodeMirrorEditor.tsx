'use client';

import { useEffect, useRef, type RefObject } from 'react';
import { EditorState, Compartment } from '@codemirror/state';
import { Decoration, EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, placeholder as cmPlaceholder } from '@codemirror/view';
import { autocompletion, completionKeymap, closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { linter, lintKeymap } from '@codemirror/lint';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { javascript } from '@codemirror/lang-javascript';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';
import { GROW } from '@/lib/studio/growThemeTokens';
import { useWorkstationStore } from '@/store/useWorkstationStore';
import { parseCodeStemSections } from '@/lib/studio/codeStemSections';
import { inspectStrudel, strudelCompletions } from './strudelCodeAssist';
import styles from './TurntableOledScreen.module.css';

const strudelHighlight = HighlightStyle.define([
    { tag: t.comment, color: '#6f8a72', fontStyle: 'italic' },
    { tag: t.string, color: '#cfe59b' },
    { tag: [t.number, t.bool], color: '#f2be72' },
    { tag: [t.function(t.variableName), t.propertyName], color: '#9de5b8' },
    { tag: t.variableName, color: GROW.text },
    { tag: [t.operator, t.punctuation], color: '#9ab2a1' },
]);

const oledTheme = EditorView.theme({
    '&': { color: GROW.text, backgroundColor: '#060c09', fontSize: '16px', height: '100%' },
    '.cm-scroller': {
        font: 'inherit', fontFamily: 'var(--font-geist-mono), Consolas, monospace', lineHeight: '1.5',
        fontVariantNumeric: 'tabular-nums',
        scrollbarWidth: 'none',
        msOverflowStyle: 'none',
    },
    '.cm-scroller::-webkit-scrollbar': { display: 'none', width: '0', height: '0' },
    '.cm-content': { padding: '8px 6px 8px 0', caretColor: GROW.emerald },
    '.cm-gutters': {
        backgroundColor: '#060c09',
        color: '#5d7a63',
        border: 'none',
        paddingLeft: '4px',
        paddingRight: '4px',
    },
    '.cm-activeLine': { backgroundColor: '#7ee05812' },
    '.cm-activeLineGutter': { backgroundColor: '#7ee0581a', color: GROW.emerald },
    '.cm-cursor': { borderLeftColor: GROW.emerald },
    '&.cm-focused': { outline: 'none' },
    '.cm-selectionBackground, ::selection': { backgroundColor: '#7ee05826' },
    '.cm-placeholder': { color: '#6f8a72' },
}, { dark: true });

/** Wrapper class publishes the validation state for the gutter edge. */
const invalidCompartment = new Compartment();
const stemCompartment = new Compartment();

export function runOledCode() {
    const store = useWorkstationStore.getState();
    const issue = inspectStrudel(store.code)[0];
    if (!store.code.trim() || issue) {
        store.setValidationError(issue?.message ?? 'Enter a Strudel pattern to play.');
        return;
    }
    void store.evaluateLiveCode();
}

/**
 * The smoked-glass code surface. Genuine CodeMirror 6 with a Strudel-tuned
 * theme; keystrokes stay inside so DAW-wide Space/L/F5 shortcuts never fire
 * while a musician is typing.
 */
export function OledCodeMirrorEditor({ editorRef: view }: { editorRef: RefObject<EditorView | null> }) {
    const host = useRef<HTMLDivElement>(null);
    const code = useWorkstationStore(state => state.code);
    const selectedStem = useWorkstationStore(state => state.selectedStem);
    const tracks = useWorkstationStore(state => state.tracks);
    const validationError = useWorkstationStore(state => state.validationError);
    const setCode = useWorkstationStore(state => state.setCode);

    useEffect(() => {
        const element = host.current;
        if (!element) return;
        const state = EditorState.create({
            doc: useWorkstationStore.getState().code,
            extensions: [
                lineNumbers(),
                highlightActiveLine(),
                highlightActiveLineGutter(),
                history(),
                cmPlaceholder('stack(s("bd ~ ~ bd"), note("c2 ~ eb2"))'),
                javascript(),
                closeBrackets(),
                autocompletion({ override: [strudelCompletions], tooltipClass: () => styles.completion }),
                linter(editor => inspectStrudel(editor.state.doc.toString()).map(issue => ({
                    ...issue, severity: 'error',
                    actions: issue.fix ? [{ name: issue.fix.label, apply(view, from, to) {
                        view.dispatch({ changes: { from, to, insert: issue.fix!.replacement }, userEvent: 'input.fix' });
                    } }] : [],
                })), { delay: 220 }),
                syntaxHighlighting(strudelHighlight),
                keymap.of([
                    { key: 'Mod-Enter', run: () => { runOledCode(); return true; } },
                    ...closeBracketsKeymap, ...completionKeymap, ...lintKeymap,
                    ...historyKeymap,
                    ...defaultKeymap,
                    indentWithTab,
                ]),
                invalidCompartment.of(EditorView.editorAttributes.of({ class: '' })),
                stemCompartment.of([]),
                EditorView.contentAttributes.of({ 'aria-label': 'Strudel code editor', 'spellcheck': 'false' }),
                oledTheme,
                EditorView.updateListener.of(update => {
                    if (update.docChanged) setCode(update.state.doc.toString());
                }),
            ],
        });
        view.current = new EditorView({ state, parent: element });
        return () => { view.current?.destroy(); view.current = null; };
        // The editor is created once; `code` is synced below.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // External writes (starter pills, See code, engine) reach the document.
    useEffect(() => {
        const editor = view.current;
        if (!editor) return;
        const current = editor.state.doc.toString();
        if (current === code) return;
        editor.dispatch({ changes: { from: 0, to: current.length, insert: code } });
    }, [code, view]);

    useEffect(() => {
        view.current?.dispatch({
            effects: invalidCompartment.reconfigure(
                EditorView.editorAttributes.of({ class: validationError ? styles.invalidDoc : '' }),
            ),
        });
    }, [validationError, view]);

    useEffect(() => {
        const editor = view.current;
        if (!editor) return;
        const doc = editor.state.doc;
        const selectedPattern = selectedStem && tracks[selectedStem];
        const index = selectedPattern && selectedPattern !== 'silence' ? code.indexOf(selectedPattern) : -1;
        const section = selectedStem && parseCodeStemSections(code).find(part => part.track === selectedStem);
        const line = index >= 0 ? doc.lineAt(index) : section ? doc.line(section.bodyStartLine + 1) : null;
        editor.dispatch({ effects: stemCompartment.reconfigure(line ? EditorView.decorations.of(
            Decoration.set([Decoration.line({ class: styles.selectedStem, attributes: { 'data-stem': selectedStem ?? '' } }).range(line.from)]),
        ) : []) });
    }, [code, selectedStem, tracks, view]);

    return <div ref={host} className={styles.editor}
        onKeyDown={event => event.stopPropagation()}
        onKeyUp={event => event.stopPropagation()}
        onPointerDown={event => event.stopPropagation()}/>;
}
