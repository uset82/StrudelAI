import { gardenPatchPlanSchema, type StudioGardenPatchPlan } from './gardenPlan';

// Separate from synplant:favorites (interactive genomes). Never store source, audio, or project state.
export const GARDEN_FAVORITES_KEY = 'studio:garden-patch-favorites:v1';
export const GARDEN_FAVORITES_LIMIT = 24;
type ReadStorage = Pick<Storage, 'getItem'>;
type WriteStorage = ReadStorage & Pick<Storage, 'setItem'>;

export function gardenFavoriteKey(plan: StudioGardenPatchPlan) {
    // The strict seed alphabet excludes the delimiter.
    return [plan.version, plan.trackId, plan.seed.trim().toLowerCase(), plan.depth, plan.branch].join(':');
}

function parseRecipe(raw: unknown) {
    const parsed = gardenPatchPlanSchema.safeParse(raw);
    if (!parsed.success) throw new Error('Choose a valid Garden track, seed, depth and branch before saving.');
    return parsed.data;
}

export function readGardenFavorites(storage: ReadStorage): StudioGardenPatchPlan[] {
    return parseGardenFavorites(storage.getItem(GARDEN_FAVORITES_KEY));
}

export function parseGardenFavorites(raw: string | null): StudioGardenPatchPlan[] {
    if (raw === null) return [];
    try {
        if (raw.length > 8192) throw new Error();
        const rows: unknown = JSON.parse(raw);
        if (!Array.isArray(rows) || rows.length > GARDEN_FAVORITES_LIMIT) throw new Error();
        const plans = rows.map(parseRecipe);
        if (new Set(plans.map(gardenFavoriteKey)).size !== plans.length) throw new Error();
        return plans;
    } catch {
        throw new Error('Saved Garden recipes could not be read. Your existing favorites were not overwritten.');
    }
}

export function updateGardenFavorites(storage: WriteStorage, operation: 'save' | 'remove', raw: unknown): StudioGardenPatchPlan[] {
    const plan = parseRecipe(raw);
    const key = gardenFavoriteKey(plan);
    const current = readGardenFavorites(storage);
    const contains = current.some(item => gardenFavoriteKey(item) === key);
    if (operation === 'save' ? contains : !contains) return current;
    if (operation === 'save' && current.length >= GARDEN_FAVORITES_LIMIT)
        throw new Error(`All ${GARDEN_FAVORITES_LIMIT} Garden favorite slots are in use. Remove a favorite before saving another.`);
    const updated = operation === 'save' ? [...current, plan] : current.filter(item => gardenFavoriteKey(item) !== key);
    storage.setItem(GARDEN_FAVORITES_KEY, JSON.stringify(updated));
    return updated;
}
