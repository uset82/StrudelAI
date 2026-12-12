import { handlePluginRequest } from '@/lib/studio/plugin/transport';
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export function POST(request: Request) { return handlePluginRequest(request, 'directory'); }
