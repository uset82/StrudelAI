import { fitSsnnReference, type SsnnGeneMatchInput } from './geneMatch';
import type { SsnnGeneMatchMessage } from './geneMatchClient';

const worker = self as unknown as Worker;
const publish = (message: SsnnGeneMatchMessage) => worker.postMessage(message);

worker.onmessage = ({ data }: MessageEvent<SsnnGeneMatchInput>) => {
    try {
        for (const progress of fitSsnnReference(data)) publish({ type: 'progress', progress });
    } catch (error) {
        publish({ type: 'error', message: error instanceof Error ? error.message : 'Sound matching failed.' });
    }
};
