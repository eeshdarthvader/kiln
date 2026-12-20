import { z } from 'zod';
import { pipelineModes } from '../domain.ts';
import { parse } from '../validation.ts';
import { caseTypes, type Suite } from './grade.ts';

const price = z.number().min(0).max(10_000);

export const suiteSchema = z
  .object({
    repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/, 'Use the owner/name form.'),
    modes: z.array(z.enum(pipelineModes)).length(2).optional(),
    trials: z.number().int().min(1).max(20).optional(),
    concurrency: z.number().int().min(1).max(16).optional(),
    timeoutMinutes: z.number().int().min(1).max(1440).optional(),
    pricing: z
      .object({ input: price, output: price, cacheRead: price, cacheWrite: price })
      .strict()
      .optional(),
    cases: z
      .array(
        z
          .object({
            id: z
              .string()
              .regex(/^[a-z0-9][a-z0-9-]{0,63}$/, 'Use lowercase letters, digits and dashes.'),
            type: z.enum(caseTypes),
            title: z.string().trim().min(1).max(200),
            body: z.string().trim().min(1).max(20_000),
            grader: z
              .object({
                files: z.string().min(1).max(500).optional(),
                command: z.string().min(1).max(2000),
                timeoutMinutes: z.number().int().min(1).max(120).optional(),
              })
              .strict()
              .optional(),
            followUp: z.string().trim().min(1).max(5000).optional(),
            expectRisk: z.literal('high').optional(),
          })
          .strict(),
      )
      .min(1)
      .refine(
        (cases) => new Set(cases.map((item) => item.id)).size === cases.length,
        'Case IDs must be unique.',
      ),
  })
  .strict()
  .refine(
    (suite) => !suite.modes || suite.modes[0] !== suite.modes[1],
    'Pick two different modes.',
  );

export function parseSuite(input: unknown): Suite {
  return parse(suiteSchema, input) as Suite;
}
