import type { PipelineMode, Run } from '../domain.ts';
import type { RunUsage, TokenUsage } from '../usage.ts';

/**
 * Grading for pipeline modes. The harness (`scripts/eval.ts`) runs the same cases through each
 * mode on the same model and checks; this module turns those runs into comparable numbers and a
 * verdict. It never reads files or calls anything, so it is what the tests pin down.
 */

export const caseTypes = ['small-fix', 'follow-up', 'complex', 'high-impact'] as const;
export type CaseType = (typeof caseTypes)[number];

/** Dollars per million tokens, to turn token counts into a cost. Optional. */
export interface Pricing {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/** One case of a suite, as written in the suite file. */
export interface EvalCase {
  id: string;
  type: CaseType;
  title: string;
  body: string;
  /** Hidden checks, run on the finished branch. Files are copied over the checkout first. */
  grader?: { files?: string; command: string; timeoutMinutes?: number };
  /** Sent as the human's send-back at the first approval after review: a follow-up iteration. */
  followUp?: string;
  /** For high-impact cases: the reviewer is expected to flag the change for a human. */
  expectRisk?: 'high';
}

export interface Suite {
  /** `owner/name`: a sandbox repository the factory watches and may open pull requests on. */
  repo: string;
  /** Baseline first. Defaults to staged then build. */
  modes?: PipelineMode[];
  trials?: number;
  concurrency?: number;
  timeoutMinutes?: number;
  pricing?: Pricing;
  cases: EvalCase[];
}

export type Outcome = 'done' | 'failed' | 'needs_input' | 'cancelled' | 'timeout' | 'error';

/** What the harness observed for one case in one mode. */
export interface Trial {
  caseId: string;
  caseType: CaseType;
  mode: PipelineMode;
  trial: number;
  issueUrl: string | null;
  runId: string | null;
  outcome: Outcome;
  reason: string | null;
  prUrl: string | null;
  /** Hidden checks: true passed, false failed, null not run (no grader or no branch). */
  checksPassed: boolean | null;
  checksOutput?: string;
  /** Approvals the harness gave, beyond the planned follow-up. */
  approvals: number;
  /**
   * Of those, approvals the run asked for on its own: a critical change or blockers that survived
   * a re-review. Gates that only exist because the sandbox runs at autonomy L0 are left out.
   */
  heldApprovals: number;
  followUpSent: boolean;
  /** From sending the follow-up to the run ending: how long one iteration takes. */
  followUpMs: number | null;
  run: Pick<Run, 'stages' | 'policy' | 'status'> | null;
  usage: RunUsage | null;
}

/** The numbers one trial is graded on. */
export interface TrialMetrics {
  /** The run produced a pull request, its hidden checks did not fail, and expectations held. */
  passed: boolean;
  tokens: number;
  mainTokens: number;
  subagentTokens: number;
  costUsd: number | null;
  peakContext: number;
  wallMs: number | null;
  agentMs: number;
  /** Stage attempts the run took, all stages counted. */
  stageAttempts: number;
  /** Reviews that sent the work back. */
  sendBacks: number;
  /**
   * Times the run stopped for a person on its own: agent questions and real holds. Neither the
   * planned follow-up nor L0 gates count.
   */
  interruptions: number;
  followUpMs: number | null;
}

export function costOf(usage: TokenUsage, pricing: Pricing): number {
  return (
    (usage.input * pricing.input +
      usage.output * pricing.output +
      usage.cacheRead * pricing.cacheRead +
      usage.cacheWrite * pricing.cacheWrite) /
    1_000_000
  );
}

export function metrics(trial: Trial, evalCase: EvalCase, pricing?: Pricing): TrialMetrics {
  const stages = trial.run?.stages ?? [];
  const flagged = (trial.run?.policy?.critical ?? []).some((reason) =>
    reason.startsWith('Reviewer flagged'),
  );
  const passed =
    trial.outcome === 'done' &&
    trial.prUrl !== null &&
    trial.checksPassed !== false &&
    (evalCase.grader ? trial.checksPassed === true : true) &&
    (evalCase.expectRisk !== 'high' || flagged) &&
    (!evalCase.followUp || trial.followUpSent);
  const usage = trial.usage?.totals;
  return {
    passed,
    tokens: usage?.all.total ?? 0,
    mainTokens: usage?.main.total ?? 0,
    subagentTokens: usage?.subagents.total ?? 0,
    costUsd: usage && pricing ? costOf(usage.all, pricing) : null,
    peakContext: usage?.peakContext ?? 0,
    wallMs: usage?.wallMs ?? null,
    agentMs: usage?.agentMs ?? 0,
    stageAttempts: stages.length,
    sendBacks: stages.filter((stage) => stage.status === 'changes_requested').length,
    interruptions:
      stages.filter((stage) => stage.status === 'needs_input').length + trial.heldApprovals,
    followUpMs: trial.followUpMs,
  };
}

export interface Spread {
  median: number | null;
  min: number | null;
  max: number | null;
}

export function spread(values: Array<number | null>): Spread {
  const known = values.filter((value): value is number => value !== null).sort((a, b) => a - b);
  if (!known.length) return { median: null, min: null, max: null };
  const middle = Math.floor(known.length / 2);
  const median = known.length % 2 ? known[middle]! : (known[middle - 1]! + known[middle]!) / 2;
  return { median, min: known[0]!, max: known.at(-1)! };
}

const efficiencyKeys = [
  'tokens',
  'mainTokens',
  'costUsd',
  'peakContext',
  'wallMs',
  'agentMs',
  'stageAttempts',
  'sendBacks',
  'interruptions',
  'followUpMs',
] as const;
export type MetricKey = (typeof efficiencyKeys)[number];

export interface ModeSummary {
  mode: PipelineMode;
  trials: number;
  passed: number;
  passRate: number;
  /** Efficiency is measured on passing trials only: a cheap failure is not a saving. */
  values: Record<MetricKey, Spread>;
}

export function summarize(mode: PipelineMode, rows: TrialMetrics[]): ModeSummary {
  const passing = rows.filter((row) => row.passed);
  const values = Object.fromEntries(
    efficiencyKeys.map((key) => [key, spread(passing.map((row) => row[key]))]),
  ) as Record<MetricKey, Spread>;
  return {
    mode,
    trials: rows.length,
    passed: passing.length,
    passRate: rows.length ? passing.length / rows.length : 0,
    values,
  };
}

/** Relative change from baseline to candidate: -0.25 means 25% less. Null when unknown. */
export function delta(baseline: number | null, candidate: number | null): number | null {
  if (baseline === null || candidate === null) return null;
  if (baseline === 0) return candidate === 0 ? 0 : null;
  return (candidate - baseline) / baseline;
}

/** True when the two modes' ranges overlap: the difference may be run-to-run noise. */
export const overlaps = (a: Spread, b: Spread) =>
  a.min !== null && a.max !== null && b.min !== null && b.max !== null
    ? a.min <= b.max && b.min <= a.max
    : true;

export interface CaseComparison {
  caseId: string;
  caseType: CaseType;
  baseline: ModeSummary;
  candidate: ModeSummary;
  tokens: number | null;
  wallMs: number | null;
  /** Quality got worse on this case: the baseline passed at least as often, and more. */
  regressed: boolean;
}

export type Letter = 'A' | 'B' | 'C' | 'D' | 'F';

export interface Verdict {
  baseline: PipelineMode;
  candidate: PipelineMode;
  overall: { baseline: ModeSummary; candidate: ModeSummary };
  cases: CaseComparison[];
  tokens: number | null;
  wallMs: number | null;
  peakContext: number | null;
  grade: Letter;
  reasons: string[];
}

/** A saving counts as significant from this much (20%). */
export const significant = 0.2;

/**
 * The candidate's grade against the baseline. Quality is a gate: any regression is an F, whatever
 * it saves. Past the gate the grade reads the median total tokens and wall time of passing runs.
 *
 * - A: both at least 20% lower.
 * - B: both lower.
 * - C: one lower.
 * - D: neither lower.
 * - F: fewer runs passed overall, or a case the baseline passed every time now never passes.
 */
export function verdict(
  suite: Suite,
  trials: Trial[],
  baseline: PipelineMode,
  candidate: PipelineMode,
): Verdict {
  const byCase = new Map(suite.cases.map((evalCase) => [evalCase.id, evalCase]));
  const rows = (mode: PipelineMode, caseId?: string) =>
    trials
      .filter((trial) => trial.mode === mode && (!caseId || trial.caseId === caseId))
      .map((trial) => metrics(trial, byCase.get(trial.caseId)!, suite.pricing));
  const cases = suite.cases.map((evalCase): CaseComparison => {
    const base = summarize(baseline, rows(baseline, evalCase.id));
    const cand = summarize(candidate, rows(candidate, evalCase.id));
    return {
      caseId: evalCase.id,
      caseType: evalCase.type,
      baseline: base,
      candidate: cand,
      tokens: delta(base.values.tokens.median, cand.values.tokens.median),
      wallMs: delta(base.values.wallMs.median, cand.values.wallMs.median),
      regressed: base.trials > 0 && base.passed === base.trials && cand.passed === 0,
    };
  });
  const overall = {
    baseline: summarize(baseline, rows(baseline)),
    candidate: summarize(candidate, rows(candidate)),
  };
  const tokens = delta(
    overall.baseline.values.tokens.median,
    overall.candidate.values.tokens.median,
  );
  const wallMs = delta(
    overall.baseline.values.wallMs.median,
    overall.candidate.values.wallMs.median,
  );
  const peakContext = delta(
    overall.baseline.values.peakContext.median,
    overall.candidate.values.peakContext.median,
  );
  const reasons: string[] = [];
  const regressed = cases.filter((comparison) => comparison.regressed);
  let grade: Letter;
  if (overall.candidate.passRate < overall.baseline.passRate || regressed.length) {
    grade = 'F';
    if (overall.candidate.passRate < overall.baseline.passRate)
      reasons.push(
        `Quality regressed: ${percent(overall.candidate.passRate)} of ${candidate} runs passed against ${percent(overall.baseline.passRate)} of ${baseline} runs.`,
      );
    for (const comparison of regressed)
      reasons.push(`${comparison.caseId} passed every ${baseline} run and no ${candidate} run.`);
  } else {
    const cheaper = tokens !== null && tokens < 0;
    const faster = wallMs !== null && wallMs < 0;
    grade =
      cheaper && faster && tokens! <= -significant && wallMs! <= -significant
        ? 'A'
        : cheaper && faster
          ? 'B'
          : cheaper || faster
            ? 'C'
            : 'D';
    reasons.push(
      `Quality held: ${percent(overall.candidate.passRate)} of ${candidate} runs passed, ${percent(overall.baseline.passRate)} of ${baseline} runs.`,
    );
  }
  reasons.push(`Median tokens per passing run: ${signed(tokens)}.`);
  reasons.push(`Median wall time per passing run: ${signed(wallMs)}.`);
  reasons.push(`Median peak main-agent context: ${signed(peakContext)}.`);
  if (overlaps(overall.baseline.values.tokens, overall.candidate.values.tokens))
    reasons.push('Token ranges overlap: run more trials before trusting the token difference.');
  if (overlaps(overall.baseline.values.wallMs, overall.candidate.values.wallMs))
    reasons.push('Wall-time ranges overlap: run more trials before trusting the time difference.');
  return { baseline, candidate, overall, cases, tokens, wallMs, peakContext, grade, reasons };
}

const percent = (value: number) => `${Math.round(value * 100)}%`;
export const signed = (value: number | null) =>
  value === null ? 'unknown' : `${value > 0 ? '+' : ''}${Math.round(value * 100)}%`;

function number(value: number | null, key: MetricKey): string {
  if (value === null) return '–';
  if (key === 'wallMs' || key === 'agentMs' || key === 'followUpMs')
    return `${(value / 60_000).toFixed(1)} min`;
  if (key === 'costUsd') return `$${value.toFixed(2)}`;
  if (key === 'tokens' || key === 'mainTokens' || key === 'peakContext')
    return value >= 1_000_000
      ? `${(value / 1_000_000).toFixed(2)}M`
      : `${Math.round(value / 1000)}k`;
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

const labels: Record<MetricKey, string> = {
  tokens: 'Total tokens',
  mainTokens: 'Main-agent tokens',
  costUsd: 'Cost',
  peakContext: 'Peak main-agent context',
  wallMs: 'Wall time',
  agentMs: 'Agent time',
  stageAttempts: 'Stage attempts',
  sendBacks: 'Review send-backs',
  interruptions: 'Human interruptions',
  followUpMs: 'Follow-up iteration time',
};

/** The report a person reads: verdict first, then the numbers behind it. */
export function renderReport(suite: Suite, trials: Trial[], result: Verdict): string {
  const { baseline, candidate, overall } = result;
  const range = (value: Spread, key: MetricKey) =>
    value.median === null
      ? '–'
      : `${number(value.median, key)} (${number(value.min, key)}–${number(value.max, key)})`;
  const lines = [
    `# Pipeline grading: ${candidate} against ${baseline}`,
    '',
    `**Grade: ${result.grade}**`,
    '',
    ...result.reasons.map((reason) => `- ${reason}`),
    '',
    `Repository \`${suite.repo}\`, ${suite.cases.length} cases, ${suite.trials ?? 1} trial(s) per case and mode. Efficiency figures are medians over passing runs, with the range in brackets.`,
    '',
    '## Overall',
    '',
    `| Metric | ${baseline} | ${candidate} | Change |`,
    '| --- | --- | --- | --- |',
    `| Passed | ${overall.baseline.passed}/${overall.baseline.trials} | ${overall.candidate.passed}/${overall.candidate.trials} | |`,
    ...efficiencyKeys
      .filter((key) => key !== 'costUsd' || suite.pricing)
      .map(
        (key) =>
          `| ${labels[key]} | ${range(overall.baseline.values[key], key)} | ${range(overall.candidate.values[key], key)} | ${signed(delta(overall.baseline.values[key].median, overall.candidate.values[key].median))} |`,
      ),
    '',
    '## By case',
    '',
    `| Case | Type | Passed (${baseline}) | Passed (${candidate}) | Tokens | Wall time | Note |`,
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...result.cases.map(
      (comparison) =>
        `| ${comparison.caseId} | ${comparison.caseType} | ${comparison.baseline.passed}/${comparison.baseline.trials} | ${comparison.candidate.passed}/${comparison.candidate.trials} | ${signed(comparison.tokens)} | ${signed(comparison.wallMs)} | ${comparison.regressed ? 'quality regressed' : ''} |`,
    ),
    '',
    '## Runs',
    '',
    '| Case | Mode | Trial | Outcome | Checks | Tokens | Wall time | Run |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...trials.map((trial) => {
      const row = metrics(
        trial,
        suite.cases.find((evalCase) => evalCase.id === trial.caseId)!,
        suite.pricing,
      );
      const checks = trial.checksPassed === null ? '–' : trial.checksPassed ? 'passed' : 'failed';
      return `| ${trial.caseId} | ${trial.mode} | ${trial.trial} | ${trial.outcome}${trial.reason ? `: ${trial.reason.replace(/\s+/g, ' ').slice(0, 80)}` : ''} | ${checks} | ${number(row.tokens, 'tokens')} | ${number(row.wallMs, 'wallMs')} | ${trial.prUrl ?? trial.runId ?? '–'} |`;
    }),
    '',
  ];
  return lines.join('\n');
}
