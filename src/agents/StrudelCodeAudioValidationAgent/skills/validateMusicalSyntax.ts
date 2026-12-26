/**
 * Skill 2 — validateMusicalSyntax
 *
 * Asks the studio's own draft check whether it can play a track, and suggests a repair where the music is clear.
 * The words, values and limits are those of `src/lib/studio/strudelVocabulary.ts`.
 */

import { validateStrudelDraft } from '@/lib/studio/strudelDraft';
import type { CorrectionReport, ValidationWarning } from '../types';

/** What assistants often write although the studio has no such function, and the same music without it. */
const REPAIRS: ReadonlyArray<readonly [pattern: RegExp, replacement: string]> = [
  [/\bset(?:cpm|cps)\s*\([^()]*\)\s*;?/gi, ''],
  [/\.(?:bank|slider|_pianoroll|analyze|cpm)\s*\([^()]*\)/gi, ''],
  [/\.reverb(?=\s*\()/g, '.room'],
  [/\.(?:volume|amp)(?=\s*\()/g, '.gain'],
  [/\.lowpass(?=\s*\()/g, '.lpf'],
  [/\.highpass(?=\s*\()/g, '.hpf'],
  [/\.bandpass(?=\s*\()/g, '.bpf'],
  [/\.vowel\(\s*(['"])(?![aeiou]\1).*?\1\s*\)/gi, '.vowel("a")'],
];

export interface SyntaxValidationResult {
  valid: boolean;
  errors: CorrectionReport[];
  warnings: ValidationWarning[];
}

/**
 * Validates the syntactic correctness of a Strudel code string.
 *
 * @param code - The Strudel code to validate
 * @returns SyntaxValidationResult with the first error, if any
 */
export function validateMusicalSyntax(code: string): SyntaxValidationResult {
  const trimmed = code.trim();
  const checked = trimmed ? validateStrudelDraft(trimmed) : null;
  if (!checked || checked.ok) return { valid: true, errors: [], warnings: [] };

  const [{ line, column, message }] = checked.diagnostics;
  const repaired = REPAIRS.reduce((music, [pattern, replacement]) => music.replace(pattern, replacement), trimmed);
  return {
    valid: false,
    warnings: [],
    errors: [{
      type: message.includes('isn’t available') ? 'unsupported_method' : 'syntax_error',
      message: `${message} (line ${line}, column ${column})`,
      suggestedPatch: validateStrudelDraft(repaired).ok ? repaired : undefined,
    }],
  };
}
