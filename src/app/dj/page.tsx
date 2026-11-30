'use client';

import Link from 'next/link';
import { Disc3 } from 'lucide-react';
import { DJMixerView } from '@/components/DJMixerView';

export default function DJPage() {
    return (
        <main className="dj-standalone">
            <header className="dj-standalone-bar">
                <Disc3 size={16} aria-hidden="true" />
                <h1>DJ Mixer</h1>
                <Link href="/#studio=dj">Open in workstation</Link>
            </header>

            <DJMixerView bpm={128} ownsClock />
        </main>
    );
}
