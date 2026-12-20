import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Run } from '../domain.ts';
import type { RunUsage } from '../usage.ts';
import type { Suite } from './grade.ts';
import { runSuite, runTrial, type EvalHost, type FactoryApi } from './harness.ts';

const baseRun = (id: string): Run => ({
  id,
  repo: 'acme/sandbox',
  issueNumber: 1,
  issueUrl: 'https://github.com/acme/sandbox/issues/1',
  title: 't',
  branch: `factory/${id}`,
  baseBranch: 'main',
  worktreePath: null,
  workspaceId: null,
  status: 'running',
  statusReason: null,
  stages: [],
  plan: { steps: [] },
  attachments: [],
  prUrl: null,
  prState: null,
  approval: null,
  policy: null,
  merge: null,
  createdAt: '',
  updatedAt: '',
});

/** A factory whose runs follow a script of states, one per poll. */
function fakeApi(script: Array<Partial<Run>>) {
  const calls: string[] = [];
  let step = 0;
  let runs = 0;
  const api: FactoryApi = {
    async submit(_url, pipeline) {
      calls.push(`submit ${pipeline}`);
      step = 0;
      return { ...baseRun(`r${++runs}`), ...script[0] };
    },
    async run(id) {
      step = Math.min(step + 1, script.length - 1);
      return { ...baseRun(id), ...script[step] };
    },
    async usage(id) {
      return { runId: id } as RunUsage;
    },
    async approve(id) {
      calls.push(`approve ${id}`);
    },
    async reject(id, feedback) {
      calls.push(`reject ${id} ${feedback}`);
    },
    async cancel(id) {
      calls.push(`cancel ${id}`);
    },
  };
  return { api, calls };
}

const host = (passed = true): EvalHost & { issues: string[] } => {
  const issues: string[] = [];
  return {
    issues,
    async createIssue(_repo, title) {
      issues.push(title);
      return `https://github.com/acme/sandbox/issues/${issues.length}`;
    },
    async grade() {
      return { passed, output: passed ? 'ok' : 'boom' };
    },
  };
};

const suite: Suite = {
  repo: 'acme/sandbox',
  cases: [
    {
      id: 'iterate',
      type: 'follow-up',
      title: 'Iterate',
      body: 'Do it.',
      followUp: 'Also handle empty input.',
      grader: { command: 'npm test' },
    },
  ],
};
const approval = (after: 'review' | 'plan-review') => ({
  status: 'needs_input' as const,
  approval: { after, reasons: ['Autonomy L0: every step needs approval.'], requestedAt: '' },
});

test('a trial sends the follow-up once, approves the rest, grades and times the iteration', async () => {
  const { api, calls } = fakeApi([
    {},
    approval('review'),
    {},
    approval('review'),
    { status: 'done', prUrl: 'https://github.com/acme/sandbox/pull/2' },
  ]);
  let clock = 0;
  const trial = await runTrial(suite, suite.cases[0]!, 'build', 1, {
    api,
    host: host(),
    tag: 'eval',
    sleep: async () => {
      clock += 1000;
    },
    now: () => clock,
  });
  assert.deepEqual(calls, ['submit build', 'reject r1 Also handle empty input.', 'approve r1']);
  assert.equal(trial.outcome, 'done');
  assert.equal(trial.followUpSent, true);
  assert.equal(trial.approvals, 1);
  assert.equal(trial.heldApprovals, 0, 'an L0 gate is not the run asking for help');
  assert.equal(trial.checksPassed, true);
  assert.equal(trial.followUpMs, 3000);
});

test('an agent question or a timeout ends the trial without an answer', async () => {
  const question = fakeApi([{}, { status: 'needs_input', statusReason: 'Which API?' }]);
  const asked = await runTrial(suite, suite.cases[0]!, 'staged', 1, {
    api: question.api,
    host: host(),
    tag: 'eval',
    sleep: async () => {},
  });
  assert.equal(asked.outcome, 'needs_input');
  assert.equal(asked.reason, 'Which API?');
  assert.equal(asked.checksPassed, null);

  const slow = fakeApi([{}]);
  let clock = 0;
  const timedOut = await runTrial({ ...suite, timeoutMinutes: 1 }, suite.cases[0]!, 'staged', 1, {
    api: slow.api,
    host: host(),
    tag: 'eval',
    sleep: async () => {
      clock += 30_000;
    },
    now: () => clock,
  });
  assert.equal(timedOut.outcome, 'timeout');
  assert.deepEqual(slow.calls.at(-1), 'cancel r1');
});

test('a suite runs every case in both modes for every trial, alternating the order', async () => {
  const { api, calls } = fakeApi([{ status: 'done', prUrl: 'https://github.com/x/y/pull/1' }]);
  const evalHost = host(false);
  const trials = await runSuite(
    { ...suite, trials: 2, cases: [{ ...suite.cases[0]!, followUp: undefined }] },
    { api, host: evalHost, tag: 'eval', sleep: async () => {} },
  );
  assert.equal(trials.length, 4);
  assert.deepEqual(calls, ['submit staged', 'submit build', 'submit build', 'submit staged']);
  assert.ok(trials.every((trial) => trial.checksPassed === false));
  assert.match(evalHost.issues[0]!, /^\[eval iterate staged #1\] Iterate$/);
});
