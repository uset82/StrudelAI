import { measurePcmLevel } from '../audio/pcmMeasurement';

/** Side tap on a DJ PCM bus. Splitting before analysis preserves off-phase stereo peaks. */
export function attachDjPcmMeter(source: AudioNode) {
    const splitter = source.context.createChannelSplitter(2);
    const channels = Array.from({ length: 2 }, (_, index) => {
        const analyser = source.context.createAnalyser();
        analyser.fftSize = 2048;
        splitter.connect(analyser, index);
        return { analyser, buffer: new Float32Array(analyser.fftSize) };
    });
    source.connect(splitter);

    return {
        read() {
            const pcm = channels.map(({ analyser, buffer }) => {
                analyser.getFloatTimeDomainData(buffer);
                return buffer;
            });
            return measurePcmLevel(pcm).peakDbfs;
        },
        disconnect() {
            source.disconnect(splitter);
            splitter.disconnect();
        },
    };
}
