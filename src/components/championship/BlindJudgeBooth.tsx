'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, FileAudio, Headphones, ShieldAlert, Square } from 'lucide-react';
import type { ChampionshipRoundId } from '@/lib/dj/dj4Contracts';
import {
    BallotValidationError,
    DEFAULT_DIMENSION_SCORES,
    JUDGE_DIMENSIONS,
    JUDGE_DIMENSION_HINTS,
    JUDGE_DIMENSION_LABELS,
    JUDGE_MAX_SCORE,
    JUDGE_MIN_SCORE,
    buildBlindBallot,
    clampDimensionScore,
    exportBallotJson,
    mapAudioFilesToEntries,
    normalizeDimensionScores,
    parsePackManifestText,
    showcaseAuditionManifest,
    sumDimensionScores,
    validatePackManifest,
    type BlindPackEntry,
    type BlindPackManifest,
    type DimensionScores,
} from '@/lib/championship/ballotBuilder';
import { ROUND_DISPLAY_NAMES } from '@/lib/championship/leaderboardModel';
import styles from './ChampionshipArena.module.css';

interface AuditionHandle {
    context: AudioContext;
    source: AudioBufferSourceNode | null;
}

const SHOWCASE_MANIFEST = validatePackManifest(showcaseAuditionManifest()).manifest ?? showcaseAuditionManifest();

function scoresKey(entryId: string, judgeId: string): string {
    return `${entryId}::${judgeId}`;
}

function roundLabel(round: string): string {
    return ROUND_DISPLAY_NAMES[round as ChampionshipRoundId] ?? round;
}

export function BlindJudgeBooth() {
    const [manifest, setManifest] = useState<BlindPackManifest>(SHOWCASE_MANIFEST);
    const [source, setSource] = useState<'showcase' | 'loaded'>('showcase');
    const [refusal, setRefusal] = useState<string | null>(null);
    const [statusLine, setStatusLine] = useState<string>('Built-in anonymized audition state — no WAV files loaded.');
    const [selectedEntryId, setSelectedEntryId] = useState<string>(SHOWCASE_MANIFEST.entries[0]?.blindEntryId ?? '');
    const [judgeId, setJudgeId] = useState<string>(SHOWCASE_MANIFEST.judges[0] ?? 'judge-1');
    const [scoreStore, setScoreStore] = useState<Record<string, DimensionScores>>({});
    const [wavFiles, setWavFiles] = useState<Record<string, File>>({});
    const [playingEntryId, setPlayingEntryId] = useState<string | null>(null);
    const [audioError, setAudioError] = useState<string | null>(null);
    const [exportedJson, setExportedJson] = useState<string | null>(null);
    const [exportError, setExportError] = useState<string | null>(null);
    const auditionRef = useRef<AuditionHandle | null>(null);

    const entries = manifest.entries;
    const selectedEntry = entries.find((entry) => entry.blindEntryId === selectedEntryId) ?? entries[0] ?? null;
    const activeEntryId = selectedEntry?.blindEntryId ?? '';
    const activeKey = scoresKey(activeEntryId, judgeId);
    const currentScores = useMemo<DimensionScores>(
        () => scoreStore[activeKey] ?? normalizeDimensionScores(DEFAULT_DIMENSION_SCORES),
        [scoreStore, activeKey],
    );
    const total = sumDimensionScores(currentScores);

    const matchedAudio = useMemo(() => {
        const byName: Record<string, File> = {};
        for (const file of Object.values(wavFiles)) {
            if (file.name.toLowerCase().endsWith('.wav')) byName[file.name.toLowerCase()] = file;
        }
        const mapped = mapAudioFilesToEntries(manifest, Object.values(byName).map((file) => file.name));
        const matched: Record<string, { fileName: string; file: File }> = {};
        for (const [entryId, fileName] of Object.entries(mapped.matched)) {
            const file = byName[fileName.toLowerCase()];
            if (file) matched[entryId] = { fileName, file };
        }
        return { matched, unmatched: mapped.unmatched };
    }, [manifest, wavFiles]);

    const stopAudition = useCallback(() => {
        const handle = auditionRef.current;
        auditionRef.current = null;
        if (handle) {
            try { handle.source?.stop(); } catch { /* source already ended */ }
            try { handle.source?.disconnect(); } catch { /* source already disconnected */ }
            void handle.context.close().catch(() => {});
        }
        setPlayingEntryId(null);
    }, []);

    useEffect(() => {
        return () => {
            const handle = auditionRef.current;
            auditionRef.current = null;
            if (handle) {
                try { handle.source?.stop(); } catch { /* already ended */ }
                void handle.context.close().catch(() => {});
            }
        };
    }, []);

    const handleAudition = useCallback(async (entry: BlindPackEntry) => {
        const audio = matchedAudio.matched[entry.blindEntryId];
        if (!audio) {
            setAudioError('Load the matching -14.0 LUFS .wav file for this blind entry to audition it.');
            return;
        }
        setAudioError(null);
        stopAudition();
        try {
            const context = new AudioContext();
            const buffer = await context.decodeAudioData(await audio.file.arrayBuffer());
            const source = context.createBufferSource();
            source.buffer = buffer;
            source.connect(context.destination);
            source.onended = () => {
                if (auditionRef.current?.context === context) stopAudition();
            };
            const handle: AuditionHandle = { context, source };
            auditionRef.current = handle;
            source.start();
            setPlayingEntryId(entry.blindEntryId);
            setStatusLine(`Auditioning ${entry.blindEntryId} (${audio.fileName}) — isolated to this booth.`);
        } catch (error) {
            setAudioError(`Could not audition ${entry.blindEntryId}: ${error instanceof Error ? error.message : 'decode failed'}`);
            stopAudition();
        }
    }, [matchedAudio, stopAudition]);

    const handleManifestFile = useCallback(async (file: File | undefined) => {
        if (!file) return;
        setRefusal(null);
        setExportError(null);
        setExportedJson(null);
        const text = await file.text();
        const parsed = parsePackManifestText(text);
        if (!parsed.ok || !parsed.manifest) {
            const detail = parsed.spoilers.length > 0
                ? `REFUSED — manifest spoiler keys: ${parsed.spoilers.join(', ')}`
                : `REFUSED — ${parsed.errors.join(' ')}`;
            setRefusal(detail);
            setStatusLine('Manifest refused. Previous anonymized state kept.');
            return;
        }
        stopAudition();
        setManifest(parsed.manifest);
        setSource('loaded');
        setSelectedEntryId(parsed.manifest.entries[0]?.blindEntryId ?? '');
        setJudgeId(parsed.manifest.judges[0] ?? 'judge-1');
        setScoreStore({});
        setExportedJson(null);
        setStatusLine(`Loaded anonymized pack ${parsed.manifest.packId} (${parsed.manifest.entries.length} entries, ${parsed.manifest.targetLufs.toFixed(1)} LUFS).`);
    }, [stopAudition]);

    const handleWavFiles = useCallback((fileList: FileList | null) => {
        if (!fileList || fileList.length === 0) return;
        const added: Record<string, File> = {};
        for (const file of Array.from(fileList)) {
            if (file.name.toLowerCase().endsWith('.wav')) added[file.name.toLowerCase()] = file;
        }
        setWavFiles((previous) => ({ ...previous, ...added }));
        setAudioError(null);
    }, []);

    const updateScore = useCallback((dimension: (typeof JUDGE_DIMENSIONS)[number], value: number) => {
        if (!activeEntryId) return;
        setScoreStore((previous) => {
            const existing = previous[activeKey] ?? normalizeDimensionScores(DEFAULT_DIMENSION_SCORES);
            return { ...previous, [activeKey]: { ...existing, [dimension]: clampDimensionScore(value) } };
        });
        setExportedJson(null);
    }, [activeEntryId, activeKey]);

    const handleExport = useCallback(() => {
        if (!selectedEntry) return;
        setExportError(null);
        try {
            const ballot = buildBlindBallot({
                blindEntryId: selectedEntry.blindEntryId,
                judgeId,
                round: manifest.round as ChampionshipRoundId,
                dimensions: currentScores,
                allowTie: true,
            });
            const json = exportBallotJson(ballot);
            setExportedJson(json);
            const blob = new Blob([json], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const anchor = document.createElement('a');
            anchor.href = url;
            anchor.download = `${ballot.ballotId}.json`;
            document.body.appendChild(anchor);
            anchor.click();
            anchor.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            setStatusLine(`Exported ${ballot.ballotId}.json (listening ${ballot.listeningScore}/100, ties allowed).`);
        } catch (error) {
            if (error instanceof BallotValidationError) setExportError(error.message);
            else setExportError(error instanceof Error ? error.message : 'Ballot export failed.');
        }
    }, [selectedEntry, judgeId, manifest.round, currentScores]);

    const copyJson = useCallback(async () => {
        if (!exportedJson) return;
        try {
            await navigator.clipboard.writeText(exportedJson);
            setStatusLine('Ballot JSON copied to clipboard.');
        } catch {
            setStatusLine('Clipboard unavailable — select the JSON above to copy.');
        }
    }, [exportedJson]);

    const unmatchedWavs = matchedAudio.unmatched;
    const loadedAudioCount = Object.keys(matchedAudio.matched).length;

    return (
        <section
            className={styles.panel}
            aria-label="Blind listening judge booth"
            data-blind-judge-booth
            data-pack-source={source}
            data-manifest-pack-id={manifest.packId}
        >
            <div className={styles.panelHeader}>
                <div className={styles.panelHeading}>
                    <span className={styles.eyebrow}>Blind listening judge booth</span>
                    <h2 className={styles.panelTitle}>Score the sound, never the name</h2>
                    <p className={styles.panelLead}>
                        Every pack entry is loudness-matched to {manifest.targetLufs.toFixed(1)} LUFS ±{manifest.toleranceLufs.toFixed(1)} LU
                        and stripped of model, IDE and entrant labels. Score the five frozen dimensions 0–20; ties are allowed.
                    </p>
                </div>
                <div className={styles.toolbar}>
                    <span className={`${styles.pill} ${source === 'loaded' ? styles.pillAlive : ''}`} data-pack-source-pill>
                        {source === 'loaded' ? `Pack ${manifest.packId}` : 'Built-in anonymized audition'}
                    </span>
                    <label className={`${styles.key} ${styles.keySmall} ${styles.fileLabel}`}>
                        <ShieldAlert size={15} aria-hidden />
                        Load pack-manifest.json
                        <input
                            className={styles.fileInput}
                            type="file"
                            accept="application/json,.json"
                            aria-label="Load pack manifest JSON"
                            data-manifest-input
                            onChange={(event) => {
                                const file = event.target.files?.[0];
                                void handleManifestFile(file);
                                event.target.value = '';
                            }}
                        />
                    </label>
                    <label className={`${styles.key} ${styles.keySmall} ${styles.fileLabel}`}>
                        <FileAudio size={15} aria-hidden />
                        Load .wav files
                        <input
                            className={styles.fileInput}
                            type="file"
                            accept="audio/wav,.wav"
                            multiple
                            aria-label="Load normalized WAV audio files"
                            data-wav-input
                            onChange={(event) => {
                                handleWavFiles(event.target.files);
                                event.target.value = '';
                            }}
                        />
                    </label>
                </div>
            </div>

            {refusal && (
                <div className={`${styles.banner} ${styles.bannerFault}`} role="alert" data-manifest-refusal>
                    <p className={styles.bannerTitle}>Manifest refused</p>
                    <p className={styles.bannerList}>{refusal}</p>
                </div>
            )}

            <div className={styles.ruleStrip}>
                <span className={styles.weightChip}>{roundLabel(manifest.round)}</span>
                <span className={styles.weightChip}>{entries.length} blind entries</span>
                <span className={styles.weightChip}>{manifest.judges.length} judges configured</span>
                <span className={styles.weightChip}>{loadedAudioCount} WAV{loadedAudioCount === 1 ? '' : 's'} matched</span>
                {unmatchedWavs.length > 0 && (
                    <span className={`${styles.weightChip} ${styles.pillWarn}`} data-unmatched-wavs>
                        Unmatched WAV: {unmatchedWavs.join(', ')}
                    </span>
                )}
            </div>

            <div className={styles.boothGrid}>
                <div className={styles.auditionCard}>
                    <div className={styles.fieldRow}>
                        <label className={styles.field}>
                            <span className={styles.fieldLabel}>Judge</span>
                            <select
                                className={styles.select}
                                value={judgeId}
                                data-judge-select
                                onChange={(event) => {
                                    setJudgeId(event.target.value);
                                    setExportedJson(null);
                                }}
                            >
                                {manifest.judges.map((judge) => (
                                    <option key={judge} value={judge}>{judge}</option>
                                ))}
                            </select>
                        </label>
                    </div>

                    <div className={styles.entryList} role="listbox" aria-label="Blind entries">
                        {entries.map((entry) => {
                            const active = entry.blindEntryId === activeEntryId;
                            const hasAudio = Boolean(matchedAudio.matched[entry.blindEntryId]);
                            return (
                                <button
                                    key={entry.blindEntryId}
                                    type="button"
                                    role="option"
                                    aria-selected={active}
                                    className={`${styles.entryButton} ${active ? styles.entryButtonActive : ''}`}
                                    data-blind-entry={entry.blindEntryId}
                                    onClick={() => {
                                        setSelectedEntryId(entry.blindEntryId);
                                        setExportedJson(null);
                                    }}
                                >
                                    <span className={styles.entryId}>{entry.blindEntryId}</span>
                                    <span className={styles.entryMeta}>
                                        <span>{entry.measuredLufs.toFixed(1)} LUFS</span>
                                        {typeof entry.durationSec === 'number' && <span>{entry.durationSec.toFixed(0)} s</span>}
                                        <span>{hasAudio ? 'WAV ready' : 'no WAV'}</span>
                                    </span>
                                </button>
                            );
                        })}
                    </div>

                    <div className={styles.well}>
                        <div className={styles.readoutRow}>
                            <span className={styles.readoutLabel}>Selected entry</span>
                            <span className={styles.entryId} data-selected-entry>{activeEntryId || '—'}</span>
                        </div>
                        <span className={styles.readoutHint}>
                            {selectedEntry ? `${selectedEntry.measuredLufs.toFixed(1)} LUFS · normalized ${selectedEntry.gainDb !== undefined ? `${selectedEntry.gainDb.toFixed(1)} dB` : 'copy'}` : 'No entry'}
                        </span>
                        <div className={styles.transportRow}>
                            {playingEntryId === activeEntryId ? (
                                <button
                                    type="button"
                                    className={`${styles.key} ${styles.keyAlive} ${styles.keySmall}`}
                                    data-audition-stop
                                    onClick={stopAudition}
                                >
                                    <Square size={14} aria-hidden /> Stop audition
                                </button>
                            ) : (
                                <button
                                    type="button"
                                    className={`${styles.key} ${styles.keySmall}`}
                                    data-audition-start
                                    disabled={!selectedEntry || !matchedAudio.matched[activeEntryId]}
                                    title={matchedAudio.matched[activeEntryId] ? 'Create Web Audio playback on click' : 'Load the matching .wav to audition this entry'}
                                    onClick={() => { if (selectedEntry) void handleAudition(selectedEntry); }}
                                >
                                    <Headphones size={15} aria-hidden /> Audition
                                </button>
                            )}
                        </div>
                        {audioError && <span className={styles.errorText} data-audio-error>{audioError}</span>}
                        <span className={styles.readoutHint}>
                            Web Audio starts only on the Audition click. No audio context, worker or microphone exists on page load.
                        </span>
                    </div>
                </div>

                <div className={styles.sliders}>
                    {JUDGE_DIMENSIONS.map((dimension) => {
                        const value = currentScores[dimension];
                        const inputId = `judge-${activeEntryId}-${dimension}`;
                        return (
                            <div className={styles.sliderRow} key={dimension} data-dimension={dimension}>
                                <div className={styles.sliderHead}>
                                    <label className={styles.sliderLabel} htmlFor={inputId}>
                                        {JUDGE_DIMENSION_LABELS[dimension]}
                                        <span className={styles.sliderHint}>{JUDGE_DIMENSION_HINTS[dimension]}</span>
                                    </label>
                                    <output className={styles.sliderValue} htmlFor={inputId} data-dimension-value={dimension}>
                                        {value}
                                    </output>
                                </div>
                                <input
                                    id={inputId}
                                    className={styles.range}
                                    type="range"
                                    min={JUDGE_MIN_SCORE}
                                    max={JUDGE_MAX_SCORE}
                                    step={1}
                                    value={value}
                                    aria-label={`${JUDGE_DIMENSION_LABELS[dimension]} score 0 to 20`}
                                    aria-valuetext={`${value} of 20`}
                                    data-dimension-input={dimension}
                                    onChange={(event) => updateScore(dimension, Number(event.target.value))}
                                />
                            </div>
                        );
                    })}

                    <div className={styles.totalStrip}>
                        <div className={styles.totalFigure}>
                            <span className={styles.readoutLabel}>Listening score</span>
                            <span className={styles.totalNumber} data-listening-total>{total}</span>
                            <span className={styles.totalOf}>/ 100 (sum of 5 × 0–20)</span>
                        </div>
                        <span className={styles.tieNote}>Ties allowed — equal scores share a rank.</span>
                    </div>

                    <div className={styles.actions}>
                        <button type="button" className={`${styles.key} ${styles.keyCommit}`} data-export-ballot onClick={handleExport}>
                            <Download size={16} aria-hidden /> Export ballot JSON
                        </button>
                        <button
                            type="button"
                            className={`${styles.key} ${styles.keySmall}`}
                            disabled={!exportedJson}
                            data-copy-ballot
                            onClick={() => { void copyJson(); }}
                        >
                            Copy JSON
                        </button>
                    </div>

                    {exportError && <span className={styles.errorText} data-export-error>{exportError}</span>}
                    {exportedJson && (
                        <pre className={styles.exportWell} data-ballot-export aria-label="Exported championship blind ballot">
                            {exportedJson}
                        </pre>
                    )}
                    <span className={styles.statusLine} data-booth-status>{statusLine}</span>
                </div>
            </div>
        </section>
    );
}
