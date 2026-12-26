'use client';

import { useEffect, useRef, useState } from 'react';
import { AudioLines, Check, ExternalLink, MoreHorizontal, PanelLeft, Settings, SlidersHorizontal, MessageSquareText, RotateCcw, X } from 'lucide-react';
import type { StudioSettingsPopoverProps } from './studioChromeTypes';
import styles from './StudioSettingsPopover.module.css';

const QUALITIES = [
    { value: 'auto', label: 'Auto' },
    { value: 'high', label: 'High' },
    { value: 'low', label: 'Low' },
] as const;

/**
 * Small settings menu. It renders only the real choices Claude passes in:
 * 3D quality, a reduced-motion override, the existing audio self-test and the
 * chat dock switch. Nothing here owns state.
 */
export function StudioSettingsPopover({
    quality, onQualityChange, reducedMotion, onReducedMotionChange,
    onTestAudio, chatOpen, onToggleChat,
    compactOverflow = false, browserOpen, onToggleBrowser, mixerOpen, onToggleMixer,
}: StudioSettingsPopoverProps) {
    const [open, setOpen] = useState(false);
    const root = useRef<HTMLDivElement>(null);
    const trigger = useRef<HTMLButtonElement>(null);

    useEffect(() => {
        if (!open) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                setOpen(false);
                trigger.current?.focus();
            }
        };
        const onPointerDown = (event: PointerEvent) => {
            if (!root.current?.contains(event.target as Node)) setOpen(false);
        };
        document.addEventListener('keydown', onKeyDown);
        document.addEventListener('pointerdown', onPointerDown, true);
        return () => {
            document.removeEventListener('keydown', onKeyDown);
            document.removeEventListener('pointerdown', onPointerDown, true);
        };
    }, [open]);

    return <div className={styles.root} ref={root}>
        <button ref={trigger} type="button" className={styles.trigger}
            aria-label="Studio settings" aria-expanded={open} aria-haspopup="dialog"
            title={compactOverflow ? 'Panels and studio settings' : 'Studio settings'}
            onClick={() => setOpen(current => !current)}>
            {compactOverflow ? <MoreHorizontal aria-hidden="true"/> : <Settings aria-hidden="true"/>}
        </button>
        {open && <div className={styles.menu} role="dialog" aria-label="Studio settings">
            <header className={styles.head}>
                <strong>Studio settings</strong>
                <button type="button" className={styles.close} aria-label="Close settings" onClick={() => setOpen(false)}>
                    <X aria-hidden="true"/>
                </button>
            </header>

            <fieldset className={styles.group}>
                <legend>3D quality</legend>
                <div className={styles.choices}>
                    {QUALITIES.map(option => <button key={option.value} type="button"
                        className={styles.choice} aria-pressed={quality === option.value}
                        onClick={() => onQualityChange(option.value)}>
                        {quality === option.value && <Check aria-hidden="true"/>}
                        {option.label}
                    </button>)}
                </div>
            </fieldset>

            <fieldset className={styles.group}>
                <legend>Motion</legend>
                <div className={styles.choices}>
                    {([
                        { value: null, label: 'System' },
                        { value: false, label: 'Full motion' },
                        { value: true, label: 'Reduced' },
                    ] as const).map(option => <button key={String(option.value)} type="button"
                        className={styles.choice} aria-pressed={reducedMotion === option.value}
                        onClick={() => onReducedMotionChange(option.value)}>
                        {reducedMotion === option.value && <Check aria-hidden="true"/>}
                        {option.label}
                    </button>)}
                </div>
            </fieldset>

            {compactOverflow && (onToggleBrowser || onToggleMixer) && <fieldset className={styles.group}>
                <legend>Panels</legend>
                {onToggleBrowser && <button type="button" className={styles.row} aria-pressed={browserOpen} onClick={() => { setOpen(false); onToggleBrowser(); }}>
                    <PanelLeft aria-hidden="true"/>
                    {browserOpen ? 'Hide Project browser' : 'Show Project browser'}
                </button>}
                {onToggleMixer && <button type="button" className={styles.row} aria-pressed={mixerOpen} onClick={() => { setOpen(false); onToggleMixer(); }}>
                    <SlidersHorizontal aria-hidden="true"/>
                    {mixerOpen ? 'Hide Mixer' : 'Show Mixer'}
                </button>}
            </fieldset>}

            <button type="button" className={styles.row} onClick={onTestAudio}>
                <AudioLines aria-hidden="true"/>Test audio output
            </button>
            <button type="button" className={styles.row} aria-pressed={chatOpen} onClick={() => { if (compactOverflow) setOpen(false); onToggleChat(); }}>
                <MessageSquareText aria-hidden="true"/>
                {chatOpen ? 'Hide Strudel chat' : 'Show Strudel chat'}
            </button>
            <a
                className={styles.row}
                href="https://github.com/uset82/StrudelAI"
                target="_blank"
                rel="noopener noreferrer"
            >
                <ExternalLink aria-hidden="true"/>Source code (AGPL-3.0)
            </a>
            <p className={styles.note}><RotateCcw aria-hidden="true"/> Changes apply to this room.</p>
        </div>}
    </div>;
}
