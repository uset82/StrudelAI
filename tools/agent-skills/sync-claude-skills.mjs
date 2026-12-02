#!/usr/bin/env node
/**
 * Make every shared repo skill visible to Claude Code.
 *
 * The skills of this repository live in ONE place, `.agents/skills/<name>/SKILL.md`, and every agent
 * (Claude, Codex, Antigravity, ZCode, DeepSeek) reads them from there. Claude Code only discovers
 * skills under `.claude/skills/`, so this script writes a small bridge for each one:
 * `.claude/skills/<name>/SKILL.md` with the same `name` and `description` and a body that sends
 * Claude to the canonical file. The skill text itself is never copied, so it cannot drift.
 *
 * Usage (from the repository root):
 *   node tools/agent-skills/sync-claude-skills.mjs           write or refresh the bridges
 *   node tools/agent-skills/sync-claude-skills.mjs --check   exit 1 if a bridge is missing or stale
 *   node tools/agent-skills/sync-claude-skills.mjs --prune   also delete generated bridges whose skill is gone
 *
 * Hand-written skills in `.claude/skills/` (files without the generated marker) are never touched.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SOURCE_DIR = join(ROOT, '.agents', 'skills');
const BRIDGE_DIR = join(ROOT, '.claude', 'skills');
const MARKER = 'generated-by: tools/agent-skills/sync-claude-skills.mjs';

const args = new Set(process.argv.slice(2));
const CHECK = args.has('--check');
const PRUNE = args.has('--prune');

/** Minimal YAML frontmatter reader for the two keys we need (plain, quoted or block scalars). */
function readFrontmatter(text) {
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    if (lines[0].trim() !== '---') return {};
    const end = lines.indexOf('---', 1);
    if (end < 0) return {};
    const out = {};
    for (let i = 1; i < end; i += 1) {
        const match = /^([A-Za-z][\w-]*):\s?(.*)$/.exec(lines[i]);
        if (!match) continue;
        const [, key, rawValue] = match;
        let value = rawValue.trim();
        if (value === '>' || value === '|' || value === '>-' || value === '|-') {
            const block = [];
            while (i + 1 < end && /^\s+\S|^\s*$/.test(lines[i + 1])) block.push(lines[(i += 1)].trim());
            value = value.startsWith('>') ? block.filter(Boolean).join(' ') : block.join('\n');
        } else if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
            value = JSON.parse(value);
        } else if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
            value = value.slice(1, -1).replace(/''/g, "'");
        }
        out[key] = value;
    }
    return out;
}

function bridgeFor(folder, meta) {
    const source = `.agents/skills/${folder}/SKILL.md`;
    return [
        '---',
        `name: ${folder}`,
        `description: ${JSON.stringify(meta.description)}`,
        '---',
        '',
        `<!-- ${MARKER} · source: ${source} · do not edit here -->`,
        '',
        `# ${folder}`,
        '',
        'This is the Claude Code entry for a skill shared by every agent in this repository (Claude, Codex,',
        'Antigravity, ZCode and DeepSeek). The skill lives in one place so it never drifts between tools:',
        '',
        `1. Read \`${source}\` in full now, before doing anything else.`,
        `2. Follow it as if it were this file. Its relative links (for example \`references/...\`) resolve from \`.agents/skills/${folder}/\`.`,
        '3. All paths are relative to the repository root.',
        '',
        `To change the skill, edit \`${source}\`, then run \`node tools/agent-skills/sync-claude-skills.mjs\`.`,
        '',
    ].join('\n');
}

const normalise = text => text.replace(/\r\n?/g, '\n');
const problems = [];
const written = [];
const expected = new Set();

if (!existsSync(SOURCE_DIR)) {
    console.error(`No ${SOURCE_DIR}; nothing to bridge.`);
    process.exit(1);
}

for (const folder of readdirSync(SOURCE_DIR, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort()) {
    const sourceFile = join(SOURCE_DIR, folder, 'SKILL.md');
    if (!existsSync(sourceFile)) {
        problems.push(`skip ${folder}: no SKILL.md yet`);
        continue;
    }
    const meta = readFrontmatter(readFileSync(sourceFile, 'utf8'));
    if (!meta.description) {
        problems.push(`skip ${folder}: SKILL.md has no description in its frontmatter`);
        continue;
    }
    if (meta.name && meta.name !== folder) problems.push(`warn ${folder}: frontmatter name "${meta.name}" differs from its folder; the bridge uses the folder name`);
    expected.add(folder);

    const target = join(BRIDGE_DIR, folder, 'SKILL.md');
    const content = bridgeFor(folder, meta);
    const current = existsSync(target) ? normalise(readFileSync(target, 'utf8')) : null;
    if (current !== null && !current.includes(MARKER)) {
        problems.push(`keep ${folder}: .claude/skills/${folder}/SKILL.md is hand-written, not replaced`);
        continue;
    }
    if (current === content) continue;
    if (CHECK) {
        problems.push(`${current === null ? 'missing' : 'stale'} .claude/skills/${folder}/SKILL.md`);
        continue;
    }
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, 'utf8');
    written.push(folder);
}

// Generated bridges whose canonical skill disappeared.
if (existsSync(BRIDGE_DIR)) {
    for (const folder of readdirSync(BRIDGE_DIR, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name)) {
        if (expected.has(folder)) continue;
        const file = join(BRIDGE_DIR, folder, 'SKILL.md');
        if (!existsSync(file) || !readFileSync(file, 'utf8').includes(MARKER)) continue;
        if (PRUNE && !CHECK) {
            rmSync(join(BRIDGE_DIR, folder), { recursive: true, force: true });
            written.push(`${folder} (pruned)`);
        } else {
            problems.push(`orphan .claude/skills/${folder}: its .agents skill is gone (run with --prune)`);
        }
    }
}

for (const line of problems) console.log(line);
if (CHECK) {
    const failing = problems.filter(line => /^(missing|stale|orphan)/.test(line));
    console.log(failing.length ? `${failing.length} bridge(s) out of date` : `${expected.size} Claude Code skill bridges are current`);
    process.exit(failing.length ? 1 : 0);
}
console.log(written.length ? `wrote ${written.join(', ')}` : 'all bridges already current');
console.log(`${expected.size} shared skills are visible to Claude Code under .claude/skills/`);
