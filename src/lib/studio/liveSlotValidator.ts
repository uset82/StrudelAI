import { checkCodeScore } from '@/lib/studio/codeMixerRouting';
import { validateStrudelDraft } from '@/lib/studio/strudelDraft';
import { parseStrudelCode } from '@/agents/StrudelCodeAudioValidationAgent/skills/parseStrudelCode';
import { validateNotesAgainstScale } from '@/agents/StrudelCodeAudioValidationAgent/skills/validateNotesAgainstScale';
import { brokenSlotLimit, type SetlistSlotConstraints } from '@/lib/studio/liveSetlist';

export type LiveCodeValidationResult =
    | { ok: true }
    | { ok: false; code: 'invalid_draft' | 'constraint_violation'; reason: string };

/** Code for Performer mode (`hosted_perform`): one stem, or a whole score with labelled stems. */
export function validatePerformerCode(source: string): LiveCodeValidationResult {
    const [problem] = checkCodeScore(source);
    return problem ? { ok: false, code: 'invalid_draft', reason: problem.diagnostics[0].message } : { ok: true };
}

/** A co-pilot `hosted_slot_fill`: one stem that also has to fit the limits and the key of its slot. */
export function validateSlotFillSource(
    source: string,
    constraints?: SetlistSlotConstraints,
): LiveCodeValidationResult {
    const checked = validateStrudelDraft(source);
    if (!checked.ok) return { ok: false, code: 'invalid_draft', reason: checked.diagnostics[0].message };
    if (!constraints) return { ok: true };

    const broken = brokenSlotLimit(checked.reach, constraints);
    if (broken) return { ok: false, code: 'constraint_violation', reason: broken };

    const targetKey = constraints.key ?? constraints.scale;
    if (targetKey) {
        const scaleCheck = validateNotesAgainstScale(parseStrudelCode(source.trim()), targetKey);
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
