import { getStudioDiscovery, studioDiscoveryJson } from '@/lib/studio/discovery';

export const dynamic = 'force-static';

export function GET() {
    return studioDiscoveryJson(getStudioDiscovery());
}
