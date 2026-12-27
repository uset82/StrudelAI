import { useCallback, useEffect, useRef, useState } from 'react';
import { SongKeyListener } from '@/lib/studio/songKey';
import { subscribeScheduledHaps } from '@/lib/strudel/engine';

/** The key of the music that is playing, or that played last. Null until enough notes have sounded or a score seeds it. */
export function useHeardKey(firstBar: () => number): readonly [string | null, (seededKey: string | null) => void] {
    const [key, setKey] = useState<string | null>(null);
    const listenerRef = useRef<SongKeyListener | null>(null);
    const barRef = useRef(-1);

    const seedKey = useCallback((seededKey: string | null) => {
        listenerRef.current?.reset();
        barRef.current = -1;
        if (seededKey) setKey(seededKey);
    }, []);

    useEffect(() => {
        const listener = new SongKeyListener();
        listenerRef.current = listener;
        barRef.current = -1;
        return subscribeScheduledHaps(event => {
            if (event.cycle === undefined) return;
            const at = event.cycle - firstBar();
            if (Math.floor(at) !== barRef.current) {
                barRef.current = Math.floor(at);
                const next = listener.read();
                if (next) setKey(next);
            }
            listener.add(event, at);
        });
    }, [firstBar]);

    return [key, seedKey] as const;
}
