import { z } from 'zod';
import { SSNN_GENE_CONTROLS, SSNN_GENE_ROOT_MAX, SSNN_GENE_ROOT_MIN } from '../ssnn/genes';

const geneKey = z.enum(SSNN_GENE_CONTROLS.map(({ key }) => key));
const geneValue = z.number().min(0).max(1);
export const ssnnGeneRootSchema = z.number().min(SSNN_GENE_ROOT_MIN).max(SSNN_GENE_ROOT_MAX);
export const ssnnGenePatchSchema = z.strictObject({
    version: z.literal(1),
    kind: z.enum(['pitched', 'drum']),
    rootHz: ssnnGeneRootSchema,
    seed: z.number().int().min(0).max(0xffffffff),
    branchSeed: z.number().int().min(0).max(0xffffffff).optional(),
    genes: z.record(geneKey, geneValue),
});
export const ssnnGeneEditSchema = z.partialRecord(geneKey, geneValue)
    .refine(values => Object.keys(values).length > 0, 'Provide at least one named gene to change.');
