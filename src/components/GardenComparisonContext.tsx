'use client';

import { createContext, useContext } from 'react';
import type { GardenComparisonPort } from '@/lib/studio/gardenComparison';

export const GardenComparisonContext = createContext<GardenComparisonPort | null>(null);
export const useGardenComparison = () => useContext(GardenComparisonContext);
