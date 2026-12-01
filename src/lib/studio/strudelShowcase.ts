/**
 * Product copy and playable examples for the 3D Turntable / OLED workstation.
 * Pure data only: no React, DOM or audio imports.
 */

export type ShowcaseAction = { label: string; prompt: string };

export type ShowcaseBadge = {
    label: string;
    code: string;
    detail: string;
};

export type ShowcaseFeature = {
    id: string;
    title: string;
    body: string;
    meta: string;
};

export type ShowcaseStarter = {
    id: string;
    label: string;
    prompt: string;
    bpm: number;
};

export type StrudelLesson = {
    id: string;
    title: string;
    body: string;
    code: string;
    tryPrompt: string;
};

export const STRUDEL_WORKSTATION_HERO = {
    eyebrow: 'Live coding · Web Audio · 3D workstation',
    headline: 'Play the code. Shape the sound.',
    body: 'Type a groove or turn the platter. StrudelAI composes five playable stems and streams the pattern into the workstation.',
    primaryAction: { label: 'Start a groove', prompt: 'Make a dusty 90 BPM beat' } satisfies ShowcaseAction,
    secondaryAction: { label: 'How Strudel works', prompt: 'What is Strudel?' } satisfies ShowcaseAction,
} as const;

export const WHAT_IS_STRUDEL = {
    title: 'What is Strudel?',
    body: 'Strudel is a live-coding language for music. Patterns are short text expressions — samples, notes, rhythm and effects — evaluated in the browser and heard through Web Audio.',
    detail: 'TidalCycles is the live-coding tradition behind the pattern language. Strudel brings the same cycle-based ideas to JavaScript. Change a number or a note and the next cycle changes.',
    badges: [
        { label: 'Samples', code: 's("bd sd hh*8")', detail: 'Kick, snare and eight hi-hats in one cycle.' },
        { label: 'Notes', code: 'note("c2 eb2 g2")', detail: 'A low C-minor arpeggio through the synth.' },
    ] satisfies ShowcaseBadge[],
    examples: [
        { label: 'Four-on-the-floor', code: 's("bd*4")', detail: 'One kick on every beat.' },
        { label: 'Backbeat', code: 's("~ sd ~ sd")', detail: 'Snare on beats two and four.' },
        { label: 'Layered', code: 'stack(s("bd*4"), note("c2 eb2 g2").s("triangle"))', detail: 'Drums and bass play together.' },
    ],
} as const;

export const WORKSTATION_FEATURE_CARDS: ShowcaseFeature[] = [
    {
        id: 'prompt-to-beat',
        title: 'Prompt → Beat',
        body: 'Describe a groove. Get five stems you can play, edit and arrange.',
        meta: 'Intent · theory · sound design',
    },
    {
        id: 'live-code',
        title: 'Live Strudel Code',
        body: 'Read and edit the same pattern the engine is playing, right on the OLED.',
        meta: 'CodeMirror · validated patterns',
    },
    {
        id: 'arrange',
        title: '16-Bar Arrange DAW',
        body: 'Move clips by bar, keep the pocket, and commit changes in one undo step.',
        meta: 'TIMELINE · PLAYLIST · SONG',
    },
    {
        id: 'sound-garden',
        title: '3D Sound Garden',
        body: 'Grow a sound from a seed, then compare three variations on the same phrase.',
        meta: 'SYNPLANT · A/B/C',
    },
];

export const WORKSTATION_STARTER_PILLS: ShowcaseStarter[] = [
    {
        id: 'boom-bap-90',
        label: '90 BPM Boom-Bap',
        prompt: '90 BPM Boom-Bap',
        bpm: 90,
    },
    {
        id: 'recorded-rock-132',
        label: '132 BPM Recorded Rock',
        prompt: 'Create a 132 BPM rock track with distorted guitars, realistic acoustic drums and a powerful bassline',
        bpm: 132,
    },
    {
        id: 'acid-303',
        label: 'Acid 303 Groove',
        prompt: 'Acid 303 Groove',
        bpm: 128,
    },
];

export const SHOWCASE_STARTER_IDS: readonly string[] = WORKSTATION_STARTER_PILLS.map(pill => pill.id);

export const LEARN_STRUDEL_LESSONS: StrudelLesson[] = [
    {
        id: 'cycle',
        title: 'One cycle = one bar',
        body: 'A Strudel pattern loops one cycle at a time. Four beats fit the default 4/4 bar.',
        code: 's("bd ~ sd ~")',
        tryPrompt: 'Make a 120 BPM beat with kick on one and three, snare on two and four',
    },
    {
        id: 'steps',
        title: 'Steps and rests',
        body: 'Spaces divide the cycle. A tilde is a deliberate rest.',
        code: 's("bd sd hh*8")',
        tryPrompt: 'Make a clean boom-bap groove at 90 BPM',
    },
    {
        id: 'notes',
        title: 'Notes become a bassline',
        body: 'Use note names and octaves. Add a synth with .s() to choose the voice.',
        code: 'note("c2 eb2 g2").s("triangle")',
        tryPrompt: 'Add a syncopated sub bass in C minor',
    },
    {
        id: 'layers',
        title: 'Stack the stems',
        body: 'stack() plays expressions together. Keep drums, bass and melody on separate stems so each remains editable.',
        code: 'stack(s("bd*4"), note("c2 ~ g1 ~").s("triangle"))',
        tryPrompt: 'Create a 132 BPM rock track with distorted guitars, realistic acoustic drums and a powerful bassline',
    },
];

const STRUDEL_OVERVIEW_PATTERN = /\b(?:what|how)\b.{0,80}\bstrudel\b|\bstrudel\b.{0,40}\b(?:work|works|explain)\b/i;

export function isStrudelOverviewPrompt(prompt: string): boolean {
    const p = prompt.trim();
    if (!p || /\(\s*['"]/.test(p)) return false;
    return STRUDEL_OVERVIEW_PATTERN.test(p);
}

export function strudelOverviewAnswer(): string {
    return [
        WHAT_IS_STRUDEL.body,
        WHAT_IS_STRUDEL.detail,
        '',
        `Try ${WHAT_IS_STRUDEL.badges[0].code} for drums or ${WHAT_IS_STRUDEL.badges[1].code} for a bassline.`,
        'Press play to hear the cycle; edit the text and the next cycle follows.',
    ].join('\n');
}
