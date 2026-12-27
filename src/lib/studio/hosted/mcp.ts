import { randomUUID } from 'node:crypto';
import { STUDIO_TRACKS } from '../commands';
import { DJ_MACRO_IDS } from '../djMacros';
import {
    computeCueSchedulingCutoff,
    computeStudioHudLeadTime,
    composeHostedStudioHud,
    HOSTED_CUE_KINDS,
    HOSTED_LANES,
    HOSTED_MULTI_TRACK_MAX,
    HOSTED_MULTI_TRACK_MIN,
    HOSTED_RANGE_OFFSET_MAX,
    HOSTED_RANGE_TEXT_MAX,
    hostedBundleScheduleArgsSchema,
    hostedCommandRequestSchemaV12,
    hostedCrateBrowseArgsSchema,
    hostedCueCancelArgsSchema,
    hostedCuePreviewArgsSchema,
    hostedCueReplaceArgsSchema,
    hostedDeckPerformArgsSchema,
    hostedStudioHudArgsSchema,
    type HostedCommandV12,
    type HostedDeckPerformArgs,
    type HostedDiagnostic,
} from '../hostedLanes';
import { SOUND_TYPES } from '../soundFinder';
import { CODE_CHANNELS, MIX_CONTROLS } from '../stripControls';
import { STRUDEL_GUIDE } from '../strudelVocabulary';
import { defaultHintForHostedError, type HostedCallContext, type HostedPairingService } from './service';
import { isHostedSessionExpired, type HostedPairingStore, type StoredHostedPerformCommand } from './store';
import { HostedPairingError, type HostedCommandReceipt } from './types';
import { browseCrate, canonicalJson, sha256Hex, validateCrateManifest, type CrateShareGrant } from '../../dj/crateManifest';

export const MCP_SESSION_ID_HEADER = 'mcp-session-id' as const;
export const SUPPORTED_MCP_PROTOCOL_VERSIONS = [
    '2025-11-25',
    '2025-06-18',
    '2025-03-26',
    '2024-11-05',
] as const;

const DEFAULT_MCP_PROTOCOL_VERSION = '2025-03-26';

const STEM_SOURCE = 'One Strudel expression for the track. hosted_help lists every function, control and limit as strudelGuide, and hosted_sound_search finds every sound.';
const SCORE_SOURCE = 'A whole score: stack( with each stem under its own // DRUMS, // BASS, // MELODY, // VOICE or // FX line, then ). Every stem follows the strudelGuide in hosted_help and names only sounds that hosted_sound_search finds.';

export const HOSTED_MCP_SERVER_INFO = Object.freeze({
    name: 'strudel-studio-hosted',
    version: '0.3.0',
});

/**
 * The additive hosted MCP tool surface version. v1.4 adds `hosted_studio_hud`; every earlier tool
 * keeps its v1..v1.3 shape. `serverInfo.version` remains the server semver; this constant and
 * `hosted_studio_hud.version` identify the tool-surface contract (docs/STUDIO_MCP_V1_4_SPEC.md).
 */
export const HOSTED_MCP_CONTRACT_VERSION = '1.4' as const;

export const HOSTED_MCP_INSTRUCTIONS =
    'Pair first with hosted_pair_request (supports waitMs <= 25000 long-poll, no secret crosses chat) or hosted_pair_redeem; the client token never leaves the server. ' +
    'Use hosted_help for server capabilities, tools, scopes, pollAfterMs defaults and the Strudel you can write, and read studio://playbook before performing live. ' +
    'Never guess a sound name: hosted_sound_search finds them by name, type or mood, with their range and an example. Before you play a genre, read hosted_style_guide for it. ' +
    'Default mode is review-gated (setlists, pre-approved co-pilot slots via hosted_slot_fill, or reviewed drafts). ' +
    'Opt-in Performer mode (control scope with performerMinutes 5-60) requires the musician to explicitly toggle it on in the browser approval sheet; the musician can click Stop AI or press Esc at any time. ' +
    'Use hosted_take_wait instead of tight polling loops, arm cues at least 2 phrases (16 bars) ahead, and keep the studio window visible. ' +
    'Use hosted_studio_hud for one compact HUD with meter-aware lead time (4/4 and 7/8) before choosing the next safe bar.';

export interface HostedMcpResourceDefinition {
    uri: string;
    name: string;
    description: string;
    mimeType: string;
    text: string;
}

export const HOSTED_MCP_RESOURCES: readonly HostedMcpResourceDefinition[] = Object.freeze([
    {
        uri: 'studio://playbook',
        name: 'Live DJ Playbook',
        description: 'Timing budget, arming lead times, long-poll rules, hidden-tab checks, and approval boundaries.',
        mimeType: 'text/markdown',
        text: [
            '# StrudelAI Live DJ Playbook',
            '',
            '1. **Approvals are always human.** Never click Approve, Renew, or Performer mode on behalf of the musician. Call `hosted_pair_request` with `waitMs: 25000` (counted as 1 rate-limit call) and wait for the musician to click Approve in the studio approval sheet.',
            '2. **Use long-poll, never tight loops.** Wait for bar boundaries or cue landings with `hosted_take_wait({ untilBar, untilCueId, timeoutMs: 25000 })`. Respect `pollAfterMs` on pending replies.',
            '3. **Arm >= 2 phrases (16 bars) ahead.** Agent round-trip latency can reach 6-9 s (~4-5 bars at 128 BPM). Always arm score cues, mixer ramps, and co-pilot slot fills at least 2 phrases before their target bar.',
            '   - **Meter.** One cycle is one bar, 4/4 unless the score begins with a line such as `// METER 3/4` (5/4, 6/8, 7/8, 9/8 and 12/8 work too); `meter` in the take status says which one counts. BPM and `beat` always count quarter notes. A take keeps the meter it started in.',
            '   - **Moves inside a bar.** `beat` (from 1, quarter steps; up to 4.75 in 4/4) picks the place and `forBeats` the length, after which mixer controls go back by themselves. A one-beat drum cut before the drop: `{targetBar: 60, beat: 4, forBeats: 1, operations: [{type: "set_mute", trackId: "drums", muted: true}]}`. Setlist cues take the same two fields. `quantize: "next_beat"` acts as soon as possible.',
            '   - **Shape the sound.** `set_strip` moves one control of a stem or of `master`: `low`, `mid`, `high` (0 cuts, 1 is flat, 2 is +6 dB), `filter` (-1 dark, 0 off, 1 thin), `echo`, `reverb`, `volume` (0 to 1) and `stutter` (a slice of 1, 0.5, 0.25 or 0.125 beats). `durationBars` lets it glide. Bass swap: `{type: "set_strip", trackId: "bass", control: "low", value: 0}` on one downbeat, `value: 1` on another. Filter build: `{type: "set_strip", trackId: "master", control: "filter", from: -0.9, value: 0, durationBars: 8}`. Echo throw on the last beat: `{targetBar: 16, beat: 4, forBeats: 1, operations: [{type: "set_strip", trackId: "melody", control: "echo", value: 1}]}`. `mix.tone` in `hosted_take_status` lists every control that is away from rest.',
            '   - **Change the tempo.** A setlist cue of kind `tempo` takes `bpm` and, to glide there, `durationBars`: `{id: "up", bar: 49, kind: "tempo", label: "Up to 174", bpm: 174, durationBars: 8}`. In Performer mode: `{targetBar: 49, bpm: 174, bpmBars: 8}`. All other cues keep their bars, the echo and the stutter follow, and `bpm` in `hosted_take_status` is the tempo at that moment. A `go_back` leaves the tempo plan as it is.',
            '   - **The musician\'s own sounds.** `ownSounds` in `hosted_take_status` lists recordings they brought along, such as `my_vocal`. A loop of two bars plays in time as `s("my_loop").loopAt(2)`, cut into eighths as `s("my_loop").loopAt(2).chop(16)`.',
            '   - **Listen while you play.** `hearing` in `hosted_take_status` is what the last 8 seconds really sound like, after the faders and tone controls: `loudness` (LUFS), `peak` (dBFS, before the limiter at -1), `crestFactorDb`, the `low`, `mid` and `high` level, the `key`, `dropouts` in the speakers, `pumpingDb` (sidechain envelope groove on bass/melody), and `lowEndClash` (simultaneous 40-140 Hz sub overlap between drums and bass). `clear` says in how much of its playing time a stem is not covered by the rest: parts of a balanced mix are above 40, and below 25 a stem is hard to hear. `notes` name that stem and what covers it.',
            '   - **Listen before the crowd does (`hosted_rehearse`).** Call `hosted_rehearse({ source })` or `hosted_rehearse({ sections: [...] })` with only `read` or `draft` scope—even before Performer mode or Start! It plays four bars into memory (~2s) with zero speaker sound and returns `loudness` (LUFS), `peak` (dBFS), `key`, per-stem levels, and delta-LUFS jumps across sections. In Performer mode, `hosted_perform` also supports `macro` shortcuts (`pre_drop_cut_1b`, `pre_drop_cut_2b`, `dub_echo_throw`, `bass_swap_cut`, `bass_sub_slam`, `drum_stutter_fill_2b`, `master_lpf_riser_4b`) and batched `moves: [...]` (up to 16 timed bar/beat moves in one round-trip).',
            '4. **Keep the studio window visible (F-036 + F-027).** Check `hosted_take_status` for `pageVisible`, `workerClockActive`, `lateQueriesLastSec`, and `timingRisk`. Although the dedicated worker clock keeps Strudel running in hidden tabs, keeping the studio visible avoids OS/browser audio throttling.',
            '5. **Review-gated vs Performer mode.** By default, stage full setlists (`hosted_setlist_propose`) including optional pre-approved co-pilot `slot` cues filled via `hosted_slot_fill`, or stage track drafts (`hosted_draft_propose`). Opt-in Performer mode (`hosted_perform`, `hosted_take_control`) activates only when the musician explicitly enables the toggle for 5-60 min and obeys guardrails (-1 dBFS master limiter, Strudel validation, <= 1 score/bar, <= 8 mixer ops/bar, stem gain <= 1.0, instant Stop AI / Esc revoke). When something sounds wrong, `hosted_take_control` with `go_back` brings the safe loop back on the next bar, score and mixer; the set goes on at its next score cue. `save_loop` keeps a good moment as that loop. Until then it is the opening of the take.',
        ].join('\n'),
    },
    {
        uri: 'studio://strudel',
        name: 'The Strudel you can write',
        description: 'Every function, control, signal and limit that a pattern may use, with the values each one takes.',
        mimeType: 'text/markdown',
        text: STRUDEL_GUIDE,
    },
    {
        uri: 'studio://hooks',
        name: 'Studio DOM Test & Accessibility Hooks',
        description: 'Catalog of stable data-live-*, data-setlist-*, data-code-draft-*, data-code-*, data-ide-pair-*, and data-performer-* attributes.',
        mimeType: 'text/markdown',
        text: [
            '# Studio Stable DOM Hooks',
            '',
            '## Live Take Panel',
            '- `[data-live-take]` — Live take details root (`idle | running | tail | ended`)',
            '- `[data-live-take-tempo]` — Confirmed take tempo readout',
            '- `[data-live-timing-health]` — Timing health / worker clock / visibility status',
            '- `[data-live-sections-error]` — Inline live section map validation error',
            '- `[data-live-start]`, `[data-live-stop]` — Separate Start and Stop buttons',
            '- `[data-live-next]`, `[data-live-cue-list]`, `[data-live-ledger]` — Next cue chip, cue queue, and in-panel ledger table',
            '- `[data-live-copilot-chip]` — Sticky co-pilot ready chip (`A` key to arm at next phrase)',
            '- `[data-live-auto-download]` — Auto-download masters toggle (off by default)',
            '',
            '## Code Editor & Review Cards',
            '- `[data-code-run-mix]`, `[data-code-copy]`, `[data-code-stop]`, `[data-code-undo]` — Stable Code toolbar hooks',
            '- `[data-drum-samples]` — Drum sample mode (`samples | fallback`)',
            '- `[data-code-draft-review]`, `[data-code-draft-apply-now]`, `[data-code-draft-arm-phrase]`, `[data-code-draft-discard]` — In-Code draft review card',
            '- `[data-setlist-review]`, `[data-setlist-approve]`, `[data-setlist-discard]` — In-Code setlist review card',
            '',
            '## Pairing & Performer Mode',
            '- `[data-ide-pair-sheet]`, `[data-ide-pair-request]`, `[data-ide-pair-performer-toggle]`, `[data-ide-pair-approve]`, `[data-ide-pair-deny]` — Root-level floating approval sheet',
            '- `[data-performer-banner]`, `[data-performer-stop-ai]` — Active Performer mode banner and instant Stop AI button',
        ].join('\n'),
    },
    {
        uri: 'studio://bench',
        name: 'Live DJ Bench Spec Summary',
        description: 'Standard Live DJ Bench tasks, scoring dimensions, and anti-cheat rules for any IDE + model pair.',
        mimeType: 'text/markdown',
        text: [
            '# Live DJ Bench',
            '',
            'Tasks in `bench/live-dj/tasks/*.json`: `sunrise-64`, `drop-swap-32`, `copilot-duel-48`, `recovery-32`, `hidden-tab-32`, `performer-64`.',
            'Rules: MCP tools only (no DOM injection, no clicking browser Approve buttons). Auto-approve is restricted strictly to localhost runs with `AETHER_BENCH_AUTOAPPROVE=1`; hosted targets always require `--human`.',
            'Scoring: cue accuracy (planned === actual), slips & expirations, co-pilot phrase landing & key adherence, true peak <= -1 dBFS & LUFS, dropouts (late queries + RMS gaps), human interventions, time-to-pair, time-to-first-sound, RTT, and wall time.',
        ].join('\n'),
    },
]);

export interface HostedMcpPromptDefinition {
    name: string;
    description: string;
    arguments: Array<{ name: string; description: string; required: boolean }>;
}

export const HOSTED_MCP_PROMPTS: readonly HostedMcpPromptDefinition[] = Object.freeze([
    {
        name: 'perform_setlist',
        description: 'Plan, propose, wait for approval, and perform a bar-locked live setlist with >= 2 phrases lead time.',
        arguments: [
            { name: 'genre', description: 'Target genre or vibe (e.g. house, techno, ambient).', required: false },
            { name: 'bpm', description: 'Target BPM between 40 and 240 (default 128).', required: false },
            { name: 'bars', description: 'Total set length in bars (default 64).', required: false },
        ],
    },
    {
        name: 'copilot_answer',
        description: 'Craft a key-accurate Strudel answer for an upcoming co-pilot slot or next-phrase draft.',
        arguments: [
            { name: 'key', description: 'Musical key root (e.g. A, C, F#).', required: false },
            { name: 'scale', description: 'Scale name (e.g. minor, dorian, major).', required: false },
            { name: 'trackId', description: 'Target stem (drums, bass, melody, voice, fx).', required: false },
            { name: 'bar', description: 'Target entry bar for the answer.', required: false },
        ],
    },
]);

export interface HostedMcpToolDefinition {
    name: string;
    title: string;
    description: string;
    inputSchema: Record<string, unknown>;
    annotations: { readOnlyHint: boolean; openWorldHint: boolean };
}

const MCP_REQUEST_ID_SCHEMA = { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' };

const MCP_FADER_OP_SCHEMAS = [
    {
        type: 'object',
        properties: {
            type: { type: 'string', const: 'set_gain' },
            trackId: { type: 'string', enum: [...STUDIO_TRACKS] },
            gain: { type: 'number', minimum: 0, maximum: 1 },
        },
        required: ['type', 'trackId', 'gain'],
        additionalProperties: false,
    },
    {
        type: 'object',
        properties: {
            type: { type: 'string', const: 'set_mute' },
            trackId: { type: 'string', enum: [...STUDIO_TRACKS] },
            muted: { type: 'boolean' },
        },
        required: ['type', 'trackId', 'muted'],
        additionalProperties: false,
    },
    {
        type: 'object',
        properties: {
            type: { type: 'string', const: 'set_solo' },
            trackId: { type: 'string', enum: [...STUDIO_TRACKS] },
            solo: { type: 'boolean' },
        },
        required: ['type', 'trackId', 'solo'],
        additionalProperties: false,
    },
];

const MCP_BEAT_SCHEMA = {
    type: 'number', minimum: 1, maximum: 8.75, multipleOf: 0.25,
    description: 'Place inside the bar in quarter notes: 1 is the downbeat (default). In 4/4, 4 is the last beat and 4.5 the last off-beat.',
};
const MCP_FOR_BEATS_SCHEMA = {
    type: 'number', minimum: 0.25, maximum: 64, multipleOf: 0.25,
    description: 'Length in beats. The mixer controls then go back to where they were, so one command makes a one-beat drum cut. Mixer moves only.',
};
const MCP_LIVE_TIMING_SCHEMA = {
    type: 'object',
    properties: {
        takeId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' },
        afterBar: { type: 'integer', minimum: 0 },
        quantize: {
            type: 'string', enum: ['next_beat', 'next_bar', 'next_phrase'],
            description: 'next_beat acts on the first beat that is still free. next_bar and next_phrase (8 bars) count from afterBar.',
        },
        beat: MCP_BEAT_SCHEMA,
        forBeats: MCP_FOR_BEATS_SCHEMA,
    },
    required: ['takeId', 'afterBar', 'quantize'],
    additionalProperties: false,
};
const MCP_DURATION_SCHEMA = {
    type: 'number', minimum: 0.0625, maximum: 256, multipleOf: 0.0625,
    description: 'Length of the ramp in bars. 0.25 is one beat.',
};
const MCP_MIXER_OP_SCHEMA = {
    description: 'Timed mixer operation: set_gain, set_mute, set_solo, or set_strip for the EQ, filter, echo, reverb and stutter of a stem or of the master.',
    oneOf: [
        ...MCP_FADER_OP_SCHEMAS,
        {
            type: 'object',
            properties: {
                type: { type: 'string', const: 'set_strip' },
                trackId: { type: 'string', enum: [...CODE_CHANNELS], description: 'A stem, or master for the whole mix.' },
                control: { type: 'string', enum: [...MIX_CONTROLS] },
                value: {
                    type: 'number', minimum: -1, maximum: 2,
                    description: 'low, mid, high: 0 cuts the band, 1 is flat, 2 is +6 dB. filter: -1 dark, 0 off, 1 thin. echo, reverb, volume: 0 to 1. stutter: the slice in beats (1, 0.5, 0.25 or 0.125), 0 for none.',
                },
                from: { type: 'number', minimum: -1, maximum: 2, description: 'Where a ramp starts. Left out, it starts where the control stands.' },
                durationBars: MCP_DURATION_SCHEMA,
            },
            required: ['type', 'trackId', 'control', 'value'],
            additionalProperties: false,
        },
    ],
};
const MCP_LIVE_RAMP_SCHEMA = {
    type: 'object',
    description: 'Linear stem gain ramp starting from `from` over `durationBars`.',
    properties: {
        trackId: { type: 'string', enum: [...STUDIO_TRACKS] },
        from: { type: 'number', minimum: 0, maximum: 1 },
        durationBars: MCP_DURATION_SCHEMA,
    },
    required: ['trackId', 'from', 'durationBars'],
    additionalProperties: false,
};

const MCP_PERFORM_MOVE_SCHEMA = {
    type: 'object',
    description: 'One timed Performer move inside moves[] (requires targetBar or timing).',
    properties: {
        label: { type: 'string', minLength: 1, maxLength: 160 },
        timing: MCP_LIVE_TIMING_SCHEMA,
        targetBar: { type: 'integer', minimum: 1, maximum: 4096 },
        beat: MCP_BEAT_SCHEMA,
        forBeats: MCP_FOR_BEATS_SCHEMA,
        source: { type: 'string', minLength: 1, maxLength: 32768, description: SCORE_SOURCE },
        edits: {
            type: 'array',
            minItems: 1,
            maxItems: 5,
            items: {
                type: 'object',
                properties: {
                    trackId: { type: 'string', enum: [...STUDIO_TRACKS] },
                    source: { type: 'string', minLength: 1, maxLength: 4096, description: STEM_SOURCE },
                },
                required: ['trackId', 'source'],
                additionalProperties: false,
            },
        },
        operations: { type: 'array', minItems: 1, maxItems: 8, items: MCP_MIXER_OP_SCHEMA },
        ramps: { type: 'array', minItems: 1, maxItems: 5, items: MCP_LIVE_RAMP_SCHEMA },
        macro: { type: 'string', enum: [...DJ_MACRO_IDS], description: 'Quantized DJ macro shortcut (expands to beat-placed mixer ops + forBeats auto-restore).' },
        bpm: { type: 'integer', minimum: 40, maximum: 240 },
        bpmBars: MCP_DURATION_SCHEMA,
        anyway: { type: 'boolean', const: true },
    },
    additionalProperties: false,
};

const MCP_DJ_SET_PLAN_SCHEMA = {
    type: 'object',
    description: 'Version 1 DJ set plan (distinct bundled demo tracks on decks A/B and a 4-, 8-, or 16-bar transition).',
    properties: {
        version: { type: 'integer', const: 1 },
        decks: {
            oneOf: [
                {
                    type: 'object',
                    properties: {
                        A: { type: 'string', const: 'dj-demo-extended' },
                        B: { type: 'string', const: 'dj-demo-drama' },
                    },
                    required: ['A', 'B'],
                    additionalProperties: false,
                },
                {
                    type: 'object',
                    properties: {
                        A: { type: 'string', const: 'dj-demo-drama' },
                        B: { type: 'string', const: 'dj-demo-extended' },
                    },
                    required: ['A', 'B'],
                    additionalProperties: false,
                },
            ],
        },
        transition: {
            type: 'object',
            properties: {
                from: { type: 'string', enum: ['A', 'B'] },
                bars: { type: 'integer', enum: [4, 8, 16] },
            },
            required: ['from', 'bars'],
            additionalProperties: false,
        },
    },
    required: ['version', 'decks', 'transition'],
    additionalProperties: false,
};

const MCP_LANE_PLAN_SCHEMA = {
    description: 'Structured plan matching the hosted v1.2 schema for the selected lane (arrangement, ssnn, voice, mixer, or dj).',
    oneOf: [
        {
            type: 'object',
            description: 'Arrangement lane plan (version 1).',
            properties: {
                version: { type: 'integer', const: 1 },
                baseRevision: { type: 'integer', minimum: 0 },
                command: {
                    type: 'object',
                    properties: { type: { type: 'string' } },
                    required: ['type'],
                    additionalProperties: true,
                },
            },
            required: ['version', 'baseRevision', 'command'],
            additionalProperties: false,
        },
        {
            type: 'object',
            description: 'SSNN factory preset (version 1) or gene/match operation plan (version 2).',
            properties: {
                version: { type: 'integer', enum: [1, 2] },
                baseRevision: { type: 'integer', minimum: 0 },
                presetId: { type: 'integer', enum: [1, 2, 3] },
                overrides: { type: 'object', additionalProperties: true },
                operation: {
                    type: 'object',
                    properties: { kind: { type: 'string', enum: ['set-genes', 'edit-genes', 'use-candidate', 'match-start', 'match-cancel'] } },
                    required: ['kind'],
                    additionalProperties: true,
                },
            },
            required: ['version', 'baseRevision'],
            additionalProperties: false,
        },
        {
            type: 'object',
            description: 'Voice preset plan (version 1).',
            properties: {
                version: { type: 'integer', const: 1 },
                baseRevision: { type: 'integer', minimum: 0 },
                presetId: { type: 'string', minLength: 1 },
                ambience: {
                    type: 'object',
                    properties: {
                        type: { type: 'string' },
                        volume: { type: 'number', minimum: 0, maximum: 0.4 },
                    },
                    required: ['type', 'volume'],
                    additionalProperties: false,
                },
                overrides: { type: 'object', additionalProperties: true },
            },
            required: ['version', 'baseRevision', 'presetId'],
            additionalProperties: false,
        },
        {
            type: 'object',
            description: 'Mixer plan (version 1): 1 to 12 tempo, scale, gain, mute, solo, or FX operations.',
            properties: {
                version: { type: 'integer', const: 1 },
                baseRevision: { type: 'integer', minimum: 0 },
                operations: {
                    type: 'array',
                    minItems: 1,
                    maxItems: 12,
                    items: {
                        oneOf: [
                            {
                                type: 'object',
                                properties: { type: { type: 'string', const: 'set_tempo' }, bpm: { type: 'integer', minimum: 40, maximum: 240 } },
                                required: ['type', 'bpm'],
                                additionalProperties: false,
                            },
                            {
                                type: 'object',
                                properties: { type: { type: 'string', const: 'set_scale' }, scale: { type: 'string', maxLength: 32 } },
                                required: ['type', 'scale'],
                                additionalProperties: false,
                            },
                            ...MCP_FADER_OP_SCHEMAS,
                            {
                                type: 'object',
                                properties: {
                                    type: { type: 'string', const: 'set_fx' },
                                    trackId: { type: 'string', enum: [...STUDIO_TRACKS] },
                                    effect: { type: 'string', enum: ['lpf', 'reverb', 'delay', 'distortion', 'speed', 'pitch'] },
                                    value: { type: 'number', minimum: 0, maximum: 1 },
                                },
                                required: ['type', 'trackId', 'effect', 'value'],
                                additionalProperties: false,
                            },
                        ],
                    },
                },
            },
            required: ['version', 'baseRevision', 'operations'],
            additionalProperties: false,
        },
        MCP_DJ_SET_PLAN_SCHEMA,
    ],
};

const MCP_SETLIST_PLAN_SCHEMA = {
    type: 'object',
    description: 'Version 1 live setlist plan containing 1 to 32 bar-timed cues.',
    properties: {
        version: { type: 'integer', const: 1 },
        name: { type: 'string', minLength: 1, maxLength: 120 },
        bpm: { type: 'integer', minimum: 40, maximum: 240 },
        endBar: { type: 'integer', minimum: 1, maximum: 4096 },
        startMix: {
            type: 'object',
            properties: {
                drums: { type: 'number', minimum: 0, maximum: 1 },
                bass: { type: 'number', minimum: 0, maximum: 1 },
                melody: { type: 'number', minimum: 0, maximum: 1 },
                voice: { type: 'number', minimum: 0, maximum: 1 },
                fx: { type: 'number', minimum: 0, maximum: 1 },
            },
            additionalProperties: false,
        },
        replacesRequestId: MCP_REQUEST_ID_SCHEMA,
        cues: {
            type: 'array',
            minItems: 1,
            maxItems: 32,
            items: {
                type: 'object',
                properties: {
                    id: MCP_REQUEST_ID_SCHEMA,
                    bar: { type: 'integer', minimum: 1, maximum: 4096 },
                    beat: MCP_BEAT_SCHEMA,
                    forBeats: MCP_FOR_BEATS_SCHEMA,
                    label: { type: 'string', minLength: 1, maxLength: 160 },
                    kind: { type: 'string', enum: [...HOSTED_CUE_KINDS] },
                    source: { type: 'string', minLength: 1, maxLength: 32768, description: SCORE_SOURCE },
                    edits: {
                        type: 'array',
                        minItems: 1,
                        maxItems: 5,
                        items: {
                            type: 'object',
                            properties: {
                                trackId: { type: 'string', enum: [...STUDIO_TRACKS] },
                                source: { type: 'string', minLength: 1, maxLength: 4096, description: STEM_SOURCE },
                            },
                            required: ['trackId', 'source'],
                            additionalProperties: false,
                        },
                    },
                    trackId: { type: 'string', enum: [...STUDIO_TRACKS] },
                    from: { type: 'number', minimum: 0, maximum: 1 },
                    to: { type: 'number', minimum: 0, maximum: 1 },
                    durationBars: MCP_DURATION_SCHEMA,
                    operations: { type: 'array', minItems: 1, maxItems: 5, items: MCP_MIXER_OP_SCHEMA },
                    ramps: { type: 'array', minItems: 1, maxItems: 5, items: MCP_LIVE_RAMP_SCHEMA },
                    gate: { type: 'string', enum: ['stop'] },
                    bpm: { type: 'integer', minimum: 40, maximum: 240, description: 'The new tempo of a tempo cue. It jumps on the beat, or glides over durationBars.' },
                    fillBy: { type: 'integer', minimum: 1, maximum: 4096 },
                    constraints: {
                        type: 'object',
                        properties: {
                            key: { type: 'string', minLength: 1, maxLength: 16 },
                            scale: { type: 'string', minLength: 1, maxLength: 40 },
                            maxGain: { type: 'number', minimum: 0.05, maximum: 1 },
                            sounds: { type: 'array', minItems: 1, maxItems: 16, items: { type: 'string', minLength: 1, maxLength: 60 } },
                            maxEventsPerBar: { type: 'integer', minimum: 1, maximum: 64 },
                        },
                        additionalProperties: false,
                    },
                },
                required: ['id', 'bar', 'label', 'kind'],
                additionalProperties: false,
            },
        },
    },
    required: ['version', 'name', 'cues'],
    additionalProperties: false,
};

// MCP v1.4 shared JSON-schema fragments (kept in step with the zod schemas in hostedLanes.ts).
const MCP_V14_STEM_IDS = ['drums', 'bass', 'vocals', 'other'];
const MCP_V14_TRANSITION_BARS = [4, 8, 16, 32];
const MCP_V14_TRANSITION_STYLES = ['eq_bass_swap', 'filter_blend', 'dub_echo_out', 'hard_cut', 'loop_roll_build', 'spinback'];
const MCP_V14_EDITS_SCHEMA = {
    type: 'array',
    minItems: 1,
    maxItems: 5,
    items: {
        type: 'object',
        properties: {
            trackId: { type: 'string', enum: [...STUDIO_TRACKS] },
            source: { type: 'string', minLength: 1, maxLength: 4096 },
        },
        required: ['trackId', 'source'],
        additionalProperties: false,
    },
};
const MCP_V14_DECK_OPS_SCHEMA = {
    type: 'array',
    minItems: 1,
    maxItems: 16,
    items: {
        type: 'object',
        properties: {
            deck: { type: 'string', enum: ['A', 'B'] },
            action: { type: 'string', enum: ['load', 'play', 'pause', 'cue', 'loop', 'eq', 'filter', 'fader', 'key_lock', 'mode', 'beatmatch', 'stop'] },
            value: { type: ['string', 'number', 'boolean'] },
            band: { type: 'string', enum: ['low', 'mid', 'high'] },
        },
        required: ['deck', 'action'],
        additionalProperties: false,
    },
};
const MCP_V14_STEM_OPS_SCHEMA = {
    type: 'array',
    minItems: 1,
    maxItems: 16,
    items: {
        type: 'object',
        properties: {
            deck: { type: 'string', enum: ['A', 'B'] },
            stem: { type: 'string', enum: [...MCP_V14_STEM_IDS, 'all'] },
            action: { type: 'string', enum: ['mute', 'solo', 'gain', 'restore'] },
            value: { type: ['number', 'boolean'] },
        },
        required: ['deck', 'stem', 'action'],
        additionalProperties: false,
    },
};
const MCP_V14_TRANSITION_SCHEMA = {
    type: 'object',
    properties: {
        from: { type: 'string', enum: ['A', 'B'] },
        bars: { type: 'integer', enum: MCP_V14_TRANSITION_BARS },
        style: { type: 'string', enum: MCP_V14_TRANSITION_STYLES },
    },
    required: ['from', 'bars', 'style'],
    additionalProperties: false,
};
const MCP_V14_CODE_EDITS_SCHEMA = {
    type: 'array',
    minItems: 1,
    maxItems: 5,
    items: {
        type: 'object',
        properties: {
            trackId: { type: 'string', enum: [...STUDIO_TRACKS] },
            source: { type: 'string', minLength: 1, maxLength: 4096 },
        },
        required: ['trackId', 'source'],
        additionalProperties: false,
    },
};
const MCP_V14_MIXER_OPS_SCHEMA = {
    type: 'array',
    minItems: 1,
    maxItems: 8,
    items: {
        type: 'object',
        properties: {
            trackId: { type: 'string', enum: [...CODE_CHANNELS] },
            control: { type: 'string', enum: [...MIX_CONTROLS] },
            value: { type: 'number' },
            durationBars: { type: 'number', minimum: 0.0625, maximum: 256 },
        },
        required: ['trackId', 'control', 'value'],
        additionalProperties: false,
    },
};

export const HOSTED_MCP_TOOLS: readonly HostedMcpToolDefinition[] = Object.freeze([
    {
        name: 'hosted_pair_redeem',
        title: 'Pair with the hosted studio',
        description:
            'Redeem the one-use pairing code from the browser studio. Returns sessionId, scopes and expiry; ' +
            'the IDE bearer token stays inside the server and is never exposed. Further tools fail with not_paired before this.',
        inputSchema: {
            type: 'object',
            properties: {
                code: {
                    type: 'string',
                    pattern: '^[A-Za-z0-9_-]{24}$',
                    description: 'One-use pairing code from the browser studio. Single-use: a retry fails with invalid_pair_code.',
                },
            },
            required: ['code'],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_project_read',
        title: 'Read the hosted project',
        description:
            'Read the paired session project: revision and the drums, bass, melody, voice and fx track sources (plain text). Read-only.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        annotations: { readOnlyHint: true, openWorldHint: false },
    },
    {
        name: 'hosted_bass_read',
        title: 'Read the bass track',
        description: 'Read the paired project revision and the bass track source. Read-only.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        annotations: { readOnlyHint: true, openWorldHint: false },
    },
    {
        name: 'hosted_draft_propose',
        title: 'Propose a track draft',
        description:
            'Stage a single-track draft for review with requestId, trackId, baseRevision and source. ' +
            'Staging never applies the draft and never starts playback: pending and staged never mean applied on their own.',
        inputSchema: {
            type: 'object',
            properties: {
                requestId: {
                    type: 'string',
                    pattern: '^[A-Za-z0-9_-]{1,80}$',
                    description: 'Idempotency key. Retrying with identical content replays the receipt; differing content fails with request_conflict.',
                },
                trackId: { type: 'string', enum: [...STUDIO_TRACKS] },
                baseRevision: {
                    type: 'integer',
                    minimum: 0,
                    description: 'Project revision the draft was written against. Stale values fail with revision_conflict.',
                },
                source: { type: 'string', maxLength: 4096, description: STEM_SOURCE },
            },
            required: ['requestId', 'trackId', 'baseRevision', 'source'],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_request_status',
        title: 'Read a draft request status',
        description:
            'Read a draft receipt and whether it has been applied. The server has no applied status: ' +
            'applied is derived from the proposal recorded by THIS MCP session plus the published revision and track, ' +
            'and is null for requestIds this session never proposed.',
        inputSchema: {
            type: 'object',
            properties: { requestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' } },
            required: ['requestId'],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: true, openWorldHint: false },
    },
    {
        name: 'hosted_transport',
        title: 'Queue a short-lived transport command',
        description:
            'Queue a short-lived start or stop command (v1.1 perform scope). Never modifies tracks or revision; ' +
            'browser audio must already be unlocked by the musician.',
        inputSchema: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: ['start', 'stop'] },
                requestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' },
            },
            required: ['action'],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_command_status',
        title: 'Read a perform command status',
        description:
            'Read a perform command receipt (pending, scheduled, rejected, expired, completed, or cancelled). Read-only.',
        inputSchema: {
            type: 'object',
            properties: { requestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' } },
            required: ['requestId'],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: true, openWorldHint: false },
    },
    {
        name: 'hosted_lane_propose',
        title: 'Propose a lane plan draft',
        description:
            'Stage a structured lane draft (arrangement, ssnn, voice, mixer, or dj) for musician review (draft scope). ' +
            'Requires the browser to share that lane; staging never applies the plan automatically.',
        inputSchema: {
            type: 'object',
            properties: {
                lane: { type: 'string', enum: [...HOSTED_LANES] },
                plan: MCP_LANE_PLAN_SCHEMA,
                requestId: {
                    type: 'string',
                    pattern: '^[A-Za-z0-9_-]{1,80}$',
                    description: 'Optional idempotency key. Generated automatically when omitted.',
                },
            },
            required: ['lane', 'plan'],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_dj_read',
        title: 'Read the shared DJ state',
        description:
            'Read the shared DJ snapshot (djRevision, decks A/B, crossfader, automation). ' +
            'Fails with dj_unavailable when the browser is not sharing the DJ lane. Read-only.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        annotations: { readOnlyHint: true, openWorldHint: false },
    },
    {
        name: 'hosted_dj_propose_set',
        title: 'Propose a DJ set plan',
        description:
            'Stage a DJ set plan (bundled demo tracks for decks A/B and transition) for musician review (draft scope). ' +
            'Requires the browser to share the DJ lane; staging never decodes or starts playback automatically.',
        inputSchema: {
            type: 'object',
            properties: {
                plan: MCP_DJ_SET_PLAN_SCHEMA,
                requestId: {
                    type: 'string',
                    pattern: '^[A-Za-z0-9_-]{1,80}$',
                    description: 'Optional idempotency key. Generated automatically when omitted.',
                },
            },
            required: ['plan'],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_dj_perform',
        title: 'Queue a short-lived DJ perform command',
        description:
            'Queue a short-lived DJ command (play with deck A/B, perform_transition with planRequestId, or stop) under explicit perform scope. ' +
            'Check completion or cancellation of perform_transition with hosted_command_status.',
        inputSchema: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: ['play', 'perform_transition', 'stop'] },
                deck: { type: 'string', enum: ['A', 'B'], description: 'Required when action is play.' },
                planRequestId: {
                    type: 'string',
                    pattern: '^[A-Za-z0-9_-]{1,80}$',
                    description: 'Required when action is perform_transition.',
                },
                requestId: {
                    type: 'string',
                    pattern: '^[A-Za-z0-9_-]{1,80}$',
                    description: 'Optional idempotency key. Generated automatically when omitted.',
                },
            },
            required: ['action'],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_multi_draft_propose',
        title: 'Propose a multi-track draft',
        description:
            'Stage a multi-track batch (2 to 5 distinct tracks) at one baseRevision for musician review (draft scope). ' +
            'Validates every track source; staging never applies the batch or starts playback automatically.',
        inputSchema: {
            type: 'object',
            properties: {
                baseRevision: {
                    type: 'integer',
                    minimum: 0,
                    description: 'Tracks revision the multi-track batch was written against. Stale values fail with revision_conflict.',
                },
                edits: {
                    type: 'array',
                    minItems: HOSTED_MULTI_TRACK_MIN,
                    maxItems: HOSTED_MULTI_TRACK_MAX,
                    items: {
                        type: 'object',
                        properties: {
                            trackId: { type: 'string', enum: [...STUDIO_TRACKS] },
                            source: { type: 'string', maxLength: 4096, description: STEM_SOURCE },
                        },
                        required: ['trackId', 'source'],
                        additionalProperties: false,
                    },
                    description: 'Two to five distinct whole-track replacements reviewed and applied as one revision.',
                },
                requestId: {
                    type: 'string',
                    pattern: '^[A-Za-z0-9_-]{1,80}$',
                    description: 'Optional idempotency key. Generated automatically when omitted.',
                },
            },
            required: ['baseRevision', 'edits'],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_range_draft_propose',
        title: 'Propose a track character-range draft',
        description:
            'Stage a [start, end) UTF-16 character range replacement on one track at baseRevision for musician review (draft scope). ' +
            'expected must equal the exact slice of the track; staging never applies the edit or starts playback automatically.',
        inputSchema: {
            type: 'object',
            properties: {
                trackId: { type: 'string', enum: [...STUDIO_TRACKS] },
                baseRevision: {
                    type: 'integer',
                    minimum: 0,
                    description: 'Tracks revision the range edit was written against. Stale values fail with revision_conflict.',
                },
                start: {
                    type: 'integer',
                    minimum: 0,
                    maximum: HOSTED_RANGE_OFFSET_MAX,
                    description: 'Zero-based inclusive UTF-16 start offset into the exact track source.',
                },
                end: {
                    type: 'integer',
                    minimum: 0,
                    maximum: HOSTED_RANGE_OFFSET_MAX,
                    description: 'Zero-based exclusive UTF-16 end offset into the exact track source.',
                },
                expected: {
                    type: 'string',
                    maxLength: HOSTED_RANGE_TEXT_MAX,
                    description: 'Exact text currently at [start, end); mismatch fails with range_conflict.',
                },
                replacement: {
                    type: 'string',
                    maxLength: HOSTED_RANGE_TEXT_MAX,
                    description: 'Replacement text for [start, end). Empty string deletes.',
                },
                requestId: {
                    type: 'string',
                    pattern: '^[A-Za-z0-9_-]{1,80}$',
                    description: 'Optional idempotency key. Generated automatically when omitted.',
                },
            },
            required: ['trackId', 'baseRevision', 'start', 'end', 'expected', 'replacement'],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_pair_request',
        title: 'Request browser-approved IDE pairing',
        description:
            'Ask the open browser studio to approve an IDE connection by confirming a short 3-word phrase in the root approval sheet. ' +
            'No secret crosses chat or the terminal. Supports waitMs (<= 25000) long-poll counted as one rate-limit call and returns pollAfterMs while pending. ' +
            'Include "control" in scopes plus performerMinutes (5-60) to request opt-in Performer mode (off by default unless the musician toggles it on).',
        inputSchema: {
            type: 'object',
            properties: {
                scopes: {
                    type: 'array',
                    minItems: 1,
                    maxItems: 4,
                    items: { type: 'string', enum: ['read', 'draft', 'perform', 'control'] },
                    description: 'Requested scopes. Defaults to ["read","draft","perform"]. Include "control" only to request opt-in Performer mode.',
                },
                performerMinutes: {
                    type: 'integer',
                    minimum: 5,
                    maximum: 60,
                    description: 'Requested Performer mode window in minutes (5-60, default 15) when "control" is requested.',
                },
                clientLabel: { type: 'string', minLength: 1, maxLength: 80, description: 'Optional IDE client label shown in the approval sheet.' },
                room: {
                    type: 'string',
                    pattern: '^[A-Za-z0-9_-]{1,80}$',
                    description: 'Optional studio room ID (?room=<id>) so only the matching browser tab surfaces this pairing request.',
                },
                requestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$', description: 'Optional request ID to create or poll status.' },
                waitMs: {
                    type: 'integer',
                    minimum: 0,
                    maximum: 25000,
                    description: 'Optional long-poll timeout in ms (up to 25000). Returns immediately when status changes; counted as one rate-limit call.',
                },
            },
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_take_status',
        title: 'Read live take status and meters',
        description:
            'Read live take bar, phrase, section, next armed cues, recent ledger entries, the mix (faders, mutes, solos and every strip control away from rest) peak/RMS meter levels (dBFS), what the last 8 seconds really sound like (hearing: loudness, balance, key, dropouts, and which stem is hard to hear), and what the last rehearsed scores sound like. Read-only.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        annotations: { readOnlyHint: true, openWorldHint: false },
    },
    {
        name: 'hosted_setlist_propose',
        title: 'Propose a full live setlist for musician approval',
        description:
            'Stage a setlist of bar-timed cues (scores, ramps, mixer moves, gates) for one-click musician approval in the Code view (draft scope). ' +
            'Updates during a running take may change only cues that have not fired and require re-approval.',
        inputSchema: {
            type: 'object',
            properties: {
                plan: MCP_SETLIST_PLAN_SCHEMA,
                requestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$', description: 'Optional idempotency key.' },
            },
            required: ['plan'],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_cue_arm',
        title: 'Arm or cancel a timed live cue',
        description:
            'Arm a cue on a beat, bar or phrase (score snapshot from an approved setlist, reviewed draft, or timed mixer/ramp move) under explicit perform scope (never control). ' +
            'Arm at least 2 phrases (16 bars) ahead; acks transition armed (with targetBar) -> applied (with actualBar).',
        inputSchema: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: ['arm', 'cancel'], description: 'Defaults to arm.' },
                timing: MCP_LIVE_TIMING_SCHEMA,
                ramps: {
                    type: 'array',
                    minItems: 1,
                    maxItems: 5,
                    items: MCP_LIVE_RAMP_SCHEMA,
                },
                operations: {
                    type: 'array',
                    minItems: 1,
                    maxItems: 5,
                    items: MCP_MIXER_OP_SCHEMA,
                },
                setlistRequestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' },
                cueId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' },
                draftRequestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' },
                label: { type: 'string', minLength: 1, maxLength: 160 },
                requestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' },
            },
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_take_wait',
        title: 'Long-poll live take status until a bar or cue settles',
        description:
            'Wait up to timeoutMs (<= 25000) until the live take reaches untilBar, untilCueId settles, or the take ends. Read scope, counted as one call. Prefer this over tight polling.',
        inputSchema: {
            type: 'object',
            properties: {
                untilBar: { type: 'integer', minimum: 1, maximum: 4096, description: 'Return as soon as take.bar >= untilBar or the take ends.' },
                untilCueId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$', description: 'Return as soon as this cue appears in the ledger or settles.' },
                timeoutMs: { type: 'integer', minimum: 0, maximum: 25000, description: 'Maximum wait in ms (default 15000, max 25000).' },
            },
            additionalProperties: false,
        },
        annotations: { readOnlyHint: true, openWorldHint: false },
    },
    {
        name: 'hosted_slot_fill',
        title: 'Fill a pre-approved co-pilot setlist slot',
        description:
            'Fill a musician-approved co-pilot slot cue from an approved setlist (perform scope). Validated against Strudel syntax, scale, and slot constraints, then armed automatically for the slot bar with Undo and ✕ cancel.',
        inputSchema: {
            type: 'object',
            properties: {
                setlistRequestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' },
                slotId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' },
                source: { type: 'string', minLength: 1, maxLength: 4096, description: STEM_SOURCE },
                requestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' },
            },
            required: ['setlistRequestId', 'slotId', 'source'],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_perform',
        title: 'Perform a live edit or mixer move in opt-in Performer mode',
        description:
            'Requires active opt-in Performer mode (control scope before controlExpiresAt). Schedules edits, mixer ops, or ramps on any beat, bar or phrase under guardrails (-1 dBFS limiter, <= 1 score/bar, <= 8 mixer ops/bar, gain <= 1.0). Inside a take bpm needs targetBar or timing; bpmBars lets the tempo glide. A timed score is rehearsed first and held back when a sound is missing, it has an error or it is 6 dB louder than anything so far.',
        inputSchema: {
            type: 'object',
            properties: {
                label: { type: 'string', minLength: 1, maxLength: 160 },
                timing: MCP_LIVE_TIMING_SCHEMA,
                targetBar: { type: 'integer', minimum: 1, maximum: 4096, description: 'Exact bar, instead of timing. Add beat and forBeats for a move such as "mute drums on bar 60, beat 4, for one beat".' },
                beat: MCP_BEAT_SCHEMA,
                forBeats: MCP_FOR_BEATS_SCHEMA,
                source: { type: 'string', minLength: 1, maxLength: 32768, description: SCORE_SOURCE },
                edits: {
                    type: 'array',
                    minItems: 1,
                    maxItems: 5,
                    items: {
                        type: 'object',
                        properties: {
                            trackId: { type: 'string', enum: [...STUDIO_TRACKS] },
                            source: { type: 'string', minLength: 1, maxLength: 4096, description: STEM_SOURCE },
                        },
                        required: ['trackId', 'source'],
                        additionalProperties: false,
                    },
                },
                operations: { type: 'array', minItems: 1, maxItems: 8, items: MCP_MIXER_OP_SCHEMA },
                ramps: { type: 'array', minItems: 1, maxItems: 5, items: MCP_LIVE_RAMP_SCHEMA },
                macro: {
                    type: 'string',
                    enum: [...DJ_MACRO_IDS],
                    description: 'Quantized live DJ macro shortcut (pre_drop_cut_1b, pre_drop_cut_2b, dub_echo_throw, bass_swap_cut, bass_sub_slam, drum_stutter_fill_2b, master_lpf_riser_4b).',
                },
                moves: {
                    type: 'array',
                    minItems: 1,
                    maxItems: 16,
                    items: MCP_PERFORM_MOVE_SCHEMA,
                    description: 'Batch up to 16 timed bar/beat moves (e.g. filter riser + echo throw + 2-beat cut + drop score) in one single round-trip.',
                },
                bpm: { type: 'integer', minimum: 40, maximum: 240, description: 'New tempo. Inside a take it needs targetBar or timing. Every later cue keeps its bar.' },
                bpmBars: { ...MCP_DURATION_SCHEMA, description: 'Bars over which the tempo glides to bpm. Without it the tempo jumps on the beat.' },
                rehearse: { type: 'boolean', const: true, description: 'Play the first four bars of source or edits into memory only. Nothing is armed or heard. The report is in rehearsals of hosted_take_status.' },
                anyway: { type: 'boolean', const: true, description: 'Arm the score even if its rehearsal finds a problem, for a drop that should be much louder.' },
                requestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' },
            },
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_take_control',
        title: 'Start or stop a live take, or go back to the safe loop',
        description:
            'Requires active opt-in Performer mode (control scope). Starts or stops a live take on the studio clock. save_loop keeps what plays now, with the mixer, as the safe loop. go_back brings it back on the next bar when something went wrong.',
        inputSchema: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: ['start', 'stop', 'save_loop', 'go_back'] },
                bars: { type: 'integer', minimum: 1, maximum: 4096 },
                tailSeconds: { type: 'number', minimum: 0, maximum: 60 },
                bpm: { type: 'integer', minimum: 40, maximum: 240 },
                checkTake: { type: 'boolean' },
                sections: {
                    type: 'array',
                    maxItems: 32,
                    items: {
                        type: 'object',
                        properties: {
                            bar: { type: 'integer', minimum: 1, maximum: 4096 },
                            name: { type: 'string', minLength: 1, maxLength: 160 },
                        },
                        required: ['bar', 'name'],
                        additionalProperties: false,
                    },
                },
                requestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' },
            },
            required: ['action'],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_sound_search',
        title: 'Find a sound',
        description:
            'Search the 1,000 sounds the studio can play: instruments, synths, drum machines, percussion, breaks and effects. Search by name, type or mood, such as "warm pad", "808 kick", "japanese" or "bajo". Returns exact names for s("..."), what they are, the notes they play well and a line that plays them. Works before or after pairing. Read-only.',
        inputSchema: {
            type: 'object',
            properties: {
                query: { type: 'string', maxLength: 80, description: 'What to look for. Leave it out to list the everyday sounds of a type.' },
                type: { type: 'string', enum: [...SOUND_TYPES] },
                limit: { type: 'integer', minimum: 1, maximum: 40, description: 'How many sounds to return. 12 by default.' },
            },
            additionalProperties: false,
        },
        annotations: { readOnlyHint: true, openWorldHint: false },
    },
    {
        name: 'hosted_style_guide',
        title: 'Learn a style',
        description:
            'How a genre works before you write it: tempo, rhythm, bass, harmony, lead, sounds, form, what to avoid, and a few bars as a model for each stem. Knows 60 styles, from bossa nova, tango and amapiano to gamelan and film score, by name or by a musician who stands for one. Without a style it lists them. Works before or after pairing. Read-only.',
        inputSchema: {
            type: 'object',
            properties: { style: { type: 'string', maxLength: 80, description: 'A genre or a musician, such as "bossa nova", "cumbia" or "Hans Zimmer".' } },
            additionalProperties: false,
        },
        annotations: { readOnlyHint: true, openWorldHint: false },
    },
    {
        name: 'hosted_rehearse',
        title: 'Silently rehearse a score or multi-section setlist into memory',
        description:
            'Plays four bars of a score (or 1-16 setlist sections) into memory in the paired browser with zero audible speaker output and zero track edits (read or draft scope; works before Performer mode and before Start). Waits up to waitMs (default 12000) and returns loudness (LUFS), peak (dBFS), key, per-stem levels, problems, and delta-LUFS jumps across sections.',
        inputSchema: {
            type: 'object',
            properties: {
                source: { type: 'string', minLength: 1, maxLength: 32768, description: SCORE_SOURCE },
                edits: {
                    type: 'array',
                    minItems: 1,
                    maxItems: 5,
                    items: {
                        type: 'object',
                        properties: {
                            trackId: { type: 'string', enum: [...STUDIO_TRACKS] },
                            source: { type: 'string', minLength: 1, maxLength: 4096, description: STEM_SOURCE },
                        },
                        required: ['trackId', 'source'],
                        additionalProperties: false,
                    },
                },
                sections: {
                    type: 'array',
                    minItems: 1,
                    maxItems: 16,
                    items: {
                        type: 'object',
                        properties: {
                            bar: { type: 'integer', minimum: 1, maximum: 4096 },
                            label: { type: 'string', minLength: 1, maxLength: 160 },
                            source: { type: 'string', minLength: 1, maxLength: 32768, description: SCORE_SOURCE },
                        },
                        required: ['bar', 'source'],
                        additionalProperties: false,
                    },
                    description: 'Ordered setlist score sections to rehearse sequentially for gain-staging and delta-LUFS checks.',
                },
                bar: { type: 'integer', minimum: 1, maximum: 4096 },
                bpm: { type: 'integer', minimum: 40, maximum: 240 },
                waitMs: { type: 'integer', minimum: 0, maximum: 25000, description: 'Long-poll wait for rehearsal report in ms (default 12000, max 25000; 0 returns pending receipt).' },
                requestId: MCP_REQUEST_ID_SCHEMA,
            },
            additionalProperties: false,
        },
        annotations: { readOnlyHint: true, openWorldHint: false },
    },
    {
        name: 'hosted_help',
        title: 'Inspect hosted studio MCP version, tools, scopes, limits, and pairing state',
        description:
            'Returns server version, available tools with required scopes, rate caps, pollAfterMs defaults, resources, prompts, and current pairing/Performer state. Works before or after pairing.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        annotations: { readOnlyHint: true, openWorldHint: false },
    },
    {
        name: 'hosted_studio_hud',
        title: 'One compact live HUD with meter-aware lead time',
        description:
            'Read one compact StudioHudV14 view of the live studio: protocolVersion 1.4, bar, beat, meter, BPM, nextSafeBar, meter-aware ' +
            'leadTimeMs and leadTimeBars (4/4 and 7/8; 50 ms scheduling cutoff), hybrid decks A/B, codeTracks state, queuedMoves, ' +
            'controller ownership, speaker-aware audioHealth and Ears v3 (4-band sub-bass + metadata). Additive fields: stems, ' +
            'controllerHealth, level headroom, leadTimeCutoffMs and performerTelemetry. Optional intendedMoveNote / postponedReason / ' +
            'intent record performer intent (telemetry only; they never schedule anything); beatPhase (0..1) refines lead time within ' +
            'the reported beat. Read-only.',
        inputSchema: {
            type: 'object',
            properties: {
                intendedMoveNote: {
                    type: 'string',
                    minLength: 1,
                    maxLength: 200,
                    description: 'Performer telemetry: the move intended next. Echoed back; never schedules anything.',
                },
                postponedReason: {
                    type: 'string',
                    minLength: 1,
                    maxLength: 200,
                    description: 'Performer telemetry: why an intended move was postponed. Echoed back; never schedules anything.',
                },
                beatPhase: {
                    type: 'number',
                    minimum: 0,
                    maximum: 1,
                    description: 'Optional fraction 0..1 through the current beat. Without it, lead time is measured from the start of the reported beat (an upper bound).',
                },
                intent: {
                    type: 'object',
                    description: 'Optional performer intent note (dj4Contracts.PerformerIntentNote). Echoed back in performerTelemetry.intent; never schedules anything.',
                    properties: {
                        id: { type: 'string', minLength: 1, maxLength: 80 },
                        intendedBar: { type: 'integer', minimum: 0, maximum: 4096 },
                        beat: { type: 'number', minimum: 1, maximum: 16 },
                        action: { type: 'string', minLength: 1, maxLength: 160 },
                        status: { type: 'string', enum: ['executed', 'postponed', 'abandoned'] },
                        reason: { type: 'string', maxLength: 240 },
                        relatedRequestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' },
                    },
                    required: ['id', 'intendedBar', 'action', 'status'],
                    additionalProperties: false,
                },
            },
            additionalProperties: false,
        },
        annotations: { readOnlyHint: true, openWorldHint: false },
    },
    {
        name: 'hosted_crate_browse',
        title: 'Browse the musician-shared crate (opaque IDs, sanitized display only)',
        description:
            'Read the crate the musician explicitly shared in this session. Returns opaque trk_… track ids, sanitized title/artist, ' +
            'BPM, downbeat, duration, musical/Camelot key, EBU R128 loudness, cue points, available stems and licence id. Never returns a ' +
            'local path or filename; an unshared/revoked/expired grant returns crate_not_shared / grant_revoked / grant_expired with no ' +
            'crate data. Optional limit 1..32. Read-only.',
        inputSchema: {
            type: 'object',
            properties: {
                grantId: { type: 'string', minLength: 1, maxLength: 80, description: 'Optional explicit grant id; omit to use the single shared grant.' },
                limit: { type: 'integer', minimum: 1, maximum: 32 },
            },
            additionalProperties: false,
        },
        annotations: { readOnlyHint: true, openWorldHint: false },
    },
    {
        name: 'hosted_cue_preview',
        title: 'Preview a deck move privately (never touches the audience mix)',
        description:
            'Request an isolated pre-listen preview of a deck action (load/play/cue/stop), optionally from a shared-crate trackId, at a ' +
            'position and duration up to 8000 ms, optionally one stem and a gain 0..1.5. Returns an accepted preview descriptor on the ' +
            'prelisten bus with masterBleed:false, audibleInMaster:false and an isolated:true guarantee; nothing is scheduled or sent ' +
            'to the live mix. Read-only for the audience mix.',
        inputSchema: {
            type: 'object',
            properties: {
                deck: { type: 'string', enum: ['A', 'B'] },
                trackId: { type: 'string', minLength: 1, maxLength: 120, description: 'Opaque trk_… id from hosted_crate_browse.' },
                action: { type: 'string', enum: ['load', 'play', 'cue', 'stop'] },
                positionSec: { type: 'number', minimum: 0, maximum: 7200 },
                durationMs: { type: 'integer', minimum: 50, maximum: 8000 },
                stem: { type: 'string', enum: [...MCP_V14_STEM_IDS, 'all'] },
                gain: { type: 'number', minimum: 0, maximum: 1.5 },
            },
            required: ['deck', 'action'],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: true, openWorldHint: false },
    },
    {
        name: 'hosted_deck_perform',
        title: 'Perform a deck move (load, cue, beatmatch, EQ, filter, loop, 4-stem, transition, stop)',
        description:
            'Queue one deck or 4-stem move for the paired browser under opt-in control scope: load an idle deck, private cue, beatmatch, ' +
            '3-band EQ, filter, loop, stem mute/solo/gain/restore, a 6-style timed transition (4/8/16/32 bars) or stop. The move is ' +
            'validated and stored as one v1.4 bundle command for targetBar (explicit, or the next safe bar computed from the live take ' +
            'clock). idempotencyKey (or requestId) is the command requestId: identical retries replay the receipt, different content ' +
            'returns request_conflict.',
        inputSchema: {
            type: 'object',
            properties: {
                idempotencyKey: MCP_REQUEST_ID_SCHEMA,
                requestId: MCP_REQUEST_ID_SCHEMA,
                action: { type: 'string', enum: ['load', 'play', 'pause', 'cue', 'beatmatch', 'eq', 'filter', 'loop', 'stem', 'transition', 'stop', 'key_lock', 'mode', 'fader'] },
                deck: { type: 'string', enum: ['A', 'B'] },
                trackId: { type: 'string', minLength: 1, maxLength: 120 },
                positionSec: { type: 'number', minimum: 0, maximum: 7200 },
                band: { type: 'string', enum: ['low', 'mid', 'high'] },
                value: { type: ['string', 'number', 'boolean'] },
                stem: { type: 'string', enum: [...MCP_V14_STEM_IDS, 'all'] },
                stemAction: { type: 'string', enum: ['mute', 'solo', 'gain', 'restore'] },
                bars: { type: 'integer', enum: MCP_V14_TRANSITION_BARS },
                style: { type: 'string', enum: MCP_V14_TRANSITION_STYLES },
                targetBar: { type: 'integer', minimum: 1, maximum: 4096 },
                beat: MCP_BEAT_SCHEMA,
                label: { type: 'string', minLength: 1, maxLength: 160 },
                beatPhase: { type: 'number', minimum: 0, maximum: 1 },
            },
            required: ['action'],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_bundle_schedule',
        title: 'Atomically validate and schedule one Deck + Stem + Strudel bundle',
        description:
            'Schedule a combined Deck + Stem + Strudel group at one targetBar as a single atomic v1.4 command. Every item is validated ' +
            'first; any invalid item rejects the whole call (invalid_input) BEFORE anything reaches the live mix. idempotencyKey is the ' +
            'command requestId: a retry returns the same receipt, the same key with different content returns request_conflict. ' +
            'Mirrors dj4Contracts.AtomicBundleScheduleInput (deckOps, stemOps, transition, codeEdits, mixerOps).',
        inputSchema: {
            type: 'object',
            properties: {
                idempotencyKey: { ...MCP_REQUEST_ID_SCHEMA, description: 'Required idempotency key; also the command requestId.' },
                targetBar: { type: 'integer', minimum: 1, maximum: 4096 },
                beat: MCP_BEAT_SCHEMA,
                label: { type: 'string', minLength: 1, maxLength: 160 },
                deckOps: MCP_V14_DECK_OPS_SCHEMA,
                stemOps: MCP_V14_STEM_OPS_SCHEMA,
                transition: MCP_V14_TRANSITION_SCHEMA,
                codeEdits: MCP_V14_CODE_EDITS_SCHEMA,
                mixerOps: MCP_V14_MIXER_OPS_SCHEMA,
            },
            required: ['idempotencyKey', 'targetBar'],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_cue_replace',
        title: 'Replace a queued future cue before the 50 ms scheduling cutoff',
        description:
            'Replace one queued future cue (requestId) with a new timed move at the same or a new targetBar. The 50 ms cutoff before ' +
            'the target bar boundary is checked first: before the cutoff the replacement is scheduled; at/after it the call is ' +
            'refused with cue_locked and the original cue is left untouched. Uses perform scope. Optional idempotencyKey (or a ' +
            'generated requestId) replays the same receipt.',
        inputSchema: {
            type: 'object',
            properties: {
                requestId: { ...MCP_REQUEST_ID_SCHEMA, description: 'The queued cue to replace.' },
                idempotencyKey: MCP_REQUEST_ID_SCHEMA,
                targetBar: { type: 'integer', minimum: 1, maximum: 4096 },
                beat: MCP_BEAT_SCHEMA,
                label: { type: 'string', minLength: 1, maxLength: 160 },
                source: { type: 'string', minLength: 1, maxLength: 32768 },
                edits: MCP_V14_EDITS_SCHEMA,
                operations: { type: 'array', minItems: 1, maxItems: 8, items: MCP_MIXER_OP_SCHEMA },
                ramps: { type: 'array', minItems: 1, maxItems: 5, items: MCP_LIVE_RAMP_SCHEMA },
                macro: { type: 'string', enum: [...DJ_MACRO_IDS] },
                beatPhase: { type: 'number', minimum: 0, maximum: 1 },
            },
            required: ['requestId'],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_cue_cancel',
        title: 'Cancel a queued future cue before the 50 ms scheduling cutoff',
        description:
            'Cancel one queued future cue (requestId). Before the 50 ms cutoff the cancellation is queued (perform scope); at/after ' +
            'it the call is refused with cue_locked and the original cue is left untouched. Optional beatPhase (0..1) refines the ' +
            'cutoff within the reported beat; optional idempotencyKey replays the same receipt.',
        inputSchema: {
            type: 'object',
            properties: {
                requestId: { ...MCP_REQUEST_ID_SCHEMA, description: 'The queued cue to cancel.' },
                idempotencyKey: MCP_REQUEST_ID_SCHEMA,
                beatPhase: { type: 'number', minimum: 0, maximum: 1 },
            },
            required: ['requestId'],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
]);

interface JsonRpcRequestObject {
    jsonrpc: '2.0';
    id?: string | number | null;
    method: string;
    params?: Record<string, unknown>;
}

type JsonRpcResponseObject =
    | { jsonrpc: '2.0'; id: string | number | null; result: unknown }
    | { jsonrpc: '2.0'; id: string | number | null; error: { code: number; message: string } };

function mcpSecurityHeaders(extra?: Record<string, string>): Headers {
    return new Headers({
        'Cache-Control': 'no-store',
        Pragma: 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        Vary: 'Origin',
        ...extra,
    });
}

function jsonRpcHttpResponse(status: number, body: unknown, extraHeaders?: Record<string, string>): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: mcpSecurityHeaders({
            'Content-Type': 'application/json; charset=utf-8',
            ...extraHeaders,
        }),
    });
}

function emptyHttpResponse(status: number, extraHeaders?: Record<string, string>): Response {
    return new Response(null, {
        status,
        headers: mcpSecurityHeaders(extraHeaders),
    });
}

function negotiateProtocolVersion(requested: unknown): string {
    if (
        typeof requested === 'string' &&
        (SUPPORTED_MCP_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
    ) {
        return requested;
    }
    return DEFAULT_MCP_PROTOCOL_VERSION;
}

function formatToolSuccess(id: string | number | null, output: Record<string, unknown>): JsonRpcResponseObject {
    return {
        jsonrpc: '2.0',
        id,
        result: {
            content: [{ type: 'text', text: JSON.stringify(output) }],
            structuredContent: output,
            isError: false,
        },
    };
}

function formatToolError(
    id: string | number | null,
    code: string,
    message: string,
    diagnostics?: HostedDiagnostic[],
    hint?: string,
    retryAfterMs?: number,
): JsonRpcResponseObject {
    const payload = {
        ok: false,
        error: {
            code,
            message,
            hint: hint ?? defaultHintForHostedError(code),
            ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
            ...(diagnostics ? { diagnostics } : {}),
        },
    };
    return {
        jsonrpc: '2.0',
        id,
        result: {
            content: [{ type: 'text', text: JSON.stringify(payload) }],
            structuredContent: payload,
            isError: true,
        },
    };
}

function isJsonRpcMessageObject(candidate: unknown): candidate is JsonRpcRequestObject {
    return (
        typeof candidate === 'object' &&
        candidate !== null &&
        !Array.isArray(candidate) &&
        (candidate as { jsonrpc?: unknown }).jsonrpc === '2.0'
    );
}

/**
 * `hosted_studio_hud` (MCP v1.4): parse the optional performer telemetry, read the project and the
 * derived take status with the caller's existing read scope, then compose the pure HUD view.
 * Read-only: it never schedules, mutates or acks anything.
 */
async function buildHostedStudioHud(
    service: HostedPairingService,
    mcpSessionId: string,
    rawArgs: unknown,
    context?: HostedCallContext,
): Promise<Record<string, unknown>> {
    const parsed = hostedStudioHudArgsSchema.safeParse(rawArgs === undefined ? {} : rawArgs);
    if (!parsed.success) {
        const first = parsed.error.issues[0];
        const where = first ? `${first.path.join('.') || '(arguments)'}: ${first.message}` : '(arguments)';
        throw new HostedPairingError(
            'invalid_input',
            `hosted_studio_hud accepts only optional intendedMoveNote (<=200 chars), postponedReason (<=200 chars), beatPhase (0..1) and a PerformerIntentNote intent; ${where}.`,
            400,
        );
    }
    const project = await service.mcpGetProject(mcpSessionId, context);
    const status = await service.mcpGetTakeStatus(mcpSessionId, context);
    return composeHostedStudioHud(project, status, parsed.data, Date.now()) as unknown as Record<string, unknown>;
}

// ---------------------------------------------------------------------------------------------
// MCP v1.4 (DS-W2) — crate browse, cue preview, deck perform, atomic bundle and cue replace/cancel.

function invalidToolArgs(tool: string, error: { issues: ReadonlyArray<{ path: readonly PropertyKey[]; message: string }> }): HostedPairingError {
    const first = error.issues[0];
    const where = first ? `${first.path.map(String).join('.') || '(arguments)'}: ${first.message}` : '(arguments)';
    return new HostedPairingError('invalid_input', `${tool} arguments are invalid; ${where}.`, 400);
}

interface V14RuntimeService {
    store: HostedPairingStore;
    enforceRateLimit?: (action: string, context: HostedCallContext | undefined, now: number) => Promise<void>;
    maxCommandsPerSession?: number;
    performCommandTtlMs?: number;
    browserLeaseMs?: number;
}

type V14StoreOutcome = { ok: true } | { ok: false; error: HostedPairingError };

/**
 * Store one v1.4 command (`bundle` or `cue_control`) in the same per-session command queue the
 * service uses, with the same dedup/conflict rules. We cannot call the service's private submit
 * helpers for new command shapes, so this mirrors the session update atomically:
 *  - identical requestId + identical command -> deduplicated (same receipt);
 *  - identical requestId + different command -> 409 request_conflict;
 *  - scope checked before anything is written; commands are delivered to the browser by sync.
 * The receipt is then read back through `service.mcpGetCommandStatus`, so its shape is identical
 * to every other command receipt.
 */
async function submitV14Command(
    service: HostedPairingService,
    mcpSessionId: string,
    requestId: string,
    command: HostedCommandV12,
    requiredScope: 'control' | 'perform',
    context?: HostedCallContext,
): Promise<HostedCommandReceipt> {
    const resolved = await service.resolveMcpSession(mcpSessionId, context, 'tool');
    if (!resolved.pairingSession) {
        throw new HostedPairingError('not_paired', 'Pair first with hosted_pair_request or hosted_pair_redeem.', 401);
    }
    if (!resolved.pairingSession.scopes.includes(requiredScope)) {
        throw new HostedPairingError('insufficient_scope', `This tool needs the "${requiredScope}" scope granted by the musician.`, 403);
    }
    const runtime = service as unknown as V14RuntimeService;
    if (typeof runtime.enforceRateLimit === 'function') {
        await runtime.enforceRateLimit.call(service, 'agent_command', context, resolved.now);
    }
    const store = runtime.store;
    const ttlMs = runtime.performCommandTtlMs ?? 10_000;
    const maxCommands = runtime.maxCommandsPerSession ?? 160;
    const browserLeaseMs = runtime.browserLeaseMs ?? 30_000;
    // The receipt is built from the stored record directly. `mcpGetCommandStatus` requires the
    // `perform` scope, but `hosted_deck_perform` / `hosted_bundle_schedule` legitimately run with
    // `control` only; returning a control-scope command's own receipt must not require perform.
    let storedRecord: StoredHostedPerformCommand | null = null;
    const outcome = await store.updateSession<V14StoreOutcome>(resolved.pairingSession.sessionId, (session) => {
        if (!session || isHostedSessionExpired(session, resolved.now, browserLeaseMs) || session.mcpSessionHash !== resolved.mcpSessionHash) {
            return { kind: 'noop', result: { ok: false, error: new HostedPairingError('not_paired', 'The paired or MCP session is no longer valid. Pair again.', 401) } };
        }
        if (!session.scopes.includes(requiredScope)) {
            return { kind: 'noop', result: { ok: false, error: new HostedPairingError('insufficient_scope', `This tool needs the "${requiredScope}" scope granted by the musician.`, 403) } };
        }
        const commands = session.commands ?? {};
        const existing = commands[requestId];
        if (existing) {
            if (JSON.stringify(existing.command) !== JSON.stringify(command)) {
                return { kind: 'noop', result: { ok: false, error: new HostedPairingError('request_conflict', 'The request ID was already used for a different command.', 409) } };
            }
            storedRecord = existing;
            return { kind: 'noop', result: { ok: true } };
        }
        if (Object.keys(commands).length >= maxCommands) {
            return { kind: 'noop', result: { ok: false, error: new HostedPairingError('session_limit', `This pairing reached its ${maxCommands}-command limit.`, 429) } };
        }
        const record: StoredHostedPerformCommand = {
            requestId,
            command: structuredClone(command),
            delivered: false,
            status: 'pending',
            ...(typeof (command as { targetBar?: unknown }).targetBar === 'number' ? { targetBar: (command as { targetBar: number }).targetBar } : {}),
            expiresAt: Math.min(resolved.now + ttlMs, session.expiresAt),
            createdAt: resolved.now,
            updatedAt: resolved.now,
        };
        session.commands = { ...commands, [requestId]: record };
        storedRecord = record;
        return { kind: 'commit', session, result: { ok: true } };
    });
    if (!outcome.ok) throw outcome.error;
    if (!storedRecord) {
        throw new HostedPairingError('internal_error', 'The command was not stored; retry with the same request ID.', 500);
    }
    const receipt: StoredHostedPerformCommand = storedRecord;
    const status = receipt.status === 'pending' && receipt.expiresAt <= resolved.now ? 'expired' : receipt.status;
    return {
        requestId: receipt.requestId,
        status,
        ...(receipt.targetBar !== undefined ? { targetBar: receipt.targetBar } : {}),
        ...(receipt.actualBar !== undefined ? { actualBar: receipt.actualBar } : {}),
        ...(receipt.lateMs !== undefined ? { lateMs: receipt.lateMs } : {}),
        expiresAt: receipt.expiresAt,
        ...(receipt.reason ? { reason: receipt.reason } : {}),
    } as HostedCommandReceipt;
}

async function handleHostedCrateBrowse(
    service: HostedPairingService,
    mcpSessionId: string,
    rawArgs: unknown,
    context?: HostedCallContext,
): Promise<Record<string, unknown>> {
    const parsed = hostedCrateBrowseArgsSchema.safeParse(rawArgs ?? {});
    if (!parsed.success) throw invalidToolArgs('hosted_crate_browse', parsed.error);
    const status = await service.mcpGetTakeStatus(mcpSessionId, context);
    const share = status.crateShare as { crate?: unknown; grant?: unknown } | undefined;
    if (!share || share.crate === undefined) {
        throw new HostedPairingError('crate_not_shared', 'The musician has not explicitly shared a crate in this session.', 409);
    }
    const checked = validateCrateManifest(share.crate);
    if (!checked.ok) throw new HostedPairingError('invalid_crate', `The shared crate manifest is invalid: ${checked.issues[0]}`, 409);
    const grant = (share.grant ?? null) as CrateShareGrant | null;
    if (parsed.data.grantId !== undefined && (!grant || grant.grantId !== parsed.data.grantId)) {
        throw new HostedPairingError('grant_not_found', 'That crate grant is not available in this session.', 404);
    }
    const outcome = browseCrate(checked.value, grant, Date.now());
    if (!outcome.ok) throw new HostedPairingError(outcome.code, outcome.message, outcome.code === 'grant_not_found' ? 404 : 409);
    const totalTracks = outcome.tracks.length;
    const tracks = parsed.data.limit !== undefined ? outcome.tracks.slice(0, parsed.data.limit) : outcome.tracks;
    return { ...outcome, tracks, totalTracks } as unknown as Record<string, unknown>;
}

async function handleHostedCuePreview(
    service: HostedPairingService,
    mcpSessionId: string,
    rawArgs: unknown,
    context?: HostedCallContext,
): Promise<Record<string, unknown>> {
    const parsed = hostedCuePreviewArgsSchema.safeParse(rawArgs ?? {});
    if (!parsed.success) throw invalidToolArgs('hosted_cue_preview', parsed.error);
    const args = parsed.data;
    const status = await service.mcpGetTakeStatus(mcpSessionId, context);
    const trackId: string | null = args.trackId ?? null;
    if (trackId !== null) {
        const share = status.crateShare as { crate?: unknown; grant?: unknown } | undefined;
        if (!share || share.crate === undefined) {
            throw new HostedPairingError('crate_not_shared', 'Previewing a crate track needs a crate the musician explicitly shared.', 409);
        }
        const checked = validateCrateManifest(share.crate);
        if (!checked.ok) throw new HostedPairingError('invalid_crate', `The shared crate manifest is invalid: ${checked.issues[0]}`, 409);
        const allowed = browseCrate(checked.value, (share.grant ?? null) as CrateShareGrant | null, Date.now());
        if (!allowed.ok) throw new HostedPairingError(allowed.code, allowed.message, 409);
        if (!allowed.tracks.some((track) => track.trackId === trackId)) {
            throw new HostedPairingError('track_not_shared', 'That track is not in the musician-shared crate.', 404);
        }
    }
    const positionSec = args.positionSec ?? 0;
    const durationMs = args.durationMs ?? (args.action === 'stop' ? 0 : 1000);
    const stem = args.stem ?? 'all';
    const gain = args.gain ?? 1;
    const previewId = `prev_${sha256Hex(canonicalJson({ deck: args.deck, action: args.action, trackId, positionSec, durationMs, stem, gain })).slice(0, 16)}`;
    return {
        previewId,
        deck: args.deck,
        trackId,
        action: args.action,
        positionSec,
        durationMs,
        stem,
        gain,
        isolated: true,
        bus: 'prelisten',
        masterBleed: false,
        audibleInMaster: false,
        status: 'accepted',
    };
}

function requireDeckArg(args: HostedDeckPerformArgs): 'A' | 'B' {
    if (!args.deck) throw new HostedPairingError('invalid_input', `hosted_deck_perform action "${args.action}" needs deck "A" or "B".`, 400);
    return args.deck;
}

async function handleHostedDeckPerform(
    service: HostedPairingService,
    mcpSessionId: string,
    rawArgs: unknown,
    context?: HostedCallContext,
): Promise<Record<string, unknown>> {
    const parsed = hostedDeckPerformArgsSchema.safeParse(rawArgs ?? {});
    if (!parsed.success) throw invalidToolArgs('hosted_deck_perform', parsed.error);
    const args = parsed.data;
    const requestId = args.idempotencyKey ?? args.requestId ?? randomUUID();
    const bundleFields: Record<string, unknown> = {};
    switch (args.action) {
        case 'load': {
            const deck = requireDeckArg(args);
            if (!args.trackId) throw new HostedPairingError('invalid_input', 'hosted_deck_perform load needs trackId.', 400);
            bundleFields.deckOps = [{ deck, action: 'load', value: args.trackId }];
            break;
        }
        case 'play':
        case 'pause':
        case 'beatmatch':
            bundleFields.deckOps = [{ deck: requireDeckArg(args), action: args.action }];
            break;
        case 'stop':
            bundleFields.deckOps = [{ deck: 'A', action: 'stop' }, { deck: 'B', action: 'stop' }];
            break;
        case 'cue':
            bundleFields.deckOps = [{ deck: requireDeckArg(args), action: 'cue', value: args.positionSec ?? args.value ?? 0 }];
            break;
        case 'eq': {
            const deck = requireDeckArg(args);
            if (!args.band || typeof args.value !== 'number') throw new HostedPairingError('invalid_input', 'hosted_deck_perform eq needs band (low|mid|high) and a numeric value.', 400);
            bundleFields.deckOps = [{ deck, action: 'eq', band: args.band, value: args.value }];
            break;
        }
        case 'filter': {
            const deck = requireDeckArg(args);
            if (typeof args.value !== 'number') throw new HostedPairingError('invalid_input', 'hosted_deck_perform filter needs a numeric value between -1 and 1.', 400);
            bundleFields.deckOps = [{ deck, action: 'filter', value: args.value }];
            break;
        }
        case 'loop':
            bundleFields.deckOps = [{ deck: requireDeckArg(args), action: 'loop', value: args.value ?? true }];
            break;
        case 'fader':
        case 'key_lock':
        case 'mode': {
            const deck = requireDeckArg(args);
            if (args.value === undefined) throw new HostedPairingError('invalid_input', `hosted_deck_perform ${args.action} needs a value.`, 400);
            bundleFields.deckOps = [{ deck, action: args.action, value: args.value }];
            break;
        }
        case 'stem': {
            const deck = requireDeckArg(args);
            if (!args.stem || !args.stemAction) throw new HostedPairingError('invalid_input', 'hosted_deck_perform stem needs stem (drums|bass|vocals|other|all) and stemAction (mute|solo|gain|restore).', 400);
            bundleFields.stemOps = [{ deck, stem: args.stem, action: args.stemAction, ...(args.value !== undefined ? { value: args.value } : {}) }];
            break;
        }
        case 'transition': {
            const deck = requireDeckArg(args);
            if (!args.bars || !args.style) throw new HostedPairingError('invalid_input', 'hosted_deck_perform transition needs bars (4|8|16|32) and style (6 styles).', 400);
            bundleFields.transition = { from: deck, bars: args.bars, style: args.style };
            break;
        }
    }
    let targetBar = args.targetBar;
    if (targetBar === undefined) {
        const status = await service.mcpGetTakeStatus(mcpSessionId, context);
        targetBar = computeStudioHudLeadTime({
            bar: status.bar,
            beatInBar: status.beatInBar,
            ...(status.meter !== undefined ? { meter: status.meter } : {}),
            bpm: status.bpm,
            ...(args.beatPhase !== undefined ? { beatPhase: args.beatPhase } : {}),
        }).nextSafeBar;
    }
    const command = {
        type: 'perform',
        targetBar,
        ...(args.beat !== undefined ? { beat: args.beat } : {}),
        ...(args.label !== undefined ? { label: args.label } : {}),
        v14: { kind: 'bundle', ...bundleFields },
    };
    const checked = hostedCommandRequestSchemaV12.safeParse({ requestId, command });
    if (!checked.success || checked.data.command.type !== 'perform' || checked.data.command.v14?.kind !== 'bundle') throw invalidToolArgs('hosted_deck_perform', checked.success ? { issues: [{ path: [], message: 'not a v14 bundle' }] } : checked.error);
    const receipt = await submitV14Command(service, mcpSessionId, requestId, checked.data.command, 'control', context);
    return { ...receipt, idempotencyKey: args.idempotencyKey, action: args.action, deck: args.deck ?? null, targetBar };
}

async function handleHostedBundleSchedule(
    service: HostedPairingService,
    mcpSessionId: string,
    rawArgs: unknown,
    context?: HostedCallContext,
): Promise<Record<string, unknown>> {
    const parsed = hostedBundleScheduleArgsSchema.safeParse(rawArgs ?? {});
    if (!parsed.success) throw invalidToolArgs('hosted_bundle_schedule', parsed.error);
    const args = parsed.data;
    const command = {
        type: 'perform',
        targetBar: args.targetBar,
        ...(args.beat !== undefined ? { beat: args.beat } : {}),
        ...(args.label !== undefined ? { label: args.label } : {}),
        v14: {
            kind: 'bundle',
            ...(args.deckOps ? { deckOps: args.deckOps } : {}),
            ...(args.stemOps ? { stemOps: args.stemOps } : {}),
            ...(args.transition ? { transition: args.transition } : {}),
            ...(args.codeEdits ? { codeEdits: args.codeEdits } : {}),
            ...(args.mixerOps ? { mixerOps: args.mixerOps } : {}),
        },
    };
    const checked = hostedCommandRequestSchemaV12.safeParse({ requestId: args.idempotencyKey, command });
    if (!checked.success || checked.data.command.type !== 'perform' || checked.data.command.v14?.kind !== 'bundle') throw invalidToolArgs('hosted_bundle_schedule', checked.success ? { issues: [{ path: [], message: 'not a v14 bundle' }] } : checked.error);
    const receipt = await submitV14Command(service, mcpSessionId, args.idempotencyKey, checked.data.command, 'control', context);
    return { ...receipt, idempotencyKey: args.idempotencyKey, targetBar: args.targetBar, bundle: args };
}

/**
 * Idempotent replay for cue control: when the caller retries with the same idempotency key (or
 * the deterministic cancel id), return the existing receipt even if the queued cue has already
 * fired or been removed from `nextCues` after the first attempt succeeded.
 */
async function findExistingV14Receipt(
    service: HostedPairingService,
    mcpSessionId: string,
    requestId: string | undefined,
    context?: HostedCallContext,
): Promise<HostedCommandReceipt | null> {
    if (!requestId) return null;
    try {
        return await service.mcpGetCommandStatus(mcpSessionId, requestId, context);
    } catch {
        return null;
    }
}

async function handleHostedCueReplace(
    service: HostedPairingService,
    mcpSessionId: string,
    rawArgs: unknown,
    context?: HostedCallContext,
): Promise<Record<string, unknown>> {
    const parsed = hostedCueReplaceArgsSchema.safeParse(rawArgs ?? {});
    if (!parsed.success) throw invalidToolArgs('hosted_cue_replace', parsed.error);
    const args = parsed.data;
    const replay = await findExistingV14Receipt(service, mcpSessionId, args.idempotencyKey, context);
    if (replay) {
        return { ...replay, idempotencyKey: args.idempotencyKey, replacedRequestId: args.requestId, targetBar: replay.targetBar ?? null, replay: true };
    }
    const status = await service.mcpGetTakeStatus(mcpSessionId, context);
    const queued = status.nextCues.find((cue) => cue.requestId === args.requestId);
    if (!queued) {
        throw new HostedPairingError('cue_not_found', `Cue "${args.requestId}" is not queued in the current take; it may have fired, been cancelled, or never existed.`, 404);
    }
    const cutoff = computeCueSchedulingCutoff({
        currentBar: status.bar,
        beatInBar: status.beatInBar,
        ...(status.meter !== undefined ? { meter: status.meter } : {}),
        bpm: status.bpm,
        targetBar: queued.targetBar,
        ...(args.beatPhase !== undefined ? { beatPhase: args.beatPhase } : {}),
    });
    if (cutoff.withinCutoff) {
        throw new HostedPairingError('cue_locked', `Cue "${args.requestId}" targets bar ${queued.targetBar}, ${cutoff.remainingMs} ms away (cutoff ${cutoff.cutoffMs} ms). The original cue is untouched.`, 409);
    }
    const requestId = args.idempotencyKey ?? randomUUID();
    const targetBar = args.targetBar ?? queued.targetBar;
    const replacement = {
        type: 'perform',
        targetBar,
        ...(args.beat !== undefined ? { beat: args.beat } : queued.beat !== undefined ? { beat: queued.beat } : {}),
        ...(args.label !== undefined ? { label: args.label } : {}),
        v14: {
            kind: 'cue_control',
            action: 'replace',
            targetRequestId: args.requestId,
            ...(args.source !== undefined ? { source: args.source } : {}),
            ...(args.edits ? { edits: args.edits } : {}),
            ...(args.operations ? { operations: args.operations } : {}),
            ...(args.ramps ? { ramps: args.ramps } : {}),
            ...(args.macro ? { macro: args.macro } : {}),
        },
    };
    const checked = hostedCommandRequestSchemaV12.safeParse({ requestId, command: replacement });
    if (!checked.success || checked.data.command.type !== 'perform' || checked.data.command.v14?.kind !== 'cue_control') throw invalidToolArgs('hosted_cue_replace', checked.success ? { issues: [{ path: [], message: 'not a v14 cue control' }] } : checked.error);
    const receipt = await submitV14Command(service, mcpSessionId, requestId, checked.data.command, 'perform', context);
    return { ...receipt, idempotencyKey: args.idempotencyKey, replacedRequestId: args.requestId, targetBar, leadTimeMs: cutoff.remainingMs };
}

async function handleHostedCueCancel(
    service: HostedPairingService,
    mcpSessionId: string,
    rawArgs: unknown,
    context?: HostedCallContext,
): Promise<Record<string, unknown>> {
    const parsed = hostedCueCancelArgsSchema.safeParse(rawArgs ?? {});
    if (!parsed.success) throw invalidToolArgs('hosted_cue_cancel', parsed.error);
    const args = parsed.data;
    const cancelRequestId = (args.idempotencyKey ?? `cancel-${args.requestId}`).slice(0, 80);
    const replay = await findExistingV14Receipt(service, mcpSessionId, cancelRequestId, context);
    if (replay) {
        return { ...replay, idempotencyKey: args.idempotencyKey, cancelledRequestId: args.requestId, targetBar: replay.targetBar ?? null, replay: true };
    }
    const status = await service.mcpGetTakeStatus(mcpSessionId, context);
    const queued = status.nextCues.find((cue) => cue.requestId === args.requestId);
    if (!queued) {
        throw new HostedPairingError('cue_not_found', `Cue "${args.requestId}" is not queued in the current take; it may have fired, been cancelled, or never existed.`, 404);
    }
    const cutoff = computeCueSchedulingCutoff({
        currentBar: status.bar,
        beatInBar: status.beatInBar,
        ...(status.meter !== undefined ? { meter: status.meter } : {}),
        bpm: status.bpm,
        targetBar: queued.targetBar,
        ...(args.beatPhase !== undefined ? { beatPhase: args.beatPhase } : {}),
    });
    if (cutoff.withinCutoff) {
        throw new HostedPairingError('cue_locked', `Cue "${args.requestId}" targets bar ${queued.targetBar}, ${cutoff.remainingMs} ms away (cutoff ${cutoff.cutoffMs} ms). The original cue is untouched.`, 409);
    }
    const receipt = await service.mcpSubmitCueCommand(mcpSessionId, { action: 'cancel', cueId: args.requestId, requestId: cancelRequestId }, context);
    return { ...receipt, idempotencyKey: args.idempotencyKey, cancelledRequestId: args.requestId, targetBar: queued.targetBar, leadTimeMs: cutoff.remainingMs };
}

async function dispatchHostedMcpTool(
    service: HostedPairingService,
    mcpSessionId: string,
    toolName: string,
    rawArgs: unknown,
    context?: HostedCallContext,
): Promise<Record<string, unknown>> {
    const args =
        rawArgs === undefined ? {} : typeof rawArgs === 'object' && rawArgs !== null && !Array.isArray(rawArgs) ? rawArgs : null;
    if (args === null) {
        throw new HostedPairingError('invalid_input', 'Tool arguments must be a JSON object.', 400);
    }

    switch (toolName) {
        case 'hosted_pair_redeem':
            return (await service.mcpRedeemPairing(mcpSessionId, args, context)) as unknown as Record<string, unknown>;
        case 'hosted_project_read':
            return (await service.mcpGetProject(mcpSessionId, context)) as unknown as Record<string, unknown>;
        case 'hosted_bass_read': {
            const project = await service.mcpGetProject(mcpSessionId, context);
            const source = project.tracks.bass;
            if (typeof source !== 'string' || source.length === 0) {
                throw new HostedPairingError('track_missing', 'The hosted project has no bass track.', 404);
            }
            return { revision: project.revision, trackId: 'bass', source };
        }
        case 'hosted_draft_propose':
            return (await service.mcpProposeDraft(mcpSessionId, args, context)) as unknown as Record<string, unknown>;
        case 'hosted_request_status':
            return await service.mcpGetRequestStatus(mcpSessionId, (args as { requestId?: unknown }).requestId, context);
        case 'hosted_transport':
            return (await service.mcpSubmitTransport(mcpSessionId, args, context)) as unknown as Record<string, unknown>;
        case 'hosted_command_status':
            return (await service.mcpGetCommandStatus(
                mcpSessionId,
                (args as { requestId?: unknown }).requestId,
                context,
            )) as unknown as Record<string, unknown>;
        case 'hosted_lane_propose':
            return (await service.mcpProposeLaneDraft(mcpSessionId, args, context)) as unknown as Record<string, unknown>;
        case 'hosted_dj_read': {
            if (Object.keys(args).length > 0) {
                throw new HostedPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400);
            }
            const project = await service.mcpGetProject(mcpSessionId, context);
            if (!project.dj) {
                throw new HostedPairingError(
                    'dj_unavailable',
                    'The browser is not sharing the dj lane in this session.',
                    409,
                );
            }
            return structuredClone(project.dj) as unknown as Record<string, unknown>;
        }
        case 'hosted_dj_propose_set': {
            const candidate = args as Record<string, unknown>;
            const unknownKeys = Object.keys(candidate).filter((k) => k !== 'plan' && k !== 'requestId');
            if (unknownKeys.length > 0) {
                throw new HostedPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400);
            }
            return (await service.mcpProposeLaneDraft(
                mcpSessionId,
                {
                    lane: 'dj',
                    plan: candidate.plan,
                    ...(candidate.requestId !== undefined ? { requestId: candidate.requestId } : {}),
                },
                context,
            )) as unknown as Record<string, unknown>;
        }
        case 'hosted_dj_perform':
            return (await service.mcpSubmitDjCommand(mcpSessionId, args, context)) as unknown as Record<string, unknown>;
        case 'hosted_multi_draft_propose':
            return (await service.mcpProposeMultiTrackDraft(mcpSessionId, args, context)) as unknown as Record<string, unknown>;
        case 'hosted_range_draft_propose':
            return (await service.mcpProposeRangeDraft(mcpSessionId, args, context)) as unknown as Record<string, unknown>;
        case 'hosted_pair_request':
            return (await service.mcpRequestPairing(mcpSessionId, args, context)) as unknown as Record<string, unknown>;
        case 'hosted_take_status': {
            if (Object.keys(args).length > 0) {
                throw new HostedPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400);
            }
            return (await service.mcpGetTakeStatus(mcpSessionId, context)) as unknown as Record<string, unknown>;
        }
        case 'hosted_setlist_propose':
            return (await service.mcpProposeSetlistDraft(mcpSessionId, args, context)) as unknown as Record<string, unknown>;
        case 'hosted_cue_arm':
            return (await service.mcpSubmitCueCommand(mcpSessionId, args, context)) as unknown as Record<string, unknown>;
        case 'hosted_take_wait':
            return (await service.mcpTakeWait(mcpSessionId, args, context)) as unknown as Record<string, unknown>;
        case 'hosted_slot_fill':
            return (await service.mcpSubmitSlotFill(mcpSessionId, args, context)) as unknown as Record<string, unknown>;
        case 'hosted_perform':
            return (await service.mcpSubmitPerform(mcpSessionId, args, context)) as unknown as Record<string, unknown>;
        case 'hosted_take_control':
            return (await service.mcpSubmitTakeControl(mcpSessionId, args, context)) as unknown as Record<string, unknown>;
        case 'hosted_sound_search':
            return (await service.mcpSoundSearch(mcpSessionId, args as Record<string, unknown>, context)) as unknown as Record<string, unknown>;
        case 'hosted_style_guide':
            return (await service.mcpStyleGuide(mcpSessionId, args as Record<string, unknown>, context)) as unknown as Record<string, unknown>;
        case 'hosted_rehearse':
            return await service.mcpRehearse(mcpSessionId, args, context);
        case 'hosted_help': {
            const help = (await service.mcpHelp(mcpSessionId, context)) as unknown as Record<string, unknown>;
            const tools = Array.isArray(help.tools) ? help.tools : [];
            const present = new Set(tools.map((entry) => (typeof entry === 'object' && entry !== null ? (entry as { name?: unknown }).name : undefined)));
            const additions = [
                { name: 'hosted_studio_hud', scopes: ['read'] },
                { name: 'hosted_crate_browse', scopes: ['read'] },
                { name: 'hosted_cue_preview', scopes: ['read'] },
                { name: 'hosted_deck_perform', scopes: ['control'] },
                { name: 'hosted_bundle_schedule', scopes: ['control'] },
                { name: 'hosted_cue_replace', scopes: ['perform'] },
                { name: 'hosted_cue_cancel', scopes: ['perform'] },
            ]
                .filter((entry) => !present.has(entry.name))
                .map((entry) => ({ ...entry, since: HOSTED_MCP_CONTRACT_VERSION }));
            return additions.length > 0 ? { ...help, tools: [...tools, ...additions] } : help;
        }
        case 'hosted_studio_hud':
            return await buildHostedStudioHud(service, mcpSessionId, args, context);
        case 'hosted_crate_browse':
            return await handleHostedCrateBrowse(service, mcpSessionId, args, context);
        case 'hosted_cue_preview':
            return await handleHostedCuePreview(service, mcpSessionId, args, context);
        case 'hosted_deck_perform':
            return await handleHostedDeckPerform(service, mcpSessionId, args, context);
        case 'hosted_bundle_schedule':
            return await handleHostedBundleSchedule(service, mcpSessionId, args, context);
        case 'hosted_cue_replace':
            return await handleHostedCueReplace(service, mcpSessionId, args, context);
        case 'hosted_cue_cancel':
            return await handleHostedCueCancel(service, mcpSessionId, args, context);
        default:
            throw new HostedPairingError('unknown_tool', `Unknown tool: ${toolName}`, 400);
    }
}

/**
 * Handle Streamable HTTP MCP requests (`POST`, `GET`, `DELETE`) on `/api/studio/v1/mcp`
 * with JSON-only responses, zero SSE streams, and zero in-memory session state.
 */
export async function handleHostedMcpHttpRequest(
    request: Request,
    service: HostedPairingService,
    options: {
        readBody: (req: Request) => Promise<{ ok: true; value: unknown } | { ok: false; error: HostedPairingError }>;
        context?: HostedCallContext;
    },
): Promise<Response> {
    const method = request.method.toUpperCase();
    const sessionHeader = request.headers.get(MCP_SESSION_ID_HEADER);

    // 1. Standalone SSE stream (`GET`) is intentionally unsupported in stateless serverless JSON mode.
    if (method === 'GET') {
        return jsonRpcHttpResponse(
            405,
            { ok: false, error: { code: 'method_not_allowed', message: 'SSE streaming is not enabled on hosted MCP.' } },
            { Allow: 'POST, DELETE' },
        );
    }

    // 2. Explicit client session termination (`DELETE` with `Mcp-Session-Id`).
    if (method === 'DELETE') {
        await request.body?.cancel().catch(() => {});
        if (!sessionHeader) {
            return jsonRpcHttpResponse(400, {
                ok: false,
                error: { code: 'invalid_input', message: 'Missing Mcp-Session-Id header.' },
            });
        }
        await service.terminateMcpSession(sessionHeader, options.context);
        return emptyHttpResponse(204);
    }

    if (method !== 'POST') {
        return jsonRpcHttpResponse(
            405,
            { ok: false, error: { code: 'method_not_allowed', message: 'Method not allowed for hosted MCP.' } },
            { Allow: 'POST, DELETE' },
        );
    }

    const parsedBody = await options.readBody(request);
    if (!parsedBody.ok) {
        if (parsedBody.error.code === 'invalid_json') {
            return jsonRpcHttpResponse(400, {
                jsonrpc: '2.0',
                id: null,
                error: { code: -32700, message: 'Parse error: invalid JSON.' },
            });
        }
        throw parsedBody.error;
    }

    const rawPayload = parsedBody.value;
    const isBatch = Array.isArray(rawPayload);
    const items = isBatch ? rawPayload : [rawPayload];
    if (items.length === 0 || items.length > 16) {
        return jsonRpcHttpResponse(400, {
            jsonrpc: '2.0',
            id: null,
            error: { code: -32600, message: 'Invalid JSON-RPC request batch.' },
        });
    }

    // Handle initial `initialize` handshake (single message without existing Mcp-Session-Id).
    if (
        !isBatch &&
        isJsonRpcMessageObject(items[0]) &&
        items[0].method === 'initialize' &&
        items[0].id !== undefined
    ) {
        if (sessionHeader) {
            return jsonRpcHttpResponse(400, {
                jsonrpc: '2.0',
                id: items[0].id ?? null,
                error: { code: -32600, message: 'Session is already initialized.' },
            });
        }
        const { mcpSessionId } = await service.initializeMcpSession(options.context);
        const protocolVersion = negotiateProtocolVersion(items[0].params?.protocolVersion);
        const responseBody: JsonRpcResponseObject = {
            jsonrpc: '2.0',
            id: items[0].id ?? null,
            result: {
                protocolVersion,
                capabilities: { tools: {}, resources: {}, prompts: {} },
                serverInfo: HOSTED_MCP_SERVER_INFO,
                instructions: HOSTED_MCP_INSTRUCTIONS,
            },
        };
        return jsonRpcHttpResponse(200, responseBody, { [MCP_SESSION_ID_HEADER]: mcpSessionId });
    }

    if (!sessionHeader) {
        return jsonRpcHttpResponse(400, {
            jsonrpc: '2.0',
            id: isJsonRpcMessageObject(items[0]) ? (items[0].id ?? null) : null,
            error: { code: -32600, message: 'Missing Mcp-Session-Id header. Call initialize first.' },
        });
    }

    const responses: JsonRpcResponseObject[] = [];
    let validatedProtocolSession = false;
    const ensureProtocolSession = async () => {
        if (!validatedProtocolSession) {
            await service.resolveMcpSession(sessionHeader, options.context, 'protocol');
            validatedProtocolSession = true;
        }
    };

    for (const item of items) {
        if (!isJsonRpcMessageObject(item)) {
            responses.push({
                jsonrpc: '2.0',
                id: null,
                error: { code: -32600, message: 'Invalid JSON-RPC message.' },
            });
            continue;
        }

        // JSON-RPC notifications or client responses (no `id` property) produce no response object.
        if (!('id' in item) || item.id === undefined) {
            await ensureProtocolSession();
            continue;
        }

        const id = item.id ?? null;
        if (typeof item.method !== 'string') {
            responses.push({
                jsonrpc: '2.0',
                id,
                error: { code: -32600, message: 'Invalid JSON-RPC request.' },
            });
            continue;
        }

        if (item.method === 'ping') {
            await ensureProtocolSession();
            responses.push({ jsonrpc: '2.0', id, result: {} });
            continue;
        }

        if (item.method === 'tools/list') {
            await ensureProtocolSession();
            responses.push({
                jsonrpc: '2.0',
                id,
                result: { tools: HOSTED_MCP_TOOLS },
            });
            continue;
        }

        if (item.method === 'resources/list') {
            await ensureProtocolSession();
            responses.push({
                jsonrpc: '2.0',
                id,
                result: {
                    resources: HOSTED_MCP_RESOURCES.map(({ uri, name, description, mimeType }) => ({
                        uri,
                        name,
                        description,
                        mimeType,
                    })),
                },
            });
            continue;
        }

        if (item.method === 'resources/read') {
            await ensureProtocolSession();
            const uri = item.params?.uri;
            const found = typeof uri === 'string' ? HOSTED_MCP_RESOURCES.find((r) => r.uri === uri) : undefined;
            if (!found) {
                responses.push({
                    jsonrpc: '2.0',
                    id,
                    error: { code: -32602, message: `Unknown resource: ${String(uri ?? '')}` },
                });
                continue;
            }
            responses.push({
                jsonrpc: '2.0',
                id,
                result: {
                    contents: [{ uri: found.uri, mimeType: found.mimeType, text: found.text }],
                },
            });
            continue;
        }

        if (item.method === 'prompts/list') {
            await ensureProtocolSession();
            responses.push({
                jsonrpc: '2.0',
                id,
                result: { prompts: HOSTED_MCP_PROMPTS },
            });
            continue;
        }

        if (item.method === 'prompts/get') {
            await ensureProtocolSession();
            const promptName = item.params?.name;
            const promptArgs = (item.params?.arguments ?? {}) as Record<string, unknown>;
            if (promptName === 'perform_setlist') {
                const genre = typeof promptArgs.genre === 'string' ? promptArgs.genre : 'house';
                const bpm = typeof promptArgs.bpm === 'string' || typeof promptArgs.bpm === 'number' ? String(promptArgs.bpm) : '128';
                const bars = typeof promptArgs.bars === 'string' || typeof promptArgs.bars === 'number' ? String(promptArgs.bars) : '64';
                responses.push({
                    jsonrpc: '2.0',
                    id,
                    result: {
                        description: 'Perform a bar-locked live setlist using StrudelAI hosted MCP.',
                        messages: [
                            {
                                role: 'user',
                                content: {
                                    type: 'text',
                                    text: `Perform a ${bars}-bar ${genre} set at ${bpm} BPM in StrudelAI. First call hosted_help and read studio://playbook. Pair with hosted_pair_request (waitMs: 25000). Propose a complete setlist with hosted_setlist_propose (including optional startMix and co-pilot slot cues), wait for musician approval, then use hosted_take_wait to track bars and fill any co-pilot slots with hosted_slot_fill at least 2 phrases ahead.`,
                                },
                            },
                        ],
                    },
                });
                continue;
            }
            if (promptName === 'copilot_answer') {
                const key = typeof promptArgs.key === 'string' ? promptArgs.key : 'A';
                const scale = typeof promptArgs.scale === 'string' ? promptArgs.scale : 'minor';
                const trackId = typeof promptArgs.trackId === 'string' ? promptArgs.trackId : 'melody';
                const bar = typeof promptArgs.bar === 'string' || typeof promptArgs.bar === 'number' ? String(promptArgs.bar) : '49';
                responses.push({
                    jsonrpc: '2.0',
                    id,
                    result: {
                        description: 'Compose and arm a key-locked co-pilot answer.',
                        messages: [
                            {
                                role: 'user',
                                content: {
                                    type: 'text',
                                    text: `Read the current project with hosted_project_read and check live state with hosted_take_status. Write a clean, in-key ${key} ${scale} Strudel pattern for track "${trackId}" to enter at bar ${bar} (<= 0.7 gain, only what the strudelGuide in hosted_help lists). If an approved co-pilot slot exists, submit via hosted_slot_fill; otherwise propose via hosted_draft_propose at least 2 phrases before bar ${bar}.`,
                                },
                            },
                        ],
                    },
                });
                continue;
            }
            responses.push({
                jsonrpc: '2.0',
                id,
                error: { code: -32602, message: `Unknown prompt: ${String(promptName ?? '')}` },
            });
            continue;
        }

        if (item.method === 'tools/call') {
            const toolName = item.params?.name;
            if (typeof toolName !== 'string' || !HOSTED_MCP_TOOLS.some((t) => t.name === toolName)) {
                await ensureProtocolSession();
                responses.push({
                    jsonrpc: '2.0',
                    id,
                    error: { code: -32602, message: `Unknown tool: ${String(toolName ?? '')}` },
                });
                continue;
            }
            try {
                const output = await dispatchHostedMcpTool(
                    service,
                    sessionHeader,
                    toolName,
                    item.params?.arguments,
                    options.context,
                );
                responses.push(formatToolSuccess(id, output));
            } catch (error) {
                if (error instanceof HostedPairingError) {
                    if (error.code === 'mcp_session_not_found' || error.status === 503) {
                        throw error;
                    }
                    responses.push(formatToolError(id, error.code, error.message, error.diagnostics, error.hint, error.retryAfterMs));
                } else {
                    responses.push(formatToolError(id, 'internal_error', 'Unexpected hosted MCP tool failure.'));
                }
            }
            continue;
        }

        await ensureProtocolSession();
        responses.push({
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `Method not found: ${item.method}` },
        });
    }

    if (responses.length === 0) {
        return emptyHttpResponse(202);
    }

    return jsonRpcHttpResponse(200, isBatch ? responses : responses[0]);
}
