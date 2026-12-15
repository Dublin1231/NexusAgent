import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const TOKEN = 'e2e-token-placeholder';
const H = { 'x-nexus-local-token': TOKEN };
const DIFF_CONTENT =
  '--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1,2 +1,2 @@\n line0\n-old\n+new\n';

function initGitRepo(dir: string): string {
  execFileSync('git', ['init', '--quiet', dir], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'Nexus E2E'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'nexus-e2e@example.invalid'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'commit', '--allow-empty', '--quiet', '-m', 'init'], { stdio: 'ignore' });
  return execFileSync('git', ['-C', dir, 'rev-parse', '--short=7', 'HEAD'], { encoding: 'utf8' }).trim();
}

async function api(
  request: APIRequestContext,
  method: string,
  url: string,
  data?: unknown
) {
  const res = await request.fetch(url, { method, headers: H, data });
  const body = await res.json();
  expect(body.code, `${method} ${url} → ${JSON.stringify(body)}`).toBe(0);
  return body.data;
}

/** 页面切换有 140ms 退场动画，等旧模块卸载后再断言。 */
async function waitForSingleModule(page: Page) {
  await expect(page.locator('[data-module-view]')).toHaveCount(1);
}

async function ensureChatRightPanel(page: Page) {
  const addTab = page.getByTestId('right-panel-add-tab-btn');
  if (!(await addTab.isVisible().catch(() => false))) {
    await page.getByTestId('right-panel-toggle-btn').click();
  }
  await expect(addTab).toBeVisible();
}

async function openNewTabCard(
  page: Page,
  card: 'subagents' | 'changes' | 'files'
) {
  await ensureChatRightPanel(page);
  await page.getByTestId('right-panel-add-tab-btn').click();
  await expect(page.getByTestId('panel-newtab')).toBeVisible();
  await page.getByTestId(`panel-newtab-card-${card}`).click();
}

async function openGoalFromSidebar(
  page: Page,
  projectName: string,
  title: string
) {
  const showAll = page.getByRole('button', { name: '展开全部' });
  if (await showAll.count()) {
    await showAll.first().click();
  }
  const sidebar = page.getByTestId('sidebar-project-groups');
  await expect(sidebar).toHaveCount(1);
  const projectButton = sidebar.getByRole('button', { name: projectName, exact: true });
  await expect(projectButton).toHaveCount(1);
  if ((await projectButton.getAttribute('aria-expanded')) !== 'true') {
    await projectButton.click();
  }
  const projectGroup = sidebar
    .getByTestId('sidebar-project-group')
    .filter({
      has: page.getByRole('button', { name: projectName, exact: true }),
    });
  await expect(projectGroup).toHaveCount(1);
  const goalButton = projectGroup.getByRole('button').filter({ hasText: title });
  await expect(goalButton).toHaveCount(1);
  await goalButton.click();
  await expect(page.getByTestId('chat-main-column')).toBeVisible();
}

async function setupRealGoal(
  page: Page,
  request: APIRequestContext,
  suffix: string,
  url: string
) {
  const projDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-e2e-interact-'));
  const projectName = path.basename(projDir);
  const commit = initGitRepo(projDir);
  await api(request, 'POST', '/api/v1/projects/open', { path: projDir });

  await page.goto(url);
  await expect(page.getByTestId('workbench-module-stage')).toBeVisible();
  await waitForSingleModule(page);

  const composer = page.getByTestId('start-page-composer-input');
  await expect(composer).toBeVisible();
  const stamp = `${suffix}-${Date.now()}`;
  const title = `E2E 交互 文档整理 ${stamp}`;
  await composer.fill(title);
  await composer.press('Enter');
  await expect
    .poll(async () => {
      const res = await api(request, 'GET', '/api/v1/goals');
      return res.items.some((g: any) => g.title === title);
    })
    .toBe(true);
  const goals = await api(request, 'GET', '/api/v1/goals');
  const goal = goals.items.find((g: any) => g.title === title);
  expect(goal).toBeTruthy();

  const taskId = goal.goalTaskIds[0];
  const run = await api(request, 'POST', '/api/v1/runs', { taskId, commit });
  expect(run.willExecuteCommand).toBe(false);
  await expect
    .poll(async () => (await api(request, 'GET', `/api/v1/runs/${run.id}`)).status)
    .toBe('已完成');

  const diffName = `e2e-changes-${stamp}/src/app.ts`;
  const shotName = `e2e-shot-${stamp}.png`;
  await api(request, 'POST', '/api/v1/evidence', {
    taskId,
    runId: run.id,
    name: diffName,
    type: '代码Diff',
    content: DIFF_CONTENT,
  });
  await api(request, 'POST', '/api/v1/evidence', {
    taskId,
    runId: run.id,
    name: shotName,
    type: '截屏存证',
    content: 'E2E screenshot bytes',
  });
  const evidenceList = await api(request, 'GET', `/api/v1/evidence?runId=${run.id}`);
  const diffEvidence = evidenceList.items.find((item: any) => item.name === diffName);
  expect(diffEvidence).toBeTruthy();

  await page.reload();
  await expect(page.getByTestId('workbench-module-stage')).toBeVisible();
  await waitForSingleModule(page);
  await openGoalFromSidebar(page, projectName, title);
  return { diffName, shotName, diffEvidenceId: diffEvidence.id as string };
}

async function checkChatPanels(
  page: Page,
  data: { diffName: string; shotName: string },
  real: boolean
) {
  await openNewTabCard(page, 'subagents');
  await expect(page.getByTestId('panel-view-subagents')).toBeVisible();
  if (real) {
    await expect(page.getByTestId('subagents-active-empty')).toBeVisible();
    await expect(page.getByTestId('subagent-stop-btn')).toHaveCount(0);
  } else {
    // demo 翻转后 goals 走 apiBacked：buildGoalSubAgents 在 isRealMode=true 时返回空列表
    // （src/utils/sidebarHelpers.ts:1361），空态由 RightPanelTabViews.tsx:413 无条件渲染。
    // 交互控件 subagent-stop-btn 依赖 running/paused 行（RightPanelTabViews.tsx:358-382），故此处为 0。
    await expect(page.getByTestId('subagents-active-empty')).toBeVisible();
    await expect(page.getByTestId('subagent-stop-btn')).toHaveCount(0);
  }

  await openNewTabCard(page, 'changes');
  await expect(page.getByTestId('panel-view-changes')).toBeVisible();
  if (real) {
    // real setup 没有 worktree 变更记录；空态是这里唯一可证实的真实状态。
    await expect(page.getByTestId('changes-empty')).toBeVisible();
    await expect(page.getByTestId('changes-empty')).toHaveText('该任务暂无变更文件');
    await expect(page.getByTestId('changes-file-row')).toHaveCount(0);
    await expect(page.getByTestId('changes-revert-all-btn')).toBeVisible();
    await expect(page.getByTestId('changes-revert-all-btn')).toBeDisabled();
    await expect(page.getByTestId('changes-file-revert-btn')).toHaveCount(0);
    await expect(page.getByTestId('revert-confirm-dialog')).toHaveCount(0);
  } else {
    await expect(page.getByTestId('changes-file-row').first()).toBeVisible();
    await expect(page.getByTestId('changes-revert-all-btn')).toBeVisible();
    await expect(page.getByTestId('changes-file-revert-btn').first()).toBeVisible();
    await page.getByTestId('changes-revert-all-btn').click();
    await expect(page.getByTestId('revert-confirm-dialog')).toBeVisible();
    await page.getByTestId('revert-cancel-btn').click();
    await expect(page.getByTestId('revert-confirm-dialog')).toHaveCount(0);
  }

  await openNewTabCard(page, 'files');
  await page.getByTestId('panel-newtab-file-option').filter({ hasText: data.shotName }).click();
  await expect(page.getByTestId('right-panel-binary-card')).toBeVisible();
  const download = page.getByTestId('right-panel-binary-download-btn');
  await expect(download).toBeVisible();
  await expect(download).toBeEnabled();
}

async function checkFilesPage(
  page: Page,
  evidenceId: string | null,
  real: boolean
) {
  await page.getByTestId('nav-files').click();
  await waitForSingleModule(page);
  await expect(page.getByTestId('files-main-list')).toBeVisible();
  if (real) {
    await expect(page.getByTestId('files-batch-cleanup-btn')).toHaveCount(0);
    await expect(page.getByTestId('files-register-evidence-btn')).toHaveCount(0);
  } else {
    await expect(page.getByTestId('files-batch-cleanup-btn')).toBeVisible();
    await expect(page.getByTestId('files-register-evidence-btn')).toBeVisible();
  }

  const row = evidenceId
    ? page.locator(`[data-evidence-id="${evidenceId}"]`)
    : page.locator('[data-evidence-id]').first();
  await expect(row).toBeVisible();
  await row.click();
  await expect(page.getByTestId('files-panel')).toBeVisible();
  await expect(page.getByTestId('right-panel-tablist')).toBeVisible();
  await expect(page.getByTestId('files-panel-more')).toBeVisible();
  await page.getByTestId('files-panel-more').click();
  await expect(page.getByTestId('files-panel-more-menu')).toBeVisible();
  if (real) {
    await expect(page.getByTestId('files-panel-footer-delete')).toHaveCount(0);
    await expect(page.getByTestId('files-delete-confirm-dialog')).toHaveCount(0);
  } else {
    await page.getByTestId('files-panel-footer-delete').click();
    await expect(page.getByTestId('files-delete-confirm-dialog')).toBeVisible();
    await page.getByTestId('files-delete-cancel-btn').click();
    await expect(page.getByTestId('files-delete-confirm-dialog')).toHaveCount(0);
  }
}

async function checkSettingsAndOnboarding(page: Page, real: boolean) {
  await page.getByTestId('nav-settings').click();
  await waitForSingleModule(page);
  await expect(page.getByTestId('settings-section-preferences')).toBeVisible();

  await page.getByTestId('settings-nav-model-sources').click();
  await expect(page.getByTestId('settings-section-model-sources')).toBeVisible();
  if (!real) {
    // settings 走 apiBacked 后，pickInitialProviderTab 取列表首个 configured&enabled
    // （src/components/modules/settingsProviderTab.ts:12-13），排序后为 claude-code。
    // 这里显式切到 codex 标签再断言其状态，保持 demo 登录态正向对照不依赖默认 tab。
    const codexTab = page.getByTestId('provider-tab-codex');
    await expect(codexTab).toBeVisible();
    await codexTab.click();
  }
  const providerStatus = page.getByTestId('provider-status-codex');
  await expect(providerStatus).toBeVisible();
  const detectLogin = page.getByRole('button', { name: /检测本机登录态/ });
  if (real) {
    await expect(providerStatus).toHaveText('未检测');
    await expect(detectLogin).toBeEnabled();
    await expect(detectLogin).toHaveAccessibleName('检测本机登录态');
  } else {
    await expect(providerStatus).not.toContainText('未检测');
    await expect(providerStatus).not.toContainText('未接入');
    await expect(detectLogin).toBeEnabled();
    await expect(detectLogin).toHaveAccessibleName('检测本机登录态');
  }

  await page.getByTestId('settings-nav-about').click();
  await expect(page.getByTestId('settings-section-about')).toBeVisible();
  const checkUpdate = page.getByRole('button', { name: /检查更新/ });
  if (real) {
    await expect(checkUpdate).toBeDisabled();
    await expect(checkUpdate).toHaveAttribute('aria-label', '检查更新（未接入）');
  } else {
    await expect(checkUpdate).toBeEnabled();
  }

  await page.getByTestId('reopen-onboarding-btn').click();
  const onboarding = page.getByTestId('first-launch-onboarding');
  await expect(onboarding).toBeVisible();
  const onboardingDetect = page.getByTestId('onboarding-detect-btn');
  if (real) {
    await expect(onboardingDetect).toBeDisabled();
    await expect(onboardingDetect).toHaveAttribute(
      'aria-label',
      '检测本机登录态（未接入）'
    );
  } else {
    await expect(onboardingDetect).toBeEnabled();
    await expect(onboardingDetect).toHaveAccessibleName('检测本机登录态');
  }
  await page.getByTestId('onboarding-skip-btn').click();
  await expect(onboarding).toHaveCount(0);
}

async function checkProfileModal(page: Page, real: boolean) {
  await page.getByRole('button', { name: '用户中心与个人设置' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '安全与凭据' }).click();
  const status = dialog.getByTestId('profile-2fa-status');
  await expect(status).toBeVisible();
  if (real) {
    await expect(status).toHaveText('未接入');
    await expect(dialog.getByRole('button', { name: '复制' })).toHaveCount(0);
  } else {
    await expect(status).toHaveText('已开启');
    await expect(dialog.getByRole('button', { name: '复制' })).toHaveCount(1);
  }
  await dialog.getByRole('button', { name: '关闭个人主页' }).click();
  await expect(dialog).toHaveCount(0);
}

async function checkLocalFolderModal(page: Page, real: boolean) {
  await page.getByTestId('nav-settings').click();
  await waitForSingleModule(page);
  await page.getByTestId('settings-nav-preferences').click();
  await expect(page.getByTestId('settings-section-preferences')).toBeVisible();
  await page.getByTestId('settings-nav-project-storage').click();
  await expect(page.getByTestId('settings-section-projects')).toBeVisible();
  await page.getByTestId('settings-add-folder-btn').click();
  const modal = page.getByTestId('local-folder-modal');
  await expect(modal).toBeVisible();
  if (real) {
    await expect(page.getByTestId('local-folder-demo-badge')).toHaveCount(0);
  } else {
    await expect(page.getByTestId('local-folder-demo-badge')).toBeVisible();
  }
  await modal.getByRole('button', { name: '关闭' }).click();
  await expect(modal).toHaveCount(0);
  await page.getByTestId('settings-back-btn').click();
  await waitForSingleModule(page);
}

const REAL_VARIANTS = [
  { label: 'real', url: '/?autostart=1' },
  { label: 'real+?dev=1', url: '/?autostart=1&dev=1' },
] as const;

for (const variant of REAL_VARIANTS) {
  test(`real 模式交互入口守卫（${variant.label}）`, async ({ page, request }) => {
    const data = await setupRealGoal(page, request, variant.label, variant.url);
    await expect(page.locator('meta[name="nexus-data-mode"]')).toHaveAttribute(
      'content',
      'real'
    );
    await checkChatPanels(page, data, true);
    await checkFilesPage(page, data.diffEvidenceId, true);
    await checkSettingsAndOnboarding(page, true);
    await checkProfileModal(page, true);
    await checkLocalFolderModal(page, true);
  });
}

test('demo 模式交互入口正向对照 @demo', async ({ page }) => {
  await page.goto('/?autostart=1');
  await expect(page.locator('meta[name="nexus-data-mode"]')).toHaveAttribute(
    'content',
    'demo'
  );
  await expect(page.getByTestId('workbench-module-stage')).toBeVisible();
  await waitForSingleModule(page);
  await openGoalFromSidebar(page, '客服智能平台', '系统架构设计与落地规划');

  await checkChatPanels(
    page,
    { diffName: 'src/components/modules/SettingsModule.tsx', shotName: '前端自动化回归截屏.png' },
    false
  );
  await checkFilesPage(page, null, false);
  await checkSettingsAndOnboarding(page, false);
  await checkProfileModal(page, false);
  await checkLocalFolderModal(page, false);
});
