import assert from 'node:assert/strict';
import test from 'node:test';
import { CompletionContext } from '@codemirror/autocomplete';
import { EditorState } from '@codemirror/state';
import { inspectStrudel, strudelCompletions } from './src/components/oled/strudelCodeAssist';
import { STUDIO_FUNCTION_NAMES, isPlayableSound } from './src/lib/studio/strudelVocabulary';

test('OLED completion distinguishes samples, notes, modifiers and pattern constructors', () => {
    const labels = (doc: string) => strudelCompletions(new CompletionContext(EditorState.create({ doc }), doc.length, true))?.options.map(option => option.label);
    assert.ok(labels('s("aether_')?.includes('aether_rock_snare'));
    assert.ok(labels('note("c')?.includes('c4'));
    assert.ok(labels('s("bd").')?.includes('gain'));
    assert.ok(labels('st')?.includes('stack'));
});

test('OLED completions only offer names from strudelVocabulary.ts', () => {
    const allowedFunctions = new Set<string>(STUDIO_FUNCTION_NAMES);
    const complete = (doc: string) => strudelCompletions(new CompletionContext(EditorState.create({ doc }), doc.length, true))?.options ?? [];
    for (const option of complete('')) {
        assert.ok(allowedFunctions.has(option.label), `Unexpected pattern completion outside strudelVocabulary: ${option.label}`);
    }
    for (const option of complete('s("bd").')) {
        assert.ok(allowedFunctions.has(option.label), `Unexpected modifier completion outside strudelVocabulary: ${option.label}`);
    }
    for (const option of complete('s("')) {
        assert.ok(isPlayableSound(option.label), `Unexpected sound completion outside strudelVocabulary: ${option.label}`);
    }
});

test('quick fixes repair only the indicated range', () => {
    for (const [source, expected] of [
        ['stack(s("bd"), note("c2"', 'stack(s("bd"), note("c2"))'],
        ['s("bd").gian(0.6)', 's("bd").gain(0.6)'],
        ['s("[bd sd").gain(0.4)', 's("[bd sd]").gain(0.4)'],
    ]) {
        const issue = inspectStrudel(source).find(problem => problem.fix);
        assert.ok(issue?.fix, source);
        const result = source.slice(0, issue.from) + issue.fix.replacement + source.slice(issue.to);
        assert.equal(result, expected);
        assert.deepEqual(inspectStrudel(result), []);
    }
});

test('unsupported calls are identified without changing comments or sound names', () => {
    assert.match(inspectStrudel('s("bd").bank("909")')[0]?.message, /unsupported/);
    assert.deepEqual(inspectStrudel('// .gian() .bank()\ns("bank").gain(0.6)'), []);
    assert.deepEqual(inspectStrudel('stack(\n // voice\n s("recorded_take").delay(0.2),\n // bass\n note("<c2 g2>").s("sine")\n)'), []);
});
