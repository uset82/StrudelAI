'use client';

import { useCallback, useMemo, useState } from 'react';
import { AlertTriangle, Cpu, RefreshCw, Trophy, Upload, Users, Wrench } from 'lucide-react';
import type { ChampionshipRoundId } from '@/lib/dj/dj4Contracts';
import {
    ROUND_DISPLAY_NAMES,
    ROUND_IDS,
    SHOWCASE_CHAMPIONSHIP_RANKING,
    SHOWCASE_NON_COMPARABLE_RANKING,
    buildChampionshipViewModel,
    formatCostUsd,
    formatDisplayScore,
    formatMs,
    formatScore,
    formatTokens,
    modelIdeLabel,
    parseRankingJson,
    type ChampionshipRankingResult,
    type RoundEvaluation,
    type TitleCardViewModel,
} from '@/lib/championship/leaderboardModel';
import styles from './ChampionshipArena.module.css';

const TITLE_ICONS: Record<TitleCardViewModel['key'], typeof Trophy> = {
    overall: Trophy,
    peoples: Users,
    technical: Wrench,
};

function statusClass(status: string): string {
    if (status === 'ranked' || status === 'scored') return styles.statusRanked;
    if (status === 'held_incomplete_evidence' || status === 'held') return styles.statusHeld;
    if (status === 'non_comparable' || status === 'failed_attempt') return styles.statusFault;
    return '';
}

function statusLabel(status: string): string {
    return status.replace(/_/g, ' ').toUpperCase();
}

function roundScoreText(evaluation: RoundEvaluation | undefined): { value: string; meta: string; held: boolean } {
    if (!evaluation) return { value: '—', meta: 'missing round entry', held: true };
    const l = evaluation.listeningScore;
    const t = evaluation.technicalScore;
    if (evaluation.status === 'scored' && evaluation.combinedScore !== null) {
        const hasListening = l !== null;
        return {
            value: formatScore(evaluation.combinedScore),
            meta: hasListening
                ? `L ${formatScore(l, 1)} · T ${formatScore(t, 1)}`
                : `T ${formatScore(t, 1)} · listening not assessed`,
            held: false,
        };
    }
    if (evaluation.status === 'scored' && t !== null) {
        return { value: `T ${formatScore(t, 1)}`, meta: 'listening not assessed', held: false };
    }
    const bits: string[] = [statusLabel(evaluation.status)];
    if (l !== null) bits.push(`L ${formatScore(l, 1)}`);
    if (t !== null) bits.push(`T ${formatScore(t, 1)}`);
    return { value: '—', meta: bits.join(' · '), held: true };
}

export function ChampionshipLeaderboard() {
    const [ranking, setRanking] = useState<ChampionshipRankingResult>(SHOWCASE_CHAMPIONSHIP_RANKING);
    const [sourceLabel, setSourceLabel] = useState<string>('Showcase fixture');
    const [loadError, setLoadError] = useState<string | null>(null);
    const view = useMemo(() => buildChampionshipViewModel(ranking), [ranking]);

    const handleRankingFile = useCallback(async (file: File | undefined) => {
        if (!file) return;
        setLoadError(null);
        const text = await file.text();
        const parsed = parseRankingJson(text);
        if (!parsed.ok || !parsed.result) {
            setLoadError(`Ranking JSON refused: ${parsed.errors.join(' ')}`);
            return;
        }
        setRanking(parsed.result);
        setSourceLabel(file.name);
    }, []);

    const showShowcase = useCallback(() => {
        setRanking(SHOWCASE_CHAMPIONSHIP_RANKING);
        setSourceLabel('Showcase fixture');
        setLoadError(null);
    }, []);

    const showNonComparable = useCallback(() => {
        setRanking(SHOWCASE_NON_COMPARABLE_RANKING);
        setSourceLabel('Non-comparable sample');
        setLoadError(null);
    }, []);

    return (
        <section
            className={styles.panel}
            aria-label="World championship leaderboard"
            data-championship-leaderboard
            data-ranking-status={view.status}
            data-ranking-source={sourceLabel}
        >
            <div className={styles.panelHeader}>
                <div className={styles.panelHeading}>
                    <span className={styles.eyebrow}>3-round AI DJ World Championship</span>
                    <h2 className={styles.panelTitle}>World Championship leaderboard</h2>
                    <p className={styles.panelLead}>
                        Adaptive round scores: {view.weightsNote}. Overall is the unrounded equal average of all three rounds;
                        missing evidence is held, never scored as zero.
                    </p>
                </div>
                <div className={styles.toolbar}>
                    <span className={styles.pill} data-ranking-source-pill>{sourceLabel}</span>
                    {view.automatedOnly && <span className={`${styles.pill} ${styles.pillWarn}`}>automated-only · technical evidence</span>}
                    <label className={`${styles.key} ${styles.keySmall} ${styles.fileLabel}`}>
                        <Upload size={15} aria-hidden />
                        Load ranking JSON
                        <input
                            className={styles.fileInput}
                            type="file"
                            accept="application/json,.json"
                            aria-label="Load championship-rank.mjs ranking JSON"
                            data-ranking-input
                            onChange={(event) => {
                                const file = event.target.files?.[0];
                                void handleRankingFile(file);
                                event.target.value = '';
                            }}
                        />
                    </label>
                    <button type="button" className={`${styles.key} ${styles.keySmall}`} data-showcase-ranking onClick={showShowcase}>
                        <RefreshCw size={14} aria-hidden /> Showcase
                    </button>
                    <button type="button" className={`${styles.key} ${styles.keySmall}`} data-non-comparable-sample onClick={showNonComparable}>
                        <AlertTriangle size={14} aria-hidden /> Non-comparable sample
                    </button>
                </div>
            </div>

            {loadError && (
                <div className={`${styles.banner} ${styles.bannerFault}`} role="alert" data-ranking-error>
                    <p className={styles.bannerTitle}>Ranking file refused</p>
                    <p className={styles.bannerList}>{loadError}</p>
                </div>
            )}

            {view.nonComparable && (
                <div className={`${styles.banner} ${styles.bannerFault}`} role="status" data-banner="non-comparable">
                    <p className={styles.bannerTitle}>NON_COMPARABLE — no winner and no titles are declared</p>
                    <ul className={styles.bannerList}>
                        {(view.nonComparableProblems.length > 0 ? view.nonComparableProblems : ['Mixed task / crate / rubric signatures across entrants or rounds.']).map((problem) => (
                            <li key={problem}>{problem}</li>
                        ))}
                    </ul>
                </div>
            )}

            {view.held.visible && (
                <div className={`${styles.banner} ${styles.bannerWarn}`} role="status" data-banner="held">
                    <p className={styles.bannerTitle}>HELD_INCOMPLETE_EVIDENCE — held entrants never win a title and are never scored 0</p>
                    <ul className={styles.bannerList}>
                        {view.held.entries.map((held) => (
                            <li key={held.entrantKey}>
                                <strong>{held.entrantKey}</strong> — {held.status}
                                {held.holdReasons.length > 0 ? `: ${held.holdReasons.join('; ')}` : ''}
                            </li>
                        ))}
                    </ul>
                </div>
            )}

            <div className={styles.ruleStrip} data-weights-strip>
                {ROUND_IDS.map((round: ChampionshipRoundId) => (
                    <span className={styles.weightChip} key={round} data-weight-chip={round}>
                        {ROUND_DISPLAY_NAMES[round]} · {view.roundWeightLabels[round]}
                    </span>
                ))}
                <span className={`${styles.weightChip} ${styles.exampleChip}`} data-round-example>
                    Unrounded example: {view.workedExample.rounds[0]} / {view.workedExample.rounds[1]} / {view.workedExample.rounds[2]} → {view.workedExample.display}
                </span>
                <span className={styles.weightChip}>Rubric {view.rubricLabel}</span>
            </div>

            <div className={styles.titleCards}>
                {view.titleCards.map((card) => {
                    const Icon = TITLE_ICONS[card.key];
                    return (
                        <article
                            key={card.key}
                            className={`${styles.titleCard} ${card.key === 'overall' ? styles.titleCardOverall : ''}`}
                            data-title-card={card.key}
                        >
                            <div className={styles.titleCardHead}>
                                <span className={styles.titleCardLabel}>
                                    <Icon size={13} aria-hidden style={{ verticalAlign: '-2px', marginRight: 6 }} />
                                    {card.label}
                                </span>
                                <span className={styles.titleScore} data-title-score>{card.scoreDisplay}</span>
                            </div>
                            {card.winners.length > 0 ? (
                                <div className={styles.titleWinners}>
                                    {card.winners.map((winner) => (
                                        <div className={styles.titleWinner} key={winner.entrantKey} data-title-winner={winner.entrantKey}>
                                            <span className={styles.titleWinnerName}>{winner.label}</span>
                                            <span className={styles.titleWinnerMeta}>{winner.entrantKey}</span>
                                        </div>
                                    ))}
                                    {card.tie && <span className={styles.tieBadge}>Tie — shared title</span>}
                                </div>
                            ) : (
                                <span className={styles.titleEmpty} data-title-empty>{card.emptyText}</span>
                            )}
                        </article>
                    );
                })}
            </div>

            <div className={styles.entrantList}>
                {view.entrants.map((entrant) => {
                    const held = entrant.status !== 'ranked';
                    const rank = typeof entrant.rank === 'number' ? entrant.rank : null;
                    return (
                        <article
                            key={entrant.entrantKey}
                            className={`${styles.entrantCard} ${held ? styles.entrantCardHeld : ''}`}
                            data-entrant-card={entrant.entrantKey}
                            data-entrant-status={entrant.status}
                        >
                            <div className={styles.entrantHead}>
                                <div className={styles.entrantIdentity}>
                                    <span className={`${styles.rankBadge} ${rank === 1 ? styles.rankBadgeFirst : ''}`} data-entrant-rank>
                                        {rank !== null ? `#${rank}` : '—'}
                                    </span>
                                    <div className={styles.entrantNames}>
                                        <span className={styles.entrantKey}>{entrant.entrantKey}</span>
                                        <span className={styles.entrantModelIde}>{modelIdeLabel(entrant)}</span>
                                    </div>
                                </div>
                                <div className={styles.entrantOverall}>
                                    <span className={styles.readoutLabel}>Overall</span>
                                    <span className={styles.entrantOverallValue} data-entrant-overall>{formatDisplayScore(entrant)}</span>
                                    <span className={`${styles.statusBadge} ${statusClass(entrant.status)}`} data-entrant-status-badge>
                                        {statusLabel(entrant.status)}
                                    </span>
                                </div>
                            </div>

                            <div className={styles.roundGrid}>
                                {ROUND_IDS.map((round) => {
                                    const evaluation = entrant.rounds?.[round];
                                    const text = roundScoreText(evaluation);
                                    return (
                                        <div className={styles.roundCell} key={round} data-round-cell={round}>
                                            <div className={styles.roundCellHead}>
                                                <span className={styles.roundCellName}>{ROUND_DISPLAY_NAMES[round].replace(' · ', ' — ')}</span>
                                                <span className={styles.roundCellWeight}>{view.roundWeightLabels[round]}</span>
                                            </div>
                                            <span
                                                className={`${styles.roundCellScore} ${text.held ? styles.roundCellScoreHeld : ''}`}
                                                data-round-score={round}
                                            >
                                                {text.value}
                                            </span>
                                            <span className={styles.roundCellMeta}>{text.meta}</span>
                                        </div>
                                    );
                                })}
                            </div>

                            {(entrant.peoplesScore !== null || entrant.technicalScore !== null) && (
                                <div className={styles.entryMeta}>
                                    <span>People&apos;s L avg {formatScore(entrant.peoplesScore, 2)}</span>
                                    <span>Technical T avg {formatScore(entrant.technicalScore, 2)}</span>
                                    {typeof entrant.overallScore === 'number' && <span>Raw overall {formatScore(entrant.overallScore, 2)}</span>}
                                </div>
                            )}

                            {entrant.holdReasons.length > 0 && (
                                <ul className={styles.reasonList} data-hold-reasons>
                                    {entrant.holdReasons.map((reason, index) => (
                                        <li key={`${reason}-${index}`}>{reason}</li>
                                    ))}
                                </ul>
                            )}
                        </article>
                    );
                })}
            </div>

            <div className={styles.telemetryPanel} data-telemetry-table aria-label="Model and IDE latency and token comparison">
                <div className={styles.panelHeading}>
                    <span className={styles.eyebrow}>(Model × IDE) latency &amp; tokens</span>
                    <p className={styles.panelLead}>
                        Model thinking time, tool transport latency and LLM token/cost telemetry captured per entrant run.
                        Missing measurements are shown as —, never 0.
                    </p>
                </div>
                <div className={styles.telemetryList}>
                    {view.telemetryRows.map((row) => (
                        <div className={styles.telemetryRow} key={row.entrantKey} data-telemetry-row={row.entrantKey}>
                            <div className={styles.telemetryIdentity}>
                                <span className={styles.telemetryModelIde}>
                                    <Cpu size={13} aria-hidden style={{ verticalAlign: '-2px', marginRight: 6 }} />
                                    {row.modelIde}
                                </span>
                                <span className={styles.entryMeta}>{row.entrantKey}</span>
                            </div>
                            <div className={styles.telemetryMetrics}>
                                <span className={styles.metric}>
                                    <span className={styles.metricLabel}>Model think</span>
                                    <span className={styles.metricValue} data-telemetry-model-think>{formatMs(row.modelThinkMs)}</span>
                                </span>
                                <span className={styles.metric}>
                                    <span className={styles.metricLabel}>Tool latency</span>
                                    <span className={styles.metricValue} data-telemetry-tool-latency>{formatMs(row.toolLatencyMs)}</span>
                                </span>
                                <span className={styles.metric}>
                                    <span className={styles.metricLabel}>Tokens</span>
                                    <span className={styles.metricValue} data-telemetry-tokens>{formatTokens(row.totalTokens)}</span>
                                </span>
                                <span className={styles.metric}>
                                    <span className={styles.metricLabel}>Est. cost</span>
                                    <span className={styles.metricValue} data-telemetry-cost>{formatCostUsd(row.costUsd)}</span>
                                </span>
                                <span className={styles.metric}>
                                    <span className={styles.metricLabel}>LLM calls</span>
                                    <span className={styles.metricValue} data-telemetry-llm-calls>
                                        {row.llmCalls !== null ? String(row.llmCalls) : '—'}
                                    </span>
                                </span>
                            </div>
                        </div>
                    ))}
                </div>
                <p className={styles.footNote}>
                    Showcase rows are illustrative fixture telemetry; load real ranking JSON with an entrant{' '}
                    <code>telemetry</code> block to compare measured runs. Held entrants are never converted to 0 and never win a title;
                    weights never shift.
                </p>
            </div>
        </section>
    );
}
