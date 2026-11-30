/** Licenses the catalog accepts, each with its canonical deed. NC, ND and custom terms stay out. */
export const DJ_DOWNLOAD_LICENSES = {
    'CC-BY-4.0': 'https://creativecommons.org/licenses/by/4.0/',
    'CC0-1.0': 'https://creativecommons.org/publicdomain/zero/1.0/',
} as const;

/** Reviewed hosts of artist and upload pages. See docs/DJ_MUSIC_SOURCES.md before adding one. */
export const DJ_DOWNLOAD_HOSTS = ['barktunes.jp', 'incompetech.com', 'opengameart.org'] as const;

export type DjDownloadEntry = Readonly<{
    id: string;
    title: string;
    artist: string;
    provider: string;
    /** As the artist states it; 'Not stated' when the page does not say. */
    country: string;
    sourcePage: string;
    license: keyof typeof DJ_DOWNLOAD_LICENSES;
    licenseUrl: string;
    format: 'MP3' | 'WAV' | 'FLAC';
    /** Only a tempo the artist declares; never an estimate. */
    bpm?: number;
    durationSeconds: number;
}>;

const ccBy = { license: 'CC-BY-4.0', licenseUrl: DJ_DOWNLOAD_LICENSES['CC-BY-4.0'] } as const;
const cc0 = { license: 'CC0-1.0', licenseUrl: DJ_DOWNLOAD_LICENSES['CC0-1.0'] } as const;
const barkTunes = { artist: 'BarkTunes', provider: 'BarkTunes', country: 'Japan', format: 'MP3', ...ccBy } as const;
const incompetech = { artist: 'Kevin MacLeod', provider: 'Incompetech', country: 'United States', format: 'MP3', ...ccBy } as const;
// Indexed by the DJ Drosophila crate on GitHub and checked on each original upload page, where the
// uploader is the author. Durations were measured from the downloaded files on 2026-11-30; the
// two FLAC entries were measured on the same recording's OGG file from the same page.
const openGameArt = { provider: 'OpenGameArt', country: 'Not stated', ...cc0 } as const;

// Reviewed individually. These are artist pages, not direct media URLs or
// remotely supplied metadata. Browsing here never fetches or verifies a file.
const catalog: readonly DjDownloadEntry[] = [
    {
        ...barkTunes, id: 'barktunes-reboot-option-switch', title: 'Reboot Option Switch', bpm: 138, durationSeconds: 313,
        sourcePage: 'https://barktunes.jp/index.php?lang=en&songid=song_59',
    },
    {
        ...barkTunes, id: 'barktunes-ramble-boolean', title: 'Ramble Boolean', bpm: 142, durationSeconds: 318,
        sourcePage: 'https://barktunes.jp/index.php?lang=en&songid=song_65',
    },
    {
        ...incompetech, id: 'incompetech-electro-cabello', title: 'Electro Cabello', bpm: 117, durationSeconds: 191,
        sourcePage: 'https://incompetech.com/music/royalty-free/index.html?isrc=USUAN1400048',
    },
    {
        ...incompetech, id: 'incompetech-brain-dance', title: 'Brain Dance', bpm: 124, durationSeconds: 215,
        sourcePage: 'https://incompetech.com/music/royalty-free/index.html?isrc=USUAN2300006',
    },
    {
        ...openGameArt, id: 'opengameart-technomania101', title: 'Technomania101 (no tempo change)', artist: 'Fupi',
        format: 'FLAC', durationSeconds: 142,
        sourcePage: 'https://opengameart.org/content/technomania101-2000s-europop-electronic-dance-music',
    },
    {
        ...openGameArt, id: 'opengameart-techno-geek', title: 'tEcHNo gEeK', artist: 'mrpoly', format: 'MP3', durationSeconds: 84,
        sourcePage: 'https://opengameart.org/content/techno-geek',
    },
    {
        ...openGameArt, id: 'opengameart-ocean-trance', title: 'Ocean Trance', artist: 'MintoDog', format: 'FLAC', bpm: 140, durationSeconds: 165,
        sourcePage: 'https://opengameart.org/content/ocean-trance',
    },
    {
        ...openGameArt, id: 'opengameart-celestial-harmony', title: 'Celestial Harmony', artist: 'Vitalezzz', format: 'MP3', durationSeconds: 190,
        sourcePage: 'https://opengameart.org/content/celestial-harmony',
    },
    {
        ...openGameArt, id: 'opengameart-hyperspace', title: 'Hyperspace', artist: 'Vitalezzz', format: 'MP3', durationSeconds: 232,
        sourcePage: 'https://opengameart.org/content/hyperspace',
    },
];

export function listDjDownloads(): DjDownloadEntry[] {
    return catalog.map(entry => ({ ...entry }));
}

export function getDjDownload(id: string): DjDownloadEntry | undefined {
    const entry = catalog.find(track => track.id === id);
    return entry && { ...entry };
}

export function describeDjDownloadCatalog() {
    return { version: 1, mode: 'manual_download' as const, tracks: listDjDownloads(), browserFileImportRequired: true };
}

export function isDjDownloadCatalogRequest(prompt: string) {
    return /^(?:\/dj\s+(?:downloads|catalog)|dj\s+downloads)$/i.test(prompt.trim());
}
