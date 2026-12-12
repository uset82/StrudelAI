import { approveStudioRequest } from '@/lib/studio/plugin/approve';
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export function POST(request: Request) { return approveStudioRequest(request); }
