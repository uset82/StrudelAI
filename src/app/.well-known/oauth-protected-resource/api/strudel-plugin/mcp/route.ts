import { resourceMetadata } from '@/lib/studio/plugin/auth';
export const dynamic = 'force-dynamic';
export function GET() {
    try { return Response.json(resourceMetadata(process.env), { headers: { 'Cache-Control': 'no-store' } }); }
    catch { return Response.json({ error: 'Studio authentication is not configured.' }, { status: 503 }); }
}
