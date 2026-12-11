import type { SqlDatabase } from '../db/driver';
import type { EventHub, StreamEvent } from '../events/eventHub';
import { runGit } from '../git';
import type { Actor } from './actor';
import type { EvidenceService } from './evidenceService';

/** 运行终态事件：这些事件只表示「运行已结束」，自动登记时回读数据库取业务字段。 */
export const RUN_TERMINAL_EVENT_TYPES = [
  'run.succeeded',
  'run.failed',
  'run.cancelled',
  'run.timeout',
  'run.interrupted',
  'run.start_failed',
] as const;

const RUN_TERMINAL_EVENT_SET = new Set<string>(RUN_TERMINAL_EVENT_TYPES);

/** 自动登记订阅的完整事件集合：运行终态 + 合并完成。 */
export const EVIDENCE_AUTO_REGISTRAR_EVENT_TYPES = [...RUN_TERMINAL_EVENT_TYPES, 'worktree.merged'] as const;

const AUTO_ACTOR: Actor = { type: 'SYSTEM', id: 'evidence-auto-registrar', name: '存证自动登记' };

type SourceType = 'run_terminal' | 'merge_succeeded' | 'approval_decided';
type EvidenceKind = '代码Diff' | '运行报告' | '审批记录';
type RegistrationOutcome = 'created' | 'replayed' | 'skipped';

export interface MergeDiffInput {
  repoPath: string;
  baseCommit: string;
  headCommit: string;
}

export type MergeDiffReader = (input: MergeDiffInput) => Promise<string>;

/** 默认用项目主仓库生成 base..head 的真实 patch；测试可注入纯函数，避免依赖 git。 */
export async function readMergeDiff(input: MergeDiffInput): Promise<string> {
  const result = await runGit(
    ['diff', '--no-color', '--no-ext-diff', '--binary', `${input.baseCommit}..${input.headCommit}`],
    { cwd: input.repoPath, timeoutMs: 60_000 }
  );
  return result.stdout;
}

export interface EvidenceAutoRegistrarOptions {
  db: SqlDatabase;
  hub: Pick<EventHub, 'subscribe'>;
  evidence: Pick<EvidenceService, 'create'>;
  diffReader?: MergeDiffReader;
  now?: () => number;
  setTimeoutFn?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutFn?: (timer: ReturnType<typeof setTimeout>) => void;
}

export interface EvidenceAutoRegistrar {
  start(): void;
  stop(): void;
  /** mergeService 成功合并后的回调入口；只入队 mergeId，不读库、不写库。 */
  onMergeSucceeded(mergeId: string): void;
  /** 立即处理排队事件（测试或关闭前用）；返回处理的队列条数。 */
  flush(): Promise<number>;
  readonly running: boolean;
}

interface RunRow {
  id: string;
  task_id: string;
  goal_id: string | null;
  status: string;
  outcome: string | null;
  failure_reason: string | null;
  commit_ref: string;
  exit_code: number | null;
  model: string | null;
  total_tokens: number | null;
  duration_ms: number | null;
  started_at: string | null;
  ended_at: string | null;
}

interface MergeRow {
  id: string;
  task_id: string;
  approval_id: string | null;
  status: string;
  merge_commit: string | null;
  expected_target_head: string | null;
}

interface WorktreeRow {
  id: string;
  task_id: string;
}

interface ApprovalRow {
  id: string;
  goal_id: string | null;
  task_id: string | null;
  run_id: string | null;
  title: string;
  type: string;
  requester_actor_type: string;
  requester_id: string;
  requester_name: string;
  status: string;
  action_kind: string | null;
  action_summary: string;
  commit_hash: string;
  revision: number;
  decision_comment: string | null;
  decided_by: string | null;
  decided_at: string | null;
}

interface RegistrationInput {
  sourceType: SourceType;
  sourceId: string;
  evidenceKind: EvidenceKind;
  name: string;
  taskId: string;
  runId: string;
  content: string;
}

type QueueItem =
  | { kind: 'run'; runId: string }
  | { kind: 'worktree'; worktreeId: string }
  | { kind: 'merge'; mergeId: string };

function queueKey(item: QueueItem): string {
  if (item.kind === 'run') return `run:${item.runId}`;
  if (item.kind === 'merge') return `merge:${item.mergeId}`;
  return `worktree:${item.worktreeId}`;
}

const RUN_COLUMNS =
  'id, task_id, goal_id, status, outcome, failure_reason, commit_ref, exit_code, model, total_tokens, duration_ms, started_at, ended_at';

class EvidenceAutoRegistrarImpl implements EvidenceAutoRegistrar {
  private readonly db: SqlDatabase;
  private readonly hub: Pick<EventHub, 'subscribe'>;
  private readonly evidence: Pick<EvidenceService, 'create'>;
  private readonly diffReader: MergeDiffReader;
  private readonly now: () => number;
  private readonly setTimeoutFn: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  private readonly clearTimeoutFn: (timer: ReturnType<typeof setTimeout>) => void;

  private unsubscribe: (() => void) | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private queue: QueueItem[] = [];
  private pendingKeys = new Set<string>();
  private stopped = true;
  private processing = false;
  private generation = 0;

  constructor(options: EvidenceAutoRegistrarOptions) {
    this.db = options.db;
    this.hub = options.hub;
    this.evidence = options.evidence;
    this.diffReader = options.diffReader ?? readMergeDiff;
    this.now = options.now ?? Date.now;
    this.setTimeoutFn = options.setTimeoutFn ?? setTimeout;
    this.clearTimeoutFn = options.clearTimeoutFn ?? clearTimeout;
  }

  get running(): boolean {
    return this.unsubscribe !== null;
  }

  start(): void {
    if (this.unsubscribe) return;
    this.stopped = false;
    this.unsubscribe = this.hub.subscribe((event) => this.onEvent(event));
  }

  stop(): void {
    this.stopped = true;
    this.generation += 1;
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.timer !== null) {
      this.clearTimeoutFn(this.timer);
      this.timer = null;
    }
    this.queue = [];
    this.pendingKeys.clear();
  }

  onMergeSucceeded(mergeId: string): void {
    this.enqueue({ kind: 'merge', mergeId });
  }

  async flush(): Promise<number> {
    if (this.stopped) return 0;
    if (this.timer !== null) {
      this.clearTimeoutFn(this.timer);
      this.timer = null;
    }
    const generation = this.generation;
    this.processing = true;
    let processed = 0;
    try {
      while (this.queue.length > 0) {
        const item = this.queue.shift()!;
        this.pendingKeys.delete(queueKey(item));
        if (this.stopped || generation !== this.generation) break;
        try {
          await this.handle(item);
          processed += 1;
        } catch (err) {
          console.error('[NexusAgent evidence] 自动登记失败', (err as Error).message);
        }
      }
    } finally {
      this.processing = false;
      if (!this.stopped && generation === this.generation && this.queue.length > 0) this.schedule();
    }
    return processed;
  }

  private onEvent(event: StreamEvent): void {
    if (this.stopped) return;
    if (event.aggregateType === 'run' && RUN_TERMINAL_EVENT_SET.has(event.eventType)) {
      this.enqueue({ kind: 'run', runId: event.aggregateId });
      return;
    }
    if (event.aggregateType === 'worktree' && event.eventType === 'worktree.merged') {
      this.enqueue({ kind: 'worktree', worktreeId: event.aggregateId });
    }
  }

  private enqueue(item: QueueItem): void {
    if (this.stopped) return;
    const key = queueKey(item);
    if (this.pendingKeys.has(key)) return;
    this.pendingKeys.add(key);
    this.queue.push(item);
    this.schedule();
  }

  private schedule(): void {
    if (this.stopped || this.timer !== null || this.processing) return;
    this.timer = this.setTimeoutFn(() => {
      this.timer = null;
      void this.flush();
    }, 0);
  }

  private async handle(item: QueueItem): Promise<void> {
    if (this.stopped) return;
    if (item.kind === 'run') {
      this.handleRunTerminal(item.runId);
      return;
    }
    if (item.kind === 'worktree') {
      await this.handleWorktreeMerged(item.worktreeId);
      return;
    }
    await this.handleMerge(item.mergeId);
  }

  private handleRunTerminal(runId: string): void {
    const run = this.db.prepare(`SELECT ${RUN_COLUMNS} FROM runs WHERE id = ?`).get<RunRow>(runId);
    if (!run || (run.status !== '已完成' && run.status !== '已终止')) return;
    this.registerRunReport(run);
  }

  private async handleWorktreeMerged(worktreeId: string): Promise<void> {
    const worktree = this.db
      .prepare('SELECT id, task_id FROM worktrees WHERE id = ?')
      .get<WorktreeRow>(worktreeId);
    if (!worktree) return;
    const merge = this.db
      .prepare(
        "SELECT id FROM merges WHERE task_id = ? AND status = 'succeeded' ORDER BY finished_at DESC, id DESC LIMIT 1"
      )
      .get<{ id: string }>(worktree.task_id);
    if (!merge) return;
    await this.handleMerge(merge.id);
  }

  private async handleMerge(mergeId: string): Promise<void> {
    const merge = this.db
      .prepare(
        'SELECT id, task_id, approval_id, status, merge_commit, expected_target_head FROM merges WHERE id = ?'
      )
      .get<MergeRow>(mergeId);
    if (!merge || merge.status !== 'succeeded' || !merge.merge_commit) return;

    const run = this.latestSucceededRun(merge.task_id);
    if (!run) return;
    this.registerRunReport(run);

    const scope = this.db
      .prepare(
        `SELECT p.directory_path
         FROM tasks t
         LEFT JOIN goals g ON g.id = t.goal_id
         LEFT JOIN projects p ON p.id = g.project_id
         WHERE t.id = ?`
      )
      .get<{ directory_path: string | null }>(merge.task_id);
    if (scope?.directory_path && merge.expected_target_head) {
      const diff = await this.diffReader({
        repoPath: scope.directory_path,
        baseCommit: merge.expected_target_head,
        headCommit: merge.merge_commit,
      });
      if (!this.stopped) {
        this.register({
          sourceType: 'merge_succeeded',
          sourceId: merge.id,
          evidenceKind: '代码Diff',
          name: `merge-${merge.id}-diff.patch`,
          taskId: merge.task_id,
          runId: run.id,
          content: diff,
        });
      }
    }

    if (this.stopped) return;
    if (merge.approval_id) this.registerApproval(merge.approval_id);
  }

  private registerRunReport(run: RunRow): RegistrationOutcome {
    const content = JSON.stringify(
      {
        kind: 'run-report',
        generatedAt: this.isoNow(),
        runId: run.id,
        taskId: run.task_id,
        goalId: run.goal_id,
        status: run.status,
        outcome: run.outcome,
        failureReason: run.failure_reason,
        exitCode: run.exit_code === null ? null : Number(run.exit_code),
        model: run.model,
        totalTokens: run.total_tokens === null ? null : Number(run.total_tokens),
        durationMs: run.duration_ms === null ? null : Number(run.duration_ms),
        commit: run.commit_ref,
        startedAt: run.started_at,
        endedAt: run.ended_at,
        rawOutput: `runs/${run.id}/stdout.jsonl`,
      },
      null,
      2
    );
    return this.register({
      sourceType: 'run_terminal',
      sourceId: run.id,
      evidenceKind: '运行报告',
      name: `run-${run.id}-report.json`,
      taskId: run.task_id,
      runId: run.id,
      content,
    });
  }

  private registerApproval(approvalId: string): RegistrationOutcome {
    const approval = this.db
      .prepare(
        `SELECT id, goal_id, task_id, run_id, title, type, requester_actor_type, requester_id, requester_name,
                status, action_kind, action_summary, commit_hash, revision, decision_comment, decided_by, decided_at
         FROM approvals WHERE id = ?`
      )
      .get<ApprovalRow>(approvalId);
    if (!approval || approval.status === '待审批' || !approval.task_id) return 'skipped';

    const run = approval.run_id
      ? this.db.prepare(`SELECT ${RUN_COLUMNS} FROM runs WHERE id = ?`).get<RunRow>(approval.run_id)
      : this.latestSucceededRun(approval.task_id);
    if (!run) return 'skipped';

    const merge = this.db
      .prepare('SELECT id FROM merges WHERE approval_id = ? ORDER BY created_at DESC, id DESC LIMIT 1')
      .get<{ id: string }>(approval.id);
    const content = JSON.stringify(
      {
        kind: 'approval-record',
        generatedAt: this.isoNow(),
        approvalId: approval.id,
        mergeId: merge?.id ?? null,
        taskId: approval.task_id,
        goalId: approval.goal_id,
        title: approval.title,
        type: approval.type,
        actionKind: approval.action_kind,
        actionSummary: approval.action_summary,
        status: approval.status,
        revision: Number(approval.revision),
        requester: {
          actorType: approval.requester_actor_type,
          id: approval.requester_id,
          name: approval.requester_name,
        },
        decidedBy: approval.decided_by,
        decidedAt: approval.decided_at,
        decisionComment: approval.decision_comment,
        commitHash: approval.commit_hash,
      },
      null,
      2
    );
    return this.register({
      sourceType: 'approval_decided',
      sourceId: `${approval.id}:r${approval.revision}`,
      evidenceKind: '审批记录',
      name: `approval-${approval.id}-r${approval.revision}.json`,
      taskId: approval.task_id,
      runId: run.id,
      content,
    });
  }

  private latestSucceededRun(taskId: string): RunRow | undefined {
    return this.db
      .prepare(
        `SELECT ${RUN_COLUMNS} FROM runs
         WHERE task_id = ? AND outcome = 'succeeded'
         ORDER BY COALESCE(ended_at, started_at, queued_at) DESC, id DESC LIMIT 1`
      )
      .get<RunRow>(taskId);
  }

  private register(input: RegistrationInput): RegistrationOutcome {
    if (this.stopped) return 'skipped';
    const existing = this.db
      .prepare(
        `SELECT evidence_id FROM evidence_auto_registrations
         WHERE source_type = ? AND source_id = ? AND evidence_kind = ?`
      )
      .get<{ evidence_id: string }>(input.sourceType, input.sourceId, input.evidenceKind);
    if (existing) return 'replayed';

    const created = this.evidence.create(
      {
        taskId: input.taskId,
        runId: input.runId,
        name: input.name,
        type: input.evidenceKind,
        content: input.content,
      },
      AUTO_ACTOR
    );
    this.db
      .prepare(
        `INSERT OR IGNORE INTO evidence_auto_registrations
          (source_type, source_id, evidence_kind, evidence_id, task_id, run_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.sourceType,
        input.sourceId,
        input.evidenceKind,
        created.dto.id,
        input.taskId,
        input.runId,
        this.isoNow()
      );
    return created.replayed ? 'replayed' : 'created';
  }

  private isoNow(): string {
    return new Date(this.now()).toISOString();
  }
}

export function createEvidenceAutoRegistrar(options: EvidenceAutoRegistrarOptions): EvidenceAutoRegistrar {
  return new EvidenceAutoRegistrarImpl(options);
}
