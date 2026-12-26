import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Core } from '../core.ts';
import type { Issue, Run } from '../domain.ts';
import { MemoryRunStore } from '../store.ts';
import { FakeGitHub, issue, testConfig } from '../testing.ts';
import { GhCli } from './gh.ts';
import { Intake } from './intake.ts';
import { PullRequestWatcher } from './pulls.ts';

function recorder(replies: Record<string, string>) {
  const calls: Array<{ line: string; input?: string }> = [];
  const run = async (command: string, args: string[], input?: string) => {
    const line = `${command} ${args.join(' ')}`;
    calls.push(input === undefined ? { line } : { line, input });
    const key = Object.keys(replies).find((prefix) => line.startsWith(prefix));
    return key ? replies[key]! : '';
  };
  return { calls, run };
}
const raw = {
  number: 7,
  title: 'Add a health route',
  body: null,
  url: 'u',
  state: 'OPEN',
  labels: [{ name: 'factory' }, { name: 'bug' }],
};

test('gh output is mapped to issues and commands never go through a shell', async () => {
  const { calls, run } = recorder({
    'gh issue view': JSON.stringify(raw),
    'gh issue list': JSON.stringify([raw]),
    'gh repo view': 'main\n',
    'gh pr list': '\n',
  });
  const github = new GhCli('/tmp/factory-repos-missing', run);
  assert.deepEqual(await github.issue('acme/widgets', 7), {
    repo: 'acme/widgets',
    number: 7,
    title: 'Add a health route',
    body: '',
    url: 'u',
    labels: ['factory', 'bug'],
    state: 'open',
  });
  assert.equal((await github.labelledIssues('acme/widgets', 'factory')).length, 1);
  assert.equal(await github.defaultBranch('acme/widgets'), 'main');
  assert.equal(await github.pullRequestForBranch('acme/widgets', 'factory/7-x'), null);
  await github.comment('acme/widgets', 7, 'Body with `backticks` and $(subshell)');
  assert.deepEqual(calls.at(-1), {
    line: 'gh issue comment 7 --repo acme/widgets --body-file -',
    input: 'Body with `backticks` and $(subshell)',
  });
});

test('relabel creates missing labels once and only removes labels the issue carries', async () => {
  const { calls, run } = recorder({ 'gh issue view': JSON.stringify(raw) });
  const github = new GhCli('/tmp/factory-repos-missing', run);
  await github.relabel('acme/widgets', 7, ['factory:in-progress'], ['factory', 'factory:failed']);
  await github.relabel('acme/widgets', 7, ['factory:in-progress'], []);
  const lines = calls.map((call) => call.line);
  assert.equal(lines.filter((line) => line.startsWith('gh label create')).length, 1);
  assert.ok(
    lines.includes(
      'gh issue edit 7 --repo acme/widgets --add-label factory:in-progress --remove-label factory',
    ),
  );
});

test('parallel runs on a new repository share one clone', async () => {
  const { calls, run } = recorder({});
  const github = new GhCli('/tmp/factory-repos-missing', run);
  const paths = await Promise.all([
    github.syncRepository('acme/widgets'),
    github.syncRepository('acme/widgets'),
  ]);
  assert.deepEqual(paths, Array(2).fill('/tmp/factory-repos-missing/acme/widgets'));
  assert.equal(calls.length, 1, 'the second run waits for the first clone');
  await github.syncRepository('acme/widgets');
  assert.equal(calls.length, 2, 'a later sync runs again');
});

test('syncRepository clones a repository it has not seen', async () => {
  const { calls, run } = recorder({});
  const path = await new GhCli('/tmp/factory-repos-missing', run).syncRepository('acme/widgets');
  assert.equal(path, '/tmp/factory-repos-missing/acme/widgets');
  assert.deepEqual(
    calls.map((call) => call.line),
    [`gh repo clone acme/widgets ${path}`],
  );
});

test('intake starts labelled issues once and restarts stopped runs that were re-labelled', async () => {
  const core = new Core(new MemoryRunStore());
  const github = new FakeGitHub();
  const submitted: number[] = [];
  const submit = async (value: Issue): Promise<Run> => {
    submitted.push(value.number);
    return core.create(value);
  };
  const intake = new Intake(core, github, testConfig(), submit);
  github.add(issue({ number: 1 }));
  github.add(issue({ number: 2, labels: ['bug'] }));
  github.add(issue({ number: 3, repo: 'other/repo' }));

  assert.equal((await intake.poll()).length, 1);
  assert.deepEqual(submitted, [1]);
  await intake.poll();
  assert.deepEqual(submitted, [1], 'a queued run is not submitted again');

  core.update(core.findByIssue('acme/widgets', 1)!.id, (run) => void (run.status = 'needs_input'));
  await intake.poll();
  assert.deepEqual(submitted, [1, 1], 'the label on a stopped run asks for another attempt');
  assert.equal(intake.lastError, null);

  github.failing = true;
  assert.deepEqual(await intake.poll(), []);
  assert.match(intake.lastError ?? '', /acme\/widgets: gh is offline/);
});

test('pull request state maps gh output, and the watcher follows merges by anyone', async () => {
  const { run } = recorder({ 'gh pr view': 'MERGED false\n' });
  assert.equal(await new GhCli('/tmp/x', run).pullRequestState('u'), 'merged');
  assert.equal(
    await new GhCli('/tmp/x', recorder({ 'gh pr view': 'OPEN true\n' }).run).pullRequestState('u'),
    'draft',
  );
  assert.equal(
    await new GhCli('/tmp/x', recorder({ 'gh pr view': 'OPEN false\n' }).run).pullRequestState('u'),
    'open',
  );
  assert.equal(
    await new GhCli('/tmp/x', recorder({ 'gh pr view': 'CLOSED false\n' }).run).pullRequestState(
      'u',
    ),
    'closed',
  );

  const core = new Core(new MemoryRunStore());
  const github = new FakeGitHub();
  const created = core.create(issue());
  const pr = 'https://github.com/acme/widgets/pull/8';
  core.update(created.id, (draft) => {
    draft.status = 'done';
    draft.prUrl = pr;
    draft.prState = 'draft';
  });
  const watcher = new PullRequestWatcher(core, github, testConfig());
  assert.equal(await watcher.check(), 0, 'nothing changed yet');
  github.prStates.set(pr, 'merged');
  assert.equal(await watcher.check(), 1);
  assert.equal(core.get(created.id).prState, 'merged');
  github.prStates.set(pr, 'closed');
  assert.equal(await watcher.check(), 0, 'a merged pull request is not checked again');
});

test('conflicts are read from gh, and the watcher hands conflicting pull requests on', async () => {
  assert.equal(
    await new GhCli('/tmp/x', recorder({ 'gh pr view': 'CONFLICTING\n' }).run).hasConflicts('u'),
    true,
  );
  assert.equal(
    await new GhCli('/tmp/x', recorder({ 'gh pr view': 'MERGEABLE\n' }).run).hasConflicts('u'),
    false,
  );

  const core = new Core(new MemoryRunStore());
  const github = new FakeGitHub();
  const pr = 'https://github.com/acme/widgets/pull/9';
  const created = core.create(issue());
  core.update(created.id, (draft) => {
    draft.status = 'done';
    draft.prUrl = pr;
    draft.prState = 'open';
  });
  const conflicted: string[] = [];
  const watcher = new PullRequestWatcher(core, github, testConfig(), (id) => conflicted.push(id));
  await watcher.check();
  assert.deepEqual(conflicted, []);
  github.conflicting.add(pr);
  await watcher.check();
  assert.deepEqual(conflicted, [created.id]);
});

test('pull request feedback is read from gh, line comments included', async () => {
  const { calls, run } = recorder({
    'gh pr view': JSON.stringify({
      author: { login: 'factory' },
      headRefOid: 'sha1',
      mergeable: 'MERGEABLE',
      statusCheckRollup: [
        { name: 'Factory Checks', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: 'd' },
      ],
      reviews: [
        { id: 'R1', author: { login: 'ana' }, body: 'x', submittedAt: 't', state: 'COMMENTED' },
      ],
      comments: [{ id: 'C1', author: { login: 'bo' }, body: 'y', createdAt: 't', url: 'cu' }],
    }),
    'gh api':
      '{"id":5,"login":"ana","body":"z","created_at":"t","path":"a.ts","line":3,"html_url":"h"}\n',
  });
  const feedback = await new GhCli('/tmp/x', run).pullRequestFeedback(
    'https://github.com/acme/widgets/pull/8',
  );
  assert.equal(feedback.conflicting, false);
  assert.deepEqual(feedback.checks, [{ name: 'Factory Checks', state: 'fail', url: 'd' }]);
  assert.deepEqual(
    feedback.comments.map((comment) => `${comment.id} ${comment.author}`),
    ['review:R1 ana', 'comment:C1 bo', 'inline:5 ana'],
  );
  assert.equal(feedback.comments[2]!.path, 'a.ts');
  assert.ok(calls[1]!.line.startsWith('gh api repos/acme/widgets/pulls/8/comments --paginate'));
});

test('the watcher hands on feedback only after it stopped changing', async () => {
  const core = new Core(new MemoryRunStore());
  const github = new FakeGitHub();
  const pr = 'https://github.com/acme/widgets/pull/9';
  const created = core.create(issue());
  core.update(created.id, (draft) => {
    draft.status = 'done';
    draft.prUrl = pr;
    draft.prState = 'open';
  });
  let now = 0;
  const handed: string[][] = [];
  const conflicts: string[] = [];
  const watcher = new PullRequestWatcher(core, github, testConfig({ prDebounceSeconds: 60 }), {
    onConflict: (id) => conflicts.push(id),
    onFeedback: (_id, work) => handed.push(work.comments.map((comment) => comment.id)),
    now: () => now,
  });
  const comment = (id: string) => ({
    id,
    kind: 'inline' as const,
    author: 'ana',
    body: 'fix',
    createdAt: 't',
  });

  await watcher.check();
  assert.deepEqual(handed, [], 'nothing to do');
  github.prFeedback.comments = [comment('inline:1')];
  await watcher.check();
  now = 30_000;
  github.prFeedback.comments = [comment('inline:1'), comment('inline:2')];
  await watcher.check();
  now = 80_000;
  await watcher.check();
  assert.deepEqual(handed, [], 'a new comment restarted the quiet window');
  now = 91_000;
  await watcher.check();
  assert.deepEqual(handed, [['inline:1', 'inline:2']], 'one hand-off for both comments');

  github.conflicting.add(pr);
  await watcher.check();
  assert.deepEqual(conflicts, [created.id], 'a conflict is handed on at once');

  core.update(created.id, (draft) => {
    draft.status = 'running';
  });
  const reads = github.feedbackReads;
  await watcher.check();
  assert.equal(github.feedbackReads, reads, 'a running run is not observed');
});
