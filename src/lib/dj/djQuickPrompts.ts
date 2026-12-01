export interface DjQuickPrompt {
  id: string;
  mode: 'strudel' | 'dj';
  label: string;
  prompt: string;
  listenFirst?: boolean;
}

export const STUDIO_QUICK_PROMPTS: ReadonlyArray<DjQuickPrompt> = [
  {
    id: 'workstation-boom-bap',
    mode: 'strudel',
    label: '90 BPM Boom-Bap',
    prompt: '90 BPM Boom-Bap',
  },
  {
    id: 'workstation-recorded-rock',
    mode: 'strudel',
    label: '132 BPM Recorded Rock',
    prompt: 'Create a 132 BPM rock track with distorted guitars, realistic acoustic drums and a powerful bassline',
  },
  {
    id: 'workstation-acid-303',
    mode: 'strudel',
    label: 'Acid 303 Groove',
    prompt: 'Acid 303 Groove',
  },
  {
    id: 'strudel-rhodes-groove',
    mode: 'strudel',
    label: '86 BPM Rhodes Groove',
    prompt: 'Set 86 BPM and add a short Rhodes chord groove on the melody track.',
  },
  {
    id: 'strudel-sub-bass',
    mode: 'strudel',
    label: 'Syncopated Sub Bass',
    prompt: 'Replace the bass track with a syncopated sub-bass line; keep the other tracks unchanged.',
  },
  {
    id: 'strudel-acid-303',
    mode: 'strudel',
    label: 'Acid 303 Filter Line',
    prompt: 'Add an acid 303-style sequence with a resonant filter sweep on the synth track.',
  },
  {
    id: 'strudel-thin-hats',
    mode: 'strudel',
    label: 'Thin Out Hi-Hats',
    prompt: 'Reduce the hi-hat pattern to sparse offbeats without changing tempo or key.',
  },
  {
    id: 'dj-preview-bass-swap',
    mode: 'dj',
    label: 'Preview 8-Bar Bass Swap A→B',
    prompt: 'Preview an 8-bar bass swap from deck A to deck B before applying it.',
    listenFirst: true,
  },
  {
    id: 'dj-sync-b-to-a',
    mode: 'dj',
    label: 'Sync Deck B to Deck A',
    prompt: 'Sync deck B tempo and phase to deck A.',
  },
  {
    id: 'dj-filter-sweep',
    mode: 'dj',
    label: 'Filter Sweep Into Deck B',
    prompt: 'Apply a low-pass filter sweep into deck B over four bars.',
  },
  {
    id: 'dj-echo-out-a',
    mode: 'dj',
    label: 'Echo Out Deck A',
    prompt: 'Apply a short echo out on deck A and return to dry.',
  },
  {
    id: 'dj-load-demo-set',
    mode: 'dj',
    label: 'Load Demo Set',
    prompt: 'Load the bundled demo DJ set into decks A and B.',
  },
];
