'use client';

import dynamic from 'next/dynamic';

/** Client-only mount. The lab computes waveforms and layout in the browser, so there is no SSR markup to mismatch. */
const GardenLab = dynamic(() => import('@/components/garden3d/lab/GardenLab'), { ssr: false });

export default function GardenLabClient() {
    return <GardenLab />;
}
