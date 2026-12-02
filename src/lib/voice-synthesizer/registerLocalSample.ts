import { onTriggerSample, registerSound } from 'superdough';

/** The caller owns the object URL for as long as its local sample can be triggered. */
export function registerLocalVoiceSample(name: string, wav: Blob) {
    const url = URL.createObjectURL(wav);
    const bank = [url];
    try {
        registerSound(name,
            (time: number, value: Record<string, unknown>, onended: () => void) =>
                onTriggerSample(time, value, onended, bank, (key: string) => key),
            { type: 'sample', samples: bank, tag: 'Voice Lab (local)' });
        return url;
    } catch (error) {
        URL.revokeObjectURL(url);
        throw error;
    }
}
