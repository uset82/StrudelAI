import { NextResponse } from 'next/server';
import {
    gardenInterpretRequestSchema,
} from '@/lib/music-agent/garden/gardenInterpretation';
import { interpretGardenRequest } from '@/lib/music-agent/garden/gardenInterpreter';

export const runtime = 'nodejs';

const WINDOW_MS = 60_000;
const MAX_REQUESTS = 20;
const recent = new Map<string, { start: number; count: number }>();

function clientKey(request: Request) {
    const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
    return forwarded || request.headers.get('x-real-ip')?.trim() || 'local';
}

function rateLimited(key: string) {
    const now = Date.now();
    const entry = recent.get(key);
    if (!entry || now - entry.start >= WINDOW_MS) {
        recent.set(key, { start: now, count: 1 });
        return false;
    }
    entry.count += 1;
    if (entry.count > MAX_REQUESTS) return true;
    return false;
}

export async function POST(request: Request) {
    try {
        const body = await request.json();
        const parsed = gardenInterpretRequestSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json({ error: 'Invalid Garden request.' }, { status: 400 });
        }
        if (rateLimited(clientKey(request))) {
            return NextResponse.json({ error: 'Too many Garden requests. Try again shortly.' }, { status: 429 });
        }

        const interpretation = await interpretGardenRequest(parsed.data);
        return NextResponse.json(interpretation, {
            status: 200,
            headers: { 'Cache-Control': 'no-store' },
        });
    } catch {
        // Never return or log a stack trace, request body, provider header or key.
        console.warn('[GardenInterpret] request failed');
        return NextResponse.json({ error: 'Garden interpretation failed.' }, { status: 500 });
    }
}
