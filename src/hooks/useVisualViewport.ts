'use client';

import { useEffect } from 'react';

/**
 * Keeps CSS custom properties `--vvh` (live visual viewport height) and
 * `--keyboard-inset` (pixels occupied by the on-screen keyboard) in sync with
 * `window.visualViewport` without triggering React re-renders or audio glitches.
 *
 * This prevents the bottom Chat/Generate bar from being hidden behind Safari's
 * collapsing toolbar, WhatsApp's in-app WebView chrome, or the iOS/Android soft keyboard.
 */
export function useVisualViewportCssVars() {
    useEffect(() => {
        if (typeof window === 'undefined') return;
        const root = document.documentElement;
        let raf = 0;
        let restingWidth = window.innerWidth;
        let restingHeight = window.innerHeight;

        const sync = () => {
            raf = 0;
            const vv = window.visualViewport;
            if (!vv) {
                root.style.removeProperty('--vvh');
                root.style.setProperty('--keyboard-inset', '0px');
                return;
            }
            const visualH = Math.max(240, Math.round(vv.height));
            const layoutH = window.innerHeight;
            const layoutW = window.innerWidth;
            if (layoutW !== restingWidth || layoutH > restingHeight || document.activeElement?.id !== 'home-music-request') {
                restingWidth = layoutW;
                restingHeight = layoutH;
            }
            const keyboardInset = Math.max(0, Math.round(layoutH - vv.height - vv.offsetTop));
            root.style.setProperty('--vvh', `${visualH}px`);
            root.style.setProperty('--keyboard-inset', `${keyboardInset}px`);
            // Home fits its entire panel inside the visual viewport, including Safari's pan.
            // At pinch zoom the browser can pan over the original layout.
            if (vv.scale === 1) {
                root.style.setProperty('--home-vvh', `${Math.floor(vv.height)}px`);
                root.style.setProperty('--vv-offset-top', `${Math.max(0, vv.offsetTop)}px`);
                // Some embedded browsers also shrink the layout viewport when typing.
                if (restingHeight - vv.height > 100) {
                    root.dataset.vvKeyboard = vv.height < 340 ? 'compact' : 'open';
                } else {
                    root.removeAttribute('data-vv-keyboard');
                }
            } else {
                root.style.removeProperty('--home-vvh');
                root.style.removeProperty('--vv-offset-top');
                root.removeAttribute('data-vv-keyboard');
            }
        };

        const schedule = () => {
            if (raf) return;
            raf = window.requestAnimationFrame(sync);
        };

        sync();
        const vv = window.visualViewport;
        vv?.addEventListener('resize', schedule);
        vv?.addEventListener('scroll', schedule);
        window.addEventListener('resize', schedule);
        window.addEventListener('orientationchange', schedule);

        return () => {
            if (raf) window.cancelAnimationFrame(raf);
            vv?.removeEventListener('resize', schedule);
            vv?.removeEventListener('scroll', schedule);
            window.removeEventListener('resize', schedule);
            window.removeEventListener('orientationchange', schedule);
            root.style.removeProperty('--vvh');
            root.style.removeProperty('--keyboard-inset');
            root.style.removeProperty('--home-vvh');
            root.style.removeProperty('--vv-offset-top');
            root.removeAttribute('data-vv-keyboard');
        };
    }, []);
}
