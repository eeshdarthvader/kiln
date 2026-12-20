import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PipelineMode, StageRecord } from '../domain.ts';
import type { RunUsage } from '../usage.ts';
import { delta, metrics, renderReport, spread, verdict, type Suite, type Trial } from './grade.ts';
import { parseSuite } from './suite.ts';

const suite: Suite = {
  repo: 'acme/sandbox',
  trials: 2,
  pricing: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  cases: [
    {
      id: 'fix',
      type: 'small-fix',
      title: 'Fix',
      body: 'Fix it.',
      grader: { command: 'npm test' },
    },
    { id: 'risky', type: 'high-impact', title: 'Risky', body: 'Change auth.', expectRisk: 'high' },
  ],
};

const stage = (name: StageRecord['name'], status: StageRecord['status']): StageRecord => ({
  name,
  attempt: 1,
  status,
  paneId: null,
  summary: '',
  startedAt: '2026-12-01T10:00:00.000Z',
  endedAt: '2026-12-01T10:05:00.000Z',
});

function usage(total: number, wallMs: number, peakContext = total / 10): RunUsage {
  const tokens = { input: total, output: 0, cacheRead: 0, cacheWrite: 0, total, requests: 1 };
  const none = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, requests: 0 };
  return {
    runId: 'r',
    stages: [],
    totals: {
      main: tokens,
      subagents: none,
      all: tokens,
      peakContext,
      agentMs: wallMs,
      wallMs,
      models: ['m'],
    },
  };
}

function trial(
  caseId: string,
  mode: PipelineMode,
  n: number,
  total: number,
  wallMs: number,
  overrides: Partial<Trial> = {},
): Trial {
  return {
    caseId,
    caseType: caseId === 'fix' ? 'small-fix' : 'high-impact',
    mode,
    trial: n,
    issueUrl: null,
    runId: `${caseId}-${mode}-${n}`,
    outcome: 'done',
    reason: null,
    prUrl: 'https://github.com/acme/sandbox/pull/1',
    checksPassed: caseId === 'fix' ? true : null,
    approvals: 0,
    heldApprovals: 0,
    followUpSent: false,
    followUpMs: null,
    run: {
      status: 'done',
      stages: [stage('review', 'changes_requested'), stage('review', 'done')],
      policy: {
        autonomy: 'L1',
        critical: caseId === 'risky' ? ['Reviewer flagged a significant logic change: auth'] : [],
        approved: false,
      },
    },
    usage: usage(total, wallMs),
    ...overrides,
  };
}

const minutes = (value: number) => value * 60_000;

test('a trial passes only with a pull request, passing checks and met expectations', () => {
  const fix = suite.cases[0]!;
  const risky = suite.cases[1]!;
  assert.equal(metrics(trial('fix', 'build', 1, 100, 1), fix).passed, true);
  assert.equal(
    metrics(trial('fix', 'build', 1, 100, 1, { checksPassed: false }), fix).passed,
    false,
  );
  assert.equal(
    metrics(trial('fix', 'build', 1, 100, 1, { checksPassed: null }), fix).passed,
    false,
  );
  assert.equal(metrics(trial('fix', 'build', 1, 100, 1, { outcome: 'failed' }), fix).passed, false);
  assert.equal(metrics(trial('risky', 'build', 1, 100, 1), risky).passed, true);
  const unflagged = trial('risky', 'build', 1, 100, 1);
  unflagged.run!.policy!.critical = [];
  assert.equal(metrics(unflagged, risky).passed, false, 'the reviewer must flag a risky change');
  const row = metrics(trial('fix', 'build', 1, 2_000_000, 1), fix, suite.pricing);
  assert.equal(row.costUsd, 6);
  assert.equal(row.sendBacks, 1);
  assert.equal(row.stageAttempts, 2);
});

test('spread and delta handle odd, even and missing values', () => {
  assert.deepEqual(spread([3, null, 1, 2]), { median: 2, min: 1, max: 3 });
  assert.deepEqual(spread([4, 1]), { median: 2.5, min: 1, max: 4 });
  assert.deepEqual(spread([null]), { median: null, min: null, max: null });
  assert.equal(delta(100, 75), -0.25);
  assert.equal(delta(0, 0), 0);
  assert.equal(delta(0, 5), null);
  assert.equal(delta(null, 5), null);
});

test('a candidate that is cheaper and faster by 20% with equal quality gets an A', () => {
  const trials = [
    trial('fix', 'staged', 1, 1000, minutes(30)),
    trial('fix', 'staged', 2, 1100, minutes(32)),
    trial('risky', 'staged', 1, 2000, minutes(40)),
    trial('risky', 'staged', 2, 2100, minutes(42)),
    trial('fix', 'build', 1, 600, minutes(18)),
    trial('fix', 'build', 2, 650, minutes(20)),
    trial('risky', 'build', 1, 1200, minutes(25)),
    trial('risky', 'build', 2, 1300, minutes(26)),
  ];
  const result = verdict(suite, trials, 'staged', 'build');
  assert.equal(result.grade, 'A');
  assert.ok(result.tokens! < -0.2);
  assert.ok(result.wallMs! < -0.2);
  assert.match(renderReport(suite, trials, result), /\*\*Grade: A\*\*/);
});

test('cheaper but slower is a C, and neither is a D', () => {
  const base = [
    trial('fix', 'staged', 1, 1000, minutes(30)),
    trial('risky', 'staged', 1, 1000, minutes(30)),
  ];
  const cheaperSlower = [
    trial('fix', 'build', 1, 500, minutes(40)),
    trial('risky', 'build', 1, 500, minutes(40)),
  ];
  assert.equal(verdict(suite, [...base, ...cheaperSlower], 'staged', 'build').grade, 'C');
  const worse = [
    trial('fix', 'build', 1, 1500, minutes(40)),
    trial('risky', 'build', 1, 1500, minutes(40)),
  ];
  assert.equal(verdict(suite, [...base, ...worse], 'staged', 'build').grade, 'D');
});

test('any quality regression is an F, whatever it saves', () => {
  const trials = [
    trial('fix', 'staged', 1, 1000, minutes(30)),
    trial('fix', 'staged', 2, 1000, minutes(30)),
    trial('risky', 'staged', 1, 1000, minutes(30)),
    trial('risky', 'staged', 2, 1000, minutes(30)),
    trial('fix', 'build', 1, 10, minutes(1), { checksPassed: false }),
    trial('fix', 'build', 2, 10, minutes(1), { outcome: 'failed', prUrl: null }),
    trial('risky', 'build', 1, 10, minutes(1)),
    trial('risky', 'build', 2, 10, minutes(1)),
  ];
  const result = verdict(suite, trials, 'staged', 'build');
  assert.equal(result.grade, 'F');
  assert.ok(result.reasons.some((reason) => reason.includes('fix passed every staged run')));
  assert.ok(result.cases.find((comparison) => comparison.caseId === 'fix')!.regressed);
});

test('efficiency is measured on passing runs only', () => {
  const trials = [
    trial('fix', 'staged', 1, 1000, minutes(30)),
    trial('fix', 'staged', 2, 10, minutes(1), { checksPassed: false }),
  ];
  const result = verdict(suite, trials, 'staged', 'build');
  assert.equal(result.overall.baseline.values.tokens.median, 1000);
});

test('suites are validated', () => {
  assert.equal(parseSuite(suite).cases.length, 2);
  assert.throws(() => parseSuite({ ...suite, repo: 'nope' }), /owner\/name/);
  assert.throws(() => parseSuite({ ...suite, cases: [suite.cases[0], suite.cases[0]] }), /unique/);
  assert.throws(() => parseSuite({ ...suite, modes: ['build', 'build'] }), /different/);
  assert.throws(() => parseSuite({ ...suite, cases: [{ ...suite.cases[0], type: 'huge' }] }));
});
