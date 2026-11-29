import { measurePcmLevel, measurePcmSpectrum, pcmToWav } from './pcmMeasurement';
import { captureStudioAudio, downloadStudioAudio } from './studioCapture';
import { STUDIO_SOUNDS, STUDIO_SOUND_DEMOS, type StudioSoundId } from './studioSoundCatalog';
import type { TrackMap } from '@/lib/music/genreTemplates';

async function playFixture(bpm: number, tracks: Partial<TrackMap>) {
    const { updateStrudel } = await import('@/lib/strudel/engine');
    const roles = ['drums', 'bass', 'melody', 'voice', 'fx'] as const;
    const [drums, bass, melody, voice, fx] = roles.map((id) => ({
        id, name: id, pattern: tracks[id] ? `expr:${tracks[id]}` : '', muted: false, volume: 1,
    }));
    await updateStrudel({ bpm, scale: 'E minor', isPlaying: true, tracks: { drums, bass, melody, voice, fx } });
}

const studioAudioQa = {
    capture: captureStudioAudio,
    download: downloadStudioAudio,
    wav: pcmToWav,
    playFixture,
    audition(id: StudioSoundId) {
        return playFixture(120, { [STUDIO_SOUNDS[id].role]: STUDIO_SOUND_DEMOS[id] });
    },
    async report(...args: Parameters<typeof captureStudioAudio>) {
        const captures = await captureStudioAudio(...args);
        return Object.fromEntries(Object.entries(captures).map(([name, capture]) => [
            name,
            capture ? {
                status: 'measured',
                sampleRate: capture.sampleRate,
                frames: capture.channels[0].length,
                ...measurePcmLevel(capture.channels),
                ...measurePcmSpectrum(capture),
            } : { status: 'unavailable' },
        ]));
    },
};

declare global {
    interface Window {
        aetherAudioQA?: typeof studioAudioQa;
    }
}

export function attachStudioAudioQa() {
    window.aetherAudioQA = studioAudioQa;
}
