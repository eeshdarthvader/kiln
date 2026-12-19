import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { sequenceOf, type Run, type StageName } from './domain.ts';
import { reviewRulesSection, type ReviewRule } from './review-rules.ts';

const directory = new URL('../prompts/', import.meta.url);
const read = (name: string) =>
  readFileSync(fileURLToPath(new URL(`${name}.md`, directory)), 'utf8');

export type PromptBuilder = (
  run: Run,
  stage: StageName,
  attempt: number,
  runDirectory: string,
  rules?: ReviewRule[],
) => string;

const ruleStages: StageName[] = ['plan', 'plan-review', 'implement', 'review'];

/** The full first message for a stage: shared rules, the stage's role, then this run's facts. */
export const stagePrompt: PromptBuilder = (run, stage, attempt, runDirectory, rules = []) =>
  [
    read('common').trim(),
    read(stage).trim(),
    ...(ruleStages.includes(stage) && rules.length ? [reviewRulesSection(rules)] : []),
    [
      '## This run',
      '',
      `- Repository: ${run.repo}`,
      `- Stages: ${sequenceOf(run).join(' → ')} (you are \`${stage}\`)`,
      run.ticket
        ? `- Ticket: ${run.ticket.key} in ${run.ticket.provider} (${run.issueUrl}). It is not a GitHub issue: do not write \`Closes #…\`; name the ticket key and link in the pull request description instead.`
        : `- Issue: #${run.issueNumber} (${run.issueUrl})`,
      `- Issue file: ${runDirectory}/issue.md`,
      `- Run directory: ${runDirectory}`,
      `- Repository checkout: ${run.worktreePath}`,
      `- Branch: ${run.branch}`,
      ...(run.prUrl ? [`- Pull request: ${run.prUrl}`] : []),
      `- Base branch: origin/${run.baseBranch}`,
      `- Stage attempt: ${attempt}`,
    ].join('\n'),
  ].join('\n\n') + '\n';

/**
 * The message for a later attempt of a stage that continues its earlier conversation. The agent
 * still has the full instructions from the first attempt; this says only what happened since.
 */
export const resumePrompt: PromptBuilder = (run, stage, attempt, runDirectory) => {
  const previous = run.stages.findLast((record) => record.status !== 'running');
  const why =
    previous?.name === 'review' && previous.status === 'changes_requested'
      ? `The review stage asked for changes: ${previous.summary}\nRead \`${runDirectory}/review.md\` and fix every blocking finding.`
      : previous && previous.name !== stage
        ? `A human sent the work back after ${previous.name}. Read \`${runDirectory}/human-feedback.md\`: it outranks the plan and the reviewer.`
        : `Your previous attempt stopped before it reported a result${previous?.summary ? ` (${previous.summary})` : ''}. Check the branch and the run directory for what is already done, then finish.`;
  return (
    [
      `Attempt ${attempt} of the ${stage} stage. You are continuing your earlier conversation, and its instructions still apply.`,
      why,
      `Recheck the affected behaviour, commit, update \`${runDirectory}/implementation.md\`, then call \`report_status\` with a final status. A note from a human in \`${runDirectory}/human-feedback.md\`, if present, always wins.`,
    ].join('\n\n') + '\n'
  );
};

export const issueFile = (run: Run, body: string) =>
  `# ${run.title}\n\n${run.issueUrl}\n\n${body.trim() || '_The issue has no description._'}\n`;
