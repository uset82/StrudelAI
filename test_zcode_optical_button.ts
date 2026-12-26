import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

/**
 * Optical button: static contract checks.
 *
 * No DOM, no Blender. These guard what a visual pass cannot see: the numbers stay inside the
 * spec, the builder reads its numbers from the parts file, the CSS recipe uses tokens only,
 * the prompt template keeps the fixed-camera clauses, and the proof artifacts are present.
 */

const ROOT = path.resolve(new URL('.', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
// A checkout on Windows may have CRLF line endings.
const read = (relative: string) => readFileSync(path.join(ROOT, relative), 'utf8').replaceAll('\r\n', '\n');
const json = (relative: string) => JSON.parse(read(relative));
const Skill = 'strudel-optical-button';
const FORBIDDEN = [
    '#0e1218', '#151922', '#11161d', '#191f28', '#1a2029', '#262d37', '#20262d',
    '#2b333c', '#303640', '#0f1319', '#181d25', '#0d1117', '#0b0f14', '#afb6c0', '#9aa4b0',
];

const spec = json(`tools/blender/parts/optical-button.parts.json`);
const optical = spec.optical;

test('optical button · the parts file follows the shared schema', () => {
    for (const key of ['version', 'units', 'anchorReference', 'overallSizeCm', 'parts']) assert.ok(key in spec, key);
    assert.equal(spec.units, 'm');
    assert.deepEqual(spec.parts.map((part: { name: string }) => part.name), ['ButtonBase', 'ButtonFace', 'ButtonLabel']);
    assert.equal(spec.parts[1].attachesTo, 'ButtonBase');
    assert.equal(spec.parts[2].attachesTo, 'ButtonFace');
    assert.deepEqual(spec.parts[1].mechanicalControl01.range, [0, 0.001]);
});

test('optical button · the form stays inside the product spec', () => {
    assert.ok(optical.thicknessRatio >= 0.05 && optical.thicknessRatio <= 0.07, 'thickness 5-7% of the width');
    assert.ok(optical.innerWidthRatio >= 0.80 && optical.innerWidthRatio <= 0.84, 'inner face 80-84% of the width');
    assert.ok(optical.innerCornerRatio >= optical.outerCornerRatio * 2, 'inner corners much broader than outer');
    assert.ok(optical.filletRatio > 0 && optical.riseRatio > 0 && optical.domeRatio > 0);
    assert.ok(optical.microBevelRatio < optical.thicknessRatio, 'micro-bevel is tiny');
    const { camera } = optical;
    assert.ok(camera.lensMm >= 85 && camera.lensMm <= 100, '85-100 mm');
    assert.ok(camera.tiltDeg >= 15 && camera.tiltDeg <= 20, 'shallow three-quarter top angle');
    assert.ok(camera.coverage >= 0.68 && camera.coverage <= 0.76, '68-76% of the frame');
    assert.ok(camera.rollDeg > 0 && camera.rollDeg <= 14, 'counter-clockwise, about 14 degrees');
});

test('optical button · role colours are the product palette, never cold', () => {
    const roles = Object.entries(optical.roles) as [string, { hex: string; label: string; backgroundHex?: string }][];
    assert.deepEqual(roles.map(([name]) => name), ['neutral', 'commit', 'alive']);
    for (const [, role] of roles) {
        assert.match(role.hex, /^#[0-9a-f]{6}$/);
        assert.ok(!FORBIDDEN.includes(role.hex), role.hex);
        assert.ok(role.label.length > 0);
    }
    assert.ok(!FORBIDDEN.includes(optical.studio.backgroundHex));
    assert.ok(optical.material.bodyLuminance > 0 && optical.material.bodyLuminance < 0.02, 'the body is normalised to a deep luminance');
});

test('optical button · the builder reads its numbers from the parts file', () => {
    const script = read('tools/blender/build_optical_button.py');
    for (const ratio of ['thicknessRatio', 'innerWidthRatio', 'outerCornerRatio', 'innerCornerRatio', 'filletRatio', 'riseRatio', 'domeRatio', 'microBevelRatio']) {
        assert.ok(script.includes(`optical["${ratio}"]`), `reads ${ratio}`);
    }
    assert.ok(script.includes('OPTICAL_BUTTON '), 'prints one report line');
    assert.ok(script.includes('measuredRotationDeg') && script.includes('measuredCoverageX'), 'measures the picture');
    assert.ok(script.includes('base.rotation_euler = (0, 0, math.radians(cam_cfg["rollDeg"]))'), 'rotates the key by the fixed roll');
    assert.ok(script.includes('base.rotation_euler = (0, 0, 0)'), 'resets the roll before export');
    assert.ok(script.includes('inputs[1].default_value = 0.0'), 'the world is black: negative fill');
    assert.ok(script.includes('bodyLuminance'), 'normalises the body colour');
    assert.ok(!/math\.random|random\.uniform/.test(script), 'deterministic');
});

test('optical button · the CSS recipe uses tokens and rgba only', () => {
    const css = read(`.agents/skills/${Skill}/references/optical-button.css`);
    const body = css.replace(/\/\*[\s\S]*?\*\//g, '');
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(body), false, 'no hex literal: colours come from --g3d-* tokens');
    assert.ok(/var\(--g3d-(moss|loam|lichen|subsoil|bone|brass|chlorophyll)/.test(css));
    assert.ok(css.includes('prefers-reduced-motion: reduce'));
    assert.ok(css.includes(':focus-visible'));
    assert.ok(css.includes('min-height: var(--ok-h)'));
    assert.ok(css.includes('--ok-h: 44px'), '44 px floor');
    assert.ok(css.includes('translateY(1px) scale(0.985)'), 'a press travels down');
    assert.equal(/translateY\(-/.test(css), false, 'nothing ever lifts');
    for (const state of ['is-hover', 'is-active', 'is-focus', 'is-disabled']) assert.ok(css.includes(`.${state}`), state);
    for (const role of ['optical-key--commit', 'optical-key--alive', 'optical-key--hero', 'optical-key--square']) assert.ok(css.includes(role), role);
    assert.ok(css.includes('.command-row') && css.includes('.command-option'));
    assert.ok(css.includes('0 0 0 2px var(--g3d-chlorophyll-deep)'), 'the command well gets a chlorophyll focus ring');
});

test('optical button · the skill is wired where agents look first', () => {
    const skill = read(`.agents/skills/${Skill}/SKILL.md`);
    assert.match(skill, new RegExp(`^---\\nname: ${Skill}\\n`, 'm'));
    for (const file of ['references/css-recipe.md', 'references/blender-recipe.md', 'references/prompt-templates.md', 'references/optical-button.css']) {
        assert.ok(existsSync(path.join(ROOT, `.agents/skills/${Skill}`, file)), file);
    }
    assert.ok(read('.agents/skills/strudel-visual-style/SKILL.md').includes(Skill));
    assert.ok(read('.agents/agents/visual-style.md').includes(Skill));
    assert.ok(read('.claude/agents/visual-style.md').includes(Skill));
    assert.ok(read('.agents/skills/blender-3d-workflow/references/setup-and-tooling.md').includes('build_optical_button.py'));
    const plugin = json('.zcode-plugin/plugin.json');
    assert.equal(plugin.version, '2.2.0');
    assert.ok(plugin.description.includes(Skill));
});

test('optical button · the prompt template keeps the fixed camera and the five slots', () => {
    const templates = read(`.agents/skills/${Skill}/references/prompt-templates.md`);
    for (const slot of ['[BUTTON TEXT = __________]', '[BUTTON COLOR = __________]', '[BACKGROUND COLOR = __________]', '[SPECTRUM LIST]', '[EDGE FRINGES]']) {
        assert.ok(templates.includes(slot), slot);
    }
    for (const clause of ['THIS ROTATION IS FIXED', 'exactly ONE physical button', '68–76% of the image width', '80–90% of the visible object', 'No off-center composition']) {
        assert.ok(templates.includes(clause), clause);
    }
    const inApp = templates.slice(templates.indexOf('## 3. A filled example, in-app'), templates.indexOf('## 4.'));
    assert.equal(/cyan|blue|violet|magenta/i.test(inApp), false, 'the in-app example keeps the spectrum warm');
});

test('optical button · proof artifacts exist and the sheet passed its checks', () => {
    const folder = 'docs/design/studio-ui/verification/optical-button/zcode';
    const sheet = read(`${folder}/optical-button-sheet.html`);
    for (const match of sheet.matchAll(/href="([^"]+)"/g)) {
        assert.ok(existsSync(path.resolve(ROOT, folder, match[1])), `sheet link ${match[1]}`);
    }
    for (const role of ['neutral', 'commit', 'alive']) {
        assert.ok(existsSync(path.join(ROOT, folder, `render-${role}.png`)), `render-${role}.png`);
    }
    const run = json(`${folder}/sheet-run.json`);
    assert.deepEqual(run.errors, []);
    assert.deepEqual(run.coldComputed, []);
    assert.deepEqual(run.coldPixels, []);
    assert.ok(run.minOptionHeight >= 44);
    assert.ok(run.keys.every((key: { height: number }) => key.height >= 43), '44 px keys, 43.5 while pressed');
    assert.equal(run.motion.hover, run.motion.rest, 'hover never lifts');
    assert.ok(run.motion.active > run.motion.rest, 'a press travels down');
    assert.equal(run.reducedMotion, '0s');
});
