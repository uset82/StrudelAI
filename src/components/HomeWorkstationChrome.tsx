'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { ExternalLink, Settings2 } from 'lucide-react';
import { GrooveMark } from './StudioChatDock';
import { HomeDeckTransport } from './HomeDeckTransport';
import styles from './HomeWorkstationChrome.module.css';

export interface HomeWorkstationChromeProps {
    /** 3D deck; the record sleeve is drawn when the canvas is absent. */
    deck: ReactNode;
    /** Smoked-glass OLED fallback panel under the deck. */
    oled?: ReactNode;
    /** Clean chat panel slot (message list + bottom prompt composer). */
    composer: ReactNode;
    /** Kept above the composer: take chooser, alerts. */
    children?: ReactNode;
    /** Opens the full studio workspace. */
    onOpenStudio: () => void;
    /** Navigates to a workspace view fragment (`#studio=arrange`, …). */
    onOpenView: (view: 'code' | 'arrange' | 'garden') => void;
    className?: string;
}

/**
 * Home's full composition: 3-zone responsive sticky header, hero, separated
 * controls bar + collapsible 3D deck on portrait phones, and clean chat panel.
 */
export function HomeWorkstationChrome({
    deck, oled, composer, children, onOpenStudio, onOpenView, className,
}: HomeWorkstationChromeProps) {
    const [deckOpen, setDeckOpen] = useState(false);

    useEffect(() => {
        const openDeck = () => setDeckOpen(true);
        window.addEventListener('aether:home-show-deck', openDeck);
        return () => window.removeEventListener('aether:home-show-deck', openDeck);
    }, []);

    const focusComposer = () => document.getElementById('home-music-request')?.focus();

    return (
        <div
            className={`${styles.chrome}${className ? ` ${className}` : ''}`}
            data-deck-open={deckOpen ? 'true' : 'false'}
        >
            <header className={styles.nav} data-testid="home-header">
                <span className={styles.brand}>
                    <span className={styles.logoMark} aria-hidden="true">
                        <GrooveMark size={28} />
                    </span>
                    <strong>StrudelAI</strong>
                    <span className={styles.badge}>● LIVE ALGORITHMIC MUSIC STUDIO</span>
                </span>

                <nav className={styles.links} aria-label="Home sections">
                    <button type="button" className={styles.navTab} aria-current="page" onClick={focusComposer}>
                        Studio
                    </button>
                    <button type="button" className={`${styles.navTab} ${styles.desktopOnlyTab}`} onClick={() => onOpenView('garden')}>
                        Explore
                    </button>
                    <button type="button" className={`${styles.navTab} ${styles.desktopOnlyTab}`} onClick={() => onOpenView('code')}>
                        Learn Strudel
                    </button>
                    <button type="button" className={styles.navTab} onClick={() => onOpenView('arrange')}>
                        My Projects
                    </button>
                </nav>

                <span className={styles.navEnd}>
                    <button type="button" className={styles.gear} aria-label="Studio settings" onClick={() => onOpenView('arrange')}>
                        <Settings2 aria-hidden="true" />
                    </button>
                    <button type="button" className={styles.open} aria-label="Open Studio" onClick={onOpenStudio}>
                        <span className={styles.openFull}>Open Studio</span>
                        <span className={styles.openShort} aria-hidden="true">Open</span>
                        <ExternalLink aria-hidden="true" />
                    </button>
                </span>
            </header>

            <div className={styles.heroBlock}>
                <h1 className={styles.hero}>Turn a sentence into live <em>Strudel</em> music.</h1>
                <p className={styles.sub}>Describe your musical idea. Watch AI transform it into live code, expressive sounds, and interactive music.</p>
            </div>

            <div className={styles.controlsArea}>
                <HomeDeckTransport deckOpen={deckOpen} onToggleDeck={() => setDeckOpen((prev) => !prev)} />
            </div>

            <div className={styles.deck} data-testid="home-deck-region">
                {deck}
                {oled}
            </div>

            <div className={styles.requestArea} data-testid="home-chat-region">
                {children}
                {composer}
            </div>
        </div>
    );
}
