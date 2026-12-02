import { VOICE_FILE_LIMIT, VOICE_SECONDS_LIMIT } from './audioExport';

/** Called inside a record gesture. Abort also releases permission granted after leaving the view. */
export async function captureMicrophone(signal: AbortSignal) {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        throw new Error('Microphone recording is unavailable in this browser.');
    }
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const release = () => stream.getTracks().forEach(track => track.stop());
    if (signal.aborted) {
        release();
        throw new DOMException('Recording cancelled.', 'AbortError');
    }
    try {
        const recorder = new MediaRecorder(stream);
        const chunks: Blob[] = [];
        let bytes = 0;
        const stop = () => {
            if (recorder.state === 'recording') recorder.stop();
        };
        const result = new Promise<Blob>((resolve, reject) => {
            const timer = window.setTimeout(stop, (VOICE_SECONDS_LIMIT - 1) * 1000);
            const cleanup = () => {
                window.clearTimeout(timer);
                signal.removeEventListener('abort', abort);
                recorder.onstop = recorder.onerror = recorder.ondataavailable = null;
                release();
            };
            const abort = () => {
                stop();
                cleanup();
                reject(new DOMException('Recording cancelled.', 'AbortError'));
            };
            recorder.ondataavailable = ({ data }) => {
                bytes += data.size;
                if (bytes <= VOICE_FILE_LIMIT) chunks.push(data);
                else stop();
            };
            recorder.onstop = () => {
                cleanup();
                if (!bytes) reject(new Error('The recording is empty. Record another take.'));
                else if (bytes > VOICE_FILE_LIMIT) reject(new Error('Record a shorter voice take (12 MiB maximum).'));
                else resolve(new Blob(chunks, { type: recorder.mimeType }));
            };
            recorder.onerror = () => {
                cleanup();
                reject(new Error('The microphone disconnected. Record another take.'));
            };
            signal.addEventListener('abort', abort, { once: true });
            try { recorder.start(250); } catch (error) { cleanup(); reject(error); }
        });
        return { stop, result };
    } catch (error) {
        release();
        throw error;
    }
}
