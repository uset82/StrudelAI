'use client';

import type { ReactNode } from 'react';
import { AudioWaveform, Code2, ExternalLink, Layers, LayoutGrid, Settings2 } from 'lucide-react';
import { GrooveMark } from './StudioChatDock';
import styles from './HomeWorkstationChrome.module.css';

export interface HomeWorkstationChromeProps {
    /** 3D deck; the record sleeve is drawn when the canvas is absent. */
    deck: ReactNode;
    /** Smoked-glass OLED fallback panel under the deck. */
    oled?: ReactNode;
    /** Prompt composer strip. */
    composer: ReactNode;
    /** Kept above the composer: take chooser, alerts. */
    children?: ReactNode;
    /** Opens the full studio workspace. */
    onOpenStudio: () => void;
    /** Navigates to a workspace view fragment (`#studio=arrange`, …). */
    onOpenView: (view: 'code' | 'arrange' | 'garden') => void;
    className?: string;
}

const CARDS = [
    { title: 'Prompt → Beat', detail: 'Transform natural language into musical patterns.', view: 'code' as const, icon: AudioWaveform },
    { title: 'Live Strudel Code', detail: 'Generate, edit, and perform music through live coding.', view: 'code' as const, icon: Code2 },
    { title: '16-Bar Arrange DAW', detail: 'Arrange musical sections, instruments, and patterns.', view: 'arrange' as const, icon: LayoutGrid },
    { title: '3D Sound Garden', detail: 'Explore and interact with music in a spatial 3D environment.', view: 'garden' as const, icon: Layers },
];

/**
 * Home's full composition: nav, hero, deck slot, composer, footer.
 *
 * Pure layout and wiring. The deck canvas, the OLED and the composer are
 * slots, so the three of them can change owner without this file moving. The
 * vinyl sleeve is the deck's stand-in until the WebGL canvas mounts.
 */
export function HomeWorkstationChrome({
    deck, oled, composer, children, onOpenStudio, onOpenView, className,
}: HomeWorkstationChromeProps) {
    const focusComposer = () => document.getElementById('home-music-request')?.focus();
    return <div className={`${styles.chrome}${className ? ` ${className}` : ''}`}>
        <header className={styles.nav}>
            <span className={styles.brand}>
                <GrooveMark size={22}/>
                <strong>StrudelAI</strong>
                <span className={styles.badge}>● LIVE ALGORITHMIC MUSIC STUDIO</span>
            </span>
            <nav className={styles.links} aria-label="Home sections">
                <button type="button" aria-current="page" onClick={focusComposer}>Studio</button>
                <button type="button" onClick={() => onOpenView('garden')}>Explore</button>
                <button type="button" onClick={() => onOpenView('code')}>Learn Strudel</button>
                <button type="button" onClick={() => onOpenView('arrange')}>My Projects</button>
            </nav>
            <span className={styles.navEnd}>
                <button type="button" className={styles.gear} aria-label="Studio settings" onClick={() => onOpenView('arrange')}>
                    <Settings2 aria-hidden="true"/>
                </button>
                <button type="button" className={styles.open} aria-label="Open Studio" onClick={onOpenStudio}>Open Studio <ExternalLink aria-hidden="true"/></button>
            </span>
        </header>

        <div className={styles.heroBlock}>
            <h1 className={styles.hero}>Turn a sentence into live <em>Strudel</em> music.</h1>
            <p className={styles.sub}>Describe your musical idea. Watch AI transform it into live code, expressive sounds, and interactive music.</p>
        </div>

        <div className={styles.deck}>{deck}{oled}</div>

        {children}
        {composer}

        <ul className={styles.footer}>
            {CARDS.map(card => {
                const Icon = card.icon;
                return <li key={card.title}>
                    <button type="button" className={styles.card} onClick={() => onOpenView(card.view)}>
                        <span className={styles.cardIcon} aria-hidden="true"><Icon /></span>
                        <span className={styles.cardBody}>
                            <strong>{card.title} <span aria-hidden="true">→</span></strong>
                            <small>{card.detail}</small>
                        </span>
                    </button>
                </li>;
            })}
            <li>
                <div className={`${styles.card} ${styles.what}`}>
                    <span className={styles.cardBody}>
                        <strong>What Is Strudel?</strong>
                        <p className={styles.whatCopy}>Strudel brings TidalCycles-style live-coded musical patterns to the browser.</p>
                        <small><code>s(&quot;bd sd hh*8&quot;)</code> <code>note(&quot;c2 eb2 g2&quot;)</code></small>
                    </span>
                </div>
            </li>
        </ul>
    </div>;
}
