import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  LOCAL_FS_ERROR_CODE,
  detectGitInfo,
  getLocalBindHost,
  getParentFsPath,
  getPathBaseName,
  isAllowedDocumentHost,
  listDemoDirectory,
  listRealLocalDirectory,
  normalizeFsPath,
  openRealLocalProject,
  parseCookieValue,
  validateLocalRequestSecurity,
} from './localFsService';
import { ProjectItem } from '../types/platform';

test('normalizeFsPath handles Windows drive roots, backslashes, Chinese names, spaces, and POSIX paths', () => {
  assert.equal(normalizeFsPath('h:\\项目\\NexusAgent\\'), 'H:\\项目\\NexusAgent');
  assert.equal(normalizeFsPath('C:\\'), 'C:\\');
  assert.equal(normalizeFsPath('c:/Users/Alex Chen/My App/'), 'C:\\Users\\Alex Chen\\My App');
  assert.equal(normalizeFsPath('/Users/alex/Projects/my app/'), '/Users/alex/Projects/my app');
  assert.equal(getParentFsPath('H:\\项目\\NexusAgent'), 'H:\\项目');
  assert.equal(getParentFsPath('H:\\'), 'DRIVES://');
  assert.equal(getPathBaseName('H:\\项目\\NexusAgent'), 'NexusAgent');
});

test('listRealLocalDirectory lists only non-dot subdirectories, sorts them, detects git, and truncates over cap', async () => {
  const tmpRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'nexus-fs-test-'));
  try {
    await fs.promises.mkdir(path.join(tmpRoot, '.hidden-dir'));
    await fs.promises.mkdir(path.join(tmpRoot, 'beta-repo'));
    await fs.promises.mkdir(path.join(tmpRoot, 'beta-repo', '.git'));
    await fs.promises.writeFile(
      path.join(tmpRoot, 'beta-repo', '.git', 'HEAD'),
      'ref: refs/heads/feat/local-fs\n',
      'utf8'
    );
    await fs.promises.mkdir(path.join(tmpRoot, 'alpha folder'));
    await fs.promises.mkdir(path.join(tmpRoot, '中文项目'));
    await fs.promises.writeFile(path.join(tmpRoot, 'README.md'), 'hello', 'utf8');

    const res = await listRealLocalDirectory({ rawPath: tmpRoot, allowedRoots: [tmpRoot] });
    assert.equal(res.isDemoData, false);
    assert.equal(res.truncated, false);
    const names = res.entries.map((e) => e.name);
    assert.ok(!names.includes('.hidden-dir'));
    assert.ok(!names.includes('README.md'));
    assert.equal(names.length, 3);
    const beta = res.entries.find((e) => e.name === 'beta-repo');
    assert.equal(beta?.isGit, true);
    assert.equal(beta?.branch, 'feat/local-fs');

    const capped = await listRealLocalDirectory({
      rawPath: tmpRoot,
      allowedRoots: [tmpRoot],
      maxEntries: 2,
    });
    assert.equal(capped.entries.length, 2);
    assert.equal(capped.truncated, true);
  } finally {
    await fs.promises.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('detectGitInfo follows .git worktree gitdir file without shell execution', async () => {
  const tmpRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'nexus-gitdir-'));
  try {
    const actualGitDir = path.join(tmpRoot, 'real-git-meta');
    const worktreeDir = path.join(tmpRoot, 'wt-app');
    await fs.promises.mkdir(actualGitDir, { recursive: true });
    await fs.promises.mkdir(worktreeDir, { recursive: true });
    await fs.promises.writeFile(path.join(actualGitDir, 'HEAD'), 'ref: refs/heads/worktree-branch\n');
    await fs.promises.writeFile(path.join(worktreeDir, '.git'), `gitdir: ${actualGitDir}\n`);

    const info = await detectGitInfo(worktreeDir);
    assert.equal(info.isGit, true);
    assert.equal(info.branch, 'worktree-branch');
  } finally {
    await fs.promises.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('openRealLocalProject validates not-found (40400), file (40002), symlink escape (40300), git/non-git, and duplicate opens', async () => {
  const tmpRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'nexus-open-'));
  const outsideRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'nexus-outside-'));
  const store: ProjectItem[] = [];

  try {
    const gitProj = path.join(tmpRoot, 'repo-one');
    const plainProj = path.join(tmpRoot, 'notes');
    const filePath = path.join(tmpRoot, 'file.txt');
    const escapeLink = path.join(tmpRoot, 'escape-link');

    await fs.promises.mkdir(path.join(gitProj, '.git'), { recursive: true });
    await fs.promises.writeFile(path.join(gitProj, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    await fs.promises.mkdir(plainProj);
    await fs.promises.writeFile(filePath, 'not a dir');
    try {
      await fs.promises.symlink(outsideRoot, escapeLink);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EPERM') throw err;
      // Windows 非管理员会话不允许创建符号链接；目录 junction 同样会越界，保留该安全用例。
      await fs.promises.symlink(outsideRoot, escapeLink, 'junction');
    }

    // 1. Not found -> 40400
    await assert.rejects(
      () => openRealLocalProject({ rawPath: path.join(tmpRoot, 'missing'), projectsStore: store, allowedRoots: [tmpRoot] }),
      (err: any) => err.code === LOCAL_FS_ERROR_CODE.NOT_FOUND && err.httpStatus === 404
    );

    // 2. File instead of dir -> 40002
    await assert.rejects(
      () => openRealLocalProject({ rawPath: filePath, projectsStore: store, allowedRoots: [tmpRoot] }),
      (err: any) => err.code === LOCAL_FS_ERROR_CODE.INVALID_OR_NOT_DIR && err.httpStatus === 400
    );

    // 3. Symlink escape outside allowedRoots -> 40300
    await assert.rejects(
      () => openRealLocalProject({ rawPath: escapeLink, projectsStore: store, allowedRoots: [tmpRoot] }),
      (err: any) => err.code === LOCAL_FS_ERROR_CODE.FORBIDDEN && err.httpStatus === 403
    );

    // 4. Git project open & duplicate open returns same id
    const opened1 = await openRealLocalProject({ rawPath: gitProj, projectsStore: store, allowedRoots: [tmpRoot] });
    assert.equal(opened1.isGit, true);
    assert.equal(opened1.branch, 'main');
    assert.equal(opened1.name, 'repo-one');

    const openedAgain = await openRealLocalProject({ rawPath: gitProj, projectsStore: store, allowedRoots: [tmpRoot] });
    assert.equal(openedAgain.id, opened1.id);
    assert.equal(store.length, 1);

    // 5. Non-git project opens with warning
    const nonGit = await openRealLocalProject({ rawPath: plainProj, projectsStore: store, allowedRoots: [tmpRoot] });
    assert.equal(nonGit.isGit, false);
    assert.ok(nonGit.warning);
  } finally {
    await fs.promises.rm(tmpRoot, { recursive: true, force: true });
    await fs.promises.rm(outsideRoot, { recursive: true, force: true });
  }
});

test('security middleware enforces strict loopback Host, same-origin Origin, and constant-time token in real mode', () => {
  assert.equal(getLocalBindHost({}), '127.0.0.1');
  assert.equal(isAllowedDocumentHost({ host: '127.0.0.1:3000', fsMode: 'real' }), true);
  assert.equal(isAllowedDocumentHost({ host: 'localhost:3000', fsMode: 'real' }), true);
  assert.equal(isAllowedDocumentHost({ host: '[::1]:3000', fsMode: 'real' }), true);
  assert.equal(isAllowedDocumentHost({ host: 'evil.example', fsMode: 'real' }), false);
  assert.equal(isAllowedDocumentHost({ host: 'evil.example:3000', fsMode: 'real', allowSameOriginPreview: true }), false);

  assert.equal(parseCookieValue('foo=1; nexus_local_token=abc%2B123; bar=2', 'nexus_local_token'), 'abc+123');
  assert.equal(parseCookieValue(undefined, 'nexus_local_token'), undefined);

  // Valid loopback + valid token -> OK
  const ok = validateLocalRequestSecurity({
    host: '127.0.0.1:3000',
    origin: 'http://127.0.0.1:3000',
    token: 'secret-tok',
    expectedToken: 'secret-tok',
    fsMode: 'real',
    allowSameOriginPreview: true,
  });
  assert.equal(ok.ok, true);

  // Missing token -> 401
  const missingToken = validateLocalRequestSecurity({
    host: '127.0.0.1:3000',
    origin: 'http://127.0.0.1:3000',
    token: '',
    expectedToken: 'secret-tok',
    fsMode: 'real',
  });
  assert.equal(missingToken.ok, false);
  assert.equal(missingToken.httpStatus, 401);

  // Wrong token -> 401
  const wrongToken = validateLocalRequestSecurity({
    host: '127.0.0.1:3000',
    origin: 'http://127.0.0.1:3000',
    token: 'bad-tok',
    expectedToken: 'secret-tok',
    fsMode: 'real',
  });
  assert.equal(wrongToken.ok, false);
  assert.equal(wrongToken.httpStatus, 401);

  // DNS rebinding attack: forged Host: evil.example + Origin: http://evil.example MUST be rejected in real mode EVEN IF allowSameOriginPreview=true
  const dnsRebind = validateLocalRequestSecurity({
    host: 'evil.example',
    origin: 'http://evil.example',
    token: 'secret-tok',
    expectedToken: 'secret-tok',
    fsMode: 'real',
    allowSameOriginPreview: true,
  });
  assert.equal(dnsRebind.ok, false);
  assert.equal(dnsRebind.httpStatus, 403);

  // Cross-origin request with valid loopback Host -> 403
  const badOrigin = validateLocalRequestSecurity({
    host: '127.0.0.1:3000',
    origin: 'https://evil.example.com',
    token: 'secret-tok',
    expectedToken: 'secret-tok',
    fsMode: 'real',
  });
  assert.equal(badOrigin.ok, false);
  assert.equal(badOrigin.httpStatus, 403);

  // Non-loopback LAN Host -> 403
  const badHost = validateLocalRequestSecurity({
    host: '192.168.1.55:3000',
    origin: 'http://192.168.1.55:3000',
    token: 'secret-tok',
    expectedToken: 'secret-tok',
    fsMode: 'real',
  });
  assert.equal(badHost.ok, false);
  assert.equal(badHost.httpStatus, 403);
});

test('listDemoDirectory supports Windows default path (H:\\项目) and D:\\ / H:\\ drives', () => {
  const winDefault = listDemoDirectory(undefined, 'win32');
  assert.equal(winDefault.currentPath, 'H:\\项目');
  assert.equal(winDefault.isDemoData, true);
  assert.ok(winDefault.entries.length >= 2);

  const drives = listDemoDirectory('DRIVES://', 'win32');
  assert.ok(drives.entries.some((e) => e.path === 'D:\\'));
  assert.ok(drives.entries.some((e) => e.path === 'H:\\'));

  const dDrive = listDemoDirectory('D:\\', 'win32');
  assert.equal(dDrive.currentPath, 'D:\\');
  assert.ok(dDrive.entries.length >= 1);
});
