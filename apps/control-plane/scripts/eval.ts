// Grades pipeline modes against each other on a suite of real issues. It opens each case as an
// issue in a sandbox repository, submits it to a running factory once per mode, waits for the
// run, runs the case's hidden checks on the branch, and writes results.json and report.md.
//
//   node scripts/eval.ts --suite evals/suite.json [--url http://127.0.0.1:3775] [--out dir]
//                        [--grader-image localhost/factory-agent:latest] [--cleanup]
//   node scripts/eval.ts --report evals/results/<stamp>/results.json   # re-render only
//
// FACTORY_API_TOKEN is sent as the bearer token when set. See evals/README.md.
import { execFile, spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import type { PipelineMode, Run } from '../src/domain.ts';
import { renderReport, verdict, type Suite, type Trial } from '../src/evals/grade.ts';
import { runSuite, type EvalHost, type FactoryApi } from '../src/evals/harness.ts';
import { parseSuite } from '../src/evals/suite.ts';
import type { RunUsage } from '../src/usage.ts';

const exec = promisify(execFile);
const { values } = parseArgs({
  options: {
    suite: { type: 'string' },
    report: { type: 'string' },
    url: { type: 'string', default: process.env.FACTORY_URL ?? 'http://127.0.0.1:3775' },
    out: { type: 'string' },
    tag: { type: 'string', default: 'kiln-eval' },
    'grader-image': { type: 'string' },
    cleanup: { type: 'boolean', default: false },
  },
});

async function write(directory: string, suite: Suite, trials: Trial[]) {
  const [baseline, candidate] = suite.modes ?? (['staged', 'build'] as PipelineMode[]);
  const result = verdict(suite, trials, baseline!, candidate!);
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, 'results.json'),
    `${JSON.stringify({ suite, trials, verdict: result }, null, 2)}\n`,
  );
  await writeFile(join(directory, 'report.md'), renderReport(suite, trials, result));
  console.log(`\nGrade ${result.grade}. Report: ${join(directory, 'report.md')}`);
  for (const reason of result.reasons) console.log(`- ${reason}`);
}

if (values.report) {
  const saved = JSON.parse(await readFile(values.report, 'utf8')) as {
    suite: Suite;
    trials: Trial[];
  };
  await write(dirname(resolve(values.report)), parseSuite(saved.suite), saved.trials);
  process.exit(0);
}
if (!values.suite) {
  console.error('Pass --suite <file> to run a suite, or --report <results.json> to re-render one.');
  process.exit(2);
}

const suitePath = resolve(values.suite);
const suite = parseSuite(JSON.parse(await readFile(suitePath, 'utf8')));
const base = values.url!.replace(/\/$/, '');
const token = process.env.FACTORY_API_TOKEN;

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text.slice(0, 300)}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

const api: FactoryApi = {
  submit: (issueUrl, pipeline) => call<Run>('POST', '/v1/runs', { issueUrl, pipeline }),
  run: (id) => call<Run>('GET', `/v1/runs/${id}`),
  usage: (id) => call<RunUsage>('GET', `/v1/runs/${id}/usage`),
  approve: async (id) => void (await call('POST', `/v1/runs/${id}/approve`)),
  reject: async (id, feedback) => void (await call('POST', `/v1/runs/${id}/reject`, { feedback })),
  cancel: async (id) => void (await call('POST', `/v1/runs/${id}/cancel`)),
};

/** Runs a command, returning its exit status and combined output instead of throwing. */
function run(
  command: string,
  args: string[],
  options: { cwd?: string; timeoutMs: number },
): Promise<{ code: number | null; output: string }> {
  return new Promise((done) => {
    const child = spawn(command, args, { cwd: options.cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    const collect = (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-20_000);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    const timer = setTimeout(() => {
      output += '\n[grader timed out]';
      child.kill('SIGKILL');
    }, options.timeoutMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      done({ code, output });
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      done({ code: null, output: `${output}\n${error.message}` });
    });
  });
}

const graderImage = values['grader-image'];
if (!graderImage)
  console.warn(
    'No --grader-image: hidden checks run on this machine against agent-written code. Pass the agent image to run them in a container.',
  );

const host: EvalHost = {
  async createIssue(repo, title, body) {
    const { stdout } = await exec('gh', [
      'issue',
      'create',
      '--repo',
      repo,
      '--title',
      title,
      '--body',
      body,
    ]);
    const url = stdout.trim().split('\n').at(-1)!;
    if (!/^https:\/\/github\.com\/.+\/issues\/\d+$/.test(url))
      throw new Error(`gh did not return an issue URL: ${stdout}`);
    return url;
  },
  async grade(repo, branch, grader) {
    const directory = await mkdtemp(join(tmpdir(), 'kiln-grade-'));
    try {
      const checkout = join(directory, 'repo');
      const cloned = await run(
        'gh',
        ['repo', 'clone', repo, checkout, '--', '--quiet', '--depth', '1', '--branch', branch],
        { timeoutMs: 300_000 },
      );
      if (cloned.code !== 0) return { passed: false, output: `clone failed:\n${cloned.output}` };
      if (grader.files)
        await cp(resolve(dirname(suitePath), grader.files), checkout, {
          recursive: true,
          force: true,
        });
      const timeoutMs = (grader.timeoutMinutes ?? 15) * 60_000;
      const result = graderImage
        ? await run(
            'docker',
            [
              'run',
              '--rm',
              '--entrypoint',
              'bash',
              '-v',
              `${checkout}:/work`,
              '-w',
              '/work',
              graderImage,
              '-lc',
              grader.command,
            ],
            { timeoutMs },
          )
        : await run('bash', ['-lc', grader.command], { cwd: checkout, timeoutMs });
      return { passed: result.code === 0, output: result.output };
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
  async cleanup(repo, issueUrl, prUrl) {
    if (prUrl) await exec('gh', ['pr', 'close', prUrl, '--repo', repo, '--delete-branch']);
    await exec('gh', ['issue', 'close', issueUrl, '--repo', repo]);
  },
};

const out =
  values.out ?? join(dirname(suitePath), 'results', new Date().toISOString().replace(/[:.]/g, '-'));
const modes = suite.modes ?? ['staged', 'build'];
console.log(
  `Running ${suite.cases.length} cases × ${modes.length} modes × ${suite.trials ?? 1} trials against ${base}.`,
);
const trials = await runSuite(suite, {
  api,
  host,
  tag: values.tag!,
  cleanup: values.cleanup!,
  log: (line) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${line}`),
});
await write(out, suite, trials);
