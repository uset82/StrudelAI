export type DjDownloadEntry = Readonly<{
    id: string;
    title: string;
    artist: string;
    provider: string;
    country: string;
    sourcePage: string;
    license: 'CC-BY-4.0' | 'CC0-1.0';
    licenseUrl: string;
    format: 'MP3' | 'WAV' | 'FLAC';
    bpm?: number;
    durationSeconds: number;
}>;

const ccBy = { license: 'CC-BY-4.0', licenseUrl: 'https://creativecommons.org/licenses/by/4.0/' } as const;
const barkTunes = { artist: 'BarkTunes', provider: 'BarkTunes', country: 'Japan', format: 'MP3', ...ccBy } as const;
const incompetech = { artist: 'Kevin MacLeod', provider: 'Incompetech', country: 'United States', format: 'MP3', ...ccBy } as const;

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
