import { test, expect, type APIRequestContext } from '@playwright/test';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const TOKEN = 'e2e-token-placeholder';
const H = { 'x-nexus-local-token': TOKEN };

function initGitRepo(dir: string): string {
  execFileSync('git', ['init', '--quiet', dir], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'Nexus E2E'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'nexus-e2e@example.invalid'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'commit', '--allow-empty', '--quiet', '-m', 'init'], { stdio: 'ignore' });
  return execFileSync('git', ['-C', dir, 'rev-parse', '--short=7', 'HEAD'], { encoding: 'utf8' }).trim();
}

/** 收件箱入口在顶栏“待我决策”浮层里（左侧导航没有收件箱） */
async function openInbox(page: import('@playwright/test').Page) {
  await page.getByTestId('topbar-decisions-btn').click();
  await page.getByRole('button', { name: /打开全部收件箱/ }).click();
}

async function api(request: APIRequestContext, method: string, url: string, data?: unknown) {
  const res = await request.fetch(url, { method, headers: H, data });
  const body = await res.json();
  expect(body.code, `${method} ${url} → ${JSON.stringify(body)}`).toBe(0);
  return body.data;
}

test('real 模式冒烟：建目标（界面）→ 审批退回修改 / 重新提交 / 批准（界面）→ 存证核验（界面）', async ({ page, request }) => {
  // 准备：打开一个真实临时目录作为项目（real 模式没有演示数据）
  const projDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-e2e-proj-'));
  const commit = initGitRepo(projDir);
  await api(request, 'POST', '/api/v1/projects/open', { path: projDir });

  page.on('dialog', async (d) => {
    if (d.type() === 'prompt') await d.accept('缺少回滚方案');
    else await d.accept();
  });

  // 1. 建目标：起始页输入并回车
  await page.goto('/?autostart=1');
  await page.getByTestId('topbar-budget-status').click();
  await expect(page.getByTestId('topbar-budget-details')).toHaveCount(1);
  const adjustBudgetBtn = page.getByRole('button', { name: '调整预算', exact: true });
  await expect(adjustBudgetBtn).toHaveCount(1);
  await adjustBudgetBtn.click();
  await expect(page.getByTestId('settings-section-preferences')).toHaveCount(1);
  await expect(page.getByTestId('daily-budget-input')).toHaveCount(1);
  await page.getByTestId('daily-budget-input').fill('100');
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/api/v1/budget') && r.request().method() === 'PUT'),
    page.getByTestId('save-daily-budget-btn').click(),
  ]);
  await page.getByTestId('settings-back-btn').click();
  await expect(page.getByTestId('topbar-budget-status')).toContainText('100');
  await page.getByTestId('topbar-budget-status').click();
  await expect(page.getByTestId('topbar-budget-details')).toHaveCount(1);
  await expect(adjustBudgetBtn).toHaveCount(1);
  await adjustBudgetBtn.click();
  await expect(page.getByTestId('settings-section-preferences')).toHaveCount(1);
  await expect(page.getByTestId('daily-budget-input')).toHaveCount(1);
  await page.getByTestId('daily-budget-input').fill('');
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/api/v1/budget') && r.request().method() === 'PUT'),
    page.getByTestId('save-daily-budget-btn').click(),
  ]);
  await page.getByTestId('settings-back-btn').click();
  await expect(page.getByTestId('topbar-budget-status')).toContainText('未设置预算');
  const composer = page.getByTestId('start-page-composer-input');
  await expect(composer).toBeVisible();
  const prompt = `E2E 冒烟 文档整理 ${Date.now()}`;
  await composer.fill(prompt);
  await composer.press('Enter');
  await expect.poll(async () => (await api(request, 'GET', '/api/v1/goals')).total).toBe(1);
  const goal = (await api(request, 'GET', '/api/v1/goals')).items[0];
  expect(goal.title).toBe(prompt);
  expect(goal.id).toMatch(/^conv-/);

  // 2. 准备审批与存证：任务、Fake 运行（生成存证）、审批单（只能由用户创建）
  const taskId = goal.goalTaskIds[0];
  const run = await api(request, 'POST', '/api/v1/runs', { taskId, commit });
  expect(run.willExecuteCommand).toBe(false);
  await expect.poll(async () => (await api(request, 'GET', `/api/v1/runs/${run.id}`)).status).toBe('已完成');
  const approval = await api(request, 'POST', '/api/v1/approvals', {
    title: 'E2E 发布审批', type: '敏感发布', actionSummary: '合并到 main', commitHash: commit, taskId,
  });

  // 3. 审批：退回修改 → 界面显示 已驳回 → 重新提交 → 批准
  await openInbox(page);
  await page.getByRole('button', { name: /E2E 发布审批/ }).first().click();
  await page.getByTestId('approval-return-btn').click();
  const returned = page.getByTestId(`returned-approval-${approval.id}`);
  await expect(returned).toBeVisible();
  await expect(returned.getByTestId('approval-status-badge')).toHaveText('已驳回');
  await expect(returned).toContainText('缺少回滚方案');
  await returned.getByTestId('approval-resubmit-btn').click();
  await expect(returned).toHaveCount(0);
  await page.getByRole('button', { name: /E2E 发布审批/ }).first().click();
  await page.getByTestId('approval-command-toggle').click();
  await expect(page.getByTestId('approval-command-text')).toBeVisible();
  await page.getByTestId('approval-approve-btn').click();
  await expect.poll(async () => (await api(request, 'GET', `/api/v1/approvals/${approval.id}`)).status).toBe('已批准');
  const detail = await api(request, 'GET', `/api/v1/approvals/${approval.id}`);
  expect(detail.revision).toBe(2);
  expect(detail.history.map((h: any) => h.revision)).toEqual([1, 2]);

  // 4. 存证核验：收件箱只列“待归档”，先转待归档，再在界面核验（confirm 二次确认）
  const ev = (await api(request, 'GET', `/api/v1/evidence?runId=${run.id}`)).items[0];
  await api(request, 'PATCH', `/api/v1/evidence/${ev.id}/verify`, { status: '待归档', note: '等待人工终审', confirm: true, expectedVersion: 1 });
  await page.reload();
  await openInbox(page);
  await page.getByRole('button', { name: new RegExp(ev.name.replace('.', '\\.')) }).first().click();
  await page.getByTestId('evidence-verify-btn').click();
  await expect.poll(async () => (await api(request, 'GET', `/api/v1/evidence/${ev.id}`)).status).toBe('已核验');
  const verified = await api(request, 'GET', `/api/v1/evidence/${ev.id}`);
  expect(verified.verifiedBy).toBe('local-user');
  expect(verified.verificationNote).toBe('主理人于收件箱核验通过');

  fs.rmSync(projDir, { recursive: true, force: true });
});
