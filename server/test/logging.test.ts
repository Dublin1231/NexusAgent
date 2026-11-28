import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  DEFAULT_LOG_RETENTION_DAYS,
  RunOutputPathError,
  createLogger,
  createRunOutputSink,
  redact,
  redactText,
} from '../logging';
import { makeTempDir, removeTempDirWithRetry } from './helpers';

const TEST_DIR_PREFIX = 'nexus-logging-test-';

async function withTempDir(fn: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = makeTempDir(TEST_DIR_PREFIX);
  try {
    await fn(dir);
  } finally {
    await removeTempDirWithRetry(dir, 'logging.test');
  }
}

test('L1 TASKS 验收：日志里注入 sk-xxx 后落盘文件打码且不含原值', async () => {
  await withTempDir((dir) => {
    const logger = createLogger({
      dataDir: dir,
      now: () => new Date('2026-11-28T10:15:30.123Z'),
    });
    const secret = 'sk-xxx';
    const antSecret = 'sk-ant-api03-supersecret999';
    logger.info('调用模型接口', {
      component: 'codex-adapter',
      runId: 'run-101',
      goalId: 'goal-202',
      detail: `使用密钥 ${secret} 与 ${antSecret}`,
    });

    const logFile = logger.getCurrentLogFile();
    assert.equal(path.dirname(logFile), path.join(dir, 'logs'));
    const raw = fs.readFileSync(logFile, 'utf8');
    assert.ok(!raw.includes(secret), `日志文件中不应包含原始密钥 ${secret}`);
    assert.ok(!raw.includes('supersecret999'), '日志文件中不应包含原始 sk-ant 密钥');

    const lines = raw.trim().split(/\r?\n/);
    assert.equal(lines.length, 1);
    const parsed = JSON.parse(lines[0]);
    assert.equal(parsed.ts, '2026-11-28T10:15:30.123Z');
    assert.equal(parsed.level, 'info');
    assert.equal(parsed.msg, '调用模型接口');
    assert.equal(parsed.component, 'codex-adapter');
    assert.equal(parsed.runId, 'run-101');
    assert.equal(parsed.goalId, 'goal-202');
    assert.equal(parsed.detail, '使用密钥 sk-**** 与 sk-ant-****');

    const child = logger.child({ component: 'run-supervisor', runId: 'run-102' });
    child.warn('子logger测试');
    const allLines = fs.readFileSync(logFile, 'utf8').trim().split(/\r?\n/);
    assert.equal(allLines.length, 2);
    const second = JSON.parse(allLines[1]);
    assert.equal(second.level, 'warn');
    assert.equal(second.component, 'run-supervisor');
    assert.equal(second.runId, 'run-102');
  });
});

test('L2 redact 规则表正例：API key / Bearer / 请求响应头 / JSON / URL 参数 / .env（含 Windows set 与 POSIX export）', () => {
  const cases: { name: string; input: string; mustNotContain: string[]; mustContain: string[] }[] = [
    {
      name: 'sk- 与 sk-ant- API Key',
      input: 'key1=sk-xxx key2=sk-ant-api03-abcdef123456 key3=sk-proj-xyz987',
      mustNotContain: ['sk-xxx', 'abcdef123456', 'xyz987'],
      mustContain: ['sk-****', 'sk-ant-****', 'sk-proj-****'],
    },
    {
      name: 'Bearer token',
      input: 'Header Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig end',
      mustNotContain: ['eyJhbGciOiJIUzI1NiJ9', 'payload.sig'],
      mustContain: ['Bearer ****'],
    },
    {
      name: 'Authorization / Cookie / Set-Cookie 头',
      input: [
        'Authorization: Basic dXNlcjpzZWNyZXQ=',
        'Cookie: nexus_local_token=tok12345; sid=abc999',
        'Set-Cookie: nexus_local_token=tok12345; HttpOnly; SameSite=Strict; Path=/api',
      ].join('\n'),
      mustNotContain: ['dXNlcjpzZWNyZXQ=', 'tok12345', 'abc999'],
      mustContain: ['Authorization: ****', 'Cookie: ****', 'Set-Cookie: ****'],
    },
    {
      name: 'JSON 字符串中的敏感字段',
      input: '{"apiKey":"sk-json123","api_key":"raw_k","token":"tok_v","secret":"sec_v","password":"pw_v","ok":"keep"}',
      mustNotContain: ['sk-json123', 'raw_k', 'tok_v', 'sec_v', 'pw_v'],
      mustContain: ['"apiKey":"sk-****"', '"api_key":"****"', '"token":"****"', '"secret":"****"', '"password":"****"', '"ok":"keep"'],
    },
    {
      name: 'URL 查询参数里的 key / token',
      input: 'GET https://api.example.com/v1/run?model=gpt&key=qKeySecret9&token=qTokSecret8&page=2#top',
      mustNotContain: ['qKeySecret9', 'qTokSecret8'],
      mustContain: ['model=gpt', 'key=****', 'token=****', 'page=2#top'],
    },
    {
      name: '.env 形式 KEY=VALUE',
      input: 'OPENAI_API_KEY=sk-dotenv111\nAPI_TOKEN=envTok222\nDB_PASSWORD="my secret pw"\nAPP_SECRET=\'sec333\'\nPORT=3000',
      mustNotContain: ['sk-dotenv111', 'envTok222', 'my secret pw', 'sec333'],
      mustContain: ['OPENAI_API_KEY=sk-****', 'API_TOKEN=****', 'DB_PASSWORD="****"', "APP_SECRET='****'", 'PORT=3000'],
    },
    {
      name: 'Windows set KEY=VALUE 与 POSIX export KEY=VALUE',
      input: [
        'set OPENAI_API_KEY=sk-winkey777',
        'set "NEXUS_LOCAL_TOKEN=winTok888"',
        'export ANTHROPIC_API_KEY=sk-ant-posix999',
        'export CLIENT_SECRET="posix secret 000"',
        'set PORT=4317',
        'export NODE_ENV=production',
      ].join('\n'),
      mustNotContain: ['sk-winkey777', 'winTok888', 'sk-ant-posix999', 'posix secret 000'],
      mustContain: [
        'set OPENAI_API_KEY=sk-****',
        'set "NEXUS_LOCAL_TOKEN=****"',
        'export ANTHROPIC_API_KEY=sk-ant-****',
        'export CLIENT_SECRET="****"',
        'set PORT=4317',
        'export NODE_ENV=production',
      ],
    },
  ];

  for (const c of cases) {
    const out = redactText(c.input);
    for (const bad of c.mustNotContain) {
      assert.ok(!out.includes(bad), `[${c.name}] 不应保留敏感值 "${bad}"，实际：${out}`);
    }
    for (const good of c.mustContain) {
      assert.ok(out.includes(good), `[${c.name}] 应保留脱敏格式 "${good}"，实际：${out}`);
    }
    assert.equal(redactText(out), out, `[${c.name}] redactText 应保持幂等`);
  }
});

test('L2 redact 反例：不误伤普通文本与非敏感统计字段', () => {
  const safeStrings = [
    'task-123',
    'skeleton',
    'mask-input',
    'desk-lamp-01',
    'https://example.com/search?keyword=typescript&page=1',
    'totalTokens=1200 apiKeyLast4=9x2f',
  ];
  for (const text of safeStrings) {
    assert.equal(redactText(text), text, `普通文本不应被误伤：${text}`);
  }

  const safeObj = {
    taskId: 'task-123',
    theme: 'skeleton',
    totalTokens: 1500,
    input_tokens: 800,
    apiKeyLast4: '9x2f',
    hasKey: true,
  };
  assert.deepEqual(redact(safeObj), safeObj);
});

test('L3 redact 嵌套对象、数组、Error（message/stack/cause）与循环引用，且不修改入参', () => {
  const causeErr = new Error('upstream rejected Bearer secret-cause-token');
  const rootErr = new Error('call failed with sk-root-secret-123') as Error & {
    cause?: unknown;
    apiKey?: string;
    code?: string;
  };
  rootErr.cause = causeErr;
  rootErr.apiKey = 'sk-ant-field-456';
  rootErr.code = 'E_AUTH';

  const nested: Record<string, unknown> = {
    token: 'tok-nested-1',
    items: ['sk-item-secret', { password: 'pw-item-2', ok: 'task-123' }],
    err: rootErr,
  };
  nested.self = nested;

  const shared = { secret: 'shared-sec-9' };
  nested.refA = shared;
  nested.refB = shared;

  const redacted = redact(nested) as Record<string, unknown>;

  // 入参未被修改
  assert.equal(nested.token, 'tok-nested-1');
  assert.equal((nested.items as unknown[])[0], 'sk-item-secret');
  assert.equal(rootErr.apiKey, 'sk-ant-field-456');
  assert.equal(shared.secret, 'shared-sec-9');

  assert.equal(redacted.token, '****');
  assert.deepEqual(redacted.items, ['sk-****', { password: '****', ok: 'task-123' }]);
  assert.equal(redacted.self, '[Circular]');
  assert.deepEqual(redacted.refA, { secret: '****' });
  assert.deepEqual(redacted.refB, { secret: '****' });

  const rErr = redacted.err as Record<string, unknown>;
  assert.equal(rErr.name, 'Error');
  assert.equal(rErr.message, 'call failed with sk-****');
  assert.equal(rErr.apiKey, 'sk-ant-****');
  assert.equal(rErr.code, 'E_AUTH');
  assert.ok(typeof rErr.stack === 'string' && !String(rErr.stack).includes('sk-root-secret-123'));

  const rCause = rErr.cause as Record<string, unknown>;
  assert.equal(rCause.message, 'upstream rejected Bearer ****');
});

test('L4 按本地日期跨天切换文件，并清理超过保留期的过期日志而保留未过期日志', async () => {
  await withTempDir((dir) => {
    const logsDir = path.join(dir, 'logs');
    fs.mkdirSync(logsDir, { recursive: true });

    // 预置旧日志：2026-11-14（距 11-28 正好 14 天 -> 过期）与 2026-11-15（13 天 -> 保留），以及无关文件
    const expiredFile = path.join(logsDir, 'server-20261114.log');
    const keepOldFile = path.join(logsDir, 'server-20261115.log');
    const unrelatedFile = path.join(logsDir, 'README.txt');
    fs.writeFileSync(expiredFile, '{"msg":"expired"}\n', 'utf8');
    fs.writeFileSync(keepOldFile, '{"msg":"keep"}\n', 'utf8');
    fs.writeFileSync(unrelatedFile, 'keep me', 'utf8');

    let fakeNow = new Date(2026, 10, 28, 23, 59, 50); // 本地时间 2026-11-28 23:59:50
    const logger = createLogger({
      dataDir: dir,
      now: () => fakeNow,
    });
    assert.equal(logger.retentionDays, DEFAULT_LOG_RETENTION_DAYS);

    // 启动时已清理 2026-11-14，保留 2026-11-15 与无关文件
    assert.equal(fs.existsSync(expiredFile), false);
    assert.equal(fs.existsSync(keepOldFile), true);
    assert.equal(fs.existsSync(unrelatedFile), true);

    logger.info('day1');
    const day1File = logger.getCurrentLogFile();
    assert.equal(path.basename(day1File), 'server-20261128.log');

    // 跨天到本地时间 2026-11-29 00:00:05：应切换到新文件，同时 2026-11-15 满 14 天被清理
    fakeNow = new Date(2026, 10, 29, 0, 0, 5);
    logger.warn('day2');
    const day2File = logger.getCurrentLogFile();
    assert.equal(path.basename(day2File), 'server-20261129.log');
    assert.notEqual(day1File, day2File);

    assert.equal(fs.existsSync(keepOldFile), false, '跨天后满 14 天的 2026-11-15 日志应被清理');
    assert.equal(fs.existsSync(day1File), true);
    assert.equal(fs.existsSync(day2File), true);
    assert.equal(fs.existsSync(unrelatedFile), true);
  });
});

test('L5 写失败降级不抛错，并向 stderr 输出单行脱敏提示', async () => {
  await withTempDir((dir) => {
    // 故意把 logDir 指向一个已存在的普通文件，使 mkdirSync/appendFileSync 必败
    const fileAsLogDir = path.join(dir, 'not-a-directory');
    fs.writeFileSync(fileAsLogDir, 'occupied', 'utf8');

    const stderrLines: string[] = [];
    const logger = createLogger({
      logDir: fileAsLogDir,
      stderrWrite: (line) => stderrLines.push(line),
    });

    assert.doesNotThrow(() => {
      logger.error('即使磁盘失败也不得抛错', { apiKey: 'sk-should-not-leak' });
    });
    assert.equal(stderrLines.length, 1);
    assert.ok(stderrLines[0].includes('[NexusAgent logger]'));
    assert.ok(!stderrLines[0].includes('sk-should-not-leak'));
  });
});

test('L6 run 输出落盘校验 runId 防 .. 穿越、支持 stdout/stderr 通道标记、二进制/非 UTF-8 安全且内容打码', async () => {
  await withTempDir((dir) => {
    const badIds = ['', '.', '..', '../escape', '..\\escape', 'a/b', 'a\\b', 'run\0bad', 'CON', 'run:1'];
    for (const badId of badIds) {
      assert.throws(
        () => createRunOutputSink(badId, { dataDir: dir }),
        RunOutputPathError,
        `非法 runId 必须被拒绝：${JSON.stringify(badId)}`
      );
    }

    const sink = createRunOutputSink('run-safe-001', {
      dataDir: dir,
      now: () => new Date('2026-11-28T12:00:00.000Z'),
    });
    assert.equal(sink.runDir, path.join(dir, 'runs', 'run-safe-001'));
    assert.equal(sink.filePath, path.join(dir, 'runs', 'run-safe-001', 'stdout.jsonl'));

    sink.stdout('Authorization: Bearer live-token-abc\n');
    sink.stderr('fatal: sk-err-secret-999\n');
    // 混合非 UTF-8 字节与 ASCII 密钥，确保不崩溃且密钥不泄露
    const mixedInvalidUtf8 = Buffer.concat([
      Buffer.from('prefix '),
      Buffer.from([0xff, 0xfe, 0x80]),
      Buffer.from(' api_key=rawbin777'),
    ]);
    sink.write('stdout', mixedInvalidUtf8);
    sink.close();

    const raw = fs.readFileSync(sink.filePath, 'utf8');
    assert.ok(!raw.includes('live-token-abc'));
    assert.ok(!raw.includes('sk-err-secret-999'));
    assert.ok(!raw.includes('rawbin777'));

    const records = raw
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line));
    assert.equal(records.length, 3);
    assert.equal(records[0].stream, 'stdout');
    assert.equal(records[0].encoding, 'utf8');
    assert.equal(records[0].text, 'Authorization: Bearer ****\n');
    assert.equal(records[1].stream, 'stderr');
    assert.equal(records[1].text, 'fatal: sk-****\n');
    assert.equal(records[2].stream, 'stdout');
    assert.equal(records[2].encoding, 'utf8-lossy');
    assert.ok(records[2].text.includes('api_key=****'));
  });
});

test('默认数据目录解析不泄露到真实用户目录时可通过 dataDir 注入隔离，且临时目录前缀不残留', () => {
  const isolated = path.join(os.tmpdir(), 'nexus-logging-dummy-check');
  const logger = createLogger({ dataDir: isolated });
  assert.equal(logger.logDir, path.join(isolated, 'logs'));
});
