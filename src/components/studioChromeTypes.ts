import type { ReactNode } from 'react';
import type { InstrumentType, SonicSessionState } from '@/types/sonic';

/**
 * Studio chrome contracts (published by Claude in G1; ZCode implements the components in G3 and Claude
 * mounts them in SonicInterface.tsx).
 *
 * The existing shell elements carry many test hooks, for example:
 * - `.wb-transport[data-transport-mode][data-studio-main-transport][data-studio-transport-armed]`
 * - `.wb-play` with its aria-label, and `[data-studio-position]`
 * - `nav.wb-tabs[aria-label="Studio workspaces"]`
 * - the dock-switch aria-labels "Project browser", "Mixer" and "Toggle assistant"
 *
 * The top bar therefore receives those elements as slots and only arranges and styles them. Never
 * re-implement them, and never drop their attributes.
 */

export interface StudioTopBarProps {
    /** Forwarded unchanged onto the root `<header className="wb-transport">`. */
    transportAttributes: Record<`data-${string}`, string | undefined>;
    /** Existing `.wb-brand` (GrooveMark + wordmark). */
    brand: ReactNode;
    /** Existing `nav.wb-tabs` element, moved into the single row. */
    nav: ReactNode;
    /** Existing `.wb-hint` (FlHintBar PAT/SONG) + `.wb-transport-controls` (Play/Stop/Retry). */
    transport: ReactNode;
    /** Existing `.wb-lcd` + TempoField, plus the new KEY readout (see StudioKeyReadoutProps). */
    readouts: ReactNode;
    /** `<StudioLedMeters/>`; keep the `.wb-master-scope` hook on its wrapper. */
    meters: ReactNode;
    /** Existing `.wb-audio-state[role=status]`. */
    status: ReactNode;
    /** Existing `.wb-dock-switches`. */
    docks: ReactNode;
    /** `<StudioSettingsPopover/>` */
    settings: ReactNode;
}

export interface StudioKeyReadoutProps {
    /** e.g. "C minor"; null renders "—" with the title "Key unassigned". */
    musicalKey: string | null;
    /** The key the musician chose by hand; null follows the music. */
    chosen?: string | null;
    /** With this the readout is a menu: any key, or null to follow the music again. */
    onChoose?(key: string | null): void;
}

export interface StudioLedMetersProps {
    /**
     * Returns the studio master analyser or null. Claude passes `getStudioMasterAnalyser` from
     * src/lib/audio/studioMeter.ts. It returns null before audio unlock and never creates a context.
     */
    getAnalyser(): AnalyserNode | null;
    /** Splits the analyser into [left, right]. Claude passes `getMeterChannels`. */
    getChannels(analyser: AnalyserNode): readonly [AnalyserNode, AnalyserNode] | null;
    /** Animate only while true (audio running and document visible). */
    active: boolean;
    segments?: number;
}

export interface StudioSettingsPopoverProps {
    quality: 'auto' | 'high' | 'low';
    onQualityChange(quality: 'auto' | 'high' | 'low'): void;
    /** Null follows the OS setting. */
    reducedMotion: boolean | null;
    onReducedMotionChange(value: boolean | null): void;
    /** Existing "Test audio output" handler. */
    onTestAudio(): void;
    chatOpen: boolean;
    onToggleChat(): void;
    /** When true on narrow/landscape phones, panel toggles fold into this overflow menu. */
    compactOverflow?: boolean;
    browserOpen?: boolean;
    onToggleBrowser?: () => void;
    mixerOpen?: boolean;
    onToggleMixer?: () => void;
}

export interface ProjectBrowserAction {
    label: string;
    onSelect(): void;
    disabled?: boolean;
}

/** Optional additions to MainFrontUI's ProjectBrowser props (existing props stay unchanged). */
export interface ProjectBrowserExtensionProps {
    /** Real project actions for the PROJECT menu, e.g. "Sync session to Playlist" or "Open Arrange". */
    projectActions?: ProjectBrowserAction[];
    /**
     * Per-lane level for the CHANNELS meters, or null when the lane cannot be attributed (e.g. SONG
     * lanes have no orbit). The meter is then dimmed and shows an explanatory title.
     */
    readChannelLevel?: (laneId: string) => { rms: number; peakDbfs: number } | null;
    /** Existing per-lane actions for the ⋯ menu. */
    channelActions?: (laneId: string) => ProjectBrowserAction[];
    /** Active selected studio track (highlights its channel row). */
    selectedTrack?: InstrumentType;
    /** Live track mute/solo states for inline M / S micro-keys in VibeCoder. */
    tracks?: SonicSessionState['tracks'];
    /** Inline Mute toggle handler for studio channel rows. */
    onMuteTrack?: (track: InstrumentType) => void;
    /** Inline Solo toggle handler for studio channel rows. */
    onSoloTrack?: (track: InstrumentType) => void;
}

/** Optional additions to StudioChatDock's props (existing props stay unchanged). */
export interface StudioChatDockExtensionProps {
    /** Session / connection status dot in the header. */
    connected?: boolean;
    /** Optional header subtitle (e.g. "AI music coding assistant" in VibeCoder). */
    subtitle?: string;
    /** Instrument pill, e.g. "Bass", shown while Garden or VibeCoder is active. */
    instrument?: string | null;
    /** Contextual input placeholder, e.g. "Describe how you want this sound to evolve…" in Garden. */
    placeholder?: string;
    /** Garden patch card rendered under the latest assistant message. */
    gardenCard?: ReactNode;
    /** Structured VibeCoder stem refinement diff card rendered in the conversation log. */
    codeCard?: ReactNode;
    /** Contextual 2×2 quick suggestion prompts (e.g. VibeCoder stem refinement suggestions). */
    quickSuggestions?: ReadonlyArray<{ id: string; label: string; prompt: string }>;
    /** Existing tools (Draft review, Voice guide & session tools, Sync session to Playlist) moved into the header ⋯ menu. */
    menuTools?: ReactNode;
}
