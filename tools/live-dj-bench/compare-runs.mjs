#!/usr/bin/env node
// Head-to-head comparison matrix across multiple StrudelAI Live DJ Bench / Arena runs.
// Usage:
//   npm run bench:live-dj:compare -- <dir-or-scorecard-1> <dir-or-scorecard-2> [...] [--out <report.md>] [--json <report.json>]

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

function collectScorecards(inputs) {
    const cards = [];
    const defaultScratch = resolve(process.cwd(), 'scratch', 'live-dj-bench');
    const targets = inputs.length > 0 ? inputs : (existsSync(defaultScratch) ? [defaultScratch] : []);

    const visit = (targetPath) => {
        const abs = resolve(targetPath);
        if (!existsSync(abs)) return;
        const st = statSync(abs);
        if (st.isFile() && abs.endsWith('.json')) {
            try {
                const parsed = JSON.parse(readFileSync(abs, 'utf8'));
                if (parsed && typeof parsed.totalScore === 'number' && parsed.taskId) {
                    cards.push({ path: abs, dir: dirname(abs), card: parsed });
                }
            } catch { /* skip non-scorecard json */ }
            return;
        }
        if (st.isDirectory()) {
            const directCard = join(abs, 'scorecard.json');
            if (existsSync(directCard)) {
                visit(directCard);
                return;
            }
            for (const child of readdirSync(abs)) {
                const sub = join(abs, child);
                if (statSync(sub).isDirectory() && existsSync(join(sub, 'scorecard.json'))) {
                    visit(join(sub, 'scorecard.json'));
                }
            }
        }
    };

    for (const t of targets) visit(t);
    return cards;
}

export function compareScorecards(entries) {
    const sorted = [...entries].sort(
        (a, b) =>
            Number(b.card.passed) - Number(a.card.passed) ||
            b.card.totalScore - a.card.totalScore ||
            (a.card.metrics?.meanLateMs ?? 0) - (b.card.metrics?.meanLateMs ?? 0),
    );

    const rows = sorted.map(({ dir, card }, idx) => {
        const m = card.metrics ?? {};
        const b = card.breakdown ?? {};
        const foh = b.fohMixClarity ?? null;
        const craft = b.arrangementAndCraft ?? null;
        const wavExists = existsSync(join(dir, 'master.wav'));
        const mp4Exists = existsSync(join(dir, 'showcase.mp4'));
        const webmVideoExists = existsSync(join(dir, 'showcase.webm'));
        return {
            rank: idx + 1,
            taskId: card.taskId,
            rubric: card.rubric ?? 'protocol-v1',
            round: card.round ?? null,
            rubricVersion: card.rubricVersion ?? null,
            model: card.model,
            ide: card.ide,
            passed: Boolean(card.passed),
            totalScore: card.totalScore,
            technicalScore: typeof card.technicalScore === 'number' ? card.technicalScore : card.totalScore,
            cues: `${m.appliedOnBar ?? 0}/${m.plannedCues ?? 0}`,
            maxLateMs: m.maxLateMs ?? 0,
            keyPct: typeof m.inKeyRatio === 'number' ? Number((m.inKeyRatio * 100).toFixed(1)) : 100,
            lufs: m.integratedLufs ?? null,
            peakDbfs: m.peakDbfs ?? null,
            fohScore: foh,
            craftScore: craft,
            stemClearPct: m.meanStemClearPct ?? null,
            transitions: Array.isArray(m.transitionFamilies) ? m.transitionFamilies.length : null,
            pairLatencyMs: m.pairLatencyMs ?? null,
            media: {
                wav: wavExists ? join(dir, 'master.wav') : null,
                video: mp4Exists ? join(dir, 'showcase.mp4') : (webmVideoExists ? join(dir, 'showcase.webm') : null),
            },
        };
    });

    const hasRound = rows.some((r) => r.round !== null);
    const roundHeaders = hasRound ? ['Round', '---'] : [];
    const mdLines = [
        '# StrudelAI Live DJ Arena — Model × IDE Head-to-Head Comparison',
        '',
        `| Rank | Task | Rubric | ${hasRound ? roundHeaders[0] + ' | ' : ''}AI Model | IDE | Verdict | Total | Cues | Max Late | Key % | LUFS | Peak | FOH /20 | DJ Craft /15 | Pair ms | Media Proof |`,
        `|---:|---|---|${hasRound ? roundHeaders[1] + '|' : ''}---|---|---|---:|---|---:|---:|---:|---:|---:|---:|---:|---|`,
        ...rows.map((r) => {
            const mediaBadges = [
                r.media.wav ? 'WAV' : null,
                r.media.video ? 'VIDEO+AUDIO' : null,
            ].filter(Boolean).join(' + ') || 'Log only';
            const roundCell = hasRound ? ` ${r.round ?? '—'} |` : '';
            return `| #${r.rank} | \`${r.taskId}\` | \`${r.rubric}\` |${roundCell} **${r.model}** | **${r.ide}** | ${r.passed ? 'PASS' : 'FAIL'} | **${r.totalScore}/100** | ${r.cues} | ${r.maxLateMs} ms | ${r.keyPct}% | ${r.lufs ?? '—'} | ${r.peakDbfs ?? '—'} dB | ${r.fohScore ?? '—'} | ${r.craftScore ?? '—'} | ${r.pairLatencyMs ?? '—'} | ${mediaBadges} |`;
        }),
        '',
    ];
    if (rows.some((r) => r.rubric === 'championship-v1')) {
        mdLines.push(
            '> Championship scorecards show the **technical** score here; round and overall titles come from the adaptive 3-round ranking (`championship-rank.mjs`) and are never derived from this table alone.',
            '',
        );
    }

    return {
        generatedAt: new Date().toISOString(),
        winner: rows[0] ? { model: rows[0].model, ide: rows[0].ide, totalScore: rows[0].totalScore, taskId: rows[0].taskId } : null,
        rows,
        markdown: mdLines.join('\n'),
    };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
    const argv = process.argv.slice(2);
    const inputs = [];
    let outMd = null;
    let outJson = null;
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--out') outMd = resolve(argv[++i]);
        else if (argv[i] === '--json') outJson = resolve(argv[++i]);
        else inputs.push(argv[i]);
    }
    const collected = collectScorecards(inputs);
    if (collected.length === 0) {
        console.error('No scorecard.json files found to compare.');
        process.exit(1);
    }
    const report = compareScorecards(collected);
    if (outMd) writeFileSync(outMd, report.markdown, 'utf8');
    if (outJson) writeFileSync(outJson, JSON.stringify({ generatedAt: report.generatedAt, winner: report.winner, rows: report.rows }, null, 2) + '\n', 'utf8');
    process.stdout.write(report.markdown);
}
