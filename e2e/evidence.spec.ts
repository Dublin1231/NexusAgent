import { expect, test } from '@playwright/test';

function evidenceRecord(id: string, type: string) {
  return {
    id,
    name: `${id}.log`,
    size: '2 KB',
    type,
    taskGroup: 'M1-5',
    taskGroupCompleteness: '1/1',
    taskId: 'task-1',
    taskTitle: '存证真实接口',
    submitter: 'local-user',
    updatedAt: '2026-12-11T10:00:00.000Z',
    status: '待归档',
    branch: 'merge/m1-5',
    commit: 'abc1234',
    hash: 'a'.repeat(64),
    chain: [],
    version: 1,
  };
}

test('存证真实列表在 real 模式下渲染审批记录，demo 下入口可见', async ({ page }) => {
  const calls: string[] = [];
  await page.route('**/api/v1/evidence**', async (route) => {
    const url = route.request().url();
    calls.push(url);
    if (url.includes('/archived/list')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          code: 0,
          message: 'OK',
          data: { items: [], total: 0, page: 1, pageSize: 20, hasMore: false },
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        code: 0,
        message: 'OK',
        data: {
          items: [evidenceRecord('ev-real', '审批记录')],
          total: 1,
          page: 1,
          pageSize: 20,
          hasMore: false,
        },
      }),
    });
  });

  await page.goto('http://127.0.0.1:4317/?autostart=1');
  const filesNav = page.getByRole('button', { name: /存证|文件/ });
  await expect(filesNav.first()).toBeVisible();
  await filesNav.first().click();

  const table = page.getByTestId('files-evidence-table');
  await expect(table).toBeVisible();
  await expect(table).toContainText('审批记录');
  await expect.poll(() => calls.some((url) => url.includes('/api/v1/evidence'))).toBe(true);
});

test('@demo 存证页在 demo 模式通过 API 读取种子数据', async ({ page }) => {
  const listRequest = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return request.method() === 'GET' && url.pathname === '/api/v1/evidence';
  });

  await page.goto('http://127.0.0.1:4318/?autostart=1');
  const filesNav = page.getByRole('button', { name: /存证|文件/ });
  await expect(filesNav.first()).toBeVisible();
  await filesNav.first().click();

  const seedTable = page
    .getByTestId('files-evidence-table')
    .filter({ hasText: '系统架构设计文档 v1.0.md' });
  await expect(seedTable).toHaveCount(1);
  await expect(seedTable).toBeVisible();
  await expect(page.getByText('系统架构设计文档 v1.0.md', { exact: true })).toBeVisible();
  await expect(page.getByText('暂无匹配存证', { exact: true })).toHaveCount(0);
  await listRequest;
});
