import { buildStudioDjSetPlan, listStudioDjTracks, type StudioDjSetPlan } from '../studio/djSetPlan';
import { getDjDownload } from './downloadCatalog';
import type { DeckLoop } from './audio-deck';
import type { DjMixCueSheet } from './mixRecording';
import { TRACK_LIBRARY } from './patternLibrary';
import type { DjTransitionPlan } from './transition';

type Deck = 'A' | 'B';
type Settings = {
    bpm: number | null; downbeatSec: number | null; speed: number; cues: readonly (number | null)[];
    loop?: Readonly<DeckLoop> | null;
};
export type DjProjectState = {
    plan: StudioDjSetPlan | null;
    decks: Record<Deck, Settings>;
    transition: DjTransitionPlan | null;
};
type Edit = { time: number; deck: Deck; settings: ReturnType<typeof settingsOf> };
type Intent = { time: number; plan: DjTransitionPlan; releasedAt?: number };
const SIDES = ['A', 'B'] as const;
const MAX_CHANGES = 2048;

function settingsOf({ bpm, downbeatSec, speed, cues, loop }: Settings) {
    // Copy only portable fields. In v1 an absent loop means no saved range;
    // a disabled loop, unlike a cleared one, still has its in/out points.
    return { bpm, downbeatSec, speed, cues: cues.slice(0, 4),
        loop: loop ? { enabled: loop.enabled, startSec: loop.startSec, endSec: loop.endSec } : null };
}

// A reference is resolved by the same bundled ID, or explicitly relinked by
// the owner. Never use a File.name, runtime import ID, media URL or PCM as a reference.
function sourceRef(asset: DjMixCueSheet['assets'][number], deck: Deck) {
    if (asset.source === 'cc0-demo') {
        const known = listStudioDjTracks().find(({ id }) => id === asset.id);
        if (!known) throw new Error('Unknown included recording in DJ project.');
        return { source: asset.source, ...known };
    }
    if (asset.source === 'studio-pattern') {
        const i = TRACK_LIBRARY.findIndex((_, index) => asset.id === `synth_${index}`);
        if (i < 0) throw new Error('Unknown studio pattern in DJ project.');
        return { id: asset.id, source: asset.source, title: TRACK_LIBRARY[i].name, artist: 'StrudelAI Studio' };
    }
    const credit = asset.catalogId && getDjDownload(asset.catalogId);
    return {
        id: `relink-${deck}`, source: 'local', relinkRequired: true,
        ...(credit ? { catalogId: credit.id, title: credit.title, artist: credit.artist, license: credit.license,
            sourcePage: credit.sourcePage, licenseUrl: credit.licenseUrl, changes: 'Timing, levels or effects may differ from the original.' } : {}),
    };
}

/** Local, inert edit journal. Offsets are relative to the WAV's first frame,
 * not page load, request arrival or the first React render. */
export function startDjProjectJournal(initial: DjProjectState, at: number, positions: Record<Deck, number>) {
    const checked = buildStudioDjSetPlan(initial.plan);
    const initialDecks = { A: settingsOf(initial.decks.A), B: settingsOf(initial.decks.B) };
    const last = { ...initialDecks };
    const edits: Edit[] = [];
    const intents: Intent[] = [];
    let prior: DjTransitionPlan | null = null;
    let current: Intent | undefined;
    let truncated = false;

    function observe(state: DjProjectState, time: number) {
        for (const deck of SIDES) {
            const next = settingsOf(state.decks[deck]);
            if (JSON.stringify(next) === JSON.stringify(last[deck])) continue;
            last[deck] = next;
            if (edits.length < MAX_CHANGES) edits.push({ time, deck, settings: next });
            else truncated = true;
        }
        if (state.transition === prior) return;
        if (current) current.releasedAt = time;
        prior = state.transition;
        current = undefined;
        if (prior && intents.length < MAX_CHANGES) {
            current = { time, plan: prior };
            intents.push(current);
        } else if (prior) truncated = true;
    }
    observe(initial, at);
    return {
        observe,
        finish(sheet: DjMixCueSheet, start: number) {
            const offset = (time: number) => Math.max(0, time - start);
            const decks = SIDES.map(deck => {
                const asset = sheet.assets.find(a => a.deck === deck);
                return { deck, asset: asset ? sourceRef(asset, deck) : null, initial: initialDecks[deck], positionSec: positions[deck] };
            });
            const plan = checked.ok && decks.every(d => checked.plan.decks[d.deck] === d.asset?.id) ? checked.plan : null;
            const end = start + sheet.durationSeconds;
            return {
                format: 'strudel-dj-project' as const, version: 1 as const, plan, decks,
                durationSeconds: sheet.durationSeconds, truncated,
                edits: edits.filter(e => e.time <= end).map(e => ({ offsetSeconds: offset(e.time), deck: e.deck, settings: e.settings })),
                transitions: intents.filter(i => i.time <= end).map(({ time, plan: p, releasedAt }) => ({
                    intent: { version: p.intent.version, from: p.intent.from, bars: p.intent.bars },
                    offsetSeconds: offset(time), startOffsetSeconds: p.when - start, durationSeconds: p.duration,
                    startFraction: p.startFraction, endFraction: p.endFraction, leaderBar: p.leaderBar, curve: 'equal_power',
                    ...(releasedAt !== undefined && releasedAt <= end ? { releasedAtSeconds: offset(releasedAt) } : {}),
                })),
                // Use deck references, not private runtime asset IDs; these timestamps
                // share the recorder's frame origin and retain manual overrides.
                marks: sheet.marks.map(({
                    eventId, type, deck, value, trackOffsetSeconds, offsetSeconds,
                    scheduledOffsetSeconds, delayMs, peakDbfs, outcome, style, bars,
                    control, padMode, padIndex, recovery, reason,
                }) => ({
                    ...(eventId ? { eventId } : {}),
                    type,
                    deck,
                    value,
                    trackOffsetSeconds,
                    offsetSeconds,
                    ...(scheduledOffsetSeconds !== undefined ? { scheduledOffsetSeconds } : {}),
                    ...(delayMs !== undefined ? { delayMs } : {}),
                    ...(peakDbfs !== undefined ? { peakDbfs } : {}),
                    ...(outcome !== undefined ? { outcome } : {}),
                    ...(style !== undefined ? { style } : {}),
                    ...(bars !== undefined ? { bars } : {}),
                    ...(control !== undefined ? { control } : {}),
                    ...(padMode !== undefined ? { padMode } : {}),
                    ...(padIndex !== undefined ? { padIndex } : {}),
                    ...(recovery !== undefined ? { recovery } : {}),
                    ...(reason !== undefined ? { reason } : {}),
                })),
            };
        },
    };
}

export type DjProjectExport = ReturnType<ReturnType<typeof startDjProjectJournal>['finish']>;
