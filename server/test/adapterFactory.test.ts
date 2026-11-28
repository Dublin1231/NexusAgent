import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAdapterFactory } from '../agents/adapterFactory';
import { FakeAgentAdapter } from '../agents/fakeAgentAdapter';
import type { StructuredLogger } from '../logging';
import { removeTempDirWithRetry } from './helpers';

function makeDataDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-adapter-factory-'));
}

function recordingLogger(): { logger: StructuredLogger; messages: string[] } {
  const messages: string[] = [];
  const logger = {
    logDir: '',
    retentionDays: 1,
    log() {},
    debug() {},
    info() {},
    warn(msg: string) {
      messages.push(msg);
    },
    error() {},
    child() {
      return logger;
    },
    getCurrentLogFile() {
      return '';
    },
    cleanup() {
      return 0;
    },
  } as StructuredLogger;
  return { logger, messages };
}

test('adapterFactory：none 返回 null', async () => {
  const dataDir = makeDataDir();
  try {
    assert.equal(createAdapterFactory({ mode: 'none', dataDir }), null);
  } finally {
    await removeTempDirWithRetry(dataDir, 'adapterFactory.test');
  }
});

test('adapterFactory：auto 返回 null', async () => {
  const dataDir = makeDataDir();
  try {
    const { logger } = recordingLogger();
    assert.equal(createAdapterFactory({ mode: 'auto', dataDir, logger }), null);
  } finally {
    await removeTempDirWithRetry(dataDir, 'adapterFactory.test');
  }
});

test('adapterFactory：auto 打 warn 指向 BE-325', async () => {
  const dataDir = makeDataDir();
  try {
    const { logger, messages } = recordingLogger();
    createAdapterFactory({ mode: 'auto', dataDir, logger });
    assert.equal(messages.length, 1);
    assert.match(messages[0], /BE-325/);
  } finally {
    await removeTempDirWithRetry(dataDir, 'adapterFactory.test');
  }
});

test('adapterFactory：fake 返回 FakeAgentAdapter 实例', async () => {
  const dataDir = makeDataDir();
  try {
    const factory = createAdapterFactory({ mode: 'fake', fakeOptions: {}, dataDir });
    assert.ok(factory);
    const adapter = factory();
    assert.ok(adapter instanceof FakeAgentAdapter);
    assert.equal(adapter.id, 'fake');
  } finally {
    await removeTempDirWithRetry(dataDir, 'adapterFactory.test');
  }
});

test('adapterFactory：codex-cli 返回 id=codex-cli 的新实例', async () => {
  const dataDir = makeDataDir();
  try {
    const factory = createAdapterFactory({ mode: 'codex-cli', dataDir });
    assert.ok(factory);
    const adapter = factory();
    assert.equal(adapter.id, 'codex-cli');
    assert.equal(adapter.displayName, 'Codex CLI');
  } finally {
    await removeTempDirWithRetry(dataDir, 'adapterFactory.test');
  }
});

test('adapterFactory：claude-code 返回 id=claude-code 的新实例', async () => {
  const dataDir = makeDataDir();
  try {
    const factory = createAdapterFactory({ mode: 'claude-code', dataDir });
    assert.ok(factory);
    const adapter = factory();
    assert.equal(adapter.id, 'claude-code');
    assert.equal(adapter.displayName, 'Claude Code');
  } finally {
    await removeTempDirWithRetry(dataDir, 'adapterFactory.test');
  }
});

test('adapterFactory：同一 mode 连续两次调用返回不同实例且 id 相同', async () => {
  const dataDir = makeDataDir();
  try {
    for (const mode of ['fake', 'codex-cli', 'claude-code'] as const) {
      const factory = createAdapterFactory({ mode, dataDir });
      assert.ok(factory);
      const first = factory();
      const second = factory();
      assert.notStrictEqual(first, second, `${mode} 不应返回单例`);
      assert.equal(second.id, first.id);
    }
  } finally {
    await removeTempDirWithRetry(dataDir, 'adapterFactory.test');
  }
});
