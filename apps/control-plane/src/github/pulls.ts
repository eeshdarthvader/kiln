import type { Config } from '../config.ts';
import type { Core } from '../core.ts';
import type { GitHub } from '../ports.ts';
import { actionable, isEmpty, signature, type Actionable } from './feedback.ts';

export interface PullRequestHandlers {
  /** The pull request conflicts with its base. */
  onConflict?: (runId: string) => void;
  /** Failing checks or review comments that stayed unchanged for the debounce window. */
  onFeedback?: (runId: string, work: Actionable) => void;
  /** The clock, for tests. */
  now?: () => number;
}

/**
 * Keeps each finished run's pull request state current, so the dashboard shows a merge or a
 * close whoever did it: the factory, a person, or auto-merge once checks passed. While the pull
 * request is open it also observes it: a conflict is handed on at once, while failing checks and
 * review comments are handed on only after they stopped changing for `prDebounceSeconds`, so a
 * reviewer leaving several comments, or checks finishing one by one, start one agent, not many.
 */
export class PullRequestWatcher {
  private timer: NodeJS.Timeout | undefined;
  private checking = false;
  private readonly core: Core;
  private readonly github: GitHub;
  private readonly config: Config;
  private readonly handlers: PullRequestHandlers;
  private readonly now: () => number;
  /** Per run: the feedback last seen and since when it has looked the same. */
  private readonly settling = new Map<string, { key: string; since: number }>();
  constructor(
    core: Core,
    github: GitHub,
    config: Config,
    handlers: PullRequestHandlers | ((runId: string) => void) = {},
  ) {
    this.core = core;
    this.github = github;
    this.config = config;
    this.handlers = typeof handlers === 'function' ? { onConflict: handlers } : handlers;
    this.now = this.handlers.now ?? Date.now;
  }

  start(): void {
    if (this.config.pollSeconds === 0) return;
    void this.check();
    this.timer = setInterval(() => void this.check(), this.config.pollSeconds * 1000);
    this.timer.unref();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  /** Looks up every run whose pull request is not yet merged or closed. Returns how many changed. */
  async check(): Promise<number> {
    if (this.checking) return 0;
    this.checking = true;
    let changed = 0;
    try {
      for (const run of this.core.list()) {
        if (!run.prUrl || run.prState === 'merged' || run.prState === 'closed') {
          this.settling.delete(run.id);
          continue;
        }
        try {
          const state = await this.github.pullRequestState(run.prUrl);
          if (state !== run.prState) {
            this.core.update(run.id, (draft) => {
              draft.prState = state;
            });
            changed += 1;
          }
          // Only a finished run is observed: a running one already has an agent on the branch.
          if (run.status === 'done' && (state === 'draft' || state === 'open'))
            await this.observe(run.id, run.prUrl);
          else this.settling.delete(run.id);
        } catch (error) {
          console.error(`Could not check ${run.prUrl}: ${(error as Error).message}`);
        }
      }
    } finally {
      this.checking = false;
    }
    return changed;
  }

  private async observe(runId: string, prUrl: string): Promise<void> {
    const { onConflict, onFeedback } = this.handlers;
    if (!onFeedback || !this.config.prFollowUp) {
      // Another run may have merged first and left this pull request unmergeable.
      if (onConflict && (await this.github.hasConflicts(prUrl))) onConflict(runId);
      return;
    }
    const feedback = await this.github.pullRequestFeedback(prUrl);
    if (feedback.conflicting) {
      // Checks and comments on a conflicting head are stale; resolve first, then look again.
      this.settling.delete(runId);
      onConflict?.(runId);
      return;
    }
    const work = actionable(this.core.get(runId), feedback);
    if (isEmpty(work)) {
      this.settling.delete(runId);
      return;
    }
    const key = signature(work);
    const now = this.now();
    const seen = this.settling.get(runId);
    if (!seen || seen.key !== key) {
      this.settling.set(runId, { key, since: now });
      if (this.config.prDebounceSeconds > 0) return;
    } else if (now - seen.since < this.config.prDebounceSeconds * 1000) return;
    this.settling.delete(runId);
    onFeedback(runId, work);
  }
}
