/**
 * DJ4.67–DJ4.72 — Gate-2 Studio Hybrid DJ + Code Integration Bridge.
 *
 * Connects WorkBuddy's `HybridDjEngine` (4-stem decks, key-lock, 6-style bar-aligned
 * transitions, single -1.0 dBFS brickwall ceiling), DeepSeek's `CrateManifest` +
 * `MCP v1.4` (`perform.v14` bundles & cue-control, `StudioHudV14`, `hosted_crate_browse`),
 * and ZCode's view-independent `DJMixerView` into `SonicInterface.tsx`.
 *
 * Zero-cold-audio invariant: importing or constructing `StudioHybridBridge` never
 * creates an `AudioContext`, `Worker`, or `AudioWorklet`. The underlying Web Audio
 * graph attaches lazily to the already-unlocked Studio master output only when an
 * authorized deck/bundle action runs.
 */

import season1CrateRaw from '../../../../bench/live-dj/crates/season1-cc0/crate.json';
import type { InstrumentType } from '@/types/sonic';
import {
    DJ_STEM_IDS,
    type CrateManifestV1,
    type CrateTrackEntry,
    type DeckPlaybackMode,
    type DeckStemControlState,
    type DjDeckId,
    type DjStemId,
    type DjTransitionBarsV4,
    type DjTransitionStyleV4,
    type HearingV3Summary,
    type HybridDeckSnapshot,
    type HybridDjEnginePort,
    type HybridMasterSnapshot,
} from '../dj4Contracts';
import {
    createCrateShareGrant,
    parseCrateManifest,
    type CrateManifest,
    type CrateShareGrant,
} from '../crateManifest';
import {
    createHybridDjEngine,
    type HybridDjEngine,
    type HybridV14ApplyResult,
} from '../hybridDjEngine';
import type { StemDeckBuffers } from '../stemDeckPlayer';
import type { HybridTransitionClock } from '../transition';
import type { HostedV14PerformEnvelope } from '@/lib/studio/hostedLanes';

export const SEASON1_CC0_CRATE_MANIFEST: CrateManifest = parseCrateManifest(season1CrateRaw);

export const SEASON1_CC0_CRATE_V1: CrateManifestV1 = {
    version: 1,
    crateId: SEASON1_CC0_CRATE_MANIFEST.crateId,
    frozenAtIso: SEASON1_CC0_CRATE_MANIFEST.frozenAtIso ?? '2026-12-27T00:00:00Z',
    analysisVersion: SEASON1_CC0_CRATE_MANIFEST.analysisVersion,
    manifestSha256: SEASON1_CC0_CRATE_MANIFEST.manifestSha256,
    tracks: SEASON1_CC0_CRATE_MANIFEST.tracks.map((track): CrateTrackEntry => ({
        trackId: track.trackId,
        title: track.title,
        artist: track.artist,
        license: track.license,
        ...(track.licenseUrl ? { licenseUrl: track.licenseUrl } : {}),
        sha256: track.sha256,
        durationSec: track.durationSec,
        bpm: track.bpm,
        bpmVerified: track.bpmVerified,
        downbeatSec: track.downbeatSec,
        musicalKey: track.musicalKey,
        camelotKey: track.camelotKey,
        integratedLufs: track.integratedLufs,
        phraseBars: track.phraseBars,
        cuePointsSec: [...track.cuePointsSec],
        ...(track.stems
            ? {
                  stems: {
                      ...(track.stems.drums ? { drums: track.stems.drums } : {}),
                      ...(track.stems.bass ? { bass: track.stems.bass } : {}),
                      ...(track.stems.vocals ? { vocals: track.stems.vocals } : {}),
                      ...(track.stems.other ? { other: track.stems.other } : {}),
                  },
              }
            : {}),
    })),
};

const ROOT_HZ: Readonly<Record<string, number>> = Object.freeze({
    C: 65.41,
    'C#': 69.3,
    Db: 69.3,
    D: 73.42,
    'D#': 77.78,
    Eb: 77.78,
    E: 82.41,
    F: 87.31,
    'F#': 92.5,
    Gb: 92.5,
    G: 98.0,
    'G#': 103.83,
    Ab: 103.83,
    A: 55.0,
    'A#': 58.27,
    Bb: 58.27,
    B: 61.74,
});

function rootFrequencyForKey(musicalKey: string): { rootHz: number; minor: boolean } {
    const trimmed = musicalKey.trim();
    const match = /^([A-G][#b]?)\s*(minor|major|m)?/i.exec(trimmed);
    const rootName = match?.[1] ?? 'A';
    const modeRaw = (match?.[2] ?? 'minor').toLowerCase();
    const minor = modeRaw !== 'major';
    return { rootHz: ROOT_HZ[rootName] ?? 55.0, minor };
}

/**
 * Deterministic, zero-network 4-stem + stereo PCM synthesizer matching a crate track's
 * verified BPM, duration, and musical key. Used in browser E2E and Championship sessions
 * when offline `bench/` stem WAVs are not publicly mounted under `/public`.
 */
const SYNTH_BUFFER_CACHE = new Map<string, StemDeckBuffers>();

export function synthesizeCrateStemBuffers(
    ctx: Pick<BaseAudioContext, 'createBuffer' | 'sampleRate'>,
    track: CrateTrackEntry,
): StemDeckBuffers {
    const sampleRate = ctx.sampleRate || 48_000;
    const cacheKey = `${sampleRate}:${track.trackId}:${track.sha256}`;
    const cached = SYNTH_BUFFER_CACHE.get(cacheKey);
    if (cached) return cached;
    const durationSec = Math.max(2, Math.min(30, track.durationSec || 8));
    const totalFrames = Math.max(1, Math.round(durationSec * sampleRate));
    const bpm = Math.max(60, Math.min(200, track.bpm || 124));
    const beatSec = 60 / bpm;
    const { rootHz, minor } = rootFrequencyForKey(track.musicalKey);
    const thirdRatio = minor ? Math.pow(2, 3 / 12) : Math.pow(2, 4 / 12);
    const fifthRatio = Math.pow(2, 7 / 12);

    const drums = ctx.createBuffer(2, totalFrames, sampleRate);
    const bass = ctx.createBuffer(2, totalFrames, sampleRate);
    const vocals = ctx.createBuffer(2, totalFrames, sampleRate);
    const other = ctx.createBuffer(2, totalFrames, sampleRate);
    const stereo = ctx.createBuffer(2, totalFrames, sampleRate);

    const dL = drums.getChannelData(0);
    const dR = drums.getChannelData(1);
    const bL = bass.getChannelData(0);
    const bR = bass.getChannelData(1);
    const vL = vocals.getChannelData(0);
    const vR = vocals.getChannelData(1);
    const oL = other.getChannelData(0);
    const oR = other.getChannelData(1);
    const sL = stereo.getChannelData(0);
    const sR = stereo.getChannelData(1);

    const loopFrames = Math.min(totalFrames, Math.max(1, Math.round(beatSec * 8 * sampleRate)));
    for (let i = 0; i < loopFrames; i += 1) {
        const t = i / sampleRate;
        const beatPos = (t % beatSec) / beatSec;
        const halfBeatPos = (t % (beatSec * 0.5)) / (beatSec * 0.5);

        // Drums: punchy pitched kick + crisp deterministic hat shimmer
        const kickEnv = Math.exp(-beatPos * 14);
        const kickFreq = 48 + 72 * Math.exp(-beatPos * 28);
        const kick = 0.34 * kickEnv * Math.sin(2 * Math.PI * kickFreq * t);
        const hatEnv = beatPos >= 0.5 ? Math.exp(-(halfBeatPos) * 26) : 0;
        const hat = 0.08 * hatEnv * Math.sin(2 * Math.PI * 5240 * t + Math.sin(2 * Math.PI * 1830 * t) * 2.1);
        const drumSample = kick + hat;
        dL[i] = drumSample;
        dR[i] = drumSample;

        // Bass: sidechained <60 Hz sub fundamental + 2nd harmonic punch
        const duck = 0.25 + 0.75 * (1 - Math.exp(-beatPos * 7));
        const bassSample =
            duck * (0.28 * Math.sin(2 * Math.PI * rootHz * t) + 0.14 * Math.sin(2 * Math.PI * rootHz * 2 * t));
        bL[i] = bassSample;
        bR[i] = bassSample;

        // Vocals: expressive upper-register harmonic motif (distinct >400 Hz energy for Vocal Retention Flip)
        const vocalGate = 0.55 + 0.45 * Math.sin(2 * Math.PI * (1 / (beatSec * 4)) * t);
        const vocalFreq = rootHz * 8 * (Math.floor(t / (beatSec * 2)) % 2 === 0 ? thirdRatio : fifthRatio);
        const vibrato = 1 + 0.004 * Math.sin(2 * Math.PI * 5.2 * t);
        const vocalSample = 0.16 * vocalGate * Math.sin(2 * Math.PI * vocalFreq * vibrato * t);
        vL[i] = vocalSample * 1.04;
        vR[i] = vocalSample * 0.96;

        // Other: warm mid-range chord pad
        const padSample =
            0.09 * Math.sin(2 * Math.PI * rootHz * 4 * t) +
            0.07 * Math.sin(2 * Math.PI * rootHz * 4 * thirdRatio * t) +
            0.07 * Math.sin(2 * Math.PI * rootHz * 4 * fifthRatio * t);
        oL[i] = padSample * 0.97;
        oR[i] = padSample * 1.03;

        // Stereo master equals exact sum of the 4 stems (zero residual drift!)
        sL[i] = dL[i] + bL[i] + vL[i] + oL[i];
        sR[i] = dR[i] + bR[i] + vR[i] + oR[i];
    }

    for (let offset = loopFrames; offset < totalFrames; offset += loopFrames) {
        const copyLen = Math.min(loopFrames, totalFrames - offset);
        for (const chan of [dL, dR, bL, bR, vL, vR, oL, oR, sL, sR]) {
            chan.set(chan.subarray(0, copyLen), offset);
        }
    }

    const result: StemDeckBuffers = {
        stereo,
        stems: { drums, bass, vocals, other },
    };
    if (SYNTH_BUFFER_CACHE.size >= 16) {
        const oldest = SYNTH_BUFFER_CACHE.keys().next().value;
        if (oldest) SYNTH_BUFFER_CACHE.delete(oldest);
    }
    SYNTH_BUFFER_CACHE.set(cacheKey, result);
    return result;
}

/**
 * Projects `StudioEars.readV3()` onto the strict `hearingV3SummarySchema` wire contract
 * (stripping any extra keys such as `crestFactorDb` from `postLimiter` so `z.strictObject`
 * never rejects `/owner/{id}/sync` once audio is running).
 */
export function sanitizeHearingV3ForWire(summary: HearingV3Summary | null): HearingV3Summary | null {
    if (!summary) return null;
    const clampDb = (v: number, lo = -120, hi = 60) =>
        Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : lo;
    const cleanBands = (b: HearingV3Summary['mix']['bands']) => ({
        sub: clampDb(b.sub, -160, 60),
        lowMid: clampDb(b.lowMid, -160, 60),
        mid: clampDb(b.mid, -160, 60),
        high: clampDb(b.high, -160, 60),
    });
    const mix: HearingV3Summary['mix'] = {
        loudness: clampDb(summary.mix.loudness),
        peak: clampDb(summary.mix.peak),
        low: clampDb(summary.mix.low),
        mid: clampDb(summary.mix.mid),
        high: clampDb(summary.mix.high),
        bands: cleanBands(summary.mix.bands),
        ...(typeof summary.mix.crestFactorDb === 'number' && Number.isFinite(summary.mix.crestFactorDb)
            ? { crestFactorDb: Math.max(0, Math.min(120, summary.mix.crestFactorDb)) }
            : {}),
    };
    const postLimiter = summary.postLimiter
        ? {
              loudness: clampDb(summary.postLimiter.loudness),
              peak: clampDb(summary.postLimiter.peak),
              low: clampDb(summary.postLimiter.low),
              mid: clampDb(summary.postLimiter.mid),
              high: clampDb(summary.postLimiter.high),
              bands: cleanBands(summary.postLimiter.bands),
          }
        : undefined;
    return {
        mix,
        ...(postLimiter ? { postLimiter } : {}),
        meta: {
            tapPoint: summary.meta.tapPoint,
            windowSec: Math.max(0, summary.meta.windowSec),
            ageMs: Math.max(0, summary.meta.ageMs),
            coverageRatio: Math.max(0, Math.min(1, summary.meta.coverageRatio)),
            missingSamples: summary.meta.missingSamples.slice(0, 64).map((s) => s.slice(0, 80)),
            silentStems: summary.meta.silentStems.slice(0, 5),
            ...(summary.meta.staleDuringReconnect !== undefined
                ? { staleDuringReconnect: summary.meta.staleDuringReconnect }
                : {}),
        },
        ...(summary.speakerHealth ? { speakerHealth: summary.speakerHealth } : {}),
        ...(summary.beforeAfterDelta ? { beforeAfterDelta: summary.beforeAfterDelta } : {}),
        ...(summary.subBassCollapseWarning !== undefined
            ? { subBassCollapseWarning: summary.subBassCollapseWarning }
            : {}),
    };
}

const CRATE_SHARE_CACHE = new Map<string, { crate: CrateManifest; grant: CrateShareGrant }>();

/**
 * Permissioned crate share payload for `HostedTakeStatus.crateShare`.
 * Off (`undefined`) whenever Performer mode is inactive or revoked.
 */
export function buildStudioCrateShare(
    performerActive: boolean,
    clientLabel?: string,
): { crate: CrateManifest; grant: CrateShareGrant } | undefined {
    if (!performerActive) return undefined;
    const normalizedLabel = (clientLabel && clientLabel.trim()) ? clientLabel.trim().slice(0, 80) : 'Studio performer';
    const cached = CRATE_SHARE_CACHE.get(normalizedLabel);
    if (cached) return cached;
    const grant = createCrateShareGrant({
        grantId: 'studio-season1-cc0-grant',
        crateId: SEASON1_CC0_CRATE_MANIFEST.crateId,
        grantedBy: normalizedLabel,
        trackIds: SEASON1_CC0_CRATE_MANIFEST.tracks.map((track) => track.trackId),
        issuedAt: '2026-12-27T00:00:00.000Z',
    });
    const share = { crate: SEASON1_CC0_CRATE_MANIFEST, grant };
    if (CRATE_SHARE_CACHE.size >= 32) {
        const oldest = CRATE_SHARE_CACHE.keys().next().value;
        if (oldest) CRATE_SHARE_CACHE.delete(oldest);
    }
    CRATE_SHARE_CACHE.set(normalizedLabel, share);
    return share;
}

function emptyDeckSnapshot(deck: DjDeckId): HybridDeckSnapshot {
    return {
        deck,
        trackId: null,
        title: null,
        playing: false,
        mode: 'stereo',
        bpm: null,
        effectiveBpm: null,
        musicalKey: null,
        camelotKey: null,
        keyLock: false,
        positionSec: 0,
        durationSec: 0,
        cueSec: null,
        loopActive: false,
        eq: { low: 0.5, mid: 0.5, high: 0.5 },
        filter: 0,
        fader: 1,
        stems: {
            drums: { muted: false, solo: false, gain: 1 },
            bass: { muted: false, solo: false, gain: 1 },
            vocals: { muted: false, solo: false, gain: 1 },
            other: { muted: false, solo: false, gain: 1 },
        },
        onAir: false,
    };
}

export interface StudioHybridBridgeOptions {
    /** Read-only peek of Superdough's master GainNode; must NEVER allocate a cold AudioContext. */
    peekMasterOutput: () => AudioNode | null;
    /** Ensures the Studio -1.0 dBFS brickwall limiter is wired on the master node once running. */
    ensureLimiter?: (masterNode: GainNode) => AudioNode | null;
    /** Live take musical clock for bar-aligned hybrid transitions. */
    clock?: () => HybridTransitionClock | null;
    /** Custom crate (defaults to `SEASON1_CC0_CRATE_V1`). */
    crate?: CrateManifestV1;
    /** Custom buffer loader (defaults to `synthesizeCrateStemBuffers`). */
    loadBuffers?: (ctx: BaseAudioContext, track: CrateTrackEntry) => Promise<StemDeckBuffers>;
    /** Optional notification whenever hybrid deck/transition state mutates. */
    onStateChange?: () => void;
}

export interface HostedHybridContext {
    codeStemsActive: readonly InstrumentType[];
    recordingActive: boolean;
    recordingElapsedSec: number;
}

export interface StudioHybridBridge extends HybridDjEnginePort {
    hasLoadedCrateTrack(): boolean;
    readHostedSnapshot(context: HostedHybridContext): HybridMasterSnapshot;
    preloadBundleTracks(envelope: HostedV14PerformEnvelope): Promise<{ ok: boolean; reason?: string }>;
    applyV14DeckAndStemOps(
        envelope: HostedV14PerformEnvelope,
        context: { requestId: string; targetBar?: number },
    ): Promise<HybridV14ApplyResult>;
    revokeRemoteControl(): void;
    dispose(): void;
}

export function createStudioHybridBridge(options: StudioHybridBridgeOptions): StudioHybridBridge {
    const crate = options.crate ?? SEASON1_CC0_CRATE_V1;
    const trackMap = new Map<string, CrateTrackEntry>(crate.tracks.map((track) => [track.trackId, track]));
    const listeners = new Set<(snapshot: HybridMasterSnapshot) => void>();

    let engine: HybridDjEngine | null = null;
    let engineUnsub: (() => void) | null = null;
    let crateTrackLoaded = false;
    let stagedCrossfader = 0;
    const stagedDecks: Record<DjDeckId, HybridDeckSnapshot> = {
        A: emptyDeckSnapshot('A'),
        B: emptyDeckSnapshot('B'),
    };

    const notify = () => {
        options.onStateChange?.();
        const snap = getSnapshot();
        for (const listener of listeners) listener(snap);
    };

    const ensureEngine = (): HybridDjEngine | null => {
        if (engine) return engine;
        const masterNode = options.peekMasterOutput();
        if (!masterNode || masterNode.context.state !== 'running') return null;
        if ('gain' in masterNode && options.ensureLimiter) {
            options.ensureLimiter(masterNode as GainNode);
        }
        const ctx = masterNode.context;
        const created = createHybridDjEngine({
            ctx,
            destination: masterNode,
            clock: options.clock,
            tracks: trackMap,
            loadBuffers: async (track) => {
                if (options.loadBuffers) return options.loadBuffers(ctx, track);
                return synthesizeCrateStemBuffers(ctx, track);
            },
        });
        created.setCrossfader(stagedCrossfader);
        for (const deck of ['A', 'B'] as const) {
            const staged = stagedDecks[deck];
            created.setDeckMode(deck, staged.mode);
            created.setKeyLock(deck, staged.keyLock);
            for (const stem of DJ_STEM_IDS) {
                created.setStemState(deck, stem, staged.stems[stem]);
            }
        }
        engine = created;
        engineUnsub = created.subscribe(() => {
            options.onStateChange?.();
            const snap = getSnapshot();
            for (const listener of listeners) listener(snap);
        });
        return created;
    };

    const normalizeDeckForWire = (snap: HybridDeckSnapshot): HybridDeckSnapshot => ({
        ...snap,
        filter: Math.max(-1, Math.min(1, snap.filter)),
        fader: Math.max(0, Math.min(1, snap.fader)),
        positionSec: Math.max(0, snap.positionSec),
        durationSec: Math.max(0, snap.durationSec),
    });

    const getSnapshot = (): HybridMasterSnapshot => {
        if (engine) {
            const live = engine.getSnapshot();
            return {
                ...live,
                crossfader: Math.max(0, Math.min(1, live.crossfader)),
                deckA: normalizeDeckForWire(live.deckA),
                deckB: normalizeDeckForWire(live.deckB),
            };
        }
        return {
            crossfader: stagedCrossfader,
            deckA: { ...stagedDecks.A, stems: { ...stagedDecks.A.stems } },
            deckB: { ...stagedDecks.B, stems: { ...stagedDecks.B.stems } },
            codeStemsActive: [],
            transitionState: 'idle',
            transitionStyle: null,
            cueIsolated: true,
            recordingActive: false,
            recordingElapsedSec: 0,
        };
    };

    return {
        hasLoadedCrateTrack: () => crateTrackLoaded,
        getSnapshot,
        readHostedSnapshot(context: HostedHybridContext): HybridMasterSnapshot {
            const base = getSnapshot();
            return {
                ...base,
                codeStemsActive: [...context.codeStemsActive].slice(0, 5),
                recordingActive: context.recordingActive,
                recordingElapsedSec: Math.max(0, context.recordingElapsedSec),
            };
        },
        subscribe(listener: (snapshot: HybridMasterSnapshot) => void): () => void {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        async loadTrack(deck: DjDeckId, trackId: string): Promise<{ ok: boolean; reason?: string }> {
            const live = ensureEngine();
            if (!live) return { ok: false, reason: 'audio_not_unlocked' };
            const res = await live.loadTrack(deck, trackId);
            if (res.ok) {
                crateTrackLoaded = true;
                notify();
            }
            return res;
        },
        setDeckMode(deck: DjDeckId, mode: DeckPlaybackMode): { ok: boolean; reason?: string } {
            stagedDecks[deck] = { ...stagedDecks[deck], mode };
            if (!engine) {
                notify();
                return { ok: true };
            }
            return engine.setDeckMode(deck, mode);
        },
        setStemState(
            deck: DjDeckId,
            stem: DjStemId,
            patch: Partial<DeckStemControlState>,
        ): { ok: boolean; reason?: string } {
            stagedDecks[deck] = {
                ...stagedDecks[deck],
                stems: {
                    ...stagedDecks[deck].stems,
                    [stem]: { ...stagedDecks[deck].stems[stem], ...patch },
                },
            };
            if (!engine) {
                notify();
                return { ok: true };
            }
            return engine.setStemState(deck, stem, patch);
        },
        restoreAllStems(deck: DjDeckId): { ok: boolean; reason?: string } {
            stagedDecks[deck] = {
                ...stagedDecks[deck],
                stems: {
                    drums: { muted: false, solo: false, gain: 1 },
                    bass: { muted: false, solo: false, gain: 1 },
                    vocals: { muted: false, solo: false, gain: 1 },
                    other: { muted: false, solo: false, gain: 1 },
                },
            };
            if (!engine) {
                notify();
                return { ok: true };
            }
            return engine.restoreAllStems(deck);
        },
        setKeyLock(deck: DjDeckId, enabled: boolean): { ok: boolean; reason?: string } {
            stagedDecks[deck] = { ...stagedDecks[deck], keyLock: enabled };
            if (!engine) {
                notify();
                return { ok: true };
            }
            return engine.setKeyLock(deck, enabled);
        },
        setDeckPlay(deck: DjDeckId, playing: boolean): boolean {
            const live = ensureEngine();
            if (!live) return false;
            return live.setDeckPlay(deck, playing);
        },
        setCrossfader(value: number): void {
            stagedCrossfader = Math.max(0, Math.min(1, value));
            if (engine) engine.setCrossfader(stagedCrossfader);
            else notify();
        },
        scheduleHybridTransition(input: {
            from: DjDeckId;
            bars: DjTransitionBarsV4;
            style: DjTransitionStyleV4;
            targetBar?: number;
            meter?: string;
        }): { ok: boolean; targetAudioTime?: number; reason?: string } {
            const live = ensureEngine();
            if (!live) return { ok: false, reason: 'audio_not_unlocked' };
            return live.scheduleHybridTransition(input);
        },
        cancelTransition(reason?: string): void {
            engine?.cancelTransition(reason);
        },
        stopAllDecks(): void {
            engine?.stopAllDecks();
        },
        async preloadBundleTracks(envelope: HostedV14PerformEnvelope): Promise<{ ok: boolean; reason?: string }> {
            if (envelope.kind !== 'bundle' || !envelope.deckOps?.length) return { ok: true };
            const loads = envelope.deckOps.filter((op) => op.action === 'load');
            if (loads.length === 0) return { ok: true };
            const live = ensureEngine();
            if (!live) return { ok: false, reason: 'audio_not_unlocked' };
            const loadedDecks = new Set<DjDeckId>();
            for (const op of loads) {
                if (typeof op.value !== 'string') return { ok: false, reason: 'invalid_track_id' };
                const loaded = await live.loadTrack(op.deck, op.value);
                if (!loaded.ok) return loaded;
                crateTrackLoaded = true;
                loadedDecks.add(op.deck);
            }
            for (const op of envelope.deckOps) {
                if (!loadedDecks.has(op.deck)) continue;
                if (op.action === 'mode' && (op.value === 'stereo' || op.value === 'stems')) {
                    stagedDecks[op.deck] = { ...stagedDecks[op.deck], mode: op.value };
                    live.setDeckMode(op.deck, op.value);
                } else if (op.action === 'key_lock') {
                    stagedDecks[op.deck] = { ...stagedDecks[op.deck], keyLock: Boolean(op.value) };
                    live.setKeyLock(op.deck, Boolean(op.value));
                }
            }
            notify();
            return { ok: true };
        },
        async applyV14DeckAndStemOps(
            envelope: HostedV14PerformEnvelope,
            context: { requestId: string; targetBar?: number },
        ): Promise<HybridV14ApplyResult> {
            if (envelope.kind === 'cue_control') {
                if (envelope.action === 'cancel') engine?.cancelTransition('v14_cue_cancel');
                return { ok: true, applied: [`cue:${envelope.action}`] };
            }
            const hasDeckWork = Boolean(
                envelope.deckOps?.length || envelope.stemOps?.length || envelope.transition,
            );
            if (!hasDeckWork) return { ok: true, applied: [] };
            const live = ensureEngine();
            if (!live) return { ok: false, applied: [], reason: 'audio_not_unlocked' };
            // Strip codeEdits/mixerOps before delegating to engine (SonicInterface arms Code/Mixer on LiveTake).
            const deckOnlyEnvelope: HostedV14PerformEnvelope = {
                kind: 'bundle',
                ...(envelope.deckOps ? { deckOps: envelope.deckOps } : {}),
                ...(envelope.stemOps ? { stemOps: envelope.stemOps } : {}),
                ...(envelope.transition ? { transition: envelope.transition } : {}),
            };
            const res = await live.applyV14Envelope(deckOnlyEnvelope, context);
            if (res.ok && envelope.deckOps?.some((op) => op.action === 'load')) {
                crateTrackLoaded = true;
            }
            notify();
            return res;
        },
        revokeRemoteControl(): void {
            engine?.cancelTransition('remote_revoked');
            engine?.stopAllDecks();
        },
        dispose(): void {
            engineUnsub?.();
            engineUnsub = null;
            engine?.dispose();
            engine = null;
            listeners.clear();
        },
    };
}
