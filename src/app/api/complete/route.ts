import { NextResponse } from 'next/server';
import { getOpenAIClient } from '@/lib/ai/client';
import {
    OPENROUTER_FREE_MODEL,
    assertCloudflareFreeModel,
    getOpenRouterApiKey,
    getOpenRouterModelCandidates,
    isCloudflareWorker,
    shouldTryNextFreeModel,
} from '@/lib/ai/openrouter-config';
import { providerStatusCode } from '@/lib/music-agent/providerFallback';

const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

function jsonWithCors(data: unknown, init: ResponseInit = {}) {
    return NextResponse.json(data, { ...init, headers: corsHeaders });
}

export async function OPTIONS() {
    return new NextResponse(null, { status: 204, headers: corsHeaders });
}

export async function POST(req: Request) {
    try {
        if (!getOpenRouterApiKey() || req.signal.aborted) return jsonWithCors({ completion: '' });

        const { code, cursorPosition = code?.length } = await req.json();
        if (typeof code !== 'string' || !code || !Number.isInteger(cursorPosition) || cursorPosition < 0 || cursorPosition > code.length) {
            return jsonWithCors({ completion: '' });
        }

        const before = code.slice(Math.max(0, cursorPosition - 2000), cursorPosition);
        const after = code.slice(cursorPosition, cursorPosition + 500);
        const rawCandidates = getOpenRouterModelCandidates();
        const candidates = isCloudflareWorker()
            ? rawCandidates
            : Array.from(new Set(rawCandidates.map((entry) =>
                entry.endsWith(':free') || entry === OPENROUTER_FREE_MODEL ? entry : OPENROUTER_FREE_MODEL,
            )));
        const openai = getOpenAIClient();

        for (let index = 0; index < candidates.length; index++) {
            const model = assertCloudflareFreeModel(candidates[index]);
            const nextModel = candidates[index + 1];
            try {
                const response = await openai.chat.completions.create({
                    model, max_tokens: 64, temperature: 0.1,
                    ...({ reasoning: { enabled: false } } as Record<string, unknown>),
                    messages: [
                        { role: 'system', content: 'Complete Strudel code at the cursor. Return only the short insertion between before and after. Preserve surrounding code. Do not repeat the prefix or suffix, explain, or use Markdown.' },
                        { role: 'user', content: JSON.stringify({ before, after }) },
                    ],
                }, { signal: req.signal });
                const raw = response.choices[0]?.message?.content || '';
                const insertion = raw.replace(/^```[^\n]*\n|\n```\s*$/g, '');
                if (insertion.trim() || !nextModel) {
                    return jsonWithCors({ completion: insertion.trim() ? insertion : '' });
                }
            } catch (error) {
                if (req.signal.aborted || !shouldTryNextFreeModel(model, nextModel, providerStatusCode(error))) {
                    break;
                }
            }
        }
        return jsonWithCors({ completion: '' });
    } catch {
        // The local completion list works without the provider, including after a timeout.
        return jsonWithCors({ completion: '' });
    }
}
