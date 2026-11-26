import type { SqlDatabase } from './driver';
import type { ProjectItem } from '../../src/types/platform';
import type { DemoStore } from '../services/demoStore';

const SEED_TIME = '2026-10-10T00:00:00.000Z';

export function upsertDemoProject(db: SqlDatabase, p: ProjectItem) {
  if (db.prepare('SELECT 1 FROM projects WHERE id = ?').get(p.id)) return;
  db.prepare(
    `INSERT INTO projects (id, name, directory_path, is_git, branch, commit_ref, candidate_branch, candidate_commit, status, version, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
  ).run(p.id, p.name, p.directory_path || p.directory, p.isGit === false ? 0 : 1, p.branch, p.commit, p.candidateBranch, p.candidateCommit, p.status, SEED_TIME, SEED_TIME);
}

/**
 * demo 模式：把内存种子数据灌入 ':memory:' SQLite，让 demo 与 real 走同一套领域服务与状态机。
 * 只在 demo 模式调用；real 模式的数据库文件绝不写入演示数据。
 */
export function seedDemoDatabase(db: SqlDatabase, store: DemoStore) {
  db.transaction(() => {
    for (const p of store.projects) upsertDemoProject(db, p);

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

    store.tasks.forEach((t, i) => {
      const goalId = taskGoal.get(t.id) ?? null;
      const display = { startedAt: t.startedAt, duration: t.duration, fileCount: t.fileCount, primaryFile: t.primaryFile, additions: t.additions, deletions: t.deletions };
      db.prepare(
        `INSERT INTO tasks (id, goal_id, project_id, number, title, description, status, owner_id, owner_name, upstream_name, branch, progress,
           dependencies_json, parallel_group, latest_commit_hash, latest_commit_msg, latest_commit_time, next_step, notes, display_json, version,
           started_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, ?, ?)`
      ).run(
        t.id, goalId, goalId ? store.conversations.find((c) => c.id === goalId)?.projectId : null, t.number, t.title, t.description, t.status,
        t.ownerId, t.ownerName, t.upstreamName ?? null, t.branch, t.progress, JSON.stringify(t.dependencies), t.parallelGroup ?? null,
        t.latestCommitHash, t.latestCommitMsg, t.latestCommitTime, t.nextStep, t.notes, JSON.stringify(display),
        new Date(Date.parse(SEED_TIME) + i).toISOString(), SEED_TIME
      );
    });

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
  });
}
