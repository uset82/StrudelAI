import { NextResponse } from 'next/server';
import OpenAI from 'openai';
import {
    OPENROUTER_API_KEY,
    OPENROUTER_FREE_MODEL,
    OPENROUTER_HEADERS,
    OPENROUTER_TIMEOUT_MS,
    OPENROUTER_MODEL,
} from '@/lib/ai/openrouter-config';

// Constructed only when a key exists: the SDK throws on an empty apiKey, which
// would take down the route at import time on an unconfigured deployment.
const openai = OPENROUTER_API_KEY
    ? new OpenAI({
        baseURL: 'https://openrouter.ai/api/v1',
        apiKey: OPENROUTER_API_KEY,
        timeout: OPENROUTER_TIMEOUT_MS,
        maxRetries: 0,
        defaultHeaders: OPENROUTER_HEADERS,
    })
    : null;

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
        if (!openai || req.signal.aborted) return jsonWithCors({ completion: '' });

        const { code, cursorPosition = code?.length } = await req.json();
        if (typeof code !== 'string' || !code || !Number.isInteger(cursorPosition) || cursorPosition < 0 || cursorPosition > code.length) {
            return jsonWithCors({ completion: '' });
        }

        const before = code.slice(Math.max(0, cursorPosition - 2000), cursorPosition);
        const after = code.slice(cursorPosition, cursorPosition + 500);
        const model = OPENROUTER_MODEL.endsWith(':free') ? OPENROUTER_MODEL : OPENROUTER_FREE_MODEL;
        const response = await openai.chat.completions.create({
            model, max_tokens: 64, temperature: 0.1,
            messages: [
                { role: 'system', content: 'Complete Strudel code at the cursor. Return only the short insertion between before and after. Preserve surrounding code. Do not repeat the prefix or suffix, explain, or use Markdown.' },
                { role: 'user', content: JSON.stringify({ before, after }) },
            ],
        }, { signal: req.signal });
        const raw = response.choices[0]?.message?.content || '';
        const insertion = raw.replace(/^```[^\n]*\n|\n```\s*$/g, '');
        return jsonWithCors({ completion: insertion.trim() ? insertion : '' });
    } catch {
        // The local completion list works without the provider, including after a timeout.
        return jsonWithCors({ completion: '' });
    }
}
