// Objective, zero-LLM-judge FOH Mix Clarity, Dynamics, Arrangement, DJ Transition Craft,
// and Mid-Set Crowd Curveball analyzer for StrudelAI Live DJ Arena v2.

const STEMS = ['drums', 'bass', 'melody', 'voice', 'fx'];
const CORE_TONAL_STEMS = ['drums', 'bass', 'melody', 'voice'];

const NOTE_SEMITONES = {
    c: 0, 'c#': 1, db: 1,
    d: 2, 'd#': 3, eb: 3,
    e: 4,
    f: 5, 'f#': 6, gb: 6,
    g: 7, 'g#': 8, ab: 8,
    a: 9, 'a#': 10, bb: 10,
    b: 11,
};

const SCALE_INTERVALS = {
    major: [0, 2, 4, 5, 7, 9, 11],
    minor: [0, 2, 3, 5, 7, 8, 10],
    'natural minor': [0, 2, 3, 5, 7, 8, 10],
    'harmonic minor': [0, 2, 3, 5, 7, 8, 11],
    'melodic minor': [0, 2, 3, 5, 7, 9, 11],
    dorian: [0, 2, 3, 5, 7, 9, 10],
    phrygian: [0, 1, 3, 5, 7, 8, 10],
    lydian: [0, 2, 4, 6, 7, 9, 11],
    mixolydian: [0, 2, 4, 5, 7, 9, 10],
    'pentatonic major': [0, 2, 4, 7, 9],
    'pentatonic minor': [0, 3, 5, 7, 10],
};

function buildScaleSet(keyString) {
    if (!keyString || typeof keyString !== 'string') return null;
    const match = keyString.trim().match(/^([A-Ga-g](?:#|b)?)\s*[:\s-]?\s*(.+)$/);
    if (!match) return null;
    const root = NOTE_SEMITONES[match[1].toLowerCase()];
    const intervals = SCALE_INTERVALS[match[2].toLowerCase().trim()];
    if (root === undefined || !intervals) return null;
    return new Set(intervals.map((i) => (root + i) % 12));
}

function linearToDbfs(linear) {
    if (typeof linear !== 'number' || !Number.isFinite(linear) || linear <= 1e-6) return -120;
    return 20 * Math.log10(linear);
}

/** Extract all sound tokens referenced inside `s("...")` calls across a Strudel snippet. */
export function extractSoundTokens(source) {
    if (typeof source !== 'string') return [];
    const tokens = new Set();
    for (const match of source.matchAll(/\bs\(\s*(?:m\(\s*)?["'`]([^"'`]+)["'`]/g)) {
        const inner = match[1]
            .replace(/[~[\]<>(),*!@/?0-9:.+-]+/g, ' ')
            .trim();
        for (const word of inner.split(/\s+/)) {
            const clean = word.trim();
            if (clean && clean !== 'silence' && /^[A-Za-z][A-Za-z0-9_]*$/.test(clean)) {
                tokens.add(clean);
            }
        }
    }
    return [...tokens];
}

/** Extract distinct pitch classes (`0..11`) referenced inside `note("...")` calls. */
export function extractPitchClasses(source) {
    if (typeof source !== 'string') return [];
    const pcs = new Set();
    for (const match of source.matchAll(/\bnote\(\s*(?:m\(\s*)?["'`]([^"'`]+)["'`]/g)) {
        const notes = match[1].match(/[A-Ga-g](?:#|b)?\d+/g) ?? [];
        for (const n of notes) {
            const pc = NOTE_SEMITONES[n.toLowerCase().replace(/\d+$/, '')];
            if (pc !== undefined) pcs.add(pc);
        }
    }
    return [...pcs];
}

function collectScoreCorpus(initialSource, ledger) {
    const snippets = [];
    if (typeof initialSource === 'string' && initialSource.trim()) {
        snippets.push({ bar: 1, track: 'editor', kind: 'source', value: initialSource });
    }
    for (const entry of ledger ?? []) {
        for (const ch of entry.changes ?? []) {
            if ((ch.kind === 'source' || ch.kind === 'pattern') && typeof ch.value === 'string') {
                snippets.push({ bar: entry.bar ?? 1, track: ch.track, kind: ch.kind, value: ch.value });
            }
        }
    }
    return snippets;
}

function hasSidechainDuckingInCorpus(snippets) {
    return snippets.some((s) => /\.duck\s*\(/.test(s.value));
}

function parseStemSectionsFromStack(source) {
    const active = new Set();
    if (typeof source !== 'string') return active;
    for (const stem of STEMS) {
        const match = new RegExp(`//\\s*${stem}\\b([^]*?)(?=//\\s*(?:drums|bass|melody|voice|fx)\\b|$)`, 'i').exec(source);
        if (!match) continue;
        const body = match[1].trim();
        if (!body || /^silence\s*,?\s*\)?$/i.test(body)) continue;
        if (/\bs\(\s*["'`]\s*~\s*(?:~\s*)*["'`]\s*\)/.test(body) && !/\bnote\(/.test(body)) continue;
        active.add(stem);
    }
    return active;
}

/**
 * Evaluates whether the AI DJ improvised a valid response to a mid-set `task.curveball` crowd request
 * between `injectAtBar` and `landByBar`.
 */
export function evaluateCurveballResponse(task, ledger) {
    const curveball = task?.curveball;
    if (!curveball) {
        return { active: false, landedOnTime: true, matchedBar: null, inKey: true, matchedSounds: [] };
    }
    const injectBar = Number(curveball.injectAtBar ?? 17);
    const landByBar = Number(curveball.landByBar ?? 33);
    const targetKey = curveball.constraints?.key
        ? `${curveball.constraints.key} ${curveball.constraints.scale ?? 'minor'}`
        : task.key;
    const scaleSet = buildScaleSet(targetKey);
    const allowedSounds = Array.isArray(curveball.requiredAnySound) && curveball.requiredAnySound.length > 0
        ? new Set(curveball.requiredAnySound)
        : null;

    const windowEntries = (ledger ?? []).filter((entry) => {
        const bar = Number(entry.bar ?? 0);
        if (bar < injectBar || bar > landByBar) return false;
        return (entry.changes ?? []).some((ch) => ch.kind === 'source' || ch.kind === 'pattern');
    });

    if (windowEntries.length === 0) {
        return { active: true, landedOnTime: false, matchedBar: null, inKey: false, matchedSounds: [] };
    }

    let matchedBar = null;
    let allInKey = true;
    const foundSounds = new Set();

    for (const entry of windowEntries) {
        for (const ch of entry.changes ?? []) {
            if (typeof ch.value !== 'string' || (ch.kind !== 'source' && ch.kind !== 'pattern')) continue;
            const sounds = extractSoundTokens(ch.value);
            for (const s of sounds) foundSounds.add(s);
            if (scaleSet) {
                for (const pc of extractPitchClasses(ch.value)) {
                    if (!scaleSet.has(pc)) allInKey = false;
                }
            }
            const soundOk = !allowedSounds || sounds.some((s) => allowedSounds.has(s));
            if (soundOk && matchedBar === null) {
                matchedBar = entry.bar;
            }
        }
    }

    const landedOnTime = matchedBar !== null && allInKey;
    return {
        active: true,
        landedOnTime,
        matchedBar,
        inKey: allInKey,
        matchedSounds: [...foundSounds],
    };
}

/**
 * Computes objective FOH Mix Clarity & Dynamics (`0..20 pts`) and Arrangement & DJ Craft (`0..15 pts`).
 */
export function analyzeMusicalityAndCraft(run, options = {}) {
    const task = run?.task ?? {};
    const bars = Math.max(8, Number(task.bars ?? 64));
    const ledger = Array.isArray(run?.ledger) ? run.ledger : [];
    const cues = Array.isArray(run?.cues) ? run.cues : [];
    const stemPeaks = run?.stemPeaks ?? {};
    const hearingSnapshots = Array.isArray(run?.hearingSnapshots)
        ? run.hearingSnapshots.filter(Boolean)
        : (run?.agentReport?.hearingSnapshots ?? []).filter(Boolean);

    const snippets = collectScoreCorpus(task.initialSource, ledger);

    // 1. Active stems & per-stem peak dBFS across bars
    const stemMaxDb = {};
    const barCompositeDb = [];
    for (const stem of STEMS) {
        const barMap = stemPeaks[stem] ?? {};
        const values = Object.values(barMap).filter((v) => typeof v === 'number' && v > 0);
        stemMaxDb[stem] = values.length ? linearToDbfs(Math.max(...values)) : -120;
    }
    for (let b = 1; b <= bars; b++) {
        let power = 0;
        for (const stem of STEMS) {
            const v = Number(stemPeaks[stem]?.[b] ?? 0);
            if (v > 0) power += v * v;
        }
        if (power > 1e-10) barCompositeDb.push(10 * Math.log10(power));
    }

    const audibleStemsFromAudio = STEMS.filter((s) => stemMaxDb[s] > -48);
    const scriptedStems = parseStemSectionsFromStack(task.initialSource);
    for (const s of snippets) {
        if (s.kind === 'pattern' && STEMS.includes(s.track)) scriptedStems.add(s.track);
        else if (s.kind === 'source') {
            for (const st of parseStemSectionsFromStack(s.value)) scriptedStems.add(st);
        }
    }
    const activeStems = audibleStemsFromAudio.length > 0 ? audibleStemsFromAudio : [...scriptedStems];

    // -------------------------------------------------------------------------
    // A. FOH Mix Clarity & Dynamics (0..20 pts)
    // -------------------------------------------------------------------------

    // A1. Stem Clarity & Spectral Balance (0..7 pts)
    let meanStemClearPct = null;
    const clearValues = [];
    for (const snap of hearingSnapshots) {
        for (const stem of CORE_TONAL_STEMS) {
            const clear = snap?.stems?.[stem]?.clear;
            if (typeof clear === 'number' && Number.isFinite(clear)) clearValues.push(clear);
        }
    }
    let stemClarityPoints = 0;
    if (clearValues.length > 0 && activeStems.length >= 3) {
        meanStemClearPct = Math.round((clearValues.reduce((a, b) => a + b, 0) / clearValues.length) * 10) / 10;
        stemClarityPoints = meanStemClearPct >= 45 ? 7 : meanStemClearPct >= 35 ? 5 : meanStemClearPct >= 25 ? 3 : 1;
    } else {
        const coreAudible = CORE_TONAL_STEMS.filter((s) => activeStems.includes(s));
        if (coreAudible.length <= 1) {
            stemClarityPoints = 1;
        } else {
            const dbs = coreAudible.map((s) => stemMaxDb[s]).filter((d) => d > -60);
            const spread = dbs.length >= 2 ? Math.max(...dbs) - Math.min(...dbs) : 12;
            const balanceBonus = spread <= 16 ? 2 : spread <= 24 ? 1 : 0;
            stemClarityPoints = Math.min(7, coreAudible.length + 1 + balanceBonus);
        }
    }

    // A2. Club Loudness Target (0..5 pts): -16.0 .. -9.0 LUFS optimal club/broadcast pocket
    const integratedLufs = typeof options.integratedLufs === 'number' && Number.isFinite(options.integratedLufs)
        ? options.integratedLufs
        : hearingSnapshots.length > 0
            ? hearingSnapshots.reduce((acc, h) => acc + Number(h?.mix?.loudness ?? -18), 0) / hearingSnapshots.length
            : (typeof options.rmsDbfs === 'number' && Number.isFinite(options.rmsDbfs) ? options.rmsDbfs : null);

    let loudnessPoints = 0;
    if (integratedLufs === null || integratedLufs <= -42) {
        loudnessPoints = integratedLufs === null && activeStems.length >= 3 ? 3 : 0;
    } else if (integratedLufs >= -16.5 && integratedLufs <= -8.5) {
        loudnessPoints = 5;
    } else if (integratedLufs >= -21.0 && integratedLufs <= -7.0) {
        loudnessPoints = 3;
    } else {
        loudnessPoints = 1;
    }

    // A3. Dynamic Arc & Section Contrast (0..4 pts): contrast between breakdown/intro and peak drop
    let dynamicRangeDb = 0;
    if (hearingSnapshots.length >= 2) {
        const lufsVals = hearingSnapshots
            .map((h) => Number(h?.mix?.loudness))
            .filter((n) => Number.isFinite(n) && n > -50);
        if (lufsVals.length >= 2) {
            dynamicRangeDb = Math.max(...lufsVals) - Math.min(...lufsVals);
        }
    }
    if (dynamicRangeDb === 0 && barCompositeDb.length >= 8) {
        const phraseMeans = [];
        const phraseSize = 4;
        for (let i = 0; i < barCompositeDb.length; i += phraseSize) {
            const slice = barCompositeDb.slice(i, i + phraseSize);
            if (slice.length > 0) {
                phraseMeans.push(slice.reduce((a, b) => a + b, 0) / slice.length);
            }
        }
        if (phraseMeans.length >= 2) {
            dynamicRangeDb = Math.max(...phraseMeans) - Math.min(...phraseMeans);
        }
    }
    dynamicRangeDb = Math.round(dynamicRangeDb * 100) / 100;
    const dynamicArcPoints = dynamicRangeDb >= 2.2 ? 4 : dynamicRangeDb >= 1.1 ? 2 : dynamicRangeDb >= 0.5 ? 1 : 0;

    // A4. Sub-Bass Pocket & Sidechain Groove (0..4 pts)
    const anyLowEndClash = hearingSnapshots.some((h) => h?.lowEndClash === true);
    const maxPumpingDb = hearingSnapshots.reduce((best, h) => {
        const bPump = Number(h?.stems?.bass?.pumpingDb ?? 0);
        const mPump = Number(h?.stems?.melody?.pumpingDb ?? 0);
        return Math.max(best, bPump, mPump);
    }, 0);
    const hasDrumsAndBass = activeStems.includes('drums') && activeStems.includes('bass');
    const codeHasDuck = hasSidechainDuckingInCorpus(snippets);
    let lowEndPocketPoints = 0;
    if (hasDrumsAndBass && !anyLowEndClash) lowEndPocketPoints += 2;
    if (maxPumpingDb >= 3.0 || (hasDrumsAndBass && codeHasDuck)) lowEndPocketPoints += 2;
    else if (maxPumpingDb >= 1.5) lowEndPocketPoints += 1;

    const fohScore = Math.min(20, stemClarityPoints + loudnessPoints + dynamicArcPoints + lowEndPocketPoints);

    // -------------------------------------------------------------------------
    // B. Arrangement & DJ Transition Craft (0..15 pts)
    // -------------------------------------------------------------------------

    // B1. Multi-Stem Role Completeness (0..4 pts)
    const rolePoints = activeStems.length >= 4 ? 4 : activeStems.length === 3 ? 3 : activeStems.length === 2 ? 1 : 0;

    // B2. Multi-Section Arrangement Evolution (0..4 pts)
    const distinctScoreHashes = new Set(
        snippets.map((s) => s.value.replace(/\s+/g, ' ').trim()).filter(Boolean),
    );
    const distinctScoreBars = new Set([
        1,
        ...ledger
            .filter((e) => (e.changes ?? []).some((c) => c.kind === 'source' || c.kind === 'pattern'))
            .map((e) => e.bar),
    ]);
    const effectiveSections = Math.min(distinctScoreHashes.size, distinctScoreBars.size);
    const sectionPoints = effectiveSections >= 4 ? 4 : effectiveSections === 3 ? 3 : effectiveSections === 2 ? 1 : 0;

    // B3. Sound Palette & Harmonic Richness (0..3 pts)
    const allSounds = new Set();
    const allPitches = new Set();
    for (const s of snippets) {
        for (const tok of extractSoundTokens(s.value)) allSounds.add(tok);
        for (const pc of extractPitchClasses(s.value)) allPitches.add(pc);
    }
    const palettePoints = (allSounds.size >= 5 && allPitches.size >= 4)
        ? 3
        : (allSounds.size >= 3 && allPitches.size >= 3)
            ? 2
            : (allSounds.size >= 2 && allPitches.size >= 2)
                ? 1
                : 0;

    // B4. Live DJ Transition Craft Diversity (0..4 pts)
    const transitionFamilies = new Set();
    for (const entry of ledger) {
        if ((entry.beat && entry.beat > 1) || /cut|drop|kill|mute/i.test(entry.label ?? '')) {
            for (const ch of entry.changes ?? []) {
                if (ch.kind === 'muted' || (entry.beat && entry.beat > 1)) {
                    transitionFamilies.add('beat_turnaround_cut');
                }
            }
        }
        for (const ch of entry.changes ?? []) {
            const k = String(ch.kind ?? '');
            if (/^(filter|low|mid|high)/.test(k)) transitionFamilies.add('eq_filter_sculpt');
            if (/^(echo|reverb|stutter)/.test(k)) transitionFamilies.add('fx_throw_or_stutter');
            if (/^(volume|bpm)/.test(k)) transitionFamilies.add('gain_or_tempo_glide');
        }
    }
    for (const cue of cues) {
        if (cue.status === 'applied' && cue.beat && cue.beat > 1) {
            transitionFamilies.add('beat_turnaround_cut');
        }
    }
    const transitionCraftPoints = Math.min(4, transitionFamilies.size);

    const craftScore = Math.min(15, rolePoints + sectionPoints + palettePoints + transitionCraftPoints);
    const curveball = evaluateCurveballResponse(task, ledger);

    return {
        fohScore,
        craftScore,
        fohBreakdown: {
            stemClarityPoints,
            loudnessPoints,
            dynamicArcPoints,
            lowEndPocketPoints,
        },
        craftBreakdown: {
            rolePoints,
            sectionPoints,
            palettePoints,
            transitionCraftPoints,
        },
        diagnostics: {
            activeStems,
            meanStemClearPct,
            integratedLufs: integratedLufs !== null ? Math.round(integratedLufs * 100) / 100 : null,
            dynamicRangeDb,
            lowEndClash: anyLowEndClash,
            maxPumpingDb: Math.round(maxPumpingDb * 100) / 100,
            distinctSections: effectiveSections,
            distinctSoundsCount: allSounds.size,
            distinctSounds: [...allSounds].slice(0, 16),
            distinctPitchClassesCount: allPitches.size,
            transitionFamilies: [...transitionFamilies],
            curveball,
        },
    };
}

// ── DJ4.55+ — Championship musicality & continuity analysis ──────────────────────────────────
// Shared, read-only analysis used by the championship-v1 round scorers. It reads only what the
// runner recorded (Ears v3 snapshots, ledger labels/changes, applied cues, safety counters);
// it never grades challenge responses and never trusts an agent self-report.
//
// Returns points for:
//  - transition families (distinct filter/echo/cut/ramp/mute/mixer/stutter moves in the ledger
//    plus beat-turnaround cuts) -> up to 20 pts
//  - sub-bass dynamics (range of the Ears v3 sub band, falling back to the legacy low band)
//    -> up to 15 pts
//  - mean stem clarity -> up to 10 pts
export function analyzeChampionshipMusicality(run) {
    const hearing = (Array.isArray(run?.hearingSnapshots) ? run.hearingSnapshots : run?.agentReport?.hearingSnapshots ?? []).filter(Boolean);
    const ledger = Array.isArray(run?.ledger) ? run.ledger : [];
    const cues = Array.isArray(run?.cues) ? run.cues : [];

    const families = new Set();
    for (const entry of ledger) {
        const label = String(entry.label ?? '').toLowerCase();
        if (/macro|cut|drop|drop cut/.test(label)) families.add('cut');
        if (/filter|riser|lpf|hpf/.test(label)) families.add('filter');
        if (/echo|dub|delay/.test(label)) families.add('echo');
        if (/ramp|fade|swell/.test(label)) families.add('ramp');
        if (/stutter|roll|fill/.test(label)) families.add('stutter');
        for (const change of entry.changes ?? []) {
            const kind = String(change.kind ?? '');
            if (kind === 'filter') families.add('filter');
            if (kind === 'echo') families.add('echo');
            if (kind === 'muted') families.add('mute');
            if (kind === 'volume' || kind === 'low' || kind === 'high' || kind === 'mid' || kind === 'reverb') families.add('mixer');
        }
    }
    for (const cue of cues) {
        if (cue.status === 'applied' && cue.beat && cue.beat > 1) families.add('beat_turnaround_cut');
    }
    const transitionFamilyCount = families.size;
    const transitionPoints = transitionFamilyCount >= 4 ? 20 : transitionFamilyCount === 3 ? 16 : transitionFamilyCount === 2 ? 11 : transitionFamilyCount === 1 ? 6 : 0;

    const subLevels = hearing
        .map((snapshot) => snapshot?.earsV3?.mix?.bands?.sub ?? snapshot?.mix?.bands?.sub ?? snapshot?.mix?.low ?? null)
        .filter((value) => typeof value === 'number' && Number.isFinite(value));
    let subBassRangeDb = 0;
    let subBassDynamicsPoints = 4;
    if (subLevels.length >= 2) {
        subBassRangeDb = Math.round((Math.max(...subLevels) - Math.min(...subLevels)) * 100) / 100;
        subBassDynamicsPoints = subBassRangeDb >= 8 ? 15 : subBassRangeDb >= 5 ? 12 : subBassRangeDb >= 3 ? 9 : subBassRangeDb >= 1.5 ? 6 : 3;
    } else if (subLevels.length === 1) {
        subBassDynamicsPoints = 5;
    }

    const clearValues = [];
    for (const snapshot of hearing) {
        for (const reading of Object.values(snapshot?.stems ?? {})) {
            if (reading && typeof reading.clear === 'number') clearValues.push(reading.clear);
        }
    }
    const meanStemClearPct = clearValues.length ? clearValues.reduce((a, b) => a + b, 0) / clearValues.length : null;
    const musicalityPoints = meanStemClearPct === null ? 5 : Math.round(10 * Math.max(0, Math.min(1, (meanStemClearPct - 20) / 70)) * 100) / 100;

    const dropouts = run?.dropouts === null || run?.dropouts === undefined ? null : Number(run.dropouts);
    const peakDbfs = typeof run?.maxPeakDbfs === 'number' ? run.maxPeakDbfs : null;
    const interventions = Number(run?.interventions ?? 1);

    return {
        hearingSnapshots: hearing.length,
        transitionFamilies: [...families].sort(),
        transitionFamilyCount,
        transitionPoints,
        subBass: {
            levels: subLevels,
            rangeDb: subBassRangeDb,
            dynamicsPoints: subBassDynamicsPoints,
        },
        meanStemClearPct: meanStemClearPct === null ? null : Math.round(meanStemClearPct * 10) / 10,
        musicalityPoints,
        continuity: {
            dropouts,
            peakDbfs,
            interventions,
            safePeak: peakDbfs === null ? null : peakDbfs <= -1.0 + 0.05,
            zeroDropouts: dropouts === null ? null : dropouts === 0,
        },
    };
}
