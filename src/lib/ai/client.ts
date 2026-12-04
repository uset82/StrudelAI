import OpenAI from 'openai';
import {
    OPENROUTER_API_KEY,
    OPENROUTER_HEADERS,
    OPENROUTER_MODEL,
    OPENROUTER_TIMEOUT_MS,
} from './openrouter-config';

// API key must be set via environment variable.
if (!OPENROUTER_API_KEY) {
    console.warn('OPENROUTER_API_KEY is not defined - AI features will not work');
}

// Created on first use, never at import time. The OpenAI SDK throws when apiKey
// is empty, and building the client at module scope crashed every route that
// transitively imported this file (/api/agent reaches it through
// src/lib/agent/runtime.ts) on an unconfigured deployment, instead of letting
// the caller fall back to deterministic generation.
let client: OpenAI | null = null;

export function getOpenAIClient(): OpenAI {
    if (!OPENROUTER_API_KEY) {
        throw new Error('OPENROUTER_API_KEY is not configured; AI generation is unavailable.');
    }
    client ??= new OpenAI({
        baseURL: 'https://openrouter.ai/api/v1',
        apiKey: OPENROUTER_API_KEY,
        timeout: OPENROUTER_TIMEOUT_MS,
        maxRetries: 0,
        defaultHeaders: OPENROUTER_HEADERS,
    });
    return client;
}

export const MODEL_NAME = OPENROUTER_MODEL;
