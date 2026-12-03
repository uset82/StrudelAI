'use client';

import { useEffect, useState } from 'react';
import { Volume2, X } from 'lucide-react';
import { unlockStrudelAudioInGesture } from '@/lib/audio/mobileAudioUnlock';

export interface IosAudioUnlockBannerProps {
    isAudioReady: boolean;
    audioError?: string | null;
    onUnlock: () => Promise<boolean> | void;
}

/**
 * Non-intrusive touch/iOS audio resume banner.
 * Appears only on touch devices when Web Audio is suspended/interrupted or needs a
 * user tap to unlock (e.g. iOS Safari or WhatsApp in-app browser). Never blocks layout.
 */
export function IosAudioUnlockBanner({ isAudioReady, audioError, onUnlock }: IosAudioUnlockBannerProps) {
    const [isTouchDevice, setIsTouchDevice] = useState(false);
    const [dismissed, setDismissed] = useState(false);
    const [unlocking, setUnlocking] = useState(false);

    useEffect(() => {
        if (typeof window === 'undefined') return;
        const mq = window.matchMedia('(pointer: coarse)');
        const update = () => setIsTouchDevice(mq.matches || navigator.maxTouchPoints > 0);
        update();
        mq.addEventListener('change', update);
        return () => mq.removeEventListener('change', update);
    }, []);

    useEffect(() => {
        if (isAudioReady) setDismissed(false);
    }, [isAudioReady]);

    if (!isTouchDevice || isAudioReady || dismissed) return null;

    const handleTap = async () => {
        if (unlocking) return;
        unlockStrudelAudioInGesture();
        setUnlocking(true);
        try {
            await onUnlock();
        } finally {
            setUnlocking(false);
        }
    };

    return (
        <div
            role="status"
            aria-live="polite"
            className="wb-ios-audio-banner"
            data-ios-audio-banner="true"
        >
            <button
                type="button"
                className="wb-ios-audio-cta"
                onClick={() => void handleTap()}
                disabled={unlocking}
            >
                <Volume2 size={16} aria-hidden="true" />
                <span>{unlocking ? 'Starting audio…' : audioError ? 'Tap to retry audio' : 'Tap to start audio'}</span>
            </button>
            <button
                type="button"
                className="wb-ios-audio-dismiss"
                aria-label="Dismiss audio prompt"
                onClick={() => setDismissed(true)}
            >
                <X size={15} aria-hidden="true" />
            </button>
        </div>
    );
}
