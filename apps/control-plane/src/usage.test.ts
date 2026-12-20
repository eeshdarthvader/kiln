import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Core } from './core.ts';
import { MemoryRunStore } from './store.ts';
import { issue } from './testing.ts';
import { runUsage } from './usage.ts';

const assistant = (
  id: string,
  timestamp: string,
  usage: Record<string, number>,
  extra: Record<string, unknown> = {},
) =>
  JSON.stringify({
    type: 'assistant',
    timestamp,
    requestId: `req-${id}`,
    message: { id, model: 'claude-test', usage },
    ...extra,
  });

test('usage sums each request once and splits the main agent from its subagents', async () => {
  const core = new Core(new MemoryRunStore());
  const run = core.update(core.create(issue(), 'build').id, (draft) => {
    draft.stages = [
      {
        name: 'build',
        attempt: 1,
        status: 'changes_requested',
        paneId: null,
        summary: '',
        startedAt: '2026-12-01T10:00:00.000Z',
        endedAt: '2026-12-01T10:10:00.000Z',
      },
      {
        name: 'review',
        attempt: 1,
        status: 'changes_requested',
        paneId: null,
        summary: '',
        startedAt: '2026-12-01T10:10:00.000Z',
        endedAt: '2026-12-01T10:15:00.000Z',
      },
      {
        name: 'build',
        attempt: 2,
        status: 'done',
        paneId: null,
        summary: '',
        startedAt: '2026-12-01T10:15:00.000Z',
        endedAt: '2026-12-01T10:20:00.000Z',
      },
    ];
  });
  const directory = await mkdtemp(join(tmpdir(), 'factory-usage-'));
  const session = join(directory, 'agent', 'build', '-worktree');
  await mkdir(join(session, 'abc', 'subagents'), { recursive: true });
  await writeFile(
    join(session, 'abc.jsonl'),
    [
      JSON.stringify({ type: 'user', message: { content: 'hi' } }),
      // Two lines of one message repeat its usage: counted once.
      assistant('m1', '2026-12-01T10:01:00.000Z', {
        input_tokens: 10,
        output_tokens: 5,
        cache_read_input_tokens: 1000,
        cache_creation_input_tokens: 200,
      }),
      assistant('m1', '2026-12-01T10:01:00.000Z', {
        input_tokens: 10,
        output_tokens: 50,
        cache_read_input_tokens: 1000,
        cache_creation_input_tokens: 200,
      }),
      'not json',
      JSON.stringify({
        type: 'assistant',
        timestamp: '2026-12-01T10:01:30.000Z',
        message: { id: 'x', model: '<synthetic>', usage: { input_tokens: 0, output_tokens: 0 } },
      }),
      // A sidechain message in the main file belongs to a subagent.
      assistant(
        'm2',
        '2026-12-01T10:02:00.000Z',
        { input_tokens: 7, output_tokens: 3 },
        { isSidechain: true },
      ),
      // The resumed attempt continues the same file.
      assistant('m3', '2026-12-01T10:16:00.000Z', {
        input_tokens: 4,
        output_tokens: 6,
        cache_read_input_tokens: 3000,
      }),
    ].join('\n'),
  );
  await writeFile(
    join(session, 'abc', 'subagents', 'agent-1.jsonl'),
    assistant('s1', '2026-12-01T10:03:00.000Z', { input_tokens: 100, output_tokens: 20 }),
  );
  await mkdir(join(directory, 'agent', 'review', '-worktree'), { recursive: true });
  await writeFile(
    join(directory, 'agent', 'review', '-worktree', 'r.jsonl'),
    assistant('r1', '2026-12-01T10:11:00.000Z', { input_tokens: 1, output_tokens: 2 }),
  );

  const usage = await runUsage(run, directory);
  const [build1, review, build2] = usage.stages;
  assert.deepEqual(build1!.main, {
    input: 10,
    output: 50,
    cacheRead: 1000,
    cacheWrite: 200,
    total: 1260,
    requests: 1,
  });
  assert.equal(build1!.subagents.total, 130);
  assert.equal(build1!.subagents.requests, 2);
  assert.equal(build1!.peakContext, 1210);
  assert.equal(build1!.durationMs, 600_000);
  assert.equal(review!.main.total, 3);
  assert.equal(build2!.main.total, 3010);
  assert.equal(build2!.peakContext, 3004);
  assert.equal(usage.totals.all.total, 1260 + 130 + 3 + 3010);
  assert.equal(usage.totals.peakContext, 3004);
  assert.equal(usage.totals.agentMs, 20 * 60_000);
  assert.equal(usage.totals.wallMs, 20 * 60_000);
  assert.deepEqual(usage.totals.models, ['claude-test']);
});

test('a run without transcripts reports zero usage and an open wall time', async () => {
  const core = new Core(new MemoryRunStore());
  const run = core.update(core.create(issue()).id, (draft) => {
    draft.stages = [
      {
        name: 'classify',
        attempt: 1,
        status: 'running',
        paneId: 'p1',
        summary: '',
        startedAt: '2026-12-01T10:00:00.000Z',
        endedAt: null,
      },
    ];
  });
  const usage = await runUsage(run, await mkdtemp(join(tmpdir(), 'factory-usage-')));
  assert.equal(usage.totals.all.total, 0);
  assert.equal(usage.totals.wallMs, null);
  assert.equal(usage.stages[0]!.durationMs, null);
});
