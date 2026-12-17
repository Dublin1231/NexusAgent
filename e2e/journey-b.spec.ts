import { test, expect, type APIRequestContext } from '@playwright/test';
import { execFileSync } from 'child_process';
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import { createApp, attachErrorHandler, stopRuntimeServices } from '../server/app';
import { loadServerConfig } from '../server/config';
import { openDatabase } from '../server/db/driver';
import { runMigrations } from '../server/db/migrate';

const TOKEN = 'e2e-token-placeholder';
const H = { 'x-nexus-local-token': TOKEN };

type ApiCtx = { request: APIRequestContext; base: string };

async function api(ctx: ApiCtx, method: string, url: string, data?: unknown) {
  const res = await ctx.request.fetch(`${ctx.base}${url}`, { method, headers: H, data });
  const body = await res.json();
  expect(body.code, `${method} ${url} → ${JSON.stringify(body)}`).toBe(0);
  return body.data;
}

async function openProject(ctx: ApiCtx) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-e2e-journeyb-'));
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  execFileSync(
    'git',
    ['-c', 'commit.gpgsign=false', '-c', 'user.name=Journey B', '-c', 'user.email=journey-b@example.test', 'commit', '--allow-empty', '-m', 'Journey B base'],
    { cwd: dir, stdio: 'ignore' }
  );
  const opened = await api(ctx, 'POST', '/api/v1/projects/open', { path: dir });
  return { dir, project: opened.project };
}

/**
 * 独立临时库的 real 模式服务，避免写入共享 e2e 服务的数据目录：
 * smoke.spec.ts 断言 goals.total === 1，任何新增目标都会污染它。
 */
interface JourneyServer {
  base: string;
  close: () => Promise<void>;
}

async function startJourneyServer(): Promise<JourneyServer> {
  const distIndex = path.resolve('dist', 'index.html');
  expect(fs.existsSync(distIndex), 'e2e 依赖构建产物：请先执行 npm run build').toBe(true);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-e2e-journeyb-srv-'));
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
      stepDelayMs: 500,
      capabilities: { approvalControl: true, worktreeCompatible: true, processTreeKill: true },
    },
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
    async close() {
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

let srv: JourneyServer;

test.beforeAll(async () => {
  srv = await startJourneyServer();
});

test.afterAll(async () => {
  await srv.close();
});

test.describe('AC-04～07 旅程 B（目标持久化 / 拆分 / 派发 / 排队）', () => {
  test('AC-04 目标持久化：重开页面后目标、任务与状态仍在', async ({ page, context, request }) => {
    const ctx: ApiCtx = { request, base: srv.base };
    const { dir, project } = await openProject(ctx);
    await page.goto(`${srv.base}/?autostart=1`);

    const prompt = `E2E 旅程B 持久化 ${Date.now()}`;
    const composer = page.getByTestId('start-page-composer-input');
    await expect(composer).toBeVisible();
    await composer.fill(prompt);
    await composer.press('Enter');

    await expect
      .poll(async () => {
        const list = await api(ctx, 'GET', `/api/v1/goals?projectId=${project.id}`);
        return list.items.some((g: any) => g.title === prompt);
      })
      .toBe(true);
    const list = await api(ctx, 'GET', `/api/v1/goals?projectId=${project.id}`);
    const goal = list.items.find((g: any) => g.title === prompt);
    const before = await api(ctx, 'GET', `/api/v1/goals/${goal.id}`);

    // 模拟关闭应用再打开：新开页面重新从 real 模式 SQLite 拉取快照
    const reopened = await context.newPage();
    await reopened.goto(`${srv.base}/?autostart=1`);
    const after = await api(ctx, 'GET', `/api/v1/goals/${goal.id}`);
    expect(after.title).toBe(prompt);
    expect(after.goalTaskIds).toEqual(before.goalTaskIds);
    expect(after.threadStatus).toBe(before.threadStatus);
    expect(
      (await api(ctx, 'GET', `/api/v1/goals?projectId=${project.id}`)).items.some((g: any) => g.id === goal.id)
    ).toBe(true);
    await reopened.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('AC-05 拆分卡显示「暂无法估算」，不出现倍数', async ({ page, request }) => {
    const ctx: ApiCtx = { request, base: srv.base };
    const { dir, project } = await openProject(ctx);
    await page.goto(`${srv.base}/?autostart=1`);

    const prompt = `重构 E2E 拆分卡并补测试，然后更新文档 ${Date.now()}`;
    const composer = page.getByTestId('start-page-composer-input');
    await expect(composer).toBeVisible();
    await composer.fill(prompt);
    await composer.press('Enter');

    const card = page.getByTestId('split-suggestion-card');
    await expect(card).toBeVisible();
    await expect(card.getByTestId('split-usage-estimate')).toHaveText('预计用量：暂无法估算');
    await expect(card).not.toContainText('倍');
    await expect(card).toContainText('规则判定');

    await expect
      .poll(async () => {
        const list = await api(ctx, 'GET', `/api/v1/goals?projectId=${project.id}`);
        const goal = list.items.find((g: any) => g.title === prompt);
        if (!goal) return 'goal-missing';
        const detail = await api(ctx, 'GET', `/api/v1/goals/${goal.id}`);
        const splitMessage = detail.messages.find((m: any) => m.splitSuggestion);
        return splitMessage ? splitMessage.splitSuggestion.usageMultiplier : 'suggestion-missing';
      })
      .toBeNull();

    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('AC-06 确认派发调用真实接口，展示任务、运行与分支摘要', async ({ page, request }) => {
    const ctx: ApiCtx = { request, base: srv.base };
    const { dir, project } = await openProject(ctx);
    await page.goto(`${srv.base}/?autostart=1`);

    const prompt = `重构 E2E 派发链路并更新文档 ${Date.now()}`;
    const composer = page.getByTestId('start-page-composer-input');
    await expect(composer).toBeVisible();
    await composer.fill(prompt);
    await composer.press('Enter');

    const splitCard = page.getByTestId('split-suggestion-card');
    await expect(splitCard).toBeVisible();
    await splitCard.getByTestId('split-accept-btn').click();
    const card = page.getByTestId('router-dispatch-card');
    await expect(card).toBeVisible();
    const confirm = card.getByRole('button', { name: /确认派发/ });
    await expect(confirm).toBeVisible();
    const goal = (await api(ctx, 'GET', `/api/v1/goals?projectId=${project.id}`)).items.find(
      (item: any) => item.title === prompt
    );
    expect(goal, '刷新前应能从服务端查到刚创建的派发目标').toBeTruthy();

    // 服务端持久化派发卡：刷新页面后仍能从 bootstrap 恢复同一目标视图。
    await page.reload();
    await expect(page.getByTestId('sidebar-project-groups')).toBeVisible();
    const sidebarGoal = page.getByTestId(`sidebar-goal-${goal.id}`);
    await expect(sidebarGoal).toHaveCount(1);
    await expect(sidebarGoal).toContainText(prompt);
    await sidebarGoal.click();
    await expect(page.getByTestId('goal-overview-panel')).toBeVisible();
    await expect(page.getByTestId('router-dispatch-card')).toBeVisible();
    await expect(page.getByTestId('router-dispatch-card')).not.toContainText('已派发');

    const dispatchRequests: string[] = [];
    page.on('request', (req) => {
      if (req.method() === 'POST' && /\/api\/v1\/goals\/[^/]+\/dispatch$/.test(req.url())) {
        dispatchRequests.push(req.url());
      }
    });
    await page.getByTestId('router-dispatch-card').getByRole('button', { name: /确认派发/ }).click();
    await expect.poll(() => dispatchRequests.length).toBe(1);

    await expect(card.getByTestId('router-dispatch-summary')).toBeVisible();
    await expect(card.getByTestId('router-dispatch-summary-project')).toContainText(project.name);
    await expect(card.getByTestId('router-dispatch-summary-safety')).toHaveText('防误写 + 高危审批 + 进程可回收');
    await expect
      .poll(async () => {
        const list = await api(ctx, 'GET', `/api/v1/goals?projectId=${project.id}`);
        const goal = list.items.find((g: any) => g.title === prompt);
        return goal ? goal.threadStatus : null;
      })
      .not.toBeNull();

    const dispatchedGoal = (await api(ctx, 'GET', `/api/v1/goals?projectId=${project.id}`)).items.find(
      (item: any) => item.title === prompt
    );
    const taskIds: string[] = dispatchedGoal.goalTaskIds;
    await expect
      .poll(
        async () => {
          const runs = await api(ctx, 'GET', '/api/v1/runs?page=1&pageSize=100');
          const related = runs.items.filter((run: any) => taskIds.includes(run.taskId));
          return related.length >= taskIds.length && related.every((run: any) => ['已完成', '已终止'].includes(run.status))
            ? 0
            : 1;
        },
        { timeout: 30_000 }
      )
      .toBe(0);

    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('AC-07 第 5 个运行排队显示「排队中 · 第 1 位」', async ({ page, request }) => {
    const ctx: ApiCtx = { request, base: srv.base };
    const { dir, project } = await openProject(ctx);
    await page.goto(`${srv.base}/?autostart=1`);

    const prompt = `重构 E2E 排队链路并更新文档 ${Date.now()}`;
    const composer = page.getByTestId('start-page-composer-input');
    await expect(composer).toBeVisible();
    await composer.fill(prompt);
    await composer.press('Enter');

    const splitCard = page.getByTestId('split-suggestion-card');
    await expect(splitCard).toBeVisible();
    await splitCard.getByTestId('split-accept-btn').click();
    const card = page.getByTestId('router-dispatch-card');
    await expect(card).toBeVisible();
    const uiGoal = (await api(ctx, 'GET', `/api/v1/goals?projectId=${project.id}`)).items.find(
      (item: any) => item.title === prompt
    );
    expect(uiGoal, '排队用例应能查到界面创建的派发目标').toBeTruthy();
    const fillerGoalIds: string[] = [];
    const dispatches: any[] = [];
    for (let index = 0; index < 4; index += 1) {
      const goal = await api(ctx, 'POST', '/api/v1/goals', {
        projectId: project.id,
        prompt: `E2E 排队目标 ${index + 1} ${Date.now()}`,
        providerId: 'codex',
        model: 'gpt-5.3-codex',
        divisionMode: 'single',
        autoDispatch: false,
      });
      fillerGoalIds.push(goal.goal.id);
      const queued = await api(ctx, 'POST', `/api/v1/goals/${goal.goal.id}/dispatch`, {});
      dispatches.push(queued);
      expect(queued.queuePosition).toBe(0);
    }
    const t0 = Date.now();
    const samples: Array<{ t: number; byStatus: Record<string, number> }> = [];
    try {
      await expect
        .poll(async () => {
          const runs = await api(ctx, 'GET', '/api/v1/runs?page=1&pageSize=100');
          const byStatus: Record<string, number> = {};
          for (const run of runs.items) byStatus[run.status] = (byStatus[run.status] ?? 0) + 1;
          samples.push({ t: Date.now() - t0, byStatus });
          return runs.items.filter((run: any) => run.status === '运行中').length;
        })
        .toBe(4);
    } catch (error) {
      console.log('[AC-07 diag] samples:', JSON.stringify(samples, null, 2));
      const runs = await api(ctx, 'GET', '/api/v1/runs?page=1&pageSize=100');
      console.log(
        '[AC-07 diag] runs snapshot:',
        JSON.stringify(
          runs.items.map((run: any) => ({
            id: run.id,
            taskId: run.taskId,
            goalId: run.goalId,
            status: run.status,
            outcome: run.outcome,
            failureReason: run.failureReason,
            exitCode: run.exitCode,
            queuePosition: run.queuePosition,
          })),
          null,
          2
        )
      );
      for (const run of runs.items.filter((item: any) => fillerGoalIds.includes(item.goalId))) {
        const detail = await api(ctx, 'GET', `/api/v1/runs/${run.id}`);
        const tail = (detail.events ?? []).slice(-10).map((ev: any) => ({
          sequence: ev.sequence,
          type: ev.type,
          summary: ev.payload?.summary ?? ev.payload?.message ?? null,
        }));
        console.log(`[AC-07 diag] run ${run.id} events tail:`, JSON.stringify(tail, null, 2));
      }
      console.log('[AC-07 diag] dispatch responses:', JSON.stringify(dispatches, null, 2));
      throw error;
    }
    await card.getByRole('button', { name: /确认派发/ }).click();
    await expect(card).toContainText('排队中 · 第 1 位');

    const allGoalIds = [uiGoal.id, ...fillerGoalIds];
    await expect
      .poll(
        async () => {
          const runs = await api(ctx, 'GET', '/api/v1/runs?page=1&pageSize=100');
          for (const goalId of allGoalIds) {
            const detail = await api(ctx, 'GET', `/api/v1/goals/${goalId}`);
            const taskIds: string[] = detail.goalTaskIds;
            const related = runs.items.filter((run: any) => taskIds.includes(run.taskId));
            if (
              related.length < taskIds.length ||
              !related.every((run: any) => ['已完成', '已终止'].includes(run.status))
            ) {
              return 1;
            }
          }
          return 0;
        },
        { timeout: 30_000 }
      )
      .toBe(0);

    fs.rmSync(dir, { recursive: true, force: true });
  });
});
