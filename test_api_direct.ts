import OpenAI from 'openai';
import 'dotenv/config';
import { OPENROUTER_MODEL } from './src/lib/ai/openrouter-config';

const client = new OpenAI({
    baseURL: 'https://openrouter.ai/api/v1',
    apiKey: process.env.OPENROUTER_API_KEY || '',
    defaultHeaders: {
        'HTTP-Referer': 'http://localhost:3000',
        'X-Title': 'Aether Sonic Interface',
    },
});

async function main() {
    console.log('Testing OpenRouter API...');
    try {
        const completion = await client.chat.completions.create({
            model: OPENROUTER_MODEL,
            messages: [
                { role: 'user', content: 'Say "API Working" if you can hear me.' }
            ],
        });

        console.log('Response:', completion.choices[0].message.content);
        console.log('SUCCESS: API is working.');
    } catch (error) {
        console.error('ERROR: API test failed:', error);
    }
}

main();
