import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { execFileSync } from 'child_process';
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import type { SqlDatabase } from '../server/db/driver';
import { createApp, attachErrorHandler, stopRuntimeServices } from '../server/app';
import { loadServerConfig } from '../server/config';
import { openDatabase } from '../server/db/driver';
import { runMigrations } from '../server/db/migrate';
import type { FakeScript } from '../server/agents/fakeAgentAdapter';

const TOKEN = 'e2e-token-placeholder';
const H = { 'x-nexus-local-token': TOKEN };
const CHAT_CAPABILITIES = {
  processTreeKill: true,
  worktreeCompatible: true,
  approvalControl: true,
  resume: true,
};

type ApiCtx = { request: APIRequestContext; base: string };

interface ChatServer {
  base: string;
  db: SqlDatabase;
  close: () => Promise<void>;
}

async function api(ctx: ApiCtx, method: string, url: string, data?: unknown) {
  const res = await ctx.request.fetch(`${ctx.base}${url}`, { method, headers: H, data });
  const body = await res.json();
  expect(body.code, `${method} ${url} → ${JSON.stringify(body)}`).toBe(0);
  return body.data;
}

function initGitRepo(dir: string): void {
  execFileSync('git', ['init', '--quiet', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'RM-1F E2E'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'rm1f@example.invalid'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'commit', '--allow-empty', '--quiet', '-m', 'rm1f base'], {
    stdio: 'ignore',
  });
}

/**
 * 独立临时库 + 独立 worktreesRoot 的 real 模式服务，避免污染 4317 共享服务的
 * goals.total === 1 冒烟断言。服务形态与 journey-b.spec.ts 保持一致。
 */
async function startChatServer(): Promise<ChatServer> {
  const distIndex = path.resolve('dist', 'index.html');
  expect(fs.existsSync(distIndex), 'e2e 依赖构建产物：请先执行 npm run build').toBe(true);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-e2e-rm1f-srv-'));
  const config = loadServerConfig({
    ...process.env,
    NODE_ENV: 'production',
    NEXUS_DATA_MODE: 'real',
    NEXUS_FS_MODE: 'real',
    NEXUS_ADAPTER: 'fake',
    NEXUS_DATA_DIR: dataDir,
    NEXUS_LOCAL_TOKEN: TOKEN,
    NEXUS_ALLOWED_ROOTS: os.tmpdir(),
  });
  const db = openDatabase(config.dbFile, config.sqliteDriver);
  runMigrations(db);
  const created = createApp({
    config,
    db,
    worktreesRoot: path.join(dataDir, 'worktrees'),
    fakeAdapter: {
      script: 'chat-mvp0a' as unknown as FakeScript,
      stepDelayMs: 1200,
      capabilities: CHAT_CAPABILITIES,
      turnCounts: new Map<string, number>(),
      worktreeWrites: [
        { path: 'rm1f-turn-1.txt', content: 'rm1f turn 1\n' },
        { path: 'rm1f-turn-2.txt', content: 'rm1f turn 2\n' },
      ],
    } as any,
  });
  const { inboxRouter, evidenceAutoRegistrar, conversationCards } = created;
  const dist = path.resolve('dist');
  created.app.use(express.static(dist, { index: false }));
  created.app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    const html = fs.readFileSync(distIndex, 'utf8');
    res
      .status(200)
      .set({ 'Content-Type': 'text/html; charset=utf-8' })
      .end(created.injectLocalTokenIntoHtml(html, req, res));
  });
  attachErrorHandler(created.app);
  const server: Server = await new Promise((resolve) => {
    const s = created.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    db,
    async close() {
      for (const run of created.runs.list({})) {
        if (run.status === '待人工干预' || run.status === '运行中' || run.status === '等待中') {
          try {
            created.runs.terminate(run.id, { type: 'SYSTEM', id: 'e2e-system', name: 'E2E' });
          } catch {
            // 运行可能刚好自行结束
          }
        }
      }
      await created.runs.drain();
      await created.removalScheduler.stop();
      created.stopPruneSchedule();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
      stopRuntimeServices({ inboxRouter, evidenceAutoRegistrar, conversationCards, db });
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

async function ensureChatRightPanel(page: Page) {
  const addTab = page.getByTestId('right-panel-add-tab-btn');
  if (!(await addTab.isVisible().catch(() => false))) {
    await page.getByTestId('right-panel-toggle-btn').click();
  }
  await expect(addTab).toBeVisible();
}

async function openChangesTab(page: Page) {
  await ensureChatRightPanel(page);
  await page.getByTestId('right-panel-add-tab-btn').click();
  await expect(page.getByTestId('panel-newtab')).toBeVisible();
  await page.getByTestId('panel-newtab-card-changes').click();
  await expect(page.getByTestId('panel-view-changes')).toBeVisible();
}

async function waitRuns(ctx: ApiCtx, goalId: string, expected: number) {
  let runs: any[] = [];
  await expect
    .poll(
      async () => {
        const list = await api(ctx, 'GET', `/api/v1/runs?goalId=${encodeURIComponent(goalId)}&pageSize=50`);
        runs = list.items;
        return runs.length;
      },
      { timeout: 30_000 }
    )
    .toBe(expected);
  return runs.slice().sort((a, b) => String(a.queuedAt).localeCompare(String(b.queuedAt)));
}

async function waitRunStatus(ctx: ApiCtx, runId: string, status: string) {
  await expect
    .poll(async () => (await api(ctx, 'GET', `/api/v1/runs/${runId}`)).status, { timeout: 40_000 })
    .toBe(status);
}

async function waitPendingApproval(ctx: ApiCtx, match: (approval: any) => boolean) {
  let approval: any = null;
  await expect
    .poll(
      async () => {
        const pending = await api(
          ctx,
          'GET',
          `/api/v1/approvals?status=${encodeURIComponent('待审批')}&pageSize=50`
        );
        approval = pending.items.find(match) ?? null;
        return Boolean(approval);
      },
      { timeout: 40_000 }
    )
    .toBe(true);
  return approval;
}

test.describe.configure({ mode: 'serial' });

let srv: ChatServer;

test.beforeAll(async () => {
  srv = await startChatServer();
});

test.afterAll(async () => {
  await srv.close();
});

test('MVP-0a L1～L5：单角色对话、多 turn、内联审批、变更与合并', async ({ page, request }) => {
  test.slow();
  const ctx: ApiCtx = { request, base: srv.base };

  // 只有打开项目允许走 API（系统选目录框无法自动化）
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-e2e-rm1f-repo-'));
  initGitRepo(repo);
  const opened = await api(ctx, 'POST', '/api/v1/projects/open', { path: repo });
  const projectId = opened.project.id as string;

  await page.goto(`${srv.base}/?autostart=1`);
  await expect(page.getByTestId('workbench-module-stage')).toBeVisible();

  // 起始页建目标（保留的现有入口）；其首条消息只创建目标，不启动 chat turn（见报告 S0）
  const goalPrompt = `RM-1F MVP-0a 验收 ${Date.now()}`;
  const startComposer = page.getByTestId('start-page-composer-input');
  await expect(startComposer).toBeVisible();
  await startComposer.fill(goalPrompt);
  await startComposer.press('Enter');

  let goal: any = null;
  await expect
    .poll(
      async () => {
        const list = await api(ctx, 'GET', `/api/v1/goals?projectId=${encodeURIComponent(projectId)}`);
        goal = list.items.find((item: any) => item.title === goalPrompt) ?? null;
        return Boolean(goal);
      },
      { timeout: 20_000 }
    )
    .toBe(true);
  const goalId = goal.id as string;
  const taskId = (goal.goalTaskIds as string[])[0];
  expect(taskId).toBeTruthy();

  await expect(page.getByTestId('chat-main-column')).toBeVisible();
  const composer = page.getByTestId('direct-composer-input');
  await expect(composer).toBeVisible();

  // L1：单角色对话框输入一句话，拉起绑定 worktree 的会话，文字流式进入 agent 气泡
  await composer.fill('第一个 turn：请开始');
  await page.getByTestId('direct-send-btn').click();
  const runsAfterFirst = await waitRuns(ctx, goalId, 1);
  const run1 = runsAfterFirst[0];
  await expect(page.getByText(/^turn 1 · chunk 1\/3/)).toHaveCount(1);
  expect((await api(ctx, 'GET', `/api/v1/runs/${run1.id}`)).status).toBe('运行中');
  await waitRunStatus(ctx, run1.id, '已完成');

  const run1Detail = await api(ctx, 'GET', `/api/v1/runs/${run1.id}`);
  expect(run1Detail.taskId).toBe(taskId);
  expect(run1Detail.branch).toBeTruthy();
  const worktrees = await api(ctx, 'GET', '/api/v1/worktrees');
  const worktree = worktrees.items.find((item: any) => item.taskId === taskId);
  expect(worktree).toBeTruthy();
  expect(worktree.branch).toBe(run1Detail.branch);
  expect(fs.existsSync(worktree.path)).toBe(true);
  await expect(page.getByText(/^turn 1 完成$/)).toHaveCount(1);

  // L2：同一对话再发一句，同 task / worktree / 分支，续接首个 run 的 session_ref，turn 计数为 2
  await composer.fill('第二个 turn：继续');
  await page.getByTestId('direct-send-btn').click();
  const runsAfterSecond = await waitRuns(ctx, goalId, 2);
  const run2 = runsAfterSecond[1];
  expect(run2.id).not.toBe(run1.id);

  // L3：turn 内触发高危命令 → 内联审批卡（展开原文、批准后继续、用量计入预算）
  const pending = await waitPendingApproval(ctx, (item) =>
    String(item.actionSummary).includes('rm -rf dist')
  );
  const approvalCard = page.getByTestId(`chat-inline-approval-${pending.id}`);
  await expect(approvalCard).toHaveCount(1);
  await expect(approvalCard).toBeVisible();

  const toggle = page.getByTestId(`chat-inline-approval-command-toggle-${pending.id}`);
  await expect(toggle).toHaveCount(1);
  await toggle.click();
  const commandText = page.getByTestId(`chat-inline-approval-command-text-${pending.id}`);
  await expect(commandText).toHaveCount(1);
  await expect(commandText).toHaveText('rm -rf dist');

  const budgetBefore = await api(ctx, 'GET', '/api/v1/budget');
  const approve = page.getByTestId(`chat-inline-approval-approve-${pending.id}`);
  await expect(approve).toHaveCount(1);
  await approve.click();

  await waitRunStatus(ctx, run2.id, '已完成');
  expect((await api(ctx, 'GET', `/api/v1/approvals/${pending.id}`)).status).toBe('已批准');
  const budgetAfter = await api(ctx, 'GET', '/api/v1/budget');
  expect(budgetAfter.usedRmb).toBeGreaterThan(budgetBefore.usedRmb);

  const run2Detail = await api(ctx, 'GET', `/api/v1/runs/${run2.id}`);
  const run1Row = srv.db
    .prepare('SELECT task_id, worktree_id, session_ref FROM runs WHERE id = ?')
    .get<{ task_id: string; worktree_id: string; session_ref: string }>(run1.id)!;
  const run2Row = srv.db
    .prepare('SELECT task_id, worktree_id, session_ref FROM runs WHERE id = ?')
    .get<{ task_id: string; worktree_id: string; session_ref: string }>(run2.id)!;
  expect(run2Detail.taskId).toBe(run1Detail.taskId);
  expect(run2Detail.branch).toBe(run1Detail.branch);
  expect(run2Row.task_id).toBe(run1Row.task_id);
  expect(run2Row.worktree_id).toBe(run1Row.worktree_id);
  expect(run2Row.worktree_id).toBe(worktree.id);
  expect(run2Row.session_ref).toBe(run1Row.session_ref);
  const turns = srv.db
    .prepare(
      `SELECT ct.run_id, ct.turn_no FROM chat_turns ct
         JOIN chat_sessions s ON s.id = ct.chat_session_id
        WHERE s.goal_id = ? ORDER BY ct.turn_no`
    )
    .all<{ run_id: string; turn_no: number }>(goalId);
  expect(turns.map((row) => ({ run_id: row.run_id, turn_no: Number(row.turn_no) }))).toEqual([
    { run_id: run1.id, turn_no: 1 },
    { run_id: run2.id, turn_no: 2 },
  ]);
  await expect(page.getByText(/^turn 2 完成$/)).toHaveCount(1);

  // L5：变更列表看到两个 turn 的文件；界面发起合并并在确认框确认，审批后 main 上可见改动
  await openChangesTab(page);
  await expect(page.getByTestId('changes-file-row').filter({ hasText: 'rm1f-turn-1.txt' })).toHaveCount(1);
  await expect(page.getByTestId('changes-file-row').filter({ hasText: 'rm1f-turn-2.txt' })).toHaveCount(1);

  const mergeButton = page.getByTestId('changes-merge-request-btn');
  await expect(mergeButton).toHaveCount(1);
  await mergeButton.click();
  const mergeDialog = page.getByTestId('merge-confirm-dialog');
  await expect(mergeDialog).toBeVisible();
  const mergeSubmit = page.getByTestId('merge-confirm-submit-btn');
  await expect(mergeSubmit).toHaveCount(1);
  await mergeSubmit.click();

  const mergeApproval = await waitPendingApproval(ctx, (item) =>
    String(item.title).startsWith('合并任务')
  );
  const mergeCard = page.getByTestId(`chat-inline-approval-${mergeApproval.id}`);
  await expect(mergeCard).toHaveCount(1);
  const mergeToggle = page.getByTestId(`chat-inline-approval-command-toggle-${mergeApproval.id}`);
  await expect(mergeToggle).toHaveCount(1);
  await mergeToggle.click();
  const mergeApprove = page.getByTestId(`chat-inline-approval-approve-${mergeApproval.id}`);
  await expect(mergeApprove).toHaveCount(1);
  await mergeApprove.click();

  await expect
    .poll(
      () => {
        try {
          return execFileSync('git', ['-C', repo, 'show', 'main:rm1f-turn-1.txt'], {
            encoding: 'utf8',
          }).trim();
        } catch {
          return '';
        }
      },
      { timeout: 40_000 }
    )
    .toBe('rm1f turn 1');
  expect(
    execFileSync('git', ['-C', repo, 'show', 'main:rm1f-turn-2.txt'], { encoding: 'utf8' }).trim()
  ).toBe('rm1f turn 2');

  fs.rmSync(repo, { recursive: true, force: true });
});
