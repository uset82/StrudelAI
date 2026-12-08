import { validateStrudelDraft } from '@/lib/studio/strudelDraft';
import { parseStrudelCode } from '@/agents/StrudelCodeAudioValidationAgent/skills/parseStrudelCode';
import { validateMusicalSyntax } from '@/agents/StrudelCodeAudioValidationAgent/skills/validateMusicalSyntax';
import { validateNotesAgainstScale } from '@/agents/StrudelCodeAudioValidationAgent/skills/validateNotesAgainstScale';
import type { SetlistSlotConstraints } from '@/lib/studio/liveSetlist';

export type LiveCodeValidationResult =
    | { ok: true }
    | { ok: false; code: 'invalid_draft' | 'constraint_violation'; reason: string };

/**
 * Validate Strudel code for Performer mode (`hosted_perform`) against syntax,
 * sandbox rules, and unsupported helper checks.
 */
export function validatePerformerCode(source: string): LiveCodeValidationResult {
    const trimmed = source.trim();
    if (!trimmed) {
        return { ok: false, code: 'invalid_draft', reason: 'Pattern source cannot be empty.' };
    }
    const draftCheck = validateStrudelDraft(trimmed);
    if (!draftCheck.ok) {
        const msg = draftCheck.diagnostics[0]?.message ?? 'Pattern did not pass Strudel draft validation.';
        return { ok: false, code: 'invalid_draft', reason: msg };
    }
    const syntax = validateMusicalSyntax(trimmed);
    if (!syntax.valid) {
        const msg = syntax.errors[0]?.message ?? 'Pattern contains unsupported Strudel syntax.';
        return { ok: false, code: 'invalid_draft', reason: msg };
    }
    return { ok: true };
}

/**
 * Validate a co-pilot `hosted_slot_fill` candidate against Strudel syntax, scale/key,
 * maxGain, allowed sounds, and maxEventsPerBar constraints.
 */
export function validateSlotFillSource(
    source: string,
    constraints?: SetlistSlotConstraints,
): LiveCodeValidationResult {
    const base = validatePerformerCode(source);
    if (!base.ok) return base;
    if (!constraints) return { ok: true };

    const trimmed = source.trim();
    const parsed = parseStrudelCode(trimmed);

    if (constraints.maxGain !== undefined) {
        const gainMatches = trimmed.matchAll(/\.gain\(\s*([+-]?\d*\.?\d+)\s*\)/gi);
        for (const match of gainMatches) {
            const value = Number(match[1]);
            if (Number.isFinite(value) && value > constraints.maxGain) {
                return {
                    ok: false,
                    code: 'constraint_violation',
                    reason: `Gain ${value} exceeds the slot maximum of ${constraints.maxGain}.`,
                };
            }
        }
    }

    if (constraints.sounds?.length) {
        const allowed = new Set(constraints.sounds.map((s) => s.toLowerCase()));
        const disallowed = parsed.sounds.find((sound) => !allowed.has(sound.toLowerCase()));
        if (disallowed) {
            return {
                ok: false,
                code: 'constraint_violation',
                reason: `Sound "${disallowed}" is not in the slot's allowed sounds (${constraints.sounds.join(', ')}).`,
            };
        }
    }

    if (constraints.maxEventsPerBar !== undefined) {
        const eventCount = Math.max(parsed.notes.length, parsed.sounds.length);
        if (eventCount > constraints.maxEventsPerBar) {
            return {
                ok: false,
                code: 'constraint_violation',
                reason: `Pattern schedules ${eventCount} events, exceeding the slot limit of ${constraints.maxEventsPerBar} per bar.`,
            };
        }
    }

    const targetKey = constraints.key ?? constraints.scale;
    if (targetKey) {
        const scaleCheck = validateNotesAgainstScale(parsed, targetKey);
        if (!scaleCheck.valid) {
            const first = scaleCheck.outOfScaleNotes[0];
            return {
                ok: false,
                code: 'constraint_violation',
                reason: first
                    ? `Note "${first.note}" is outside ${targetKey} (${first.reason}).`
                    : `Notes do not fit ${targetKey}.`,
            };
        }
    }

    return { ok: true };
}
