import { useEffect, useState } from 'react';
import { SongKeyListener } from '@/lib/studio/songKey';
import { subscribeScheduledHaps } from '@/lib/strudel/engine';

/** The key of the music that is playing, or that played last. Null until enough notes have sounded. */
export function useHeardKey(firstBar: () => number) {
    const [key, setKey] = useState<string | null>(null);
    useEffect(() => {
        const listener = new SongKeyListener();
        let bar = -1;
        return subscribeScheduledHaps(event => {
            if (event.cycle === undefined) return;
            const at = event.cycle - firstBar();
            if (Math.floor(at) !== bar) {
                bar = Math.floor(at);
                setKey(listener.read());
            }
            listener.add(event, at);
        });
    }, [firstBar]);
    return key;
}
