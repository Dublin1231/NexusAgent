import { test, expect, type Page } from '@playwright/test';

/** AC-27（编排页部分）：real 模式可见文本不得出现仿真类字样 */
const BANNED_COPY = /演示|仿真|模拟/;

async function openWorkflows(page: Page, dev = false) {
  await page.goto(dev ? '/?autostart=1&dev=1' : '/?autostart=1');
  await page.getByTestId('nav-workflows').click();
}

test('real 模式编排页：预览横幅可见、运行入口不可用、无仿真类字样', async ({ page }) => {
  await openWorkflows(page);

  const banner = page.getByTestId('workflows-preview-banner');
  await expect(banner).toBeVisible();
  await expect(banner).toContainText('可浏览模板，暂不可运行');

  // 模板仍可浏览：预置模板卡片正常展示
  await expect(page.getByTestId('workflow-card-wf-1')).toBeVisible();
  await expect(page.locator('body')).not.toContainText(BANNED_COPY);

  // 进入画布编辑器：试运行入口被禁用
  await page.getByTestId('workflow-open-canvas-wf-1').click();
  await expect(page.getByTestId('workflow-run-btn')).toBeDisabled();
  await expect(page.locator('body')).not.toContainText(BANNED_COPY);

  // 返回列表后仍可打开模板详情
  await page.getByRole('button', { name: '列表' }).click();
  await page.getByTestId('workflow-card-wf-1').click();
  await expect(page.getByTestId('workflows-panel-detail')).toBeVisible();
});

test('?dev=1 保持原行为：无预览横幅、运行入口可用', async ({ page }) => {
  await openWorkflows(page, true);

  await expect(page.getByTestId('workflows-preview-banner')).toHaveCount(0);
  await expect(page.getByTestId('workflow-card-wf-1')).toBeVisible();

  await page.getByTestId('workflow-open-canvas-wf-1').click();
  await expect(page.getByTestId('workflow-run-btn')).toBeEnabled();
});
