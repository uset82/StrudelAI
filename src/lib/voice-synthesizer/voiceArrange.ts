import type { ArrangementState, Clip, Lane } from '@/types/sonic';
import { extractWaveformPeaks } from '@/lib/audio/arrangementAudioBus';
import { audioBufferToWav } from './audioExport';
import { getVoiceMedia, putVoiceMedia } from './voiceProject';

export interface VoicePlacementAsset {
    id: string; name: string; duration: number; peaks: number[];
}
const registrations = new Map<string, { project: string; url: string }>();
export function clearVoiceArrangeSamples() {
    for (const registered of registrations.values()) URL.revokeObjectURL(registered.url);
    registrations.clear();
}
export const secondsPerSongBar = (arrangement: Pick<ArrangementState, 'bpm' | 'timeSignature'>) =>
    60 * arrangement.timeSignature.beats * 4 / (arrangement.timeSignature.noteValue * arrangement.bpm);

export async function printVoiceAsset(project: string, name: string, audio: AudioBuffer): Promise<VoicePlacementAsset> {
    const asset = { id: 'vocal_' + crypto.randomUUID().replaceAll('-', ''), name, duration: audio.duration, peaks: extractWaveformPeaks(audio, 140) };
    await putVoiceMedia(project, asset.id, audioBufferToWav(audio));
    return asset;
}
export async function ensureVoiceArrangeSamples(project: string, arrangement: ArrangementState) {
    const ids = new Set(arrangement.groups.flatMap(group => group.lanes.flatMap(lane =>
        lane.clips.flatMap(clip => clip.audioAssetId?.startsWith('vocal_') ? [clip.audioAssetId] : []))));
    for (const id of ids) {
        if (registrations.get(id)?.project === project) continue;
        const blob = await getVoiceMedia(project, id);
        const { registerLocalVoiceSample } = await import('./registerLocalSample');
        const url = registerLocalVoiceSample(id, blob);
        const old = registrations.get(id);
        if (old) URL.revokeObjectURL(old.url);
        registrations.set(id, { project, url });
    }
}
export function placeVoiceAsset(arrangement: ArrangementState, asset: VoicePlacementAsset, bar = Math.floor(arrangement.currentBar)): ArrangementState {
    if (!Number.isInteger(bar) || bar < 0 || bar > 255) throw Error('Choose a bar between 1 and 256.');
    const lengthBars = Math.max(1, Math.ceil(asset.duration / secondsPerSongBar(arrangement)));
    if (bar + lengthBars > 256) throw Error('The take extends beyond the 256-bar song limit. Trim it or choose an earlier bar.');
    const lanes = arrangement.groups.flatMap(g => g.lanes);
    let lane = lanes.find(l => (l.type === 'voice' || l.type === 'audio')
        && !l.clips.some(c => c.startBar < bar + lengthBars && c.startBar + c.lengthBars > bar));
    const color = lane?.color ?? '#b5bd68';
    if (!lane) {
        lane = { id: 'lane-' + crypto.randomUUID(), name: 'Voice take', type: 'audio', synthType: 'audio',
            volume: 1, muted: false, solo: false, pan: 0, color, clips: [] };
    }
    const clip: Clip = { id: crypto.randomUUID(), name: asset.name.slice(0, 120), startBar: bar, lengthBars,
        audioAssetId: asset.id, audioDurationSeconds: asset.duration, sourceOffsetSeconds: 0, waveformPeaks: asset.peaks,
        pattern: `s("${asset.id}")`, muted: false, gain: 1, color };
    const edited: Lane = { ...lane, clips: [...lane.clips, clip].sort((a, b) => a.startBar - b.startBar) };
    if (!arrangement.groups.length) throw Error('Create an Arrange group before placing a take.');
    const existing = lanes.some(l => l.id === lane.id);
    return { ...arrangement, totalBars: Math.max(arrangement.totalBars, bar + lengthBars),
        groups: arrangement.groups.map((g, index) => ({ ...g, lanes: !existing && index === 0
            ? [...g.lanes, edited] : g.lanes.map(l => l.id === lane.id ? edited : l) })) };
}
