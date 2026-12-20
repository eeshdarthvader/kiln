import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { StageRecord } from '../domain.ts';
import {
  actionable,
  feedbackFile,
  handledIds,
  isEmpty,
  signature,
  type PrFeedback,
} from './feedback.ts';

const feedback = (overrides: Partial<PrFeedback> = {}): PrFeedback => ({
  author: 'factory',
  headSha: 'sha1',
  conflicting: false,
  checks: [{ name: 'Factory Checks', state: 'fail', url: 'https://ci/1' }],
  comments: [
    {
      id: 'review:1',
      kind: 'review',
      author: 'ana',
      body: '',
      createdAt: '2026-01-01T00:00:00Z',
      state: 'APPROVED',
    },
    {
      id: 'review:2',
      kind: 'review',
      author: 'ana',
      body: '',
      createdAt: '2026-01-01T00:00:00Z',
      state: 'CHANGES_REQUESTED',
    },
    {
      id: 'review:3',
      kind: 'review',
      author: 'ana',
      body: '  ',
      createdAt: '2026-01-01T00:00:00Z',
      state: 'COMMENTED',
    },
    {
      id: 'comment:4',
      kind: 'comment',
      author: 'vercel[bot]',
      body: 'Deployed',
      createdAt: '2026-01-01T00:00:00Z',
    },
    {
      id: 'inline:5',
      kind: 'inline',
      author: 'ana',
      body: 'Rename this',
      createdAt: '2026-01-01T00:00:00Z',
      path: 'a.ts',
      line: 3,
    },
  ],
  ...overrides,
});

test('only failing settled checks and real feedback are actionable', () => {
  const work = actionable({ stages: [] }, feedback());
  assert.deepEqual(
    work.failing.map((check) => check.name),
    ['Factory Checks'],
  );
  assert.deepEqual(
    work.comments.map((comment) => comment.id),
    ['review:2', 'inline:5'],
  );
  assert.deepEqual(handledIds(work), ['checks:sha1', 'review:2', 'inline:5']);
  const file = feedbackFile('https://github.com/acme/widgets/pull/8', work);
  assert.match(file, /## Failing checks\n\n- Factory Checks \(https:\/\/ci\/1\)/);
  assert.match(file, /### inline by @ana on `a.ts:3`\n\nRename this/);
});

test('checks still running are not acted on', () => {
  const work = actionable(
    { stages: [] },
    feedback({
      checks: [
        { name: 'lint', state: 'fail' },
        { name: 'test', state: 'pending' },
      ],
      comments: [],
    }),
  );
  assert.ok(isEmpty(work));
});

test('handled feedback and the factory’s own replies are not acted on again', () => {
  const stage: StageRecord = {
    name: 'address',
    attempt: 1,
    status: 'done',
    paneId: null,
    summary: '',
    startedAt: '2026-01-02T00:00:00Z',
    endedAt: '2026-01-02T01:00:00Z',
  };
  const reply = {
    id: 'comment:9',
    kind: 'comment' as const,
    author: 'factory',
    body: 'Done, renamed.',
    createdAt: '2026-01-02T00:30:00Z',
  };
  const later = {
    ...reply,
    id: 'comment:10',
    body: 'Also fix the docs',
    createdAt: '2026-01-03T00:00:00Z',
  };
  const work = actionable(
    { stages: [stage], followUp: { handled: ['checks:sha1', 'review:2', 'inline:5'] } },
    feedback({ comments: [...feedback().comments, reply, later] }),
  );
  assert.deepEqual(work.failing, [], 'the same head commit is not sent twice');
  assert.deepEqual(
    work.comments.map((comment) => comment.id),
    ['comment:10'],
  );
  const next = actionable(
    { stages: [], followUp: { handled: ['checks:sha1'] } },
    feedback({ headSha: 'sha2' }),
  );
  assert.equal(next.failing.length, 1, 'a new head commit that fails again counts');
  assert.notEqual(signature(next), signature(work));
});
