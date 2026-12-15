import type { AgentRun, ExecutorConfig, NotificationItem, ProjectItem } from '../../src/types/platform';
import { createInitialCustomModelVendors, INITIAL_EXECUTORS } from '../../src/data/agentCatalog';
import type { DemoStore } from '../services/demoStore';
import type { SqlDatabase } from './driver';

const SEED_TIME = '2026-10-10T00:00:00.000Z';
const TERMINAL_RUN_STATUSES = new Set<AgentRun['status']>(['已完成', '已终止']);

function stampOf(human: string): string {
  const m = /^(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(human);
  if (!m) return SEED_TIME;
  return new Date(Date.UTC(2026, Number(m[1]) - 1, Number(m[2]), Number(m[3]), Number(m[4]))).toISOString();
}

function durationMsOf(text: string): number | null {
  const m = /^(?:(\d+)m)?(?:(\d+)s)?$/.exec(text.trim());
  if (!m || (m[1] === undefined && m[2] === undefined)) return null;
  return (Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0)) * 1000;
}

function tokensOf(text: string): number | null {
  const m = /^([\d.]+)([KM])?$/.exec(text.trim());
  if (!m) return null;
  const multiplier = m[2] === 'M' ? 1_000_000 : m[2] === 'K' ? 1_000 : 1;
  return Math.round(Number(m[1]) * multiplier);
}

function costOf(text: string): number | null {
  const m = /([\d.]+)/.exec(text);
  return m ? Number(m[1]) : null;
}

export function upsertDemoProject(db: SqlDatabase, p: ProjectItem) {
  if (db.prepare('SELECT 1 FROM projects WHERE id = ?').get(p.id)) return;
  db.prepare(
    `INSERT INTO projects (id, name, directory_path, is_git, branch, commit_ref, candidate_branch, candidate_commit, status, version, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
  ).run(p.id, p.name, p.directory_path || p.directory, p.isGit === false ? 0 : 1, p.branch, p.commit, p.candidateBranch, p.candidateCommit, p.status, SEED_TIME, SEED_TIME);
}

function seedDemoProjects(db: SqlDatabase, projects: ProjectItem[]): void {
  for (const p of projects) upsertDemoProject(db, p);
}

function seedDemoGoals(db: SqlDatabase, store: DemoStore): Map<string, string> {
  const taskGoal = new Map<string, string>();
  for (const c of store.conversations) {
    db.prepare(
      `INSERT INTO goals (id, project_id, title, prompt, division_mode, provider_id, model, mode, primary_agent_id, thread_status,
         goal_kind, goal_auto_classified, split_suggestion_dismissed, pinned, version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
    ).run(
      c.id, c.projectId, c.title, c.title, c.goalKind === 'collab' ? 'collab' : 'single', c.primaryAgentId,
      c.mode, c.primaryAgentId, c.threadStatus ?? 'idle', c.goalKind ?? 'single', c.goalAutoClassified ? 1 : 0,
      c.splitSuggestionDismissed ? 1 : 0, c.pinned ? 1 : 0, SEED_TIME, SEED_TIME
    );
    c.messages.forEach((m, i) =>
      db.prepare('INSERT INTO goal_messages (id, goal_id, seq, sender_type, message_json, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
        `${c.id}:${m.id}`, c.id, i + 1, m.senderType, JSON.stringify(m), SEED_TIME
      )
    );
    for (const tid of c.goalTaskIds ?? []) taskGoal.set(tid, c.id);
  }
  return taskGoal;
}

function seedDemoTasks(db: SqlDatabase, store: DemoStore, taskGoal: Map<string, string>): void {
  store.tasks.forEach((t, i) => {
    const goalId = taskGoal.get(t.id) ?? null;
    const blockKind = t.status === '已阻塞' ? 'dependency' : null;
    const blockDetail = t.status === '已阻塞' ? t.notes || t.description || null : null;
    const display = { startedAt: t.startedAt, duration: t.duration, fileCount: t.fileCount, primaryFile: t.primaryFile, additions: t.additions, deletions: t.deletions };
    db.prepare(
      `INSERT INTO tasks (id, goal_id, project_id, number, title, description, status, owner_id, owner_name, upstream_name, branch, progress,
         dependencies_json, parallel_group, latest_commit_hash, latest_commit_msg, latest_commit_time, next_step, notes, block_kind, block_detail, display_json, version,
         started_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, ?, ?)`
    ).run(
      t.id, goalId, goalId ? store.conversations.find((c) => c.id === goalId)?.projectId : null, t.number, t.title, t.description, t.status,
      t.ownerId, t.ownerName, t.upstreamName ?? null, t.branch, t.progress, JSON.stringify(t.dependencies), t.parallelGroup ?? null,
      t.latestCommitHash, t.latestCommitMsg, t.latestCommitTime, t.nextStep, t.notes, blockKind, blockDetail, JSON.stringify(display),
      new Date(Date.parse(SEED_TIME) + i).toISOString(), SEED_TIME
    );
  });
}

function seedDemoEvidence(db: SqlDatabase, store: DemoStore, taskGoal: Map<string, string>): void {
  store.evidenceFiles.forEach((e, i) => {
    const at = new Date(Date.parse(SEED_TIME) + i).toISOString();
    const goalId = taskGoal.get(e.taskId) ?? null;
    const display = {
      size: e.size, dimensions: e.dimensions, taskGroup: e.taskGroup, taskGroupCompleteness: e.taskGroupCompleteness,
      taskTitle: e.taskTitle, additions: e.additions, deletions: e.deletions, fileCount: e.fileCount, previewContent: e.previewContent,
    };
    if (!db.prepare('SELECT 1 FROM tasks WHERE id = ?').get(e.taskId)) return; // 种子里不对应任务的存证跳过
    // 演示存证没有正文，content 为 NULL：服务端无法重新校验哈希，因此不能被核验为“已核验”
    db.prepare(
      `INSERT INTO evidence (id, task_id, goal_id, run_id, name, type, status, branch, commit_ref, sha256, size_bytes, content,
         submitter_actor_type, submitter_id, submitter_name, display_json, chain_json, version, created_at, updated_at)
       VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, NULL, NULL, 'AGENT', ?, ?, ?, ?, 1, ?, ?)`
    ).run(e.id, e.taskId, goalId, e.name, e.type, e.status, e.branch, e.commit, e.hash, e.submitter, e.submitter,
      JSON.stringify(display), JSON.stringify(e.chain), at, at);
  });
}

function seedDemoApprovals(db: SqlDatabase, store: DemoStore): void {
  store.approvals.forEach((a, i) => {
    const at = new Date(Date.parse(SEED_TIME) + i).toISOString();
    db.prepare(
      `INSERT INTO approvals (id, goal_id, task_id, title, type, requester_actor_type, requester_id, requester_name, project_name, status,
         action_summary, impacts_json, evidence_summary_json, reason, validity_note, commit_hash, revision, version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'AGENT', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?)`
    ).run(
      a.id, a.goalId ?? null, a.taskId ?? null, a.title, a.type, a.requester, a.requester, a.project, a.status, a.actionSummary,
      JSON.stringify(a.impacts), JSON.stringify(a.evidenceSummary), a.reason, a.validityNote, a.commitHash, at, at
    );
  });
}

function seedDemoNotifications(db: SqlDatabase, notifications: NotificationItem[]): void {
  for (const n of notifications) {
    const at = stampOf(n.timestamp);
    db.prepare(
      `INSERT INTO notifications (id, kind, title, body, ref_type, ref_id, goal_id, read_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`
    ).run(n.id, n.category, n.title, n.description, n.targetModule, n.targetSubId ?? null, n.unread ? null : at, at);
  }
}

function seedDemoExecutors(db: SqlDatabase, executors: ExecutorConfig[]): void {
  for (const e of executors) {
    db.prepare(
      `INSERT INTO executors (id, name, provider_id, model, role_tag, permission, vendor_id, version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
    ).run(e.id, e.name, e.providerId, e.model, e.roleTag, e.permission, e.vendorId ?? null, SEED_TIME, SEED_TIME);
  }
}

function seedDemoModelVendors(db: SqlDatabase, vendors: ReturnType<typeof createInitialCustomModelVendors>): void {
  for (const v of vendors) {
    db.prepare(
      `INSERT INTO model_vendors (id, name, protocol, base_url, models_json, requires_key, api_key_last4, preset, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      v.id, v.name, v.protocol, v.baseUrl, JSON.stringify(v.models), v.requiresKey ? 1 : 0,
      v.apiKeyLast4 ?? null, v.preset ? 1 : 0, SEED_TIME, SEED_TIME
    );
  }
}

function seedDemoRuns(db: SqlDatabase, store: DemoStore, taskGoal: Map<string, string>): void {
  for (const run of store.runs) {
    // 只写入终态运行：非终态种子没有对应 activeSession，会被会话/steer 当成可执行运行。
    if (!TERMINAL_RUN_STATUSES.has(run.status)) continue;
    const task = store.tasks.find((t) => t.id === run.taskId);
    const executor = INITIAL_EXECUTORS.find((e) => e.id === run.agentId);
    const startedAt = stampOf(run.startedAt);
    const durationMs = durationMsOf(run.duration);
    const endedAt = durationMs === null ? null : new Date(Date.parse(startedAt) + durationMs).toISOString();
    db.prepare(
      `INSERT INTO runs (id, task_id, goal_id, executor_id, adapter_id, status, outcome, commit_ref, priority, model,
         total_tokens, duration_ms, cost_rmb, queued_at, started_at, ended_at, version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
    ).run(
      run.id, run.taskId, taskGoal.get(run.taskId) ?? null, run.agentId, executor?.providerId ?? run.agentId,
      run.status, run.status === '已完成' ? 'succeeded' : 'cancelled',
      task?.latestCommitHash ?? 'HEAD', run.model, tokensOf(run.tokens), durationMs, costOf(run.cost),
      startedAt, startedAt, endedAt, endedAt ?? startedAt, endedAt ?? startedAt
    );
  }
}

/**
 * demo 模式：把内存种子数据按表灌入 ':memory:' SQLite，让 demo 与 real 走同一套领域服务与状态机。
 * 只在 demo 模式调用；real 模式的数据库文件绝不写入演示数据。
 */
export function seedDemoDatabase(db: SqlDatabase, store: DemoStore) {
  db.transaction(() => {
    seedDemoProjects(db, store.projects);
    const taskGoal = seedDemoGoals(db, store);
    seedDemoTasks(db, store, taskGoal);
    seedDemoEvidence(db, store, taskGoal);
    seedDemoApprovals(db, store);
    seedDemoNotifications(db, store.notifications);
    seedDemoExecutors(db, INITIAL_EXECUTORS);
    seedDemoModelVendors(db, createInitialCustomModelVendors());
    seedDemoRuns(db, store, taskGoal);
  });
}
