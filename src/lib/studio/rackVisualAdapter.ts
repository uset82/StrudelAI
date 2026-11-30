import { parseStrudelCode } from '@/agents/StrudelCodeAudioValidationAgent/skills/parseStrudelCode';
import { validateSampleMap } from '@/agents/StrudelCodeAudioValidationAgent/skills/validateSampleMap';
import type { FlPianoRollNote } from '@/components/fl-primitives/FlMiniPianoRoll';
import type { StudioTrack } from './commands';

export type RackVisualMode = 'steps' | 'notes' | 'expr';

export interface RackTrackVisual {
  trackId?: StudioTrack;
  mode: RackVisualMode;
  steps: boolean[];
  notes: FlPianoRollNote[];
  hasMissingSample: boolean;
  missingSampleMessage?: string;
  summary: string;
  isEmpty: boolean;
}

const SEMITONES: Record<string, number> = {
  c: 0,
  'c#': 1,
  db: 1,
  d: 2,
  'd#': 3,
  eb: 3,
  e: 4,
  f: 5,
  'f#': 6,
  gb: 6,
  g: 7,
  'g#': 8,
  ab: 8,
  a: 9,
  'a#': 10,
  bb: 10,
  b: 11,
};

interface TimedTokenEvent {
  token: string;
  start: number;
  duration: number;
}

function emptySteps(): boolean[] {
  return Array.from({ length: 16 }, () => false);
}

function defaultModeForTrack(trackId?: StudioTrack): RackVisualMode {
  if (trackId === 'drums' || trackId === 'fx') return 'steps';
  if (trackId === 'bass' || trackId === 'melody' || trackId === 'voice') return 'notes';
  return 'expr';
}

function extractCallMiniStrings(code: string, fnNames: readonly string[]): string[] {
  const results: string[] = [];
  const fnGroup = fnNames.join('|');
  // Direct string literal: fn("...") or .fn('...')
  const directRe = new RegExp(
    `(?:^|[.,(\\s])(?:${fnGroup})\\s*\\(\\s*(['"\`])([\\s\\S]*?)\\1\\s*\\)`,
    'gi',
  );
  let match: RegExpExecArray | null;
  while ((match = directRe.exec(code)) !== null) {
    results.push(match[2]);
  }
  // Wrapped m("...") helper: fn(m("..."))
  const wrappedRe = new RegExp(
    `(?:^|[.,(\\s])(?:${fnGroup})\\s*\\(\\s*m\\s*\\(\\s*(['"\`])([\\s\\S]*?)\\1\\s*\\)\\s*\\)`,
    'gi',
  );
  while ((match = wrappedRe.exec(code)) !== null) {
    results.push(match[2]);
  }
  return results;
}

function splitTopLevelCommas(expr: string): string[] {
  const layers: string[] = [];
  let depthSquare = 0;
  let depthAngle = 0;
  let depthParen = 0;
  let current = '';

  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (ch === '[') depthSquare++;
    else if (ch === ']') depthSquare = Math.max(0, depthSquare - 1);
    else if (ch === '<') depthAngle++;
    else if (ch === '>') depthAngle = Math.max(0, depthAngle - 1);
    else if (ch === '(') depthParen++;
    else if (ch === ')') depthParen = Math.max(0, depthParen - 1);

    if (ch === ',' && depthSquare === 0 && depthAngle === 0 && depthParen === 0) {
      if (current.trim()) layers.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) layers.push(current.trim());
  return layers;
}

interface SequenceItem {
  raw: string;
  weight: number;
}

function splitSequenceItems(expr: string): SequenceItem[] {
  const items: SequenceItem[] = [];
  let i = 0;
  const n = expr.length;

  while (i < n) {
    while (i < n && /\s/.test(expr[i])) i++;
    if (i >= n) break;

    let token = '';
    let depthSquare = 0;
    let depthAngle = 0;
    let depthParen = 0;

    while (i < n) {
      const ch = expr[i];
      if (/\s/.test(ch) && depthSquare === 0 && depthAngle === 0 && depthParen === 0) {
        break;
      }
      if (ch === '[') depthSquare++;
      else if (ch === ']') depthSquare = Math.max(0, depthSquare - 1);
      else if (ch === '<') depthAngle++;
      else if (ch === '>') depthAngle = Math.max(0, depthAngle - 1);
      else if (ch === '(') depthParen++;
      else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
      token += ch;
      i++;
    }

    if (!token) continue;

    // Parse optional @weight elongation (e.g. c2@3)
    let weight = 1;
    const weightMatch = token.match(/^(.*)@(\d+(?:\.\d+)?)$/);
    if (weightMatch && weightMatch[1]) {
      const parsedWeight = Number(weightMatch[2]);
      if (Number.isFinite(parsedWeight) && parsedWeight > 0) {
        token = weightMatch[1];
        weight = parsedWeight;
      }
    }

    items.push({ raw: token, weight });
  }

  return items;
}

function expandEuclidean(pulses: number, steps: number): boolean[] {
  const safeSteps = Math.max(1, Math.min(32, Math.round(steps)));
  const safePulses = Math.max(0, Math.min(safeSteps, Math.round(pulses)));
  if (safePulses === 0) return Array.from({ length: safeSteps }, () => false);
  const pattern: boolean[] = [];
  for (let i = 0; i < safeSteps; i++) {
    const hit =
      Math.floor(((i + 1) * safePulses) / safeSteps) >
      Math.floor((i * safePulses) / safeSteps);
    // Rotate so step 0 triggers first in standard Euclidean notation
    pattern.push(hit);
  }
  const firstTrue = pattern.indexOf(true);
  if (firstTrue > 0) {
    return [...pattern.slice(firstTrue), ...pattern.slice(0, firstTrue)];
  }
  return pattern;
}

function parseMiniEvents(
  pattern: string,
  startStep = 0,
  spanSteps = 16,
  depth = 0,
): TimedTokenEvent[] {
  if (depth > 8 || spanSteps <= 0) return [];
  const trimmed = pattern.trim();
  if (!trimmed) return [];

  const layers = splitTopLevelCommas(trimmed);
  if (layers.length > 1) {
    return layers.flatMap((layer) => parseMiniEvents(layer, startStep, spanSteps, depth + 1));
  }

  const items = splitSequenceItems(layers[0]);
  if (items.length === 0) return [];

  const totalWeight = items.reduce((sum, item) => sum + item.weight, 0);
  if (totalWeight <= 0) return [];

  const events: TimedTokenEvent[] = [];
  let cursor = startStep;

  for (const item of items) {
    const slotSpan = (item.weight / totalWeight) * spanSteps;
    const raw = item.raw.trim();

    // Handle *N repeat suffix on atom or bracketed group: e.g. hh*8 or [bd sd]*2
    const repeatMatch = raw.match(/^([\s\S]+)\*(\d+(?:\.\d+)?)$/);
    if (repeatMatch) {
      const inner = repeatMatch[1].trim();
      const count = Math.max(1, Math.min(16, Math.round(Number(repeatMatch[2]))));
      const subSpan = slotSpan / count;
      for (let r = 0; r < count; r++) {
        events.push(...parseMiniEvents(inner, cursor + r * subSpan, subSpan, depth + 1));
      }
      cursor += slotSpan;
      continue;
    }

    // Handle Euclidean rhythm: e.g. bd(3,8) or c2(5,16)
    const euclidMatch = raw.match(/^([^\s()[\]<>]+)\(\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*-?\d+)?\s*\)$/);
    if (euclidMatch) {
      const atom = euclidMatch[1];
      const pulses = Number(euclidMatch[2]);
      const euclidSteps = Number(euclidMatch[3]);
      const mask = expandEuclidean(pulses, euclidSteps);
      const subSpan = slotSpan / mask.length;
      mask.forEach((isHit, idx) => {
        if (isHit) {
          events.push(...parseMiniEvents(atom, cursor + idx * subSpan, subSpan, depth + 1));
        }
      });
      cursor += slotSpan;
      continue;
    }

    // Handle [a b c] subdivision or [c3,eb3,g3] chord
    if (raw.startsWith('[') && raw.endsWith(']')) {
      const inner = raw.slice(1, -1);
      events.push(...parseMiniEvents(inner, cursor, slotSpan, depth + 1));
      cursor += slotSpan;
      continue;
    }

    // Handle <a b c> alternation: preview first cycle branch in bar 1
    if (raw.startsWith('<') && raw.endsWith('>')) {
      const inner = raw.slice(1, -1);
      const branches = splitSequenceItems(inner);
      if (branches.length > 0) {
        events.push(...parseMiniEvents(branches[0].raw, cursor, slotSpan, depth + 1));
      }
      cursor += slotSpan;
      continue;
    }

    // Rest tokens
    if (raw === '~' || raw === '_' || raw.toLowerCase() === 'silence') {
      cursor += slotSpan;
      continue;
    }

    // Strip !N replicate or ? probability suffix on leaf atoms
    const cleanAtom = raw.replace(/[!?]\d*(?:\.\d+)?$/, '').trim();
    if (cleanAtom && cleanAtom !== '~' && cleanAtom !== '_') {
      events.push({
        token: cleanAtom,
        start: cursor,
        duration: slotSpan,
      });
    }

    cursor += slotSpan;
  }

  return events;
}

export function noteTokenToMidi(
  token: string,
  defaultOctave = 4,
  transposeSemitones = 0,
): number | null {
  const cleaned = token.trim().toLowerCase();
  const match = cleaned.match(/^([a-g](?:#|b)?)(-?\d+)?$/);
  if (!match) return null;
  const pitchClass = match[1];
  const semitone = SEMITONES[pitchClass];
  if (semitone === undefined) return null;
  const octave = match[2] !== undefined ? Number(match[2]) : defaultOctave;
  if (!Number.isFinite(octave)) return null;
  const midi = (octave + 1) * 12 + semitone + transposeSemitones;
  return Math.max(12, Math.min(108, Math.round(midi)));
}

function hasOnlyLocalVoiceSampleErrors(
  code: string,
  errors: ReadonlyArray<{ type: string; message: string }>,
): boolean {
  if (errors.length === 0) return true;
  return errors.every((err) => {
    if (err.type !== 'sample_not_found') return false;
    const tokenMatch = err.message.match(/"([^"]+)"/);
    return Boolean(tokenMatch && /^voice_[a-z0-9_]+$/i.test(tokenMatch[1]) && code.includes(tokenMatch[1]));
  });
}

export function deriveRackTrackVisual(
  rawSource: string | undefined | null,
  trackId?: StudioTrack,
): RackTrackVisual {
  const cleaned = (rawSource ?? '').replace(/^expr:/, '').trim();
  const fallbackMode = defaultModeForTrack(trackId);

  if (!cleaned || cleaned === 'silence' || cleaned === 'null' || cleaned === '~') {
    return {
      trackId,
      mode: fallbackMode,
      steps: emptySteps(),
      notes: [],
      hasMissingSample: false,
      summary: 'Empty',
      isEmpty: true,
    };
  }

  const parsed = parseStrudelCode(cleaned);
  const sampleValidation = validateSampleMap(parsed);
  const hasMissingSample =
    !sampleValidation.valid && !hasOnlyLocalVoiceSampleErrors(cleaned, sampleValidation.errors);
  const missingSampleMessage = hasMissingSample ? sampleValidation.errors[0]?.message : undefined;

  const noteStrings = extractCallMiniStrings(cleaned, ['note']);
  const soundStrings = extractCallMiniStrings(cleaned, ['s', 'sound', 'sample']);
  const defaultOctave = trackId === 'bass' ? 2 : 4;
  const transpose = parsed.trans ?? 0;

  if (parsed.hasPitchedPattern && noteStrings.length > 0) {
    const notes: FlPianoRollNote[] = [];
    for (const mini of noteStrings) {
      const timed = parseMiniEvents(mini, 0, 16);
      for (const ev of timed) {
        const midi = noteTokenToMidi(ev.token, defaultOctave, transpose);
        if (midi !== null && ev.start < 16) {
          const clampedStart = Math.max(0, Math.min(15.75, ev.start));
          const clampedDuration = Math.max(0.25, Math.min(16 - clampedStart, ev.duration));
          notes.push({
            midi,
            start: Number(clampedStart.toFixed(3)),
            duration: Number(clampedDuration.toFixed(3)),
          });
        }
      }
    }

    if (notes.length > 0) {
      return {
        trackId,
        mode: 'notes',
        steps: emptySteps(),
        notes,
        hasMissingSample,
        missingSampleMessage,
        summary: cleaned,
        isEmpty: false,
      };
    }
  }

  if (parsed.hasSamplePattern && soundStrings.length > 0) {
    const steps = emptySteps();
    let hitCount = 0;

    for (const mini of soundStrings) {
      const timed = parseMiniEvents(mini, 0, 16);
      for (const ev of timed) {
        const index = Math.floor(ev.start + 1e-6);
        if (index >= 0 && index < 16 && !steps[index]) {
          steps[index] = true;
          hitCount++;
        }
      }
    }

    if (hitCount > 0) {
      return {
        trackId,
        mode: 'steps',
        steps,
        notes: [],
        hasMissingSample,
        missingSampleMessage,
        summary: cleaned,
        isEmpty: false,
      };
    }
  }

  return {
    trackId,
    mode: 'expr',
    steps: emptySteps(),
    notes: [],
    hasMissingSample,
    missingSampleMessage,
    summary: cleaned,
    isEmpty: false,
  };
}

export function deriveStudioRackVisuals(
  tracks: Record<StudioTrack, string>,
): Record<StudioTrack, RackTrackVisual> {
  return {
    drums: deriveRackTrackVisual(tracks.drums, 'drums'),
    bass: deriveRackTrackVisual(tracks.bass, 'bass'),
    melody: deriveRackTrackVisual(tracks.melody, 'melody'),
    voice: deriveRackTrackVisual(tracks.voice, 'voice'),
    fx: deriveRackTrackVisual(tracks.fx, 'fx'),
  };
}
