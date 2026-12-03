import type { SsnnGeneMatchInput, SsnnGeneMatchProgress } from './geneMatch';

export type { SsnnGeneMatchInput, SsnnGeneMatchCandidate, SsnnGeneMatchProgress, SsnnReferenceAnalysis } from './geneMatch';
export { analyzeSsnnReference } from './geneMatchAnalysis';

export type SsnnGeneMatchMessage =
    | { type: 'progress'; progress: SsnnGeneMatchProgress }
    | { type: 'error'; message: string };

interface MatchHandlers {
    onProgress(progress: SsnnGeneMatchProgress): void;
    onError(message: string): void;
}

export function startSsnnGeneMatch(input: SsnnGeneMatchInput, handlers: MatchHandlers): { cancel(): void } {
    let stopped = false;
    let worker: Worker | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let receivedProgress = false;

    function cancel() {
        stopped = true;
        worker?.terminate();
        worker = undefined;
        clearTimeout(timer);
    }

    function fail(message: string) {
        if (stopped) return;
        cancel();
        handlers.onError(message);
    }

    function publish(progress: SsnnGeneMatchProgress) {
        if (stopped) return;
        receivedProgress = true;
        if (progress.done) cancel();
        handlers.onProgress(progress);
    }

    function fallback() {
        worker?.terminate();
        worker = undefined;
        void import('./geneMatch').then(({ fitSsnnReference }) => {
            if (stopped) return;
            const job = fitSsnnReference(input, { reportEvery: 1 });
            // Run one render at a time and yield between evaluations.
            const advance = () => {
                if (stopped) return;
                try {
                    const next = job.next();
                    if (next.done) return cancel();
                    const progress = next.value;
                    if (progress.evaluated % 6 === 0 || progress.done) publish(progress);
                    if (!stopped) timer = setTimeout(advance, 0);
                } catch (error) {
                    fail(error instanceof Error ? error.message : 'Sound matching failed.');
                }
            };
            timer = setTimeout(advance, 0);
        }).catch(() => fail('Sound matching could not start in this browser.'));
    }

    try {
        worker = new Worker(new URL('./geneMatch.worker.ts', import.meta.url), { type: 'module' });
        worker.onmessage = ({ data }: MessageEvent<SsnnGeneMatchMessage>) => {
            if (data.type === 'progress') publish(data.progress);
            else fail(data.message);
        };
        worker.onerror = event => {
            event.preventDefault();
            if (stopped) return;
            if (receivedProgress) fail('Sound matching stopped before finishing.');
            else fallback();
        };
        // Preserve the user's decoded original for A/B playback and retries.
        const samples = input.samples.slice();
        worker.postMessage({ ...input, samples }, [samples.buffer]);
    } catch {
        fallback();
    }

    return { cancel };
}
