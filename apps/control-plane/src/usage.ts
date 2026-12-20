import { createReadStream } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { createInterface } from 'node:readline';
import type { Run, StageName } from './domain.ts';

/**
 * Token usage, read from the Claude Code transcripts each stage leaves in
 * `<run dir>/agent/<stage>/` (the container links `~/.claude/projects` there). Nothing here
 * estimates: every number is summed from the `usage` the API returned for each request.
 */
export interface TokenUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** All four added together: what the requests processed in total. */
  total: number;
  /** API requests (one per assistant message). */
  requests: number;
}

export interface StageUsage {
  stage: StageName;
  attempt: number;
  /** The stage's own agent. */
  main: TokenUsage;
  /** Subagents it delegated to. */
  subagents: TokenUsage;
  /** The largest prompt the main agent sent in one request: how full its context got. */
  peakContext: number;
  durationMs: number | null;
}

export interface RunUsage {
  runId: string;
  stages: StageUsage[];
  totals: {
    main: TokenUsage;
    subagents: TokenUsage;
    all: TokenUsage;
    /** The largest main-agent context of any stage. */
    peakContext: number;
    /** Sum of stage durations: time agents spent working. */
    agentMs: number;
    /** First stage start to last stage end, including waits between stages. */
    wallMs: number | null;
    models: string[];
  };
}

const empty = (): TokenUsage => ({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  total: 0,
  requests: 0,
});

function add(into: TokenUsage, from: TokenUsage): TokenUsage {
  into.input += from.input;
  into.output += from.output;
  into.cacheRead += from.cacheRead;
  into.cacheWrite += from.cacheWrite;
  into.total += from.total;
  into.requests += from.requests;
  return into;
}

/** One API request as the transcript records it. */
interface Request {
  timestamp: number;
  sidechain: boolean;
  model: string | null;
  usage: TokenUsage;
}

const count = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;

/**
 * Reads one transcript. Claude Code writes an assistant message over several lines (one per
 * content block), each repeating the same usage, so requests are keyed by message ID.
 */
async function readTranscript(path: string, requests: Map<string, Request>): Promise<void> {
  const subagentFile = path.includes(`${sep}subagents${sep}`);
  const lines = createInterface({ input: createReadStream(path), crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.includes('"usage"')) continue;
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (entry.type !== 'assistant') continue;
    const message = entry.message as Record<string, unknown> | undefined;
    const usage = message?.usage as Record<string, unknown> | undefined;
    // Claude Code writes `<synthetic>` messages (errors, interruptions) that were never requests.
    if (!message || !usage || message.model === '<synthetic>') continue;
    const id = `${String(message.id ?? entry.uuid)}:${String(entry.requestId ?? '')}`;
    const input = count(usage.input_tokens);
    const output = count(usage.output_tokens);
    const cacheRead = count(usage.cache_read_input_tokens);
    const cacheWrite = count(usage.cache_creation_input_tokens);
    const previous = requests.get(id);
    // Later lines of the same message can carry the final output count; keep the largest.
    requests.set(id, {
      timestamp: Date.parse(String(entry.timestamp ?? '')) || previous?.timestamp || 0,
      sidechain: subagentFile || entry.isSidechain === true,
      model: typeof message.model === 'string' ? message.model : (previous?.model ?? null),
      usage: {
        input: Math.max(input, previous?.usage.input ?? 0),
        output: Math.max(output, previous?.usage.output ?? 0),
        cacheRead: Math.max(cacheRead, previous?.usage.cacheRead ?? 0),
        cacheWrite: Math.max(cacheWrite, previous?.usage.cacheWrite ?? 0),
        total: 0,
        requests: 1,
      },
    });
  }
}

async function transcripts(directory: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true, recursive: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.jsonl'))
    .map((entry) => join(entry.parentPath, entry.name));
}

const durationOf = (startedAt: string, endedAt: string | null) =>
  endedAt ? Math.max(0, Date.parse(endedAt) - Date.parse(startedAt)) : null;

/** Token usage and time for every stage attempt of a run. */
export async function runUsage(run: Run, runDirectory: string): Promise<RunUsage> {
  const stages: StageUsage[] = run.stages.map((stage) => ({
    stage: stage.name,
    attempt: stage.attempt,
    main: empty(),
    subagents: empty(),
    peakContext: 0,
    durationMs: durationOf(stage.startedAt, stage.endedAt),
  }));
  const models = new Set<string>();
  for (const name of new Set(run.stages.map((stage) => stage.name))) {
    const requests = new Map<string, Request>();
    for (const file of await transcripts(join(runDirectory, 'agent', name)))
      await readTranscript(file, requests);
    // A stage's attempts share one directory (a resumed attempt continues the same file), so
    // each request belongs to the latest attempt that had started when it was made.
    const attempts = stages
      .map((usage, index) => ({ usage, startedAt: Date.parse(run.stages[index]!.startedAt) }))
      .filter(({ usage }) => usage.stage === name)
      .sort((a, b) => a.startedAt - b.startedAt);
    for (const request of requests.values()) {
      const target =
        attempts.findLast(({ startedAt }) => startedAt <= request.timestamp) ?? attempts[0];
      if (!target) continue;
      request.usage.total =
        request.usage.input +
        request.usage.output +
        request.usage.cacheRead +
        request.usage.cacheWrite;
      if (request.model) models.add(request.model);
      if (request.sidechain) add(target.usage.subagents, request.usage);
      else {
        add(target.usage.main, request.usage);
        target.usage.peakContext = Math.max(
          target.usage.peakContext,
          request.usage.input + request.usage.cacheRead + request.usage.cacheWrite,
        );
      }
    }
  }
  const main = stages.reduce((sum, stage) => add(sum, stage.main), empty());
  const subagents = stages.reduce((sum, stage) => add(sum, stage.subagents), empty());
  const starts = run.stages.map((stage) => Date.parse(stage.startedAt));
  const ends = run.stages.map((stage) => (stage.endedAt ? Date.parse(stage.endedAt) : NaN));
  const finished = ends.length > 0 && ends.every(Number.isFinite);
  return {
    runId: run.id,
    stages,
    totals: {
      main,
      subagents,
      all: add(add(empty(), main), subagents),
      peakContext: Math.max(0, ...stages.map((stage) => stage.peakContext)),
      agentMs: stages.reduce((sum, stage) => sum + (stage.durationMs ?? 0), 0),
      wallMs: finished ? Math.max(...ends) - Math.min(...starts) : null,
      models: [...models].sort(),
    },
  };
}
