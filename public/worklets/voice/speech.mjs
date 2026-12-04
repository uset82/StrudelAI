import { KokoroTTS } from './vendor/kokoro.mjs';

self.onmessage = async ({ data }) => {
    try {
        const model = await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', {
            dtype: 'q8', device: 'wasm',
            progress_callback: state => {
                if (state.status === 'progress') self.postMessage({ progress: Math.floor(state.progress), file: state.file });
            },
        });
        self.postMessage({ synthesizing: true });
        const result = await model.generate(data.text, { voice: data.voice, speed: data.speed });
        if (!result.audio.length) throw Error('The speech engine returned empty audio.');
        self.postMessage({ wav: result.toBlob() });
    } catch (error) { self.postMessage({ error: error instanceof Error ? error.message : 'The local speech engine failed.' }); }
};
