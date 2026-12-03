'use client';

import { useMemo, useState, useSyncExternalStore } from 'react';
import { GARDEN_FAVORITES_KEY, gardenFavoriteKey, parseGardenFavorites, updateGardenFavorites } from '@/lib/studio/gardenFavorites';
import type { StudioGardenPatchPlan } from '@/lib/studio/gardenPlan';

const localChange = 'studio:garden-patch-favorites:changed';
const emptySnapshot = () => null;
function snapshot() {
    try { return window.localStorage.getItem(GARDEN_FAVORITES_KEY); }
    catch { return ''; } // Unavailable, not an empty writable library.
}
function subscribe(refresh: () => void) {
    const onStorage = (event: StorageEvent) => { if (event.key === null || event.key === GARDEN_FAVORITES_KEY) refresh(); };
    window.addEventListener('storage', onStorage);
    window.addEventListener(localChange, refresh);
    return () => { window.removeEventListener('storage', onStorage); window.removeEventListener(localChange, refresh); };
}

export function GardenPatchFavorites({ current, onRecall, button, control }: {
    current: StudioGardenPatchPlan;
    onRecall: (plan: StudioGardenPatchPlan) => void;
    button: string;
    control: string;
}) {
    const raw = useSyncExternalStore(subscribe, snapshot, emptySnapshot);
    const recipes = useMemo(() => {
        try { return parseGardenFavorites(raw); }
        catch { return null; }
    }, [raw]);
    const [selected, setSelected] = useState('');
    const [shownKey, setShownKey] = useState('');
    const [status, setStatus] = useState('');
    const favorite = recipes?.find(p => gardenFavoriteKey(p) === selected) ?? recipes?.[0];
    const key = favorite ? gardenFavoriteKey(favorite) : '';
    const visibleJson = key && shownKey === key ? JSON.stringify(favorite, null, 2) : '';

    function update(operation: 'save' | 'remove', recipe: StudioGardenPatchPlan) {
        try {
            const updated = updateGardenFavorites(window.localStorage, operation, recipe);
            if (operation === 'save') {
                // The stored recipe uses the normalized seed; select it even after a duplicate save.
                setSelected(gardenFavoriteKey(recipe));
            } else { setSelected(updated[0] ? gardenFavoriteKey(updated[0]) : ''); }
            setShownKey('');
            setStatus(operation === 'save' ? 'Favorite saved in this browser.' : 'Favorite removed from this browser.');
            window.dispatchEvent(new Event(localChange));
        } catch (error) {
            setStatus(error instanceof Error && !(error instanceof DOMException) ? error.message : 'The browser could not save this change. Your favorites were not updated.');
        }
    }

    return <fieldset className="mt-3 border-t border-[#35483e] pt-2">
        <legend className="pr-2 font-semibold text-[#eef2eb]">Patch favorites</legend>
        <div className="grid grid-cols-1 gap-2 sm:flex sm:flex-wrap sm:items-end">
            <button type="button" className={button} onClick={() => update('save', current)}>Save patch favorite</button>
            {favorite && <>
                <label className="block w-full sm:w-auto">Saved patch favorites<select className={control} value={key} onChange={event => {
                    setSelected(event.currentTarget.value); setShownKey(''); setStatus('');
                }}>{recipes?.map(plan => <option key={gardenFavoriteKey(plan)} value={gardenFavoriteKey(plan)}>
                    {plan.trackId} · {plan.seed} / {plan.depth} / branch {plan.branch}
                </option>)}</select></label>
                <button type="button" className={button} onClick={() => {
                    onRecall(favorite); setStatus('Favorite recalled into the form. Select Prepare Garden patch to make a draft.');
                }}>Recall favorite</button>
                <button type="button" className={button} onClick={() => { setShownKey(key); setStatus(''); }}>Show favorite JSON</button>
                <button type="button" className={button} onClick={() => update('remove', favorite)}>Remove favorite</button>
            </>}
        </div>
        {visibleJson && <div className="mt-1">
            <label className="block max-w-2xl">Favorite plan JSON<textarea readOnly className={`${control} block py-1 font-mono`} rows={4} value={visibleJson} /></label>
            <button type="button" className={`${button} mt-1`} onClick={async () => {
                try { await navigator.clipboard.writeText(visibleJson); setStatus('Recipe JSON copied.'); }
                catch { setStatus('Select the recipe JSON and copy it manually.'); }
            }}>Copy JSON</button>
        </div>}
        {(status || recipes === null) && <p role="status" className="mt-1">{status || 'Saved recipes could not be read. Your Garden patch form is still available.'}</p>}
    </fieldset>;
}
