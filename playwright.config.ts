import { defineConfig } from '@playwright/test';
import os from 'os';
import path from 'path';

const PORT = Number(process.env.E2E_PORT || 4317);
const DEMO_PORT = Number(process.env.E2E_DEMO_PORT || 4318);
const INTERACT_PORT = Number(process.env.E2E_INTERACT_PORT || 4319);
export const E2E_TOKEN = 'e2e-token-placeholder';
const dataDir = path.join(os.tmpdir(), `nexus-e2e-${Date.now()}`);
const demoDataDir = path.join(os.tmpdir(), `nexus-e2e-demo-${Date.now()}`);
const interactDataDir = path.join(os.tmpdir(), `nexus-e2e-interact-${Date.now()}`);

/**
 * M4 冒烟：真实启动服务（real 数据模式 + Fake 适配器 + 临时数据目录），用构建产物（先跑 npm run build）。
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  retries: 0,
  workers: 1,
  use: { baseURL: `http://127.0.0.1:${PORT}`, headless: true },
  webServer: [
    {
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
    {
      command: `npx tsx server.ts --port ${DEMO_PORT}`,
      url: `http://127.0.0.1:${DEMO_PORT}/api/health`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        NODE_ENV: 'production',
        NEXUS_DATA_MODE: 'demo',
        NEXUS_FS_MODE: 'real',
        NEXUS_ADAPTER: 'fake',
        NEXUS_DATA_DIR: demoDataDir,
        NEXUS_LOCAL_TOKEN: E2E_TOKEN,
        NEXUS_ALLOWED_ROOTS: os.tmpdir(),
      },
    },
    {
      command: `npx tsx server.ts --port ${INTERACT_PORT}`,
      url: `http://127.0.0.1:${INTERACT_PORT}/api/health`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        NODE_ENV: 'production',
        NEXUS_DATA_MODE: 'real',
        NEXUS_FS_MODE: 'real',
        NEXUS_ADAPTER: 'fake',
        NEXUS_DATA_DIR: interactDataDir,
        NEXUS_LOCAL_TOKEN: E2E_TOKEN,
        NEXUS_ALLOWED_ROOTS: os.tmpdir(),
      },
    },
  ],
  projects: [
    {
      name: 'real',
      testIgnore: /real-mode-interactions\.spec\.ts/,
    },
    {
      name: 'real-interactions',
      testMatch: /real-mode-interactions\.spec\.ts/,
      grepInvert: /@demo/,
      use: { baseURL: `http://127.0.0.1:${INTERACT_PORT}` },
    },
    {
      name: 'demo',
      testMatch: /real-mode-interactions\.spec\.ts/,
      grep: /@demo/,
      use: { baseURL: `http://127.0.0.1:${DEMO_PORT}` },
    },
  ],
});
