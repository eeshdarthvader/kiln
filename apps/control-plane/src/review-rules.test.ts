import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { Core } from './core.ts';
import type { StageName, StageReport } from './domain.ts';
import { Pipeline } from './pipeline.ts';
import { stagePrompt } from './prompts.ts';
import {
  extractPaths,
  parseReviewRules,
  reviewRulesSection,
  selectRules,
  type ReviewRule,
} from './review-rules.ts';
import { MemoryRunStore } from './store.ts';
import {
  FakeGitHub,
  FakeRepository,
  FakeRuntime,
  eventually,
  issue,
  testConfig,
} from './testing.ts';

const rule = (id: string, extra: Partial<ReviewRule> = {}): ReviewRule => ({
  id,
  rule: `Rule ${id}`,
  category: 'conventions',
  paths: [],
  active: true,
  ...extra,
});
const file = (...rules: object[]) => JSON.stringify({ version: 1, rules });
const raw = (id: string, extra: object = {}) => ({
  id,
  rule: `Rule ${id}`,
  category: 'tests',
  ...extra,
});

test('parse: missing file is no rules, defaults apply', () => {
  assert.deepEqual(parseReviewRules(null), { rules: [] });
  const { rules, problem } = parseReviewRules(file(raw('a')));
  assert.equal(problem, undefined);
  assert.deepEqual(rules[0]?.paths, []);
  assert.equal(rules[0]?.active, true);
});

test('parse: invalid files give no rules and a problem', () => {
  const bad = [
    'not json',
    file(raw('Bad Id')),
    file(raw('a'), raw('a')),
    file(raw('a', { extra: 1 })),
    file(raw('a', { category: 'nope' })),
    JSON.stringify({ version: 2, rules: [] }),
    file(...Array.from({ length: 101 }, (_, i) => raw(`r${i}`))),
  ];
  for (const text of bad) {
    const result = parseReviewRules(text);
    assert.deepEqual(result.rules, [], text.slice(0, 40));
    assert.ok(result.problem, text.slice(0, 40));
  }
  assert.equal(
    parseReviewRules(file(...Array.from({ length: 100 }, (_, i) => raw(`r${i}`)))).rules.length,
    100,
  );
});

test('extractPaths finds path-like tokens', () => {
  assert.deepEqual(
    extractPaths('Edit `apps/control-plane/src/a.ts`, and README.md. See https://x.com/a/b..'),
    ['apps/control-plane/src/a.ts', 'README.md'],
  );
  assert.deepEqual(extractPaths('nothing here'), []);
});

test('selectRules drops inactive, matches globs, keeps repo-wide', () => {
  const rules = [
    rule('wide'),
    rule('ts', { paths: ['src/**/*.ts'] }),
    rule('md', { paths: ['docs/**'] }),
    rule('off', { active: false }),
  ];
  assert.deepEqual(
    selectRules(rules, ['src/a/b.ts']).map((r) => r.id),
    ['wide', 'ts'],
  );
  assert.deepEqual(
    selectRules(rules, null).map((r) => r.id),
    ['wide', 'ts', 'md'],
  );
  assert.deepEqual(
    selectRules(rules, []).map((r) => r.id),
    ['wide', 'ts', 'md'],
  );
  assert.deepEqual(
    selectRules(rules, ['x.py']).map((r) => r.id),
    ['wide'],
  );
});

test('section formatting', () => {
  assert.equal(reviewRulesSection([]), '');
  assert.equal(
    reviewRulesSection([rule('a')]),
    '## Review rules for this repository\n\n- `a`: Rule a',
  );
});

test('stagePrompt injects the section for four stages only', () => {
  const run = {
    repo: 'a/b',
    issueNumber: 1,
    issueUrl: 'u',
    worktreePath: '/w',
    branch: 'b',
    baseBranch: 'main',
  } as never;
  const stages: StageName[] = ['classify', 'plan', 'plan-review', 'implement', 'review', 'pr'];
  for (const stage of stages) {
    const has = stagePrompt(run, stage, 1, '/r', [rule('a')]).includes(
      '## Review rules for this repository',
    );
    assert.equal(has, ['plan', 'plan-review', 'implement', 'review'].includes(stage), stage);
    assert.ok(
      !stagePrompt(run, stage, 1, '/r', []).includes('## Review rules for this repository'),
    );
  }
});

function factory(t: TestContext) {
  const config = testConfig();
  const core = new Core(new MemoryRunStore());
  const runtime = new FakeRuntime(config.home);
  const github = new FakeGitHub();
  const repository = new FakeRepository();
  const seen: Array<{ stage: StageName; attempt: number; ids: string[] }> = [];
  const pipeline = new Pipeline(core, runtime, github, config, {
    prompt: (_run, stage, attempt, _dir, rules = []) => {
      seen.push({ stage, attempt, ids: rules.map((r) => r.id) });
      return `${stage} ${attempt}`;
    },
    exitGraceMs: 10,
    stopDelayMs: 0,
    repository,
  });
  t.after(() => pipeline.stop());
  let operation = 0;
  const report = async (runId: string, stage: StageName, value: Partial<StageReport> = {}) => {
    await eventually(() => assert.ok(core.get(runId).stages.at(-1)?.paneId));
    const before = runtime.started.length;
    core.reportStatus(runId, stage, `op-${++operation}`, {
      status: 'done',
      summary: 'ok',
      ...value,
    });
    await eventually(() => assert.ok(runtime.started.length > before));
  };
  return { core, github, repository, pipeline, report, seen };
}

test('pipeline loads rules from the base branch and selects per stage', async (t) => {
  const { github, repository, pipeline, report, seen, core } = factory(t);
  repository.reviewRules = file(
    raw('wide'),
    raw('ts', { paths: ['src/**/*.ts'] }),
    raw('docs', { paths: ['docs/**'] }),
    raw('off', { active: false }),
  );
  repository.diff = [{ path: 'src/a.ts', added: 1, deleted: 0 }];
  await pipeline.start();
  const run = await pipeline.submit(github.add(issue()));
  await eventually(() => assert.ok(seen.length >= 1));
  for (const stage of ['classify', 'plan', 'plan-review'] as const)
    await report(run.id, stage, stage === 'plan-review' ? { verdict: 'pass' } : {});
  await report(run.id, 'implement');
  const by = (stage: string) => seen.find((s) => s.stage === stage)?.ids;
  assert.deepEqual(by('classify'), []);
  // No paths in the issue: all active rules.
  assert.deepEqual(by('plan'), ['wide', 'ts', 'docs']);
  assert.deepEqual(by('implement'), ['wide', 'ts', 'docs']);
  assert.deepEqual(by('review'), ['wide', 'ts']);
  assert.ok(repository.reads.every((r) => r.ref === `origin/${core.get(run.id).baseBranch}`));
});

test('an invalid rules file warns but does not fail the run', async (t) => {
  const { github, repository, pipeline, report, seen, core } = factory(t);
  repository.reviewRules = '{nope';
  await pipeline.start();
  const run = await pipeline.submit(github.add(issue()));
  await report(run.id, 'classify');
  assert.deepEqual(seen.find((s) => s.stage === 'plan')?.ids, []);
  const warning = core.get(run.id).attachments.find((a) => a.title === 'Review rules ignored');
  assert.ok(warning);
  assert.equal(core.get(run.id).status, 'running');
});

test('an unreadable rules file also only warns', async (t) => {
  const { github, repository, pipeline, report, seen, core } = factory(t);
  repository.failingRead = true;
  await pipeline.start();
  const run = await pipeline.submit(github.add(issue()));
  await eventually(() => assert.ok(seen.length >= 1));
  await report(run.id, 'classify');
  assert.deepEqual(seen.find((s) => s.stage === 'plan')?.ids, []);
  assert.ok(core.get(run.id).attachments.some((a) => a.title === 'Review rules ignored'));
});
