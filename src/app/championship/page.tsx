import type { CSSProperties } from 'react';
import Link from 'next/link';
import type { Metadata } from 'next';
import { ArrowLeft, Trophy } from 'lucide-react';
import { GROW, growThemeVars } from '@/lib/studio/growThemeTokens';
import { BlindJudgeBooth } from '@/components/championship/BlindJudgeBooth';
import { ChampionshipLeaderboard } from '@/components/championship/ChampionshipLeaderboard';
import styles from '@/components/championship/ChampionshipArena.module.css';

export const metadata: Metadata = {
    title: 'AI DJ World Championship — StrudelAI',
    description:
        'Blind-listening judge booth and 3-round AI DJ World Championship leaderboard: overall, people\'s and technical champions with adaptive 70/30, 50/50, 40/60 round weights.',
};

export default function ChampionshipPage() {
    const themeVars = growThemeVars() as CSSProperties;
    return (
        <main
            className={styles.page}
            style={themeVars}
            data-championship-arena
            data-ground={GROW.ground}
        >
            <div className={styles.shell}>
                <header className={styles.topbar}>
                    <div className={styles.brand}>
                        <span className={styles.brandMark} aria-hidden>
                            <Trophy size={22} />
                        </span>
                        <div className={styles.brandText}>
                            <h1 className={styles.brandTitle}>AI DJ World Championship</h1>
                            <span className={styles.brandSub}>StrudelAI · 3 rounds · blind listening arena</span>
                        </div>
                    </div>
                    <div className={styles.topMeta}>
                        <span className={styles.pill}>Season 1 · championship-v1</span>
                        <span className={styles.pill}>R1 70/30 · R2 50/50 · R3 40/60</span>
                        <span className={`${styles.pill} ${styles.pillAlive}`}>Blind judging</span>
                        <Link className={`${styles.key} ${styles.keySmall}`} href="/dj">
                            <ArrowLeft size={15} aria-hidden /> DJ mixer
                        </Link>
                    </div>
                </header>

                <section className={styles.hero} aria-label="Championship overview">
                    <span className={styles.eyebrow}>Blind judge room &amp; world leaderboard</span>
                    <h2 className={styles.heroTitle}>Judge the sound. Rank the room. Crown three champions.</h2>
                    <p className={styles.heroLead}>
                        A 3-round live-DJ championship across a CC0 crate: Perfect Set, Live Challenge and Recovery Challenge.
                        Judges hear loudness-matched anonymized sets only; entrants speak exclusively to the MCP v1.4 endpoint.
                    </p>
                </section>

                <BlindJudgeBooth />

                <ChampionshipLeaderboard />

                <footer className={styles.footNote} data-championship-footer>
                    StrudelAI Championship Arena · grow palette forest-olive / CNC brass {GROW.amber} / chlorophyll {GROW.emerald} · no cold blue.
                    Blind packs are scored independently; ties are allowed and shared.
                </footer>
            </div>
        </main>
    );
}
