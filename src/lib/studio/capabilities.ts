export type StudioControlChannel = 'portable_tool' | 'local_pairing' | 'hosted_pairing';
export type StudioControlRequirement = 'user_gesture' | 'microphone' | 'provider' | 'export';

type ControlIdentity = { id: string; label: string };
export type StudioControlCoverage = ControlIdentity & (
    | { status: 'covered'; channels: readonly StudioControlChannel[]; requiredScope?: 'read' | 'draft' | 'perform'; audioUnlocked?: boolean; protocolVersion?: '1' | '1.1' }
    | { status: 'documented_exception'; requirement: StudioControlRequirement; reason: string }
    | { status: 'pending'; reason: string }
);

function covered(id: string, label: string, ...channels: StudioControlChannel[]): StudioControlCoverage {
    return { id, label, status: 'covered', channels };
}

function exception(id: string, label: string, requirement: StudioControlRequirement, reason: string): StudioControlCoverage {
    return { id, label, status: 'documented_exception', requirement, reason };
}

function pending(id: string, label: string, reason: string): StudioControlCoverage {
    return { id, label, status: 'pending', reason };
}

// Covers musical operations, not visual-only tabs, zoom, layout, and other display controls.
// A covered channel describes a particular implementation, not whether a given Studio has it enabled.
const inventory = {
    hub: {
        entry: 'SonicInterface / TrackStrip',
        controls: [
            covered('hub.status', 'project status', 'portable_tool'),
            covered('hub.mixer', 'tempo, scale, gain, mute, solo and effect settings proposals', 'portable_tool', 'local_pairing'),
            {
                id: 'hub.transport', label: 'transport control', status: 'covered' as const,
                channels: ['hosted_pairing'] as const, requiredScope: 'perform' as const,
                audioUnlocked: true, protocolVersion: '1.1' as const,
            },
            exception('hub.audio_unlock', 'unlock browser audio and grant remote playback permission', 'user_gesture', 'The musician must unlock audio locally and grant perform explicitly when pairing.'),
            exception('hub.mixer_apply', 'review and apply mixer edits, including scale, in browser', 'user_gesture', 'The browser owner reviews changes before live mixer application or undo.'),
            pending('hub.external_view', 'external view changes', 'No scoped command selects a Studio view.'),
            pending('hub.metering', 'remote metering', 'The paired snapshots do not publish measured live levels.'),
            pending('hub.hosted_mixer', 'hosted mixer read and proposals', 'The opt-in mixer snapshot and draft path are only wired to the local pairing relay.'),
        ],
    },
    code: {
        entry: 'StrudelCodeView / chat',
        controls: [
            covered('code.track', 'read one track', 'portable_tool', 'local_pairing', 'hosted_pairing'),
            covered('code.draft', 'stage a single-track draft', 'portable_tool', 'local_pairing', 'hosted_pairing'),
            covered('code.diagnostics', 'check a draft and read structured diagnostics', 'portable_tool'),
            covered('code.workspace_history', 'apply, discard, undo and redo in an isolated project', 'portable_tool'),
            covered('code.scenarios', 'discover and run isolated test scenarios', 'portable_tool'),
            exception('code.browser_review', 'review, apply, discard or revert a live track draft', 'user_gesture', 'The browser owner reviews the diff and manages live edit history; an IDE can only stage the draft.'),
            exception('code.audition', 'audition a draft', 'user_gesture', 'Audition is a separate local action and requires already-running unlocked audio.'),
            exception('code.provider_explanation', 'provider-backed code explanation and generation', 'provider', 'Model-backed chat needs a configured provider; deterministic editor operations do not.'),
            pending('code.selection_patch', 'whole-project/selection patches', 'The editor protocol identifies one track, without a shared range or multi-track transaction.'),
            pending('code.hosted_diagnostics', 'hosted browser diagnostic details', 'The hosted receipt reports staging or a rejection reason, not the structured browser diff and diagnostics.'),
        ],
    },
    arrange: {
        entry: 'ArrangementView',
        controls: [
            covered('arrange.timeline', 'inspect the lane, clip, marker and loop snapshot', 'local_pairing'),
            covered('arrange.edits', 'propose clip move, resize, duplicate, mute and delete, marker edits and loop bounds', 'portable_tool', 'local_pairing'),
            exception('arrange.apply', 'confirm a proposed timeline edit in browser', 'user_gesture', 'Review validates the current arrangement revision before altering the timeline.'),
            exception('arrange.audition', 'audition or seek in the arrangement', 'user_gesture', 'The live timeline has its own transport; the hosted Hub transport does not control it.'),
            pending('arrange.clip_creation', 'external clip creation and transformation', 'The proposal schema has no add-clip, transform, or pull-from-session operation.'),
            pending('arrange.lane_mixer', 'external lane editing and mixing', 'Adding lanes and editing lane gain, mute or solo are not exposed through the timeline command adapter.'),
            pending('arrange.hosted', 'hosted timeline inspection and proposals', 'The versioned arrangement projection and draft lane currently use only local pairing.'),
        ],
    },
    garden: {
        entry: 'SynplantGarden',
        controls: [
            covered('garden.branch', 'plan and stage a deterministic role, seed, mutation depth and branch patch', 'portable_tool', 'local_pairing'),
            exception('garden.review', 'review, audition or apply a Garden patch in browser', 'user_gesture', 'Preview and application depend on a local review and do not follow automatically from a proposal.'),
            exception('garden.sample_input', 'choose an audio file for Genopatch', 'user_gesture', 'The file picker and the musician’s permission must precede local sample analysis.'),
            exception('garden.provider_audio', 'generate instrument audio with MusicGen', 'provider', 'MusicGen requires its configured provider and is not a paired audio operation.'),
            pending('garden.dna', 'interactive DNA and branch growth parameters', 'The deterministic plan only models seed, depth, branch and role, not the interactive DNA editor.'),
            pending('garden.breeding', 'breeding', 'No portable command describes parent genomes or generates a reproducible bred candidate.'),
            pending('garden.favorites', 'favorites', 'Favorites and recall use browser state without a paired, scoped adapter.'),
            pending('garden.genopatch', 'Genopatch for already permitted audio', 'There is no paired analysis operation for an approved sample reference, even after file selection.'),
            pending('garden.transition', 'external Garden FX sweeps', 'Live effect sweeps have no scoped performance adapter; hosted perform handles only Hub transport.'),
        ],
    },
    ssnn: {
        entry: 'SSNNSynthesizer',
        controls: [
            covered('ssnn.factory', 'list and propose factory presets with bounded parameter and column edits', 'portable_tool', 'local_pairing'),
            covered('ssnn.settings', 'inspect opted-in preset settings', 'local_pairing'),
            exception('ssnn.review', 'review SSNN preset in browser', 'user_gesture', 'A proposal can change settings only after review and must never initialize SSNN.'),
            exception('ssnn.lifecycle', 'enable or stop SSNN', 'user_gesture', 'Only the musician may start the SSNN runtime; Hub perform does not grant SSNN control.'),
            exception('ssnn.listening', 'enable spectral listening or external routing', 'user_gesture', 'Listening and routing are browser-local audio consent controls, separate from preset edits.'),
            pending('ssnn.custom_presets', 'custom presets', 'The portable catalog is factory-only; saved preset management has no external adapter.'),
            pending('ssnn.engine_settings', 'additional engine parameters', 'The proposal covers a bounded subset of engines and column parameters, not the remaining engine controls.'),
            pending('ssnn.hosted', 'hosted SSNN inspection and proposals', 'The opted-in projection and preset draft lane are not part of the hosted contract.'),
        ],
    },
    voice: {
        entry: 'VoiceSynthesizer',
        controls: [
            covered('voice.presets', 'list and propose bounded effects presets', 'portable_tool', 'local_pairing'),
            covered('voice.effects', 'inspect opted-in effect settings', 'local_pairing'),
            exception('voice.review', 'review effects, preview or render a clip locally', 'user_gesture', 'Live effects application, preview and rendering use the musician’s selected clip in the browser.'),
            exception('voice.microphone', 'record from the microphone', 'microphone', 'Microphone permission and recording controls stay with the browser owner.'),
            exception('voice.assets', 'choose or delete a local Voice clip', 'user_gesture', 'The file picker, clip selection and deletion are local owner actions.'),
            exception('voice.tts', 'generate speech from text', 'provider', 'TTS requires a configured provider and explicitly approved text; clips and text are not part of the paired snapshot.'),
            exception('voice.register', 'register a clip as a workspace sample', 'user_gesture', 'The musician approves making the selected clip available to the live-code workspace.'),
            exception('voice.export', 'export a Voice render', 'export', 'Audio download requires the browser export action and does not follow from effect approval.'),
            pending('voice.shared_asset_reference', 'read metadata for explicitly shared clips', 'No scoped asset reference or metadata projection exists for Voice plans.'),
            pending('voice.more_effects', 'chorus, bitcrusher and ambience proposals', 'These controls exist locally but are omitted from the effect plan allowlist.'),
            pending('voice.hosted', 'hosted Voice inspection and proposals', 'The effects snapshot and draft path are only wired to local pairing.'),
        ],
    },
    dj: {
        entry: 'DJMixerView / /dj',
        controls: [
            covered('dj.catalog', 'list bundled demo tracks and reviewed download links', 'portable_tool'),
            covered('dj.plans', 'plan a two-deck set and a phrase-length fade', 'portable_tool'),
            exception('dj.import', 'manually download and import a local file', 'user_gesture', 'The browser file picker and rights confirmation are required before importing audio.'),
            exception('dj.review', 'review and load a DJ set or confirm a transition in browser', 'user_gesture', 'A plan cannot load or start either deck; loading and transition confirmation are separate local actions.'),
            exception('dj.cue', 'unlock audio and select cue hardware', 'user_gesture', 'Audio unlock and the supported output device picker are browser gestures, not transport commands.'),
            exception('dj.record_export', 'record and export a DJ mix', 'export', 'Master recording and download require distinct browser confirmation; cue is excluded from the master.'),
            pending('dj.deck_snapshot', 'external local library, deck state, waveform and beatgrid', 'No permissioned DJ state snapshot or audio analysis projection exists.'),
            pending('dj.deck_edits', 'external deck source, grid, hotcue and loop edits', 'The set planner cannot change live deck selections or write cue/grid data.'),
            pending('dj.performance', 'remote deck transport, seek, nudge, sync, pads, crossfade and effects', 'No scoped DJ execution registry exists; hosted perform only addresses the Studio Hub transport.'),
        ],
    },
} satisfies Record<string, { entry: string; controls: StudioControlCoverage[] }>;

type StudioSurface = keyof typeof inventory;

export function buildStudioCapabilities(tools: readonly { id: string; surface: StudioSurface }[]) {
    return (Object.keys(inventory) as StudioSurface[]).map((surface) => {
        const { entry, controls } = inventory[surface];
        return {
            surface, entry, controls,
            tools: tools.filter((tool) => tool.surface === surface).map(({ id }) => id),
            // Legacy discovery fields remain available as summaries of the structured inventory.
            pending: controls.filter(({ status }) => status === 'pending').map(({ label }) => label),
            userGesture: controls.filter(({ status }) => status === 'documented_exception').map(({ label }) => label),
        };
    });
}
