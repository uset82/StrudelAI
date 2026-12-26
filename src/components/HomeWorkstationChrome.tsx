'use client';

import type { ReactNode } from 'react';
import { ExternalLink, Settings2 } from 'lucide-react';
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
    onOpenView: (view: 'code' | 'arrange' | 'garden' | 'hub') => void;
    /** Optional real Studio settings popover rendered in the header. */
    settings?: ReactNode;
    className?: string;
}

/**
 * Home's full composition: nav, hero, deck slot, and composer.
 *
 * Pure layout and wiring. The deck canvas, the OLED and the composer are
 * slots, so the three of them can change owner without this file moving. The
 * vinyl sleeve is the deck's stand-in until the WebGL canvas mounts.
 */
export function HomeWorkstationChrome({
    deck, oled, composer, children, onOpenStudio, onOpenView, settings, className,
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
                <button type="button" title="Explore Sound Garden (#studio=garden)" onClick={() => onOpenView('garden')}>Explore</button>
                <button type="button" title="Open Strudel Code Studio (#studio=code)" onClick={() => onOpenView('code')}>Learn Strudel</button>
                <button type="button" title="Open Project Library (#studio=hub)" onClick={() => onOpenView('hub')}>My Projects</button>
            </nav>
            <span className={styles.navEnd}>
                {settings ?? (
                    <button type="button" className={styles.gear} aria-label="Studio settings" onClick={() => onOpenView('arrange')}>
                        <Settings2 aria-hidden="true"/>
                    </button>
                )}
                <button type="button" className={styles.open} aria-label="Open Studio" onClick={onOpenStudio}>Open Studio <ExternalLink aria-hidden="true"/></button>
            </span>
        </header>

        <div className={styles.heroBlock}>
            <h1 className={styles.hero}>Turn a sentence into live <em>Strudel</em> music.</h1>
            <p className={styles.sub}>Describe your musical idea. Watch AI transform it into live code, expressive sounds, and interactive music.</p>
        </div>

        <div className={styles.deck}>{deck}{oled}</div>

        <div className={styles.requestArea}>
            {children}
            {composer}
        </div>
    </div>;
}
