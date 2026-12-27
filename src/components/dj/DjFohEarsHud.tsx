'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { HearingV3Summary } from '@/lib/dj/dj4Contracts';
import {
    FOH_METER_FLOOR_DB, MASTER_CEILING_DBFS, amberScale, beforeAfterLabel, dbToScale, fohHudNote, fohHudState, formatDb,
    missingSamplesLabel, missingSamplesTitle, overCeiling, speakerHealthLabel, speakerHealthTone, tapLabel, windowLabel,
} from './fohEarsHudModel';
import styles from './DjFohEarsHud.module.css';

/** The ears tick ten times a second. Reading them twice a second keeps the bar current and keeps them listening. */
const POLL_MS = 500;

export interface DjFohEarsHudProps {
    /** Reads the FOH ears (`StudioEars.readV3`). Leave it out where the view has no ears. */
    read?: () => HearingV3Summary | null;
    /** The bar reads only while it can be seen. */
    active?: boolean;
}

type BandProps = {
    /** `sub` is everything under 60 Hz, `lowMid` the punch between 60 Hz and 200 Hz. */
    id: 'sub' | 'lowMid';
    name: string;
    range: string;
    db: number | undefined;
    /** Why the meter is empty or dim. Empty while the reading is current. */
    note: string;
};

/** One horizontal meter. The fill moves by `scaleX` alone, so it stays on the GPU. */
function Band({ id, name, range, db, note }: BandProps) {
    const level = typeof db === 'number' && Number.isFinite(db) ? db : null;
    const scale = dbToScale(level ?? undefined);
    return (
        <div className={styles.band} data-foh-band={id} data-foh-db={level ?? undefined}>
            <span className={styles.bandLabel}>
                <span className={styles.bandName}>{name}</span>
                <span className={styles.bandRange}>{range}</span>
            </span>
            <div
                className={styles.meter}
                role="meter"
                aria-label={`${name}, ${range}`}
                aria-valuemin={FOH_METER_FLOOR_DB}
                aria-valuemax={0}
                aria-valuenow={level ?? undefined}
                aria-valuetext={note || formatDb(level ?? undefined)}
                title={note || undefined}
            >
                <span className={styles.fill} style={{ transform: `scaleX(${scale})` }} />
                <span className={`${styles.fill} ${styles.fillAmber}`} style={{ transform: `scaleX(${amberScale(scale)})` }} />
            </div>
            <span className={styles.value}>{formatDb(level ?? undefined)}</span>
        </div>
    );
}

/**
 * The FOH bar of the live take panel (DJ4.32): true sub-bass under 60 Hz apart from the punch
 * between 60 Hz and 200 Hz, which tap the numbers come from, the limiter ceiling, speaker
 * health, missing samples and the two bars around the last cue. It shows what the ears measured
 * and nothing else: with no reading the meters stay empty and the bar says why.
 */
export function DjFohEarsHud({ read, active = true }: DjFohEarsHudProps) {
    const wired = read !== undefined;
    const latestRead = useRef(read);
    useLayoutEffect(() => { latestRead.current = read; }, [read]);
    const [summary, setSummary] = useState<HearingV3Summary | null>(null);

    useEffect(() => {
        if (!active || !wired) return;
        const timer = window.setInterval(() => setSummary(latestRead.current?.() ?? null), POLL_MS);
        return () => window.clearInterval(timer);
    }, [active, wired]);

    const shown = active && wired ? summary : null;
    const state = fohHudState(shown);
    const note = fohHudNote(state);
    const meta = shown?.meta;
    const postPeak = shown?.postLimiter?.peak;
    const health = shown?.speakerHealth;
    const healthTone = speakerHealthTone(health);
    const missing = meta?.missingSamples ?? [];
    const delta = shown?.beforeAfterDelta;

    // With no ears in this view the bar is one line, so it does not push the take controls down.
    if (state === 'unwired') {
        return (
            <div className={`${styles.hud} ${styles.quiet}`} data-live-foh-ears-v3 data-foh-state="unwired">
                <span className={styles.title}>FOH</span>
                <span className={styles.meta}>{note}</span>
            </div>
        );
    }

    return (
        <div
            className={styles.hud}
            data-live-foh-ears-v3
            data-foh-state={state}
            data-foh-tap={meta?.tapPoint}
            data-foh-speaker-health={health?.status}
            data-foh-underruns={health?.underrunCount}
            data-foh-missing-samples={missing.length}
        >
            <div className={styles.head}>
                <span className={styles.title}>FOH</span>
                <span className={styles.tap} data-lit={state === 'live'}>{meta ? tapLabel(meta.tapPoint) : 'No tap'}</span>
                <span
                    className={styles.tap}
                    data-lit={postPeak !== undefined}
                    data-foh-over-ceiling={overCeiling(postPeak) || undefined}
                    title={postPeak === undefined ? 'The post-limiter master is not being measured in this view' : undefined}
                >
                    {postPeak === undefined ? 'Post-limiter: no tap' : `Post-limiter peak ${formatDb(postPeak, 'dBFS')}`}
                </span>
                <span className={styles.ceiling}>ceiling {MASTER_CEILING_DBFS.toFixed(1)} dBFS</span>
                <span className={styles.meta}>{meta ? windowLabel(meta) : note}</span>
            </div>
            <Band id="sub" name="SUB" range="< 60 Hz" db={shown?.mix.bands.sub} note={note} />
            <Band id="lowMid" name="PUNCH" range="60–200 Hz" db={shown?.mix.bands.lowMid} note={note} />
            <div className={styles.notes}>
                {healthTone !== 'none' && <span className={styles[healthTone]} data-foh-speaker>{speakerHealthLabel(health)}</span>}
                {missing.length > 0 && (
                    <span className={styles.alert} data-foh-missing title={missingSamplesTitle(missing)}>{missingSamplesLabel(missing)}</span>
                )}
                {delta && (
                    <span className={styles.chip} data-foh-delta data-stale={delta.staleDuringReconnect || undefined}>{beforeAfterLabel(delta)}</span>
                )}
                {shown?.subBassCollapseWarning && (
                    <span className={styles.alert} data-foh-sub-collapse>Sub-bass dropped while a bass stem is playing</span>
                )}
            </div>
        </div>
    );
}
