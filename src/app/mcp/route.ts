import { handlePluginRequest } from '@/lib/studio/plugin/transport';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export function POST(request: Request) { return handlePluginRequest(request, 'sites'); }
