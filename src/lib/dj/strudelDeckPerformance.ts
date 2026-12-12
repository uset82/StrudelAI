export interface DjLivePatternSource {
    id: string;
    name: string;
    bpm: number;
    pattern: string;
    badge: 'LIVE SESSION' | 'AI TAKE' | 'CODE DRAFT';
}

export interface DjInitialLiveHandoff {
    id: string;
    name: string;
    bpm: number;
    pattern: string;
    autoPlay: boolean;
}

export const STRUDEL_DECK_SCENES = [
    { index: 0, shortLabel: '1·Full', name: 'Full Groove' },
    { index: 1, shortLabel: '2·Break', name: 'Drumless Breakdown' },
    { index: 2, shortLabel: '3·Dub', name: 'Submerged Dub' },
    { index: 3, shortLabel: '4·Peak', name: 'Peak Drop' },
] as const;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

function stripKickTokensInSoundLiterals(pattern: string): string {
    return pattern.replace(
        /\b(s\(\s*)(["'])([^"']+)\2(\s*\))/g,
        (_full, open: string, quote: string, inner: string, close: string) => {
            const stripped = inner.replace(
                /\b(?:RolandTR(?:808|909)_bd|linndrum_bd|bd|kick)(?:[:*]\d+(?:\.\d+)?)?\b/gi,
                '~',
            );
            return `${open}${quote}${stripped}${quote}${close}`;
        },
    );
}

/**
 * Transform a synthetic Strudel deck pattern according to its active performance scene (0..3)
 * and optional beat-loop roll division (1, 2, 4, or 8 beats).
 */
export function applyStrudelDeckScene(
    basePattern: string,
    sceneIndex: number,
    loopBeats: number | null = null,
): string {
    const clean = basePattern.trim().replace(/;+$/, '');
    if (!clean || clean === 'silence') return 'silence';

    const safeScene = ((Math.round(sceneIndex) % 4) + 4) % 4;
    let out = clean;

    if (safeScene === 1) {
        const kickless = stripKickTokensInSoundLiterals(clean);
        out = `(${kickless}).hpf(210).room(0.28)`;
    } else if (safeScene === 2) {
        out = `(${clean}).lpf(880).delay(0.26).delaytime(0.375).delayfeedback(0.36)`;
    } else if (safeScene === 3) {
        out = `(${clean}).postgain(1.08)`;
    }

    if (loopBeats !== null) {
        if (loopBeats === 1) {
            out = `(${out}).fast(4)`;
        } else if (loopBeats === 2) {
            out = `(${out}).fast(2)`;
        } else if (loopBeats === 4) {
            out = `(${out}).fast(1.5)`;
        } else if (loopBeats === 8) {
            out = `(${out}).room(0.22)`;
        }
    }

    return out;
}

export type DjControlValueKind =
    | 'eq'
    | 'filter'
    | 'trim'
    | 'fader'
    | 'crossfader'
    | 'pitch'
    | 'tempo'
    | 'main';

/** Human- and LLM-readable musical value description for aria-valuetext on DJ controls. */
export function formatDjControlValueText(kind: DjControlValueKind, value: number): string {
    switch (kind) {
        case 'filter': {
            const v = clamp(value, 0, 1);
            if (Math.abs(v - 0.5) < 0.03) return 'Neutral (bypass)';
            if (v < 0.5) {
                const hz = Math.round(80 * Math.pow(18000 / 80, v * 2));
                return hz >= 1000 ? `LPF ${(hz / 1000).toFixed(1)} kHz` : `LPF ${hz} Hz`;
            }
            const hz = Math.round(35 * Math.pow(7500 / 35, (v - 0.5) * 2));
            return hz >= 1000 ? `HPF ${(hz / 1000).toFixed(1)} kHz` : `HPF ${hz} Hz`;
        }
        case 'eq': {
            const v = clamp(value, 0, 1);
            if (Math.abs(v - 0.5) < 0.03) return '0.0 dB (flat)';
            const db = v < 0.5 ? (v - 0.5) * 36 : (v - 0.5) * 24;
            return `${db >= 0 ? '+' : ''}${db.toFixed(1)} dB`;
        }
        case 'crossfader': {
            const v = clamp(value, -1, 1);
            if (Math.abs(v) < 0.03) return 'Center blend (A 50% / B 50%)';
            if (v <= -0.98) return 'Full Deck A';
            if (v >= 0.98) return 'Full Deck B';
            const bPct = Math.round(((v + 1) / 2) * 100);
            return `A ${100 - bPct}% / B ${bPct}%`;
        }
        case 'tempo': {
            const speed = 0.5 + clamp(value, 0, 1) * 1.5;
            const pct = Math.round((speed - 1) * 100);
            return `${pct >= 0 ? '+' : ''}${pct}% (${speed.toFixed(2)}x)`;
        }
        case 'pitch': {
            const semis = Math.round((clamp(value, 0, 1) - 0.5) * 24);
            return `${semis >= 0 ? '+' : ''}${semis} st`;
        }
        case 'trim':
        case 'fader':
        case 'main': {
            const v = clamp(value, 0, 1);
            if (v <= 0.005) return 'Silent (-∞ dB)';
            const db = 20 * Math.log10(v);
            return `${Math.round(v * 100)}% (${db >= 0 ? '+' : ''}${db.toFixed(1)} dB)`;
        }
    }
}

/**
 * Convert a pointer position inside a rotary knob box to normalized radius and 0..1 dial value
 * (-135 deg at 0.0, 0 deg at 12 o'clock = 0.5, +135 deg at 1.0).
 */
export function computeKnobAngleValue(
    clientX: number,
    clientY: number,
    rect: { left: number; top: number; width: number; height: number },
): { normRadius: number; value: number } {
    const cx = rect.left + rect.width * 0.5;
    const cy = rect.top + rect.height * 0.5;
    const radius = Math.max(1, Math.min(rect.width, rect.height) * 0.5);
    const dx = clientX - cx;
    const dy = clientY - cy;
    const normRadius = Math.hypot(dx, dy) / radius;
    const angleDeg = (Math.atan2(dx, -dy) * 180) / Math.PI;
    const value = clamp((angleDeg + 135) / 270, 0, 1);
    return { normRadius, value };
}
