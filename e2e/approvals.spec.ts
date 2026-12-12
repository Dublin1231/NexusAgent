import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { execFileSync } from 'child_process';
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import { createApp, attachErrorHandler } from '../server/app';
import { loadServerConfig } from '../server/config';
import { openDatabase } from '../server/db/driver';
import { runMigrations } from '../server/db/migrate';
import type { FakeScript } from '../server/agents/fakeAgentAdapter';

const TOKEN = 'e2e-token-placeholder';
const H = { 'x-nexus-local-token': TOKEN };
const SHA = 'a1b2c3d';

type ApiCtx = { request: APIRequestContext; base: string };

async function raw(
  ctx: ApiCtx,
  method: string,
  url: string,
  data?: unknown
): Promise<{ status: number; body: any }> {
  const res = await ctx.request.fetch(`${ctx.base}${url}`, { method, headers: H, data });
  return { status: res.status(), body: await res.json() };
}

async function api(ctx: ApiCtx, method: string, url: string, data?: unknown) {
  const { body } = await raw(ctx, method, url, data);
  expect(body.code, `${method} ${url} → ${JSON.stringify(body)}`).toBe(0);
  return body.data;
}

/** 收件箱入口在顶栏“待我决策”浮层里（左侧导航没有收件箱） */
async function openInbox(page: Page) {
  await page.getByTestId('topbar-decisions-btn').click();
  await page.getByRole('button', { name: /打开全部收件箱/ }).click();
}

function initGitRepo(dir: string): string {
  execFileSync('git', ['init', '--quiet', dir], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'Nexus E2E'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'nexus-e2e@example.invalid'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'commit', '--allow-empty', '--quiet', '-m', 'init'], { stdio: 'ignore' });
  return execFileSync('git', ['-C', dir, 'rev-parse', '--short=7', 'HEAD'], { encoding: 'utf8' }).trim();
}

async function createProject(ctx: ApiCtx): Promise<{ id: string; dir: string; commit: string }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-e2e-apv-proj-'));
  const commit = initGitRepo(dir);
  const opened = await api(ctx, 'POST', '/api/v1/projects/open', { path: dir });
  return { id: opened.project.id, dir, commit };
}

async function createGoalViaUi(page: Page, prompt: string) {
  const composer = page.getByTestId('start-page-composer-input');
  await expect(composer).toBeVisible();
  await composer.fill(prompt);
  await composer.press('Enter');
}

async function findGoal(ctx: ApiCtx, prompt: string) {
  const list = await api(ctx, 'GET', '/api/v1/goals');
  const goal = list.items.find((g: any) => g.title === prompt);
  expect(goal, `未找到目标：${prompt}`).toBeTruthy();
  return goal;
}

async function createApproval(ctx: ApiCtx, taskId?: string, type = '敏感发布') {
  return api(ctx, 'POST', '/api/v1/approvals', {
    title: `E2E 审批 ${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    type,
    actionSummary: '合并 work/integration 到 main',
    commitHash: SHA,
    ...(taskId ? { taskId } : {}),
  });
}

/**
 * 独立起一个 real 模式服务：Fake 适配器使用 approval 预设，才能让运行真正发出
 * permission.requested -> 策略 APPROVAL -> 生成审批单并挂起运行。
 * 首页静态资源与 token 注入与 server.ts 保持一致（e2e 必须先 npm run build）。
 */
interface ApprovalServer {
  base: string;
  close: () => Promise<void>;
}

async function startApprovalServer(): Promise<ApprovalServer> {
  const distIndex = path.resolve('dist', 'index.html');
  expect(fs.existsSync(distIndex), 'e2e 依赖构建产物：请先执行 npm run build').toBe(true);

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-e2e-approval-srv-'));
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
    // AppContext 把 script 窄化成 FakeScript；FakeAgentAdapter 运行时同时接受预设名
    fakeAdapter: { script: 'approval' as unknown as FakeScript },
    worktreesRoot: path.join(dataDir, 'worktrees'),
  });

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
    async close() {
      created.stopPruneSchedule();
      // 先终止仍在挂起/运行中的运行并等编排协程退出，再关库；否则 runService 的收尾诊断会写到已关闭的连接
      for (const run of created.runs.list({})) {
        if (run.status === '待人工干预' || run.status === '运行中' || run.status === '等待中') {
          try {
            created.runs.terminate(run.id, { type: 'SYSTEM', id: 'e2e-system', name: 'E2E' });
          } catch {
            // 运行可能刚好自行结束，忽略即可
          }
        }
      }
      await Promise.race([
        created.runs.drain(),
        new Promise<void>((resolve) => setTimeout(resolve, 3000).unref()),
      ]);
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
        setTimeout(resolve, 2000).unref();
      });
      await created.removalScheduler.stop().catch(() => undefined);
      db.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

let srv: ApprovalServer;

test.beforeAll(async () => {
  srv = await startApprovalServer();
});

test.afterAll(async () => {
  await srv.close();
});

test.describe('AC-12 / AC-13 / AC-14：审批决策与多入口同步', () => {
  test('AC-12 退回修改必须填意见；重新提交复用原单，revision=2 且保留历史', async ({ page, request }) => {
    const ctx: ApiCtx = { request, base: srv.base };
    const project = await createProject(ctx);
    await page.goto(`${srv.base}/?autostart=1`);

    const approval = await createApproval(ctx);
    const noComment = await raw(ctx, 'POST', `/api/v1/approvals/${approval.id}/decision`, {
      decision: '驳回',
      expectedVersion: 1,
    });
    expect(noComment.body.code).toBe(40002);

    await openInbox(page);
    await page.getByRole('button').filter({ hasText: approval.title }).first().click();
    await page.once('dialog', (d) => d.accept('缺少回滚方案'));
    await page.getByTestId('approval-return-btn').click();

    const returned = page.getByTestId(`returned-approval-${approval.id}`);
    await expect(returned).toBeVisible();
    await expect(returned.getByTestId('approval-status-badge')).toHaveText('已驳回');
    await expect(returned).toContainText('缺少回滚方案');
    await expect(returned).toContainText('第 1 版');

    await returned.getByTestId('approval-resubmit-btn').click();
    await expect
      .poll(async () => (await api(ctx, 'GET', `/api/v1/approvals/${approval.id}`)).status)
      .toBe('待审批');
    const detail = await api(ctx, 'GET', `/api/v1/approvals/${approval.id}`);
    expect(detail.revision).toBe(2);
    expect(detail.history.map((h: any) => h.revision)).toEqual([1, 2]);
    fs.rmSync(project.dir, { recursive: true, force: true });
  });

  test('AC-13 已决策审批在另一入口再操作：返回 40003，状态不变', async ({ page, request }) => {
    const ctx: ApiCtx = { request, base: srv.base };
    const project = await createProject(ctx);
    const approval = await createApproval(ctx);

    const first = await raw(ctx, 'POST', `/api/v1/approvals/${approval.id}/decision`, {
      decision: '已批准',
      expectedVersion: 1,
    });
    expect(first.body.code).toBe(0);
    expect(first.body.data.status).toBe('已批准');

    // 模拟“另一个入口”持有旧版本再点批准：状态机先判终态，返回 40003 而不是版本冲突
    const second = await raw(ctx, 'POST', `/api/v1/approvals/${approval.id}/decision`, {
      decision: '已批准',
      expectedVersion: 1,
    });
    expect(second.status).toBe(409);
    expect(second.body.code).toBe(40003);
    expect(second.body.message).toContain('状态不允许');

    const after = await api(ctx, 'GET', `/api/v1/approvals/${approval.id}`);
    expect(after.status).toBe('已批准');
    expect(after.version).toBe(2);

    await page.goto(`${srv.base}/?autostart=1`);
    await openInbox(page);
    await expect(page.getByRole('button').filter({ hasText: approval.title })).toHaveCount(0);
    fs.rmSync(project.dir, { recursive: true, force: true });
  });

  test('AC-14 顶栏下拉批准后，另一入口（收件箱）≤ 1 秒同步为已批准', async ({ page, context, request }) => {
    const ctx: ApiCtx = { request, base: srv.base };
    const project = await createProject(ctx);
    // 顶栏快速批准只对普通风险开放；高风险需进入收件箱展开原文后批准。
    const approval = await createApproval(ctx, undefined, '外部通知');

    const other = await context.newPage();
    await other.goto(`${srv.base}/?autostart=1`);
    await openInbox(other);
    await other.getByRole('button').filter({ hasText: approval.title }).first().click();
    await expect(other.getByRole('button').filter({ hasText: approval.title })).toBeVisible();

    await page.goto(`${srv.base}/?autostart=1`);
    await page.getByTestId('topbar-decisions-btn').click();
    const item = page.getByTestId('decisions-popover-item').filter({ hasText: approval.title });
    await expect(item).toBeVisible();

    const startedAt = Date.now();
    await item.getByRole('button', { name: '批准' }).click();
    await expect
      .poll(
        async () => {
          const status = (await api(ctx, 'GET', `/api/v1/approvals/${approval.id}`)).status;
          const staleCards = await other.getByRole('button').filter({ hasText: approval.title }).count();
          return status === '已批准' && staleCards === 0;
        },
        { timeout: 1000, intervals: [100] }
      )
      .toBe(true);
    expect(Date.now() - startedAt).toBeLessThanOrEqual(1000);
    await expect(page.getByTestId('decisions-popover-item').filter({ hasText: approval.title })).toHaveCount(0);
    await other.close();
    fs.rmSync(project.dir, { recursive: true, force: true });
  });

  // AC-11 要求的「对话内审批卡」属于 FE-06，当前只有顶栏与收件箱两处；Conversation 卡片未实现，
  // 故 AC-14 的第二个入口用独立页面模拟，不伪造对话卡。
  test.fixme(
    'AC-11 对话内审批卡与影响范围（待 FE-06）',
    async () => {
      // 现状：ChatModule 不渲染 approval_card；runService.insertPendingApproval 的 impacts_json 固定为 []，
      // 且 ApprovalDto 未暴露 commandText/runId/actionKind。等待 FE-06 + runService 补字段后启用。
    }
  );
});

test.describe('BE-326：运行触发审批 → 决策回传挂起 hooks', () => {

  async function preparePendingRun(request: APIRequestContext, page: Page, tag: string) {
    const ctx: ApiCtx = { request, base: srv.base };
    const project = await createProject(ctx);
    await page.goto(`${srv.base}/?autostart=1`);
    const prompt = `E2E ${tag} 文档整理 ${Date.now()}`;
    await createGoalViaUi(page, prompt);
    const goal = await findGoal(ctx, prompt);
    const taskId = goal.goalTaskIds[0];
    const run = await api(ctx, 'POST', '/api/v1/runs', { taskId, commit: project.commit });
    expect(run.willExecuteCommand).toBe(false);
    await expect.poll(async () => (await api(ctx, 'GET', `/api/v1/runs/${run.id}`)).status, { timeout: 15_000 }).toBe(
      '待人工干预'
    );
    const pending = await api(ctx, 'GET', `/api/v1/approvals?status=${encodeURIComponent('待审批')}`);
    const approval = pending.items.find((a: any) => a.title.includes('rm -rf dist'));
    expect(approval, '运行触发后应生成包含命令原文的审批单').toBeTruthy();
    return { ctx, project, taskId, run, approval };
  }

  async function terminateIfActive(ctx: ApiCtx, runId: string) {
    const current = await api(ctx, 'GET', `/api/v1/runs/${runId}`);
    if (current.status === '待人工干预' || current.status === '运行中' || current.status === '等待中') {
      await raw(ctx, 'POST', `/api/v1/runs/${runId}/terminate`);
    }
  }

  test('批准：审批卡含命令原文 → allow → 运行恢复并完成', async ({ page, request }) => {
    test.slow();
    const { ctx, project, run, approval } = await preparePendingRun(request, page, 'AC11-批准');
    try {
      expect(approval.type).toBe('批量删除');
      expect(approval.actionSummary).toContain('rm -rf dist');
      expect(approval.status).toBe('待审批');

      await openInbox(page);
      await page.getByRole('button').filter({ hasText: approval.title }).first().click();
      await expect(page.getByText('影响范围评估')).toBeVisible();
      await expect(page.getByText(/rm -rf dist/).first()).toBeVisible();
      await expect(page.getByText('批量删除').first()).toBeVisible();
      await page.getByTestId('approval-command-toggle').click();
      await expect(page.getByTestId('approval-command-text')).toBeVisible();
      await expect(page.getByTestId('approval-command-text')).toContainText('rm -rf dist');
      await page.getByTestId('approval-approve-btn').click();

      await expect.poll(async () => (await api(ctx, 'GET', `/api/v1/runs/${run.id}`)).status, { timeout: 15_000 }).toBe(
        '已完成'
      );
      expect((await api(ctx, 'GET', `/api/v1/approvals/${approval.id}`)).status).toBe('已批准');
      const runDetail = await api(ctx, 'GET', `/api/v1/runs/${run.id}`);
      const resolved = runDetail.diagnostics.find((d: any) => d.kind === 'permission.resolved' && d.detail.source === 'approval');
      expect(resolved?.detail.decision).toBe('allow');
      expect(runDetail.events.some((e: any) => e.type === 'permission.resolved' && e.payload.decision === 'allow')).toBe(true);
    } finally {
      await terminateIfActive(ctx, run.id);
      fs.rmSync(project.dir, { recursive: true, force: true });
    }
  });

  test('拒绝：deny + interrupt → 运行终止', async ({ page, request }) => {
    test.slow();
    const { ctx, project, run, approval } = await preparePendingRun(request, page, 'AC11-拒绝');
    try {
      await openInbox(page);
      await page.getByRole('button').filter({ hasText: approval.title }).first().click();
      page.once('dialog', (dialog) => dialog.accept());
      await page.getByTestId('approval-reject-btn').click();

      await expect.poll(async () => (await api(ctx, 'GET', `/api/v1/runs/${run.id}`)).status, { timeout: 15_000 }).toBe(
        '已终止'
      );
      const decided = await api(ctx, 'GET', `/api/v1/approvals/${approval.id}`);
      expect(decided.status).toBe('已拒绝');
      const runDetail = await api(ctx, 'GET', `/api/v1/runs/${run.id}`);
      expect(
        runDetail.events.some(
          (e: any) => e.type === 'permission.resolved' && e.payload.decision === 'deny' && e.payload.interrupt === true
        )
      ).toBe(true);
    } finally {
      await terminateIfActive(ctx, run.id);
      fs.rmSync(project.dir, { recursive: true, force: true });
    }
  });

  test('退回修改：运行类审批单无退回入口，驳回被拒且运行保持待人工干预', async ({ page, request }) => {
    test.slow();
    const { ctx, project, run, approval } = await preparePendingRun(request, page, 'AC11-退回');
    try {
      await openInbox(page);
      await page.getByRole('button').filter({ hasText: approval.title }).first().click();
      await expect(page.getByTestId('approval-return-btn')).toHaveCount(0);
      await expect(page.getByTestId('approval-return-unavailable')).toHaveText('运行类审批仅支持 批准 / 拒绝');

      const returned = await raw(ctx, 'POST', `/api/v1/approvals/${approval.id}/decision`, {
        decision: '驳回',
        comment: '请保留 dist 的构建产物',
        expectedVersion: approval.version,
      });
      expect(returned.status).toBe(409);
      expect(returned.body.code).toBe(40003);

      expect((await api(ctx, 'GET', `/api/v1/approvals/${approval.id}`)).status).toBe('待审批');
      expect((await api(ctx, 'GET', `/api/v1/runs/${run.id}`)).status).toBe('待人工干预');
    } finally {
      await terminateIfActive(ctx, run.id);
      fs.rmSync(project.dir, { recursive: true, force: true });
    }
  });

  test('运行终止时：挂起审批单自动作废为已拒绝，并释放挂起 Promise', async ({ page, request }) => {
    test.slow();
    const { ctx, project, run, approval } = await preparePendingRun(request, page, 'BE326-终止');
    try {
      await api(ctx, 'POST', `/api/v1/runs/${run.id}/terminate`);
      const runDetail = await api(ctx, 'GET', `/api/v1/runs/${run.id}`);
      expect(runDetail.status).toBe('已终止');

      const invalidated = await api(ctx, 'GET', `/api/v1/approvals/${approval.id}`);
      expect(invalidated.status).toBe('已拒绝');
      expect(invalidated.decisionComment).toBe('运行已终止，挂起审批自动作废');
      expect(
        runDetail.diagnostics.some((d: any) => d.kind === 'permission.cancelled' && d.detail.approvalId === approval.id)
      ).toBe(true);
    } finally {
      fs.rmSync(project.dir, { recursive: true, force: true });
    }
  });
});
