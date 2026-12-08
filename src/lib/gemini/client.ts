import { GoogleGenerativeAI } from '@google/generative-ai';
import { isCloudflareWorker } from '../ai/openrouter-config';

// Never allow paid external Google API calls on Cloudflare Workers.
const apiKey = isCloudflareWorker() ? '' : (process.env.GOOGLE_API_KEY || '');

if (!apiKey && !isCloudflareWorker()) {
    console.error('GOOGLE_API_KEY is not set');
}

export const genAI = new GoogleGenerativeAI(apiKey);
export const MODEL_NAME = 'gemini-2.0-flash-exp'; // Using the latest fast model
