// Generates the applied-detection reference pairs with the REAL browser-side
// draft validator (src/lib/studio/strudelDraft.ts). Run once from the repo root:
//
//   npx tsx tools/studio-hosted/tests/fixtures/generate-canonical-pairs.ts
//
// Writes canonical-pairs.json next to this file with {input, stored} where
// stored = "expr:" + the validator's normalized code — exactly what the browser
// keeps after Apply. Inputs the validator rejects are reported and omitted.

import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateStrudelDraft } from '../../../../src/lib/studio/strudelDraft';

const INPUTS = [
    'note("e2 g2").s("triangle")',
    "note('e2  g2').s('triangle').gain(0.70)",
    'expr:note(m("e2 g2")).s("triangle")',
    'stack(s("bd*4"), s("~ hh"))',
    'note("c2 ~ c2 ~").s("sawtooth").lpf(400);',
    's("bd sd").gain(.5)',
    'silence',
];

const here = dirname(fileURLToPath(import.meta.url));
const pairs: Array<{ input: string; stored: string }> = [];
const rejected: Array<{ input: string; reason: string }> = [];

for (const input of INPUTS) {
    const result = validateStrudelDraft(input);
    if (result.ok) {
        pairs.push({ input, stored: `expr:${result.code}` });
    } else {
        rejected.push({
            input,
            reason: result.diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.message}`).join('; '),
        });
    }
}

writeFileSync(resolve(here, 'canonical-pairs.json'), `${JSON.stringify({ pairs, rejected }, null, 2)}\n`);
process.stdout.write(`stored ${pairs.length} pair(s), rejected ${rejected.length}\n`);
for (const entry of rejected) {
    process.stdout.write(`  rejected: ${JSON.stringify(entry.input)} — ${entry.reason}\n`);
}
