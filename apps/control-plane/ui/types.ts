export type {
  Attachment,
  Finding,
  FindingCategory,
  Plan,
  Run,
  RunStatus,
  RunSummary,
  StageName,
  StageRecord,
} from '../src/domain.ts';

export interface FactoryInfo {
  repos: string[];
  label: string;
  pollSeconds: number;
  maxRuns: number;
  herdrSession: string;
  providers: string[];
  terminal: boolean;
  lastPollAt: string | null;
  lastError: string | null;
}

export interface Overlap {
  repo: string;
  path: string;
  runIds: string[];
}
