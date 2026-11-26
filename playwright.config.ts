import { defineConfig } from '@playwright/test';
import os from 'os';
import path from 'path';

const PORT = Number(process.env.E2E_PORT || 4317);
export const E2E_TOKEN = 'e2e-token-placeholder';
const dataDir = path.join(os.tmpdir(), `nexus-e2e-${Date.now()}`);

/**
 * M4 冒烟：真实启动服务（real 数据模式 + Fake 适配器 + 临时数据目录），用构建产物（先跑 npm run build）。
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  retries: 0,
  workers: 1,
  use: { baseURL: `http://127.0.0.1:${PORT}`, headless: true },
  webServer: {
    command: `npx tsx server.ts --port ${PORT}`,
    url: `http://127.0.0.1:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      NODE_ENV: 'production',
      NEXUS_DATA_MODE: 'real',
      NEXUS_FS_MODE: 'real',
      NEXUS_ADAPTER: 'fake',
      NEXUS_DATA_DIR: dataDir,
      NEXUS_LOCAL_TOKEN: E2E_TOKEN,
      NEXUS_ALLOWED_ROOTS: os.tmpdir(),
    },
  },
});
