import { test, expect, type Page } from '@playwright/test';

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
