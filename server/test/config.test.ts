import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import { loadServerConfig, resolveDataDir, ConfigError } from '../config';

test('默认数据模式为 demo，文件系统模式为 demo', () => {
  const c = loadServerConfig({});
  assert.equal(c.dataMode, 'demo');
  assert.equal(c.fsMode, 'demo');
  assert.equal(c.bindHost, '127.0.0.1');
});

test('NEXUS_DATA_MODE 非法值直接报错', () => {
  assert.throws(() => loadServerConfig({ NEXUS_DATA_MODE: 'prod' }), ConfigError);
});

test('real 数据模式要求 NEXUS_FS_MODE=real', () => {
  assert.throws(() => loadServerConfig({ NEXUS_DATA_MODE: 'real' }), /NEXUS_FS_MODE=real/);
  const c = loadServerConfig({ NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real' });
  assert.equal(c.dataMode, 'real');
});

test('real 模式禁止绑定 0.0.0.0（OQ-10）', () => {
  assert.throws(
    () => loadServerConfig({ NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real', NEXUS_BIND_HOST: '0.0.0.0' }),
    /回环/
  );
  assert.throws(
    () => loadServerConfig({ NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real', K_SERVICE: 'x' }),
    /回环/
  );
});

test('real 模式下云端预览恒定关闭', () => {
  const c = loadServerConfig({ NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real', NEXUS_CLOUD_PREVIEW: '1' });
  assert.equal(c.allowCloudPreview, false);
});

test('数据目录：Windows 默认 %LOCALAPPDATA%\\NexusAgent，NEXUS_DATA_DIR 可覆盖（OQ-01）', () => {
  assert.equal(
    resolveDataDir({ LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }, 'win32', 'C:\\Users\\u'),
    'C:\\Users\\u\\AppData\\Local\\NexusAgent'
  );
  assert.equal(
    resolveDataDir({}, 'win32', 'C:\\Users\\u'),
    'C:\\Users\\u\\AppData\\Local\\NexusAgent'
  );
  const override = path.resolve('/tmp/nexus-override');
  assert.equal(resolveDataDir({ NEXUS_DATA_DIR: override }, 'win32', 'C:\\Users\\u'), override);
  const c = loadServerConfig({ NEXUS_DATA_DIR: override });
  assert.equal(c.dbFile, path.join(override, 'nexus.db'));
});

test('NEXUS_SQLITE_DRIVER 只接受已知取值', () => {
  assert.throws(() => loadServerConfig({ NEXUS_SQLITE_DRIVER: 'mysql' }), ConfigError);
  assert.equal(loadServerConfig({ NEXUS_SQLITE_DRIVER: 'node:sqlite' }).sqliteDriver, 'node:sqlite');
});

test('NEXUS_ALLOWED_ROOTS：real 模式未设置时默认取主目录（BE-101）', () => {
  const home = path.resolve('/home/tester');
  const real = { NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real' };
  assert.deepEqual(loadServerConfig(real, home).allowedRoots, [home]);
  assert.deepEqual(loadServerConfig({ ...real, NEXUS_ALLOWED_ROOTS: ' , ' }, home).allowedRoots, [home]);
  assert.deepEqual(
    loadServerConfig({ ...real, NEXUS_ALLOWED_ROOTS: 'D:\\work, E:\\repos ' }, home).allowedRoots,
    ['D:\\work', 'E:\\repos']
  );
});

test('NEXUS_ALLOWED_ROOTS：demo 模式未设置时不限制（BE-101）', () => {
  assert.equal(loadServerConfig({}, '/home/tester').allowedRoots, undefined);
});

test('NEXUS_ADAPTER：允许 fake/none/codex-cli/claude-code/auto，非法值报错（BE-311）', () => {
  assert.equal(loadServerConfig({}).adapterMode, 'fake');
  assert.equal(loadServerConfig({ NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real' }).adapterMode, 'none');

  for (const mode of ['fake', 'none', 'codex-cli', 'claude-code', 'auto'] as const) {
    assert.equal(loadServerConfig({ NEXUS_ADAPTER: ` ${mode} ` }).adapterMode, mode);
  }

  assert.throws(
    () => loadServerConfig({ NEXUS_ADAPTER: 'gemini-cli' }),
    (err: unknown) =>
      err instanceof ConfigError &&
      /fake \/ none \/ codex-cli \/ claude-code \/ auto/.test(err.message) &&
      /当前为：gemini-cli/.test(err.message)
  );
});

test('认证模式：Codex 默认 gateway，非法值 fail-closed；Claude 按 ANTHROPIC_BASE_URL 推导', () => {
  assert.equal(loadServerConfig({}).codexAuthMode, 'gateway');
  assert.equal(loadServerConfig({}).claudeAuthMode, 'cli');
  assert.equal(loadServerConfig({ ANTHROPIC_BASE_URL: 'http://127.0.0.1:3425' }).claudeAuthMode, 'gateway');

  assert.throws(
    () => loadServerConfig({ NEXUS_CODEX_AUTH_MODE: 'magic' }),
    (err: unknown) =>
      err instanceof ConfigError &&
      /NEXUS_CODEX_AUTH_MODE 只能是 gateway 或 cli/.test(err.message) &&
      /当前为：magic/.test(err.message)
  );
  assert.equal(loadServerConfig({ NEXUS_CODEX_AUTH_MODE: ' cli ' }).codexAuthMode, 'cli');

  assert.throws(
    () => loadServerConfig({ NEXUS_CLAUDE_AUTH_MODE: 'gateway' }),
    /需要同时设置 ANTHROPIC_BASE_URL/
  );
  assert.throws(
    () =>
      loadServerConfig({
        NEXUS_CLAUDE_AUTH_MODE: 'cli',
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:3425',
      }),
    /不能同时设置 ANTHROPIC_BASE_URL/
  );
  assert.throws(
    () => loadServerConfig({ NEXUS_CLAUDE_AUTH_MODE: 'invalid' }),
    /NEXUS_CLAUDE_AUTH_MODE 只能是 gateway 或 cli/
  );
  assert.equal(
    loadServerConfig({
      NEXUS_CLAUDE_AUTH_MODE: 'gateway',
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:3425',
    }).claudeAuthMode,
    'gateway'
  );
  assert.equal(
    loadServerConfig({
      NEXUS_CLAUDE_AUTH_MODE: 'cli',
    }).claudeAuthMode,
    'cli'
  );
});

test('NEXUS_CODEX_HOME 显式值去空白后进入配置', () => {
  const c = loadServerConfig({ NEXUS_CODEX_HOME: '  H:\\managed\\codex-home  ' });
  assert.equal(c.codexHome, 'H:\\managed\\codex-home');
  assert.equal(loadServerConfig({ NEXUS_CODEX_HOME: '   ' }).codexHome, undefined);
});
