import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

/**
 * AC-27（诚实文字扫描）：real 模式 + 生产构建下，逐个打开一级页面与设置页各分区，
 * 可见文本中不得出现「演示 / 仿真 / 模拟」。
 *
 * 扫描范围（编排页由 FE-09 覆盖，本用例不列）：
 * - 一级页面：对话、任务、存证、运行、收件箱、设置
 * - 设置分区：个人资料、偏好设置、键盘快捷键、项目与本地目录、模型来源、
 *   执行者、模型分工与编排、预授权规则、工作树、关于与更新
 * - 个人资料弹窗：个人资料、安全与凭据、消息提醒
 */
const TOP_LEVEL_PAGES = [
  { key: 'chat', name: '对话' },
  { key: 'tasks', name: '任务' },
  { key: 'files', name: '存证' },
  { key: 'runs', name: '运行' },
] as const;

const SETTINGS_SECTIONS = [
  { tab: 'profile', section: 'profile', name: '个人资料' },
  { tab: 'preferences', section: 'preferences', name: '偏好设置' },
  { tab: 'shortcuts', section: 'shortcuts', name: '键盘快捷键' },
  { tab: 'project-storage', section: 'projects', name: '项目与本地目录' },
  { tab: 'model-sources', section: 'model-sources', name: '模型来源' },
  { tab: 'executors', section: 'executors', name: '执行者' },
  { tab: 'model-orchestration', section: 'orchestration', name: '模型分工与编排' },
  { tab: 'pre-auth', section: 'pre-auth', name: '预授权规则' },
  { tab: 'worktree', section: 'worktree', name: '工作树' },
  { tab: 'about', section: 'about', name: '关于与更新' },
] as const;

const FORBIDDEN_WORDS = ['演示', '仿真', '模拟'];
const TOKEN = 'e2e-token-placeholder';
const LOCAL_HEADERS = { 'x-nexus-local-token': TOKEN };
const REAL_FIXTURE_BASE = `http://127.0.0.1:${process.env.E2E_INTERACT_PORT ?? 4319}`;
const DEMO_BASE = `http://127.0.0.1:${process.env.E2E_DEMO_PORT ?? 4318}`;

function initGitRepo(dir: string): string {
  execFileSync('git', ['init', '--quiet', dir], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'Nexus E2E'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'nexus-e2e@example.invalid'], {
    stdio: 'ignore',
  });
  execFileSync('git', ['-C', dir, 'commit', '--allow-empty', '--quiet', '-m', 'init'], {
    stdio: 'ignore',
  });
  return execFileSync('git', ['-C', dir, 'rev-parse', '--short=7', 'HEAD'], {
    encoding: 'utf8',
  }).trim();
}

async function api(
  request: APIRequestContext,
  base: string,
  method: string,
  url: string,
  data?: unknown
) {
  const res = await request.fetch(`${base}${url}`, {
    method,
    headers: LOCAL_HEADERS,
    data,
  });
  const body = await res.json();
  expect(body.code, `${method} ${url} → ${JSON.stringify(body)}`).toBe(0);
  return body.data;
}

async function expectNoDemoWords(page: Page, scope: string) {
  const text = await page.locator('body').innerText();
  for (const word of FORBIDDEN_WORDS) {
    const index = text.indexOf(word);
    const excerpt =
      index >= 0 ? text.slice(Math.max(0, index - 40), index + 40).replace(/\s+/g, ' ') : '';
    expect(index, `${scope} 的可见文本出现「${word}」：…${excerpt}…`).toBe(-1);
  }
}

/** 页面切换有 140ms 退场动画，等旧模块卸载后再扫描，避免把退场 DOM 当成可见文本。 */
async function waitForSingleModule(page: Page) {
  await expect(page.locator('[data-module-view]')).toHaveCount(1);
}

test('AC-27：real 运行页展开步骤与运行日志弹层无演示字样，暂停控件隐藏', async ({
  page,
  request,
}) => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-rc1a-ac27-'));
  const commit = initGitRepo(projectDir);
  const project = await api(request, REAL_FIXTURE_BASE, 'POST', '/api/v1/projects/open', {
    path: projectDir,
  });
  const created = await api(request, REAL_FIXTURE_BASE, 'POST', '/api/v1/goals', {
    projectId: project.id,
    prompt: 'RC-1 AC-27 文档整理',
    divisionMode: 'single',
    providerId: 'codex',
    model: 'gpt-5.3-codex',
    autoDispatch: false,
  });
  const taskId = created.goal.goalTaskIds[0];
  expect(taskId).toBeTruthy();

  const run = await api(request, REAL_FIXTURE_BASE, 'POST', '/api/v1/runs', {
    taskId,
    commit: project.commit ?? commit,
  });
  expect(run.willExecuteCommand).toBe(false);
  await expect
    .poll(async () => {
      const detail = await api(request, REAL_FIXTURE_BASE, 'GET', `/api/v1/runs/${run.id}`);
      return detail.status;
    })
    .toBe('已完成');

  const steps = await api(
    request,
    REAL_FIXTURE_BASE,
    'GET',
    `/api/v1/runs/${run.id}/steps?afterSeq=0&limit=100`
  );
  const summaryStep = steps.items.find(
    (step: { detail?: { summary?: unknown } }) =>
      typeof step.detail?.summary === 'string' && step.detail.summary.trim().length > 0
  );
  if (!summaryStep) throw new Error('Fake 运行未生成带 detail.summary 的步骤');

  await page.goto(`${REAL_FIXTURE_BASE}/?autostart=1`);
  await expect(page.locator('meta[name="nexus-data-mode"]')).toHaveAttribute('content', 'real');
  const stage = page.getByTestId('workbench-module-stage');
  await expect(stage).toBeVisible();
  await waitForSingleModule(page);

  await page.getByTestId('nav-runs').click();
  await waitForSingleModule(page);
  await expect(stage).toHaveAttribute('data-active-module', 'runs');

  const runButton = page.locator(`[data-run-id="${run.id}"]`);
  await expect(runButton).toHaveCount(1);
  await runButton.click();
  const detail = page.getByTestId('runs-panel-detail');
  await expect(detail).toHaveCount(1);
  await expect(detail).toBeVisible();

  const stepCard = page.getByTestId(`run-step-card-step-${summaryStep.seq}`);
  await expect(stepCard).toHaveCount(1);
  await expect(stepCard).toBeVisible();
  const stepToggle = page.getByTestId(`run-step-toggle-step-${summaryStep.seq}`);
  await expect(stepToggle).toHaveCount(1);
  await stepToggle.click();
  const rawHeader = stepCard.getByText(/^原始事件( #\d+)?$/);
  await expect(rawHeader).toHaveCount(1);
  await expect(rawHeader).toBeVisible();
  await expect(stepCard.getByText('正在读取原始事件...', { exact: true })).toHaveCount(0);
  await expect(stepCard.getByText('该步骤未关联原始事件', { exact: true })).toHaveCount(0);
  const rawPre = stepCard.locator('pre');
  await expect(rawPre).toHaveCount(1);
  await expect(rawPre).toContainText(`"sequence": ${summaryStep.sourceSequence}`);
  const logBtn = stepCard.getByRole('button', { name: '日志', exact: true });
  await expect(logBtn).toHaveCount(1);
  await expect(logBtn).toBeVisible();
  await expect(page.getByTestId('runs-panel-pause-btn')).toHaveCount(0);
  await expectNoDemoWords(page, 'real 运行页展开步骤');

  await logBtn.click();
  const logModal = page.getByTestId('run-log-modal');
  await expect(logModal).toHaveCount(1);
  await expect(logModal).toBeVisible();
  await expect(logModal).toContainText('运行日志');
  await expectNoDemoWords(page, 'real 运行日志弹层');
});

test('AC-27 正向对照：demo 运行页仍显示暂停/继续控件', async ({ page }) => {
  await page.goto(`${DEMO_BASE}/?autostart=1`);
  await expect(page.locator('meta[name="nexus-data-mode"]')).toHaveAttribute('content', 'demo');
  const stage = page.getByTestId('workbench-module-stage');
  await expect(stage).toBeVisible();
  await waitForSingleModule(page);

  await page.getByTestId('nav-runs').click();
  await waitForSingleModule(page);
  await expect(stage).toHaveAttribute('data-active-module', 'runs');

  const runButton = page.locator('[data-run-id="run-3"]');
  await expect(runButton).toHaveCount(1);
  await runButton.click();
  await expect(page.getByTestId('runs-panel-detail')).toBeVisible();
  const pauseButton = page.getByTestId('runs-panel-pause-btn');
  await expect(pauseButton).toHaveCount(1);
  await expect(pauseButton).toContainText('继续');
});

test('AC-27：real 模式全页面与设置分区无「演示/仿真/模拟」', async ({ page }) => {
  await page.goto('/?autostart=1');
  await expect(page.locator('meta[name="nexus-data-mode"]')).toHaveAttribute('content', 'real');
  const stage = page.getByTestId('workbench-module-stage');
  await expect(stage).toBeVisible();
  await waitForSingleModule(page);

  for (const item of TOP_LEVEL_PAGES) {
    await page.getByTestId(`nav-${item.key}`).click();
    await waitForSingleModule(page);
    await expect(stage).toHaveAttribute('data-active-module', item.key);
    await expectNoDemoWords(page, `一级页面「${item.name}」`);
  }

  await page.getByTestId('topbar-decisions-btn').click();
  await page.getByRole('button', { name: /打开全部收件箱/ }).click();
  await waitForSingleModule(page);
  await expect(stage).toHaveAttribute('data-active-module', 'inbox');
  await expectNoDemoWords(page, '一级页面「收件箱」');

  await page.getByTestId('nav-settings').click();
  await waitForSingleModule(page);
  await expect(stage).toHaveAttribute('data-active-module', 'settings');
  await expect(page.getByTestId('settings-section-preferences')).toBeVisible();
  await expect(page.getByTestId('settings-nav-friends')).toHaveCount(0);

  for (const item of SETTINGS_SECTIONS) {
    await page.getByTestId(`settings-nav-${item.tab}`).click();
    await expect(page.getByTestId(`settings-section-${item.section}`)).toBeVisible();
    await expectNoDemoWords(page, `设置分区「${item.name}」`);
  }

  await page.getByTestId('settings-back-btn').click();
  await waitForSingleModule(page);
  await page.getByRole('button', { name: '用户中心与个人设置' }).click();
  const profileDialog = page.getByRole('dialog');
  await expect(profileDialog).toBeVisible();

  for (const tab of ['个人资料', '安全与凭据', '消息提醒']) {
    await profileDialog.getByRole('button', { name: tab }).click();
    await expectNoDemoWords(page, `个人资料弹窗「${tab}」`);
  }

  await profileDialog.getByRole('button', { name: '关闭个人主页' }).click();
  await expect(profileDialog).toHaveCount(0);
});
