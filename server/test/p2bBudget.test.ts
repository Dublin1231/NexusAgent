import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CALL_BUDGET_LIMIT,
  CALL_BUDGET_MISSING_MESSAGE,
  CALL_BUDGET_NO_LOCALAPPDATA_MESSAGE,
  consumeCallBudget,
  getBudgetFilePath,
  readCallBudget,
  requireLocalAppData,
} from '../../scripts/p2/p2b-lib.mjs';

async function withTempDir(
  fn: (dir: string) => void | Promise<void>
): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-p2b-budget-'));
  try {
    await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function withTempLocalAppData(
  fn: (dir: string) => void | Promise<void>
): Promise<void> {
  await withTempDir(async (dir) => {
    const previous = process.env.LOCALAPPDATA;
    process.env.LOCALAPPDATA = dir;
    try {
      await fn(dir);
    } finally {
      if (previous === undefined) delete process.env.LOCALAPPDATA;
      else process.env.LOCALAPPDATA = previous;
    }
  });
}

function budgetPath(dir: string): string {
  return path.join(dir, 'nexus-p2b', 'call-budget.json');
}

function writeBudget(dir: string, value: unknown, prefix = ''): string {
  const filePath = budgetPath(dir);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, prefix + JSON.stringify(value), 'utf8');
  return filePath;
}

test('T1 LOCALAPPDATA 临时目录且文件缺失：read 耗尽、consume 抛错且不建目录', async () => {
  await withTempLocalAppData(async (dir) => {
    const state = readCallBudget();
    assert.equal(state.used, CALL_BUDGET_LIMIT);
    assert.equal(state.limit, CALL_BUDGET_LIMIT);
    assert.equal(state.missing, true);
    assert.equal(state.warning, CALL_BUDGET_MISSING_MESSAGE);
    assert.throws(() => consumeCallBudget('T1'), /预算文件缺失/);
    assert.equal(fs.existsSync(path.join(dir, 'nexus-p2b')), false);
  });
});

test('T2 LOCALAPPDATA 未设置：read 耗尽、consume/getBudgetFilePath/requireLocalAppData 抛错', async () => {
  await withTempDir(async () => {
    const previous = process.env.LOCALAPPDATA;
    delete process.env.LOCALAPPDATA;
    try {
      const state = readCallBudget();
      assert.equal(state.used, CALL_BUDGET_LIMIT);
      assert.equal(state.limit, CALL_BUDGET_LIMIT);
      assert.equal(state.missing, true);
      assert.equal(state.warning, CALL_BUDGET_NO_LOCALAPPDATA_MESSAGE);
      assert.throws(() => consumeCallBudget('T2'), /LOCALAPPDATA 未设置/);
      assert.throws(() => getBudgetFilePath(), /LOCALAPPDATA 未设置/);
      assert.throws(() => requireLocalAppData(), /LOCALAPPDATA 未设置/);
    } finally {
      if (previous === undefined) delete process.env.LOCALAPPDATA;
      else process.env.LOCALAPPDATA = previous;
    }
  });
});

test('T3 LOCALAPPDATA 为相对路径：与 T2 行为相同', async () => {
  await withTempDir(async () => {
    const previous = process.env.LOCALAPPDATA;
    process.env.LOCALAPPDATA = 'rel';
    try {
      const state = readCallBudget();
      assert.equal(state.used, CALL_BUDGET_LIMIT);
      assert.equal(state.limit, CALL_BUDGET_LIMIT);
      assert.equal(state.missing, true);
      assert.equal(state.warning, CALL_BUDGET_NO_LOCALAPPDATA_MESSAGE);
      assert.throws(() => consumeCallBudget('T3'), /LOCALAPPDATA 未设置/);
      assert.throws(() => getBudgetFilePath(), /LOCALAPPDATA 未设置/);
      assert.throws(() => requireLocalAppData(), /LOCALAPPDATA 未设置/);
    } finally {
      if (previous === undefined) delete process.env.LOCALAPPDATA;
      else process.env.LOCALAPPDATA = previous;
    }
  });
});

test('T4 used < limit：consume 递增并追加 history，写入无 BOM', async () => {
  await withTempLocalAppData(async (dir) => {
    const filePath = writeBudget(dir, {
      used: 3,
      limit: 8,
      history: [{ seq: 1 }, { seq: 2 }, { seq: 3 }],
    });
    const state = consumeCallBudget('T4');
    assert.equal(state.used, 4);
    assert.equal(state.history.length, 4);
    assert.equal(state.history[3].seq, 4);

    const bytes = fs.readFileSync(filePath);
    assert.ok(!(bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf));
    const parsed = JSON.parse(bytes.toString('utf8'));
    assert.equal(parsed.used, 4);
    assert.equal(parsed.history.length, 4);
  });
});

test('T5 used >= limit：consume 抛错且文件逐字节不变', async () => {
  await withTempLocalAppData(async (dir) => {
    const filePath = writeBudget(dir, {
      used: 8,
      limit: 8,
      history: [{ seq: 1 }],
    });
    const before = fs.readFileSync(filePath);
    assert.throws(() => consumeCallBudget('T5'), /Call budget exhausted/);
    assert.deepEqual(fs.readFileSync(filePath), before);
  });
});

test('T6 带 BOM 的合法文件：read 正常解析', async () => {
  await withTempLocalAppData(async (dir) => {
    writeBudget(dir, { used: 1, limit: 8, history: [] }, '\uFEFF');
    const state = readCallBudget();
    assert.equal(state.used, 1);
    assert.equal(state.limit, 8);
    assert.deepEqual(state.history, []);
  });
});

test('T7 损坏文件：read/consume 抛错且文件逐字节不变', async () => {
  await withTempLocalAppData(async (dir) => {
    const cases: Array<[string, string]> = [
      ['非 JSON', 'not-json'],
      ['used 为负数', JSON.stringify({ used: -1, limit: 8, history: [] })],
      ['used 为字符串', JSON.stringify({ used: '1', limit: 8, history: [] })],
      ['history 不是数组', JSON.stringify({ used: 1, limit: 8, history: {} })],
    ];
    for (const [name, content] of cases) {
      const filePath = budgetPath(dir);
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, content, 'utf8');
      const before = fs.readFileSync(filePath);
      assert.throws(
        () => readCallBudget(),
        /预算文件损坏，拒绝调用（fail-closed）/,
        `${name} read 应抛错`
      );
      assert.throws(
        () => consumeCallBudget(`T7 ${name}`),
        /预算文件损坏，拒绝调用（fail-closed）/,
        `${name} consume 应抛错`
      );
      assert.deepEqual(fs.readFileSync(filePath), before, `${name} 不应改写文件`);
    }
  });
});
