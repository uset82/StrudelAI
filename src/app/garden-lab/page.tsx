import { notFound } from 'next/navigation';
import GardenLabClient from './GardenLabClient';

export const metadata = { title: 'Garden 3D lab · StrudelAI' };

/** Dev-only design harness for the Garden 3D checkpoint. It is never served in production. */
export default function GardenLabPage() {
    if (process.env.NODE_ENV === 'production') notFound();
    return <GardenLabClient />;
}
