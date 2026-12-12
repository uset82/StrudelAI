export const dynamic = 'force-dynamic';
export function GET() {
    const challenge = process.env.STRUDEL_PLUGIN_DOMAIN_CHALLENGE?.trim();
    return new Response(challenge || null, { status: challenge ? 200 : 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
}
