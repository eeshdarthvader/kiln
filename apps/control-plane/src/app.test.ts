import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test, type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ChangesService } from './changes.ts';
import { applications } from './app.ts';
import type { Config } from './config.ts';
import { Core } from './core.ts';
import { Pipeline } from './pipeline.ts';
import { parseIssueUrl } from './validation.ts';
import { MemoryRunStore } from './store.ts';
import { FakeGitHub, FakeRuntime, eventually, issue, testConfig } from './testing.ts';
import { runUsage } from './usage.ts';

async function serve(t: TestContext, overrides: Partial<Config> = {}) {
  const config = testConfig(overrides);
  const core = new Core(new MemoryRunStore());
  const runtime = new FakeRuntime(config.home);
  const github = new FakeGitHub();
  const changes = new ChangesService(core, github);
  const pipeline = new Pipeline(core, runtime, github, config, { exitGraceMs: 10, stopDelayMs: 0 });
  let ready = true;
  const apps = applications({
    core,
    config,
    ready: () => ready,
    resolve: async (url) => {
      const { repo, number } = parseIssueUrl(url);
      return github.issue(repo, number);
    },
    submit: (value, options) => pipeline.submit(value, options),
    usage: (id) => runUsage(core.get(id), runtime.runDirectory(id)),
    retry: (id) => pipeline.retry(id),
    cancel: (id) => pipeline.cancel(id),
    approve: (id) => pipeline.approve(id),
    reject: (id, feedback) => pipeline.reject(id, feedback),
    steer: (id, note) => pipeline.steer(id, note),
    tail: (id) => pipeline.tail(id),
    poll: async () => [],
    changes: (id) => changes.changes(id),
    overlaps: () => changes.overlaps(),
    intake: () => ({ lastPollAt: null, lastError: null }),
  });
  await pipeline.start();
  const listen = async (application: typeof apps.app) => {
    const server = application.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  };
  t.after(() => pipeline.stop());
  const api = await listen(apps.app);
  const mcp = await listen(apps.mcp);
  const request = (path: string, init: RequestInit & { token?: string } = {}) =>
    fetch(`${api}${path}`, {
      ...init,
      headers: {
        'content-type': 'application/json',
        ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
      },
    });
  return {
    core,
    runtime,
    github,
    api,
    mcp,
    request,
    setReady: (value: boolean) => (ready = value),
  };
}

async function tools(t: TestContext, url: string) {
  const client = new Client({ name: 'test-agent', version: '0.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url)));
  t.after(() => client.close());
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    const [content] = result.content as Array<{ text: string }>;
    return {
      isError: result.isError === true,
      body: name === 'get_reporting_instructions' ? content!.text : JSON.parse(content!.text),
    };
  };
  return { client, call };
}

test('adding an issue URL starts a run that an agent advances through the reporting MCP', async (t) => {
  const { core, runtime, github, mcp, request } = await serve(t);
  github.add(issue());
  const created = await request('/v1/runs', {
    method: 'POST',
    body: JSON.stringify({ issueUrl: 'https://github.com/acme/widgets/issues/7' }),
  });
  assert.equal(created.status, 202);
  const run = (await created.json()) as { id: string };
  await eventually(() => assert.equal(runtime.started.length, 1));

  const agent = await tools(t, `${mcp}/mcp/runs/${run.id}/stages/classify`);
  assert.deepEqual((await agent.client.listTools()).tools.map((tool) => tool.name).sort(), [
    'create_attachment',
    'get_reporting_instructions',
    'report_status',
  ]);
  assert.match((await agent.call('get_reporting_instructions', {})).body, /report_status/);
  const reported = await agent.call('report_status', {
    operationId: 'op-1',
    report: { status: 'done', summary: 'Ready to build.' },
  });
  assert.equal(reported.isError, false);
  assert.equal(reported.body.stage, 'classify');
  await eventually(() => assert.equal(runtime.last.stage, 'plan'));

  const stale = await agent.call('report_status', {
    operationId: 'op-2',
    report: { status: 'done', summary: 'Again.' },
  });
  assert.equal(stale.isError, true);
  assert.equal(stale.body.error.code, 'RUN_STATE_CONFLICT');

  const detail = (await (await request(`/v1/runs/${run.id}`)).json()) as {
    stages: unknown[];
    status: string;
  };
  assert.equal(detail.status, 'running');
  assert.equal(detail.stages.length, 2);
  const tail = (await (await request(`/v1/runs/${run.id}/tail`)).json()) as {
    stage: string;
    text: string;
  };
  assert.deepEqual(tail, { stage: 'plan', text: `output of ${runtime.last.paneId}` });
  const cancelled = (await (
    await request(`/v1/runs/${run.id}/cancel`, { method: 'POST' })
  ).json()) as { status: string };
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(core.list().length, 1);
});

test('the reporting MCP exposes write tools only on a stage URL of an existing run', async (t) => {
  const { mcp } = await serve(t);
  const general = await tools(t, `${mcp}/mcp`);
  assert.deepEqual(
    (await general.client.listTools()).tools.map((tool) => tool.name),
    ['get_reporting_instructions'],
  );
  const post = (path: string) =>
    fetch(`${mcp}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
  assert.equal((await post('/mcp/runs/missing/stages/plan')).status, 404);
  assert.equal((await fetch(`${mcp}/mcp`)).status, 405);
});

test('bad input, unknown runs and unreadiness return JSON errors', async (t) => {
  const { request, setReady } = await serve(t);
  const bad = await request('/v1/runs', {
    method: 'POST',
    body: JSON.stringify({ issueUrl: 'https://example.com/x' }),
  });
  assert.equal(bad.status, 400);
  assert.equal(((await bad.json()) as { error: { code: string } }).error.code, 'VALIDATION_FAILED');
  assert.equal((await request('/v1/runs/nope')).status, 404);
  assert.equal((await request('/v1/nothing')).status, 404);
  const factory = (await (await request('/v1/factory')).json()) as {
    repos: string[];
    label: string;
  };
  assert.deepEqual([factory.repos, factory.label], [['acme/widgets'], 'factory']);
  setReady(false);
  assert.equal((await request('/readyz')).status, 503);
  assert.equal((await request('/v1/poll', { method: 'POST' })).status, 503);
  assert.equal((await request('/v1/runs')).status, 200);
});

test('with an API token every /v1 route needs it, and health checks do not', async (t) => {
  const { request } = await serve(t, { apiToken: 'test-secret' });
  assert.equal((await request('/v1/runs')).status, 401);
  assert.equal((await request('/v1/runs', { token: 'wrong-secret' })).status, 401);
  assert.equal((await request('/v1/runs', { token: 'test-secret' })).status, 200);
  assert.equal((await request('/healthz')).status, 200);
});

test('the event stream pushes each run change', async (t) => {
  const { core, api } = await serve(t);
  const controller = new AbortController();
  t.after(() => controller.abort());
  const response = await fetch(`${api}/v1/events`, { signal: controller.signal });
  assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let text = '';
  const run = core.create(issue());
  while (!text.includes('event: run')) text += decoder.decode((await reader.read()).value);
  const payload = JSON.parse(/data: (.*)\n/.exec(text)![1]!) as { id: string; plan?: unknown };
  assert.equal(payload.id, run.id);
  assert.equal(payload.plan, undefined, 'events carry summaries only');
});

test('the changes endpoint parses the pull request diff and reports checks', async (t) => {
  const { core, github, request } = await serve(t);
  github.add(issue());
  const created = await request('/v1/runs', {
    method: 'POST',
    body: JSON.stringify({ issueUrl: 'https://github.com/acme/widgets/issues/7' }),
  });
  const run = (await created.json()) as { id: string };
  const empty = (await (await request(`/v1/runs/${run.id}/changes`)).json()) as { source: string };
  assert.equal(empty.source, 'none');

  github.prDiff = 'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-old\n+new\n';
  github.prChecks = [{ name: 'test', state: 'pass' }];
  core.update(run.id, (draft) => void (draft.prUrl = 'https://github.com/acme/widgets/pull/9'));
  const body = (await (await request(`/v1/runs/${run.id}/changes`)).json()) as {
    source: string;
    files: Array<{ path: string; additions: number; deletions: number }>;
    checks: Array<{ name: string; state: string }>;
  };
  assert.equal(body.source, 'pull_request');
  assert.deepEqual(
    body.files.map((file) => [file.path, file.additions, file.deletions]),
    [['a.ts', 1, 1]],
  );
  assert.deepEqual(body.checks, [{ name: 'test', state: 'pass' }]);
  assert.equal((await request('/v1/runs/missing/changes')).status, 404);
});

test('a note is typed into the running agent and recorded; idle runs refuse it', async (t) => {
  const { runtime, github, request } = await serve(t);
  github.add(issue());
  const created = await request('/v1/runs', {
    method: 'POST',
    body: JSON.stringify({ issueUrl: 'https://github.com/acme/widgets/issues/7' }),
  });
  const run = (await created.json()) as { id: string };
  await eventually(() => assert.equal(runtime.started.length, 1));
  const steer = (note: string) =>
    request(`/v1/runs/${run.id}/steer`, { method: 'POST', body: JSON.stringify({ note }) });

  const sent = await steer('Use the\nexisting helper,\tdo not add a new one.');
  assert.equal(sent.status, 200);
  const body = (await sent.json()) as { notes: Array<{ text: string; stage: string }> };
  assert.equal(body.notes[0]!.text, 'Use the existing helper, do not add a new one.');
  assert.equal(body.notes[0]!.stage, 'classify');
  assert.equal(runtime.inputs.length, 1);
  assert.equal(runtime.inputs[0]!.paneId, runtime.last.paneId);
  assert.match(runtime.inputs[0]!.text, /human reviewer.*existing helper, do not add/);
  assert.ok(!runtime.inputs[0]!.text.includes('\n'));

  assert.equal((await steer('   ')).status, 400);
  runtime.alive.delete(runtime.last.paneId);
  assert.equal((await steer('Too late.')).status, 409);
  assert.equal(
    (
      await request('/v1/runs/missing/steer', {
        method: 'POST',
        body: JSON.stringify({ note: 'x' }),
      })
    ).status,
    404,
  );
});

test('findings reported by a review stage are returned by the runs API', async (t) => {
  const { runtime, github, mcp, request, core } = await serve(t);
  github.add(issue());
  const created = await request('/v1/runs', {
    method: 'POST',
    body: JSON.stringify({ issueUrl: 'https://github.com/acme/widgets/issues/7' }),
  });
  const run = (await created.json()) as { id: string };
  await eventually(() => assert.equal(runtime.started.length, 1));
  for (const stage of ['classify', 'plan']) {
    const agent = await tools(t, `${mcp}/mcp/runs/${run.id}/stages/${stage}`);
    await agent.call('report_status', {
      operationId: `op-${stage}`,
      report: { status: 'done', summary: 'ok' },
    });
    await eventually(() =>
      assert.ok(core.get(run.id).stages.some((s) => s.paneId && s.status === 'running')),
    );
  }
  await eventually(() => assert.equal(runtime.last.stage, 'plan-review'));
  const agent = await tools(t, `${mcp}/mcp/runs/${run.id}/stages/plan-review`);
  const rejected = await agent.call('report_status', {
    operationId: 'op-bad',
    report: { status: 'done', summary: 'no', verdict: 'changes_requested' },
  });
  assert.equal(rejected.isError, true);
  assert.match(rejected.body.error.message, /blocking/);
  const finding = {
    category: 'tests',
    blocking: true,
    rule: 'Plans must say how they are tested.',
    paths: ['PLAN.md'],
  };
  const accepted = await agent.call('report_status', {
    operationId: 'op-good',
    report: { status: 'done', summary: 'no', verdict: 'changes_requested', findings: [finding] },
  });
  assert.equal(accepted.isError, false);
  await eventually(async () => {
    const detail = (await (await request(`/v1/runs/${run.id}`)).json()) as {
      stages: { name: string; findings?: unknown[] }[];
    };
    assert.deepEqual(detail.stages.find((s) => s.name === 'plan-review')?.findings, [finding]);
  });
});
