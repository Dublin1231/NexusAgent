import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MagpieVerifyError, verifyMagpieResources } from '../gateway/magpieVerify';

const fixtures: string[] = [];

after(() => {
  for (const dir of fixtures) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeFixture(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-magpie-verify-'));
  fixtures.push(dir);
  return dir;
}

function writeFile(dir: string, relPath: string, content: string): void {
  const target = path.join(dir, ...relPath.split('/'));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}

function hash(content: string): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function writeManifest(dir: string, entries: Array<{ name: string; content: string }>): void {
  const lines = entries.map((entry) => `${hash(entry.content)}  ${entry.name}`);
  fs.writeFileSync(path.join(dir, 'SHA256SUMS'), `${lines.join('\n')}\n`);
}

function assertVerifyError(error: unknown, code: string, file?: string): true {
  assert.ok(error instanceof MagpieVerifyError);
  const issue = error.issues.find((item) => item.code === code && (!file || item.file === file));
  assert.ok(issue, `未找到期望的校验问题：${code} ${file ?? ''}`.trim());
  return true;
}

test('全部一致时通过并返回已校验文件', async () => {
  const dir = makeFixture();
  writeFile(dir, 'magpie-cli-windows-amd64.exe', 'fake-magpie-binary');
  writeFile(dir, 'assets/notice.txt', 'release notice');
  writeManifest(dir, [
    { name: 'magpie-cli-windows-amd64.exe', content: 'fake-magpie-binary' },
    { name: 'assets/notice.txt', content: 'release notice' },
  ]);

  const result = await verifyMagpieResources(dir);

  assert.equal(result.resourceDir, path.resolve(dir));
  assert.deepEqual(result.verifiedFiles, ['magpie-cli-windows-amd64.exe', 'assets/notice.txt']);
});

test('内容篡改时失败并指出文件', async () => {
  const dir = makeFixture();
  writeFile(dir, 'magpie-cli-windows-amd64.exe', 'original');
  writeManifest(dir, [{ name: 'magpie-cli-windows-amd64.exe', content: 'original' }]);
  writeFile(dir, 'magpie-cli-windows-amd64.exe', 'tampered');

  await assert.rejects(
    () => verifyMagpieResources(dir),
    (error) => assertVerifyError(error, 'CHECKSUM_MISMATCH', 'magpie-cli-windows-amd64.exe')
  );
});

test('登记文件缺失时失败', async () => {
  const dir = makeFixture();
  writeFile(dir, 'present.exe', 'present');
  writeManifest(dir, [
    { name: 'present.exe', content: 'present' },
    { name: 'missing.dll', content: 'missing' },
  ]);

  await assert.rejects(
    () => verifyMagpieResources(dir),
    (error) => assertVerifyError(error, 'FILE_MISSING', 'missing.dll')
  );
});

test('文件在登记后被删除时失败', async () => {
  const dir = makeFixture();
  writeFile(dir, 'magpie.exe', 'binary');
  writeManifest(dir, [{ name: 'magpie.exe', content: 'binary' }]);
  fs.rmSync(path.join(dir, 'magpie.exe'));

  await assert.rejects(
    () => verifyMagpieResources(dir),
    (error) => assertVerifyError(error, 'FILE_MISSING', 'magpie.exe')
  );
});

test('未登记的多余文件默认拒绝', async () => {
  const dir = makeFixture();
  writeFile(dir, 'magpie.exe', 'binary');
  writeManifest(dir, [{ name: 'magpie.exe', content: 'binary' }]);
  writeFile(dir, 'extra.dll', 'unexpected');

  await assert.rejects(
    () => verifyMagpieResources(dir),
    (error) => assertVerifyError(error, 'UNEXPECTED_FILE', 'extra.dll')
  );
});

test('空 SHA256SUMS 不会被当作校验通过', async () => {
  const dir = makeFixture();
  fs.writeFileSync(path.join(dir, 'SHA256SUMS'), '');

  await assert.rejects(
    () => verifyMagpieResources(dir),
    (error) => assertVerifyError(error, 'MANIFEST_EMPTY', 'SHA256SUMS')
  );
});

test('清单格式非法时失败', async () => {
  const dir = makeFixture();
  fs.writeFileSync(path.join(dir, 'SHA256SUMS'), 'not-a-valid-manifest-line\n');

  await assert.rejects(
    () => verifyMagpieResources(dir),
    (error) => assertVerifyError(error, 'MANIFEST_INVALID_LINE')
  );
});

test('拒绝清单中的路径越界', async () => {
  const dir = makeFixture();
  fs.writeFileSync(path.join(dir, 'SHA256SUMS'), `${'0'.repeat(64)}  ../outside.exe\n`);

  await assert.rejects(
    () => verifyMagpieResources(dir),
    (error) => assertVerifyError(error, 'MANIFEST_INVALID_PATH')
  );
});
