import type { Check } from '../changes.ts';
import type { Run } from '../domain.ts';

/** One piece of review feedback on a pull request. */
export interface PrComment {
  /** Unique across kinds, e.g. `review:123`, `inline:456`, `comment:789`. */
  id: string;
  kind: 'review' | 'inline' | 'comment';
  author: string;
  body: string;
  createdAt: string;
  /** For reviews: APPROVED, CHANGES_REQUESTED, COMMENTED, ... */
  state?: string;
  path?: string;
  line?: number;
  url?: string;
}

/** Everything the observer reads about an open pull request in one look. */
export interface PrFeedback {
  /** The login that opened the pull request: the factory's own account. */
  author: string;
  headSha: string;
  conflicting: boolean;
  checks: Check[];
  comments: PrComment[];
}

/** What an `address` agent is sent to fix. */
export interface Actionable {
  headSha: string;
  /** Failing checks on the head commit. Empty while any check is still running. */
  failing: Check[];
  comments: PrComment[];
}

const checksKey = (sha: string) => `checks:${sha}`;
const isBot = (login: string) => login.endsWith('[bot]');
/** Stages during which the factory's own agent may write on the pull request. */
const replyingStages = new Set(['address', 'resolve']);

/**
 * The feedback that still needs work. Failing checks count once all checks on the head commit
 * have finished; comments count once, unless they are approvals, empty reviews, bot chatter on
 * the conversation, or the factory's own replies written while it was addressing feedback.
 */
export function actionable(
  run: Pick<Run, 'stages' | 'followUp'>,
  feedback: PrFeedback,
): Actionable {
  const handled = new Set(run.followUp?.handled ?? []);
  const settled = feedback.checks.length > 0 && feedback.checks.every((c) => c.state !== 'pending');
  const failing =
    settled && !handled.has(checksKey(feedback.headSha))
      ? feedback.checks.filter((check) => check.state === 'fail')
      : [];
  const windows = run.stages
    .filter((stage) => replyingStages.has(stage.name))
    .map((stage) => [stage.startedAt, stage.endedAt ?? '9999'] as const);
  const ownReply = (comment: PrComment) =>
    comment.author === feedback.author &&
    windows.some(([from, to]) => comment.createdAt >= from && comment.createdAt <= to);
  const comments = feedback.comments.filter((comment) => {
    if (handled.has(comment.id) || ownReply(comment)) return false;
    if (comment.kind === 'review')
      return (
        comment.state === 'CHANGES_REQUESTED' ||
        (comment.state !== 'APPROVED' && !!comment.body.trim())
      );
    if (comment.kind === 'comment') return !isBot(comment.author) && !!comment.body.trim();
    return !!comment.body.trim();
  });
  return { headSha: feedback.headSha, failing, comments };
}

export const isEmpty = (work: Actionable) => !work.failing.length && !work.comments.length;

/** A stable key for the work, so the observer can tell when it stopped changing. */
export const signature = (work: Actionable) =>
  [
    work.failing.length ? checksKey(work.headSha) : '',
    ...work.failing.map((check) => check.name).sort(),
    ...work.comments.map((comment) => comment.id).sort(),
  ].join('|');

/** The ids to mark as handled once an agent has been sent to the work. */
export const handledIds = (work: Actionable) => [
  ...(work.failing.length ? [checksKey(work.headSha)] : []),
  ...work.comments.map((comment) => comment.id),
];

/** The hand-off file for the `address` agent. */
export function feedbackFile(prUrl: string, work: Actionable): string {
  const lines = [`# Pull request feedback`, '', `${prUrl} at \`${work.headSha.slice(0, 12)}\``, ''];
  if (work.failing.length) {
    lines.push('## Failing checks', '');
    for (const check of work.failing)
      lines.push(`- ${check.name}${check.url ? ` (${check.url})` : ''}`);
    lines.push('');
  }
  if (work.comments.length) {
    lines.push('## Review comments', '');
    for (const comment of work.comments) {
      const where = comment.path
        ? ` on \`${comment.path}${comment.line ? `:${comment.line}` : ''}\``
        : '';
      const state =
        comment.state && comment.state !== 'COMMENTED' ? ` (${comment.state.toLowerCase()})` : '';
      lines.push(
        `### ${comment.kind} by @${comment.author}${state}${where}`,
        '',
        comment.url ? `${comment.url}\n` : '',
        comment.body.trim() || '_No text._',
        '',
      );
    }
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n') + '\n';
}
