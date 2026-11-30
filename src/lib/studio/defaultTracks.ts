import type { SonicSessionState, InstrumentType } from '../../types/sonic';

export const CHANNEL_NAMES = { drums: 'Drums', bass: 'Bass', melody: 'Melody', voice: 'Voice', fx: 'FX' } satisfies Record<InstrumentType, string>;

export function createDefaultTracks(): SonicSessionState['tracks'] {
    const channel = (id: InstrumentType) => ({ id, name: CHANNEL_NAMES[id], pattern: '', muted: false, solo: false, volume: 1 });
    return { drums: channel('drums'), bass: channel('bass'), melody: channel('melody'), voice: channel('voice'), fx: channel('fx') };
}
