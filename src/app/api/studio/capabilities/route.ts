import { getStudioDiscovery, studioDiscoveryJson } from '@/lib/studio/discovery';

export const dynamic = 'force-dynamic';

export function GET() {
    return studioDiscoveryJson(getStudioDiscovery(process.env.AETHER_HOSTED_PAIRING === '1' ? 'enabled' : 'disabled'));
}
