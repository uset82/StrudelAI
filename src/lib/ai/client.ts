import OpenAI from 'openai';
import {
    OPENROUTER_MODEL,
    createCloudflareGuardedFetch,
    getOpenRouterApiKey,
    getOpenRouterHeaders,
    getOpenRouterTimeoutMs,
} from './openrouter-config';

// Created on first use, never at import time. The OpenAI SDK throws when apiKey
// is empty, and building the client at module scope crashed every route that
// transitively imported this file (/api/agent reaches it through
// src/lib/agent/runtime.ts) on an unconfigured deployment, instead of letting
// the caller fall back to deterministic generation.
let client: OpenAI | null = null;
let clientApiKey = '';

export function getOpenAIClient(): OpenAI {
    const apiKey = getOpenRouterApiKey();
    if (!apiKey) {
        throw new Error('OPENROUTER_API_KEY is not configured; AI generation is unavailable.');
    }
    if (!client || clientApiKey !== apiKey) {
        clientApiKey = apiKey;
        client = new OpenAI({
            baseURL: 'https://openrouter.ai/api/v1',
            apiKey,
            timeout: getOpenRouterTimeoutMs(),
            maxRetries: 0,
            defaultHeaders: getOpenRouterHeaders(),
            fetch: createCloudflareGuardedFetch(),
        });
    }
    return client;
}

export const MODEL_NAME = OPENROUTER_MODEL;
