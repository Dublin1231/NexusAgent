import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MagpieAclError,
  assertSafeMagpieAclTarget,
  tightenMagpieDataDirAcl,
} from '../gateway/magpieAcl';

const fakeUserProfile = 'C:\\Users\\alice';
const fakeLocalAppData = `${fakeUserProfile}\\AppData\\Local`;
const fakeEnv: Record<string, string | undefined> = {
  USERPROFILE: fakeUserProfile,
  LOCALAPPDATA: fakeLocalAppData,
  SystemRoot: 'C:\\Windows',
  WINDIR: 'C:\\Windows',
  ProgramFiles: 'C:\\Program Files',
  'ProgramFiles(x86)': 'C:\\Program Files (x86)',
  ProgramData: 'C:\\ProgramData',
};

const fakeSid = 'S-1-5-21-1111-2222-3333-1001';

function makeTempDir(prefix = 'nexus-be402-acl-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function readCurrentUserIdentity(): { sid: string; accountName: string | null } {
  const output = execFileSync('whoami.exe', ['/user', '/fo', 'csv', '/nh'], {
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const sid = /S-1-\d+(?:-\d+)+/i.exec(output)?.[0];
  assert.ok(sid, `无法解析 whoami 输出：${output}`);
  const accountName = /^"([^"]+)"/.exec(output.trim())?.[1] ?? null;
  return { sid, accountName };
}

test('拒绝 USERPROFILE 及其祖先、LOCALAPPDATA 根、NexusAgent 根与系统目录', () => {
  const blockedPaths = [
    '',
    'C:\\',
    fakeUserProfile,
    'C:\\Users',
    fakeLocalAppData,
    path.win32.join(fakeLocalAppData, 'NexusAgent'),
    path.win32.join(fakeUserProfile, '.config'),
    path.win32.join(fakeUserProfile, '.config', 'magpie'),
    'C:\\Windows',
    'C:\\Windows\\System32',
    'C:\\Program Files\\SomeApp',
    'C:\\Program Files (x86)\\SomeApp',
    'C:\\ProgramData\\NexusAgent',
  ];

  for (const targetPath of blockedPaths) {
    assert.throws(
      () => assertSafeMagpieAclTarget(targetPath, fakeEnv),
      MagpieAclError,
      `应拒绝 ${targetPath || '<空路径>'}`
    );
  }
});

test('允许产品 dataDir/magpie 子目录与测试临时目录', () => {
  const productPath = path.win32.join(fakeLocalAppData, 'NexusAgent', 'magpie');
  assert.equal(
    assertSafeMagpieAclTarget(productPath, fakeEnv),
    path.win32.resolve(productPath)
  );

  const tempPath = path.join(os.tmpdir(), 'nexus-be402-allowed', 'magpie');
  assert.equal(assertSafeMagpieAclTarget(tempPath, fakeEnv), path.win32.resolve(tempPath));
});

test('调用 icacls 时仅使用 inheritance:r 与当前 SID 的 grant:r', { skip: process.platform !== 'win32' }, () => {
  const dir = makeTempDir();
  const calls: string[][] = [];
  const resolvedDir = path.win32.resolve(dir);
  try {
    const result = tightenMagpieDataDirAcl(dir, {
      platform: 'win32',
      env: fakeEnv,
      currentUserSid: fakeSid,
      runIcacls: (args) => {
        calls.push(args);
        if (args.length === 1) return `${dir} ${fakeSid}:(OI)(CI)(F)`;
        return 'processed';
      },
    });

    assert.equal(result.applied, true);
    assert.equal(result.targetPath, resolvedDir);
    assert.equal(result.currentUserSid, fakeSid);
    assert.deepEqual(calls, [
      [resolvedDir, '/inheritance:r', '/grant:r', `*${fakeSid}:(OI)(CI)F`],
      [resolvedDir],
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('icacls 复核仍含继承 ACE 时 fail closed', { skip: process.platform !== 'win32' }, () => {
  const dir = makeTempDir();
  try {
    assert.throws(
      () =>
        tightenMagpieDataDirAcl(dir, {
          platform: 'win32',
          env: fakeEnv,
          currentUserSid: fakeSid,
          runIcacls: (args) =>
            args.length === 1
              ? `${dir} DOMAIN\\alice:(I)(OI)(CI)(F)`
              : 'processed',
        }),
      MagpieAclError
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('icacls 复核缺少当前 SID 时 fail closed', { skip: process.platform !== 'win32' }, () => {
  const dir = makeTempDir();
  try {
    assert.throws(
      () =>
        tightenMagpieDataDirAcl(dir, {
          platform: 'win32',
          env: fakeEnv,
          currentUserSid: fakeSid,
          runIcacls: (args) =>
            args.length === 1 ? `${dir} BUILTIN\\Users:(OI)(CI)(F)` : 'processed',
        }),
      MagpieAclError
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test(
  '真实 icacls 只作用于测试临时目录并收紧为当前用户',
  { skip: process.platform !== 'win32' },
  () => {
    const dir = makeTempDir('nexus-be402-acl-real-');
    try {
      const result = tightenMagpieDataDirAcl(dir);
      const identity = readCurrentUserIdentity();
      assert.equal(result.applied, true);
      assert.equal(result.currentUserSid, identity.sid);

      const output = execFileSync('icacls.exe', [dir], {
        encoding: 'utf8',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const outputUpper = output.toUpperCase();
      const sidMatched = outputUpper.includes(identity.sid.toUpperCase());
      const accountMatched = identity.accountName
        ? outputUpper.includes(identity.accountName.toUpperCase())
        : false;
      assert.ok(sidMatched || accountMatched);
      assert.equal(/\(I\)/i.test(output), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
);

test('实现未使用 SetAccessRuleProtection', () => {
  const sourcePath = fileURLToPath(new URL('../gateway/magpieAcl.ts', import.meta.url));
  const source = fs.readFileSync(sourcePath, 'utf8');
  assert.equal(source.includes('SetAccessRuleProtection'), false);
});
