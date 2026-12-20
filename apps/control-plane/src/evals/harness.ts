import type { PipelineMode, Run } from '../domain.ts';
import type { RunUsage } from '../usage.ts';
import type { EvalCase, Suite, Trial } from './grade.ts';

/** The factory's HTTP API, as far as the harness uses it. */
export interface FactoryApi {
  submit(issueUrl: string, pipeline: PipelineMode): Promise<Run>;
  run(runId: string): Promise<Run>;
  usage(runId: string): Promise<RunUsage>;
  approve(runId: string): Promise<void>;
  reject(runId: string, feedback: string): Promise<void>;
  cancel(runId: string): Promise<void>;
}

/** GitHub and the grader's shell, as far as the harness uses them. */
export interface EvalHost {
  /** Opens an issue in the sandbox repository and returns its URL. */
  createIssue(repo: string, title: string, body: string): Promise<string>;
  /** Checks out the run's branch, copies the grader files over it and runs the command. */
  grade(
    repo: string,
    branch: string,
    grader: NonNullable<EvalCase['grader']>,
  ): Promise<{ passed: boolean; output: string }>;
  cleanup?(repo: string, issueUrl: string, prUrl: string | null): Promise<void>;
}

export interface HarnessOptions {
  api: FactoryApi;
  host: EvalHost;
  /** Labels issues so a person can tell eval runs apart. */
  tag: string;
  pollMs?: number;
  cleanup?: boolean;
  log?: (line: string) => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const terminal = new Set(['done', 'failed', 'cancelled']);

/** Runs one case in one mode to the end and records what happened. */
export async function runTrial(
  suite: Suite,
  evalCase: EvalCase,
  mode: PipelineMode,
  trial: number,
  options: HarnessOptions,
): Promise<Trial> {
  const log = options.log ?? (() => {});
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const pollMs = options.pollMs ?? 15_000;
  const deadline = now() + (suite.timeoutMinutes ?? 180) * 60_000;
  const result: Trial = {
    caseId: evalCase.id,
    caseType: evalCase.type,
    mode,
    trial,
    issueUrl: null,
    runId: null,
    outcome: 'error',
    reason: null,
    prUrl: null,
    checksPassed: null,
    approvals: 0,
    heldApprovals: 0,
    followUpSent: false,
    followUpMs: null,
    run: null,
    usage: null,
  };
  const name = `${evalCase.id}/${mode}/${trial}`;
  let followUpAt: number | null = null;
  try {
    result.issueUrl = await options.host.createIssue(
      suite.repo,
      `[${options.tag} ${evalCase.id} ${mode} #${trial}] ${evalCase.title}`,
      evalCase.body,
    );
    let run = await options.api.submit(result.issueUrl, mode);
    result.runId = run.id;
    log(`${name}: run ${run.id} for ${result.issueUrl}`);
    while (!terminal.has(run.status)) {
      if (now() > deadline) {
        await options.api.cancel(run.id).catch(() => {});
        result.outcome = 'timeout';
        result.reason = `No result in ${suite.timeoutMinutes ?? 180} minutes.`;
        break;
      }
      if (run.status === 'needs_input') {
        if (!run.approval) {
          // The agent asked a question. The harness does not answer: that is a failed trial.
          result.outcome = 'needs_input';
          result.reason = run.statusReason;
          break;
        }
        if (run.approval.after === 'review' && evalCase.followUp && !result.followUpSent) {
          log(`${name}: sending the follow-up`);
          await options.api.reject(run.id, evalCase.followUp);
          result.followUpSent = true;
          followUpAt = now();
        } else {
          log(`${name}: approving after ${run.approval.after}`);
          await options.api.approve(run.id);
          result.approvals += 1;
          if (run.approval.reasons.some((reason) => !reason.startsWith('Autonomy L0')))
            result.heldApprovals += 1;
        }
      }
      await sleep(pollMs);
      run = await options.api.run(run.id);
    }
    if (terminal.has(run.status)) {
      result.outcome = run.status as Trial['outcome'];
      result.reason = run.statusReason;
    }
    result.prUrl = run.prUrl;
    result.run = { status: run.status, stages: run.stages, policy: run.policy };
    if (followUpAt !== null && terminal.has(run.status)) result.followUpMs = now() - followUpAt;
    result.usage = await options.api.usage(run.id).catch(() => null);
    if (run.status === 'done' && evalCase.grader) {
      const graded = await options.host.grade(suite.repo, run.branch, evalCase.grader);
      result.checksPassed = graded.passed;
      result.checksOutput = graded.output.slice(-4000);
    }
    log(
      `${name}: ${result.outcome}${result.checksPassed === null ? '' : `, checks ${result.checksPassed ? 'passed' : 'failed'}`}`,
    );
  } catch (error) {
    result.outcome = 'error';
    result.reason = (error as Error).message;
    log(`${name}: error: ${result.reason}`);
  }
  if (options.cleanup && result.issueUrl)
    await options.host.cleanup?.(suite.repo, result.issueUrl, result.prUrl).catch(() => {});
  return result;
}

/**
 * Runs every case in every mode, trial by trial. Modes alternate within each trial so a change in
 * the API's speed during the run affects both modes alike.
 */
export async function runSuite(suite: Suite, options: HarnessOptions): Promise<Trial[]> {
  const modes = suite.modes ?? (['staged', 'build'] as const);
  const jobs: Array<() => Promise<Trial>> = [];
  for (let trial = 1; trial <= (suite.trials ?? 1); trial++)
    for (const evalCase of suite.cases)
      for (const mode of trial % 2 ? modes : [...modes].reverse())
        jobs.push(() => runTrial(suite, evalCase, mode, trial, options));
  const results: Trial[] = new Array(jobs.length);
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const index = next++;
      results[index] = await jobs[index]!();
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(suite.concurrency ?? 1, jobs.length) }, () => worker()),
  );
  return results;
}
