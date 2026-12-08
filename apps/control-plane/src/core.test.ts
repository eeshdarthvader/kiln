import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Core } from './core.ts';
import { FactoryError, branchName } from './domain.ts';
import { FileRunStore, MemoryRunStore } from './store.ts';
import { issue } from './testing.ts';
import { parseIssueUrl, reportSchema } from './validation.ts';

function running(core: Core) {
  const run = core.create(issue());
  core.update(run.id, (draft) => {
    draft.status = 'running';
    draft.stages.push({
      name: 'plan',
      attempt: 1,
      status: 'running',
      paneId: 'p1',
      summary: '',
      startedAt: new Date().toISOString(),
      endedAt: null,
    });
  });
  return run;
}

test('one run per issue, newest first, with a branch derived from the issue', () => {
  const core = new Core(new MemoryRunStore());
  const run = core.create(issue());
  assert.equal(core.create(issue()).id, run.id);
  assert.equal(run.status, 'queued');
  assert.equal(run.branch, 'factory/7-add-a-health-route');
  assert.equal(branchName(3, '  ¡¡ !! '), 'factory/3');
  assert.equal(branchName(3, 'x'.repeat(80)).length, 'factory/3-'.length + 40);
  assert.equal(core.list().length, 1);
  assert.equal('plan' in core.list()[0]!, false);
});

test('agent writes are retry-safe and only accepted from the running stage', () => {
  const core = new Core(new MemoryRunStore());
  const run = running(core);
  const reports: string[] = [];
  core.on('report', (_id, stage, report) => reports.push(`${stage}:${report.status}`));

  const report = {
    status: 'running',
    summary: 'Reading code',
    plan: { steps: [{ id: 'a', text: 'Read', status: 'running' }] },
  };
  const receipt = core.reportStatus(run.id, 'plan', 'op-1', report);
  assert.deepEqual(core.reportStatus(run.id, 'plan', 'op-1', report), receipt);
  assert.deepEqual(reports, ['plan:running'], 'a retried call is not applied twice');
  assert.equal(core.get(run.id).plan.steps[0]?.text, 'Read');
  assert.equal(core.get(run.id).stages[0]?.summary, 'Reading code');

  assert.throws(
    () => core.reportStatus(run.id, 'plan', 'op-1', { status: 'done', summary: 'different' }),
    (error: FactoryError) => error.code === 'IDEMPOTENCY_CONFLICT',
  );
  assert.throws(
    () =>
      core.reportStatus(run.id, 'implement', 'op-2', { status: 'done', summary: 'wrong stage' }),
    (error: FactoryError) => error.code === 'RUN_STATE_CONFLICT',
  );
  assert.throws(
    () => core.reportStatus(run.id, 'deploy', 'op-3', { status: 'done', summary: 'x' }),
    FactoryError,
  );
  assert.throws(() => core.reportStatus(run.id, 'plan', 'op-4', { status: 'done' }), FactoryError);
  assert.throws(
    () => core.get('missing'),
    (error: FactoryError) => error.status === 404,
  );

  const attachment = core.createAttachment(run.id, 'plan', 'att-1', {
    kind: 'decision',
    title: 'Use Express',
    summary: 'Keep the existing router.',
    rationale: 'No new dependency.',
  });
  assert.equal(attachment.stage, 'plan');
  assert.equal(core.get(run.id).attachments.length, 1);
});

test('runs and their applied operations survive a restart', () => {
  const directory = mkdtempSync(join(tmpdir(), 'factory-store-'));
  const core = new Core(new FileRunStore(directory));
  const run = running(core);
  const receipt = core.reportStatus(run.id, 'plan', 'op-1', {
    status: 'running',
    summary: 'Working',
  });

  const reloaded = new Core(new FileRunStore(directory));
  assert.equal(reloaded.get(run.id).stages[0]?.summary, 'Working');
  assert.deepEqual(
    reloaded.reportStatus(run.id, 'plan', 'op-1', { status: 'running', summary: 'Working' }),
    receipt,
  );
  reloaded.remove(run.id);
  assert.equal(new Core(new FileRunStore(directory)).list().length, 0);
});

test('issue URLs are parsed strictly', () => {
  assert.deepEqual(parseIssueUrl(' https://github.com/acme/widgets/issues/12 '), {
    repo: 'acme/widgets',
    number: 12,
  });
  assert.deepEqual(parseIssueUrl('https://github.com/a.b/c-d/issues/3#issuecomment-1').number, 3);
  for (const bad of [
    'https://github.com/acme/widgets/pull/12',
    'https://example.com/acme/widgets/issues/12',
    'https://github.com/acme/widgets/issues/12/../../x',
    'acme/widgets#12',
  ])
    assert.throws(() => parseIssueUrl(bad), FactoryError);
});

const finding = { category: 'tests', blocking: true, rule: 'Cover new branches with tests.' };

test('report findings are optional and validated strictly', () => {
  const base = { status: 'done', summary: 'ok' };
  assert.ok(reportSchema.safeParse(base).success);
  assert.ok(
    reportSchema.safeParse({ ...base, findings: [{ ...finding, paths: ['src/**'], ruleId: 'r1' }] })
      .success,
  );
  const bad = (value: unknown) => !reportSchema.safeParse({ ...base, findings: value }).success;
  for (const path of ['/tmp/foo.ts', 'C:\\repo\\foo.ts', '../other-repo/foo.ts', 'src/../foo.ts']) {
    assert.ok(bad([{ ...finding, paths: [path] }]), `reject path ${path}`);
  }
  assert.ok(bad([{ ...finding, category: 'vibes' }]), 'unknown category');
  assert.ok(bad([{ ...finding, extra: 1 }]), 'extra key');
  assert.ok(bad([{ ...finding, rule: 'x'.repeat(301) }]), 'long rule');
  assert.ok(bad([{ ...finding, rule: 'two\nlines' }]), 'multi-line rule');
  assert.ok(bad(Array.from({ length: 31 }, () => finding)), 'too many');
});

test('changes_requested from a review stage needs a blocking finding', () => {
  for (const stage of ['review', 'plan-review'] as const) {
    const core = new Core(new MemoryRunStore());
    const run = core.create(issue());
    core.update(run.id, (draft) => {
      draft.status = 'running';
      draft.stages.push({
        name: stage,
        attempt: 1,
        status: 'running',
        paneId: 'p1',
        summary: '',
        startedAt: new Date().toISOString(),
        endedAt: null,
      });
    });
    const report = { status: 'done', summary: 'no', verdict: 'changes_requested' };
    assert.throws(
      () => core.reportStatus(run.id, stage, 'op-1', report),
      (error: FactoryError) => error.code === 'VALIDATION_FAILED' && /blocking/.test(error.message),
    );
    assert.throws(
      () =>
        core.reportStatus(run.id, stage, 'op-2', {
          ...report,
          findings: [{ ...finding, blocking: false }],
        }),
      /blocking/,
    );
    core.reportStatus(run.id, stage, 'op-3', { ...report, findings: [finding] });
  }
});

test('the blocking-finding rule only applies to review stages', () => {
  const core = new Core(new MemoryRunStore());
  const run = running(core);
  core.reportStatus(run.id, 'plan', 'op-1', {
    status: 'done',
    summary: 'x',
    verdict: 'changes_requested',
  });
});
