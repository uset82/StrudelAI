import { z } from 'zod';

export const STUDIO_VIEWS = ['hub', 'code', 'arrange', 'garden', 'dj', 'ssnn', 'voice'] as const;
export const studioViewSchema = z.enum(STUDIO_VIEWS);
export type StudioView = typeof STUDIO_VIEWS[number];
const viewModes = { hub: 'hub', code: 'simple', arrange: 'arrangement', garden: 'garden', dj: 'djmixer', ssnn: 'ssnn', voice: 'voice' } as const;
export type ViewMode = typeof viewModes[StudioView];
export const studioViewMode = (view: StudioView): ViewMode => viewModes[view];
export const viewForMode = (mode: ViewMode) => STUDIO_VIEWS.find(view => viewModes[view] === mode)!;

// A fragment is relative to the musician's existing Studio URL, including the room.
// It cannot carry an origin, a command, an audio permission or another URL.
export const studioViewFragment = (view: StudioView) => '#studio=' + view;
export const viewFromFragment = (fragment: string) => STUDIO_VIEWS.find(view => studioViewFragment(view) === fragment);

export function isStudioHome(url: URL) {
    return url.pathname === '/' && (url.hash === '#home' || url.hash === '#studio=home' ||
        (!url.hash && !url.searchParams.has('room') && !url.searchParams.has('roomId')));
}

export function studioHomeUrl(current: URL) {
    const home = new URL(current);
    home.hash = home.searchParams.has('room') || home.searchParams.has('roomId') ? 'home' : '';
    return home;
}
