import { matchesGlob } from 'node:path';
import { z } from 'zod';
import { findingCategories } from './domain.ts';

export const reviewRulesPath = '.factory/review-rules.json';

export const maxReviewRules = 100;

const ruleSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[a-z0-9][a-z0-9_-]*$/, 'id must be a lowercase slug'),
    rule: z.string().min(1).max(500),
    category: z.enum(findingCategories),
    /** Globs matched against repository-relative paths. Empty means the whole repository. */
    paths: z.array(z.string().min(1).max(300)).max(20).default([]),
    active: z.boolean().default(true),
  })
  .strict();

const rulesSchema = z
  .object({
    version: z.literal(1),
    rules: z.array(ruleSchema).max(maxReviewRules),
  })
  .strict()
  .superRefine((value, context) => {
    const seen = new Set<string>();
    value.rules.forEach((rule, index) => {
      if (seen.has(rule.id))
        context.addIssue({
          code: 'custom',
          path: ['rules', index, 'id'],
          message: `duplicate rule id "${rule.id}"`,
        });
      seen.add(rule.id);
    });
  });

export type ReviewRule = z.infer<typeof ruleSchema>;

/**
 * Parses the rules file text read from the base branch. A missing file means no rules. An invalid
 * one also means no rules, with `problem` set so the run can show a warning. Never throws.
 */
export function parseReviewRules(text: string | null): { rules: ReviewRule[]; problem?: string } {
  if (text === null) return { rules: [] };
  try {
    return { rules: rulesSchema.parse(JSON.parse(text)).rules };
  } catch (error) {
    return {
      rules: [],
      problem: `${reviewRulesPath} is not valid and was ignored: ${(error as Error).message.slice(0, 300)}`,
    };
  }
}

/** Path-like tokens in free text: anything with a slash or a file extension. */
export function extractPaths(text: string): string[] {
  const found = new Set<string>();
  for (const token of text.split(/[\s"'`<>()[\],;]+/)) {
    const path = token.replace(/^\.\//, '').replace(/[.:!?*]+$/, '');
    if (!path || /^[a-z]+:\/\//i.test(path) || path.startsWith('#')) continue;
    if (/^[\w@.+-]+(\/[\w@.+-]+)+\/?$/.test(path) || /^[\w-]+\.[A-Za-z][\w]{0,7}$/.test(path))
      found.add(path.replace(/\/$/, ''));
  }
  return [...found];
}

/**
 * The active rules that apply. With no paths (`null` or empty) every active rule applies;
 * otherwise repo-wide rules plus those whose globs match any of the paths.
 */
export function selectRules(rules: ReviewRule[], paths: string[] | null): ReviewRule[] {
  const active = rules.filter((rule) => rule.active);
  if (!paths || paths.length === 0) return active;
  return active.filter(
    (rule) =>
      rule.paths.length === 0 ||
      rule.paths.some((glob) => paths.some((path) => matchesGlob(path, glob))),
  );
}

export function reviewRulesSection(rules: ReviewRule[]): string {
  if (rules.length === 0) return '';
  return [
    '## Review rules for this repository',
    '',
    ...rules.map((rule) => `- \`${rule.id}\`: ${rule.rule}`),
  ].join('\n');
}
