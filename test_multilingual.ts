import assert from 'node:assert/strict';
import { isPureChatGreeting, getMultilingualChatReply } from './src/lib/music/musicIntent';
import { analyzeMultilingualChat } from './src/lib/music/multilingualChat';

for (const [prompt, language, category] of [
    ['hi', 'en', 'greeting'],
    ['who are you?', 'en', 'identity'],
    ['hola', 'es', 'greeting'],
    ['¿quién eres?', 'es', 'identity'],
]) {
    const result = analyzeMultilingualChat(prompt);
    assert.equal(result?.language, language, prompt);
    assert.equal(result?.category, category, prompt);
    assert.match(getMultilingualChatReply(prompt), /\bStrudelAI\b/, prompt);
}

const testPrompts = [
    'how does the dj feautres works?',
    'tell me how the dj feature works',
    'how does dj work?',
    'cómo funciona el dj?',
    'how does ssnn work?',
    'what is sound garden?',
    'how does the arrangement timeline work?',
    'quién eres?',
    '¿qué puedes hacer?',
    'hola',
    'hablas espanol?',
    '¿hablas español?',
    'crea una base de rock con bajo distorsionado y bateria',
    'haz un ritmo de reggaeton a 95 bpm',
];

console.log('Testing Multilingual & Feature Chat Detection:\n');
for (const p of testPrompts) {
    const isChat = isPureChatGreeting(p);
    const analysis = analyzeMultilingualChat(p);
    const reply = getMultilingualChatReply(p);
    console.log(`========================================`);
    console.log(`Prompt: "${p}"`);
    console.log(`isChat: ${isChat} | Category: ${analysis?.category} | Language: ${analysis?.language}`);
    console.log(`Reply Preview:\n${reply.slice(0, 180)}...\n`);
}
