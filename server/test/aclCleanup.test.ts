import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AclCleanupError,
  captureAclState,
  cleanupScopeAcl,
  cleanupTargetAcl,
  cleanupWorktreeAcl,
  diffAddedCapabilitySids,
  isCapabilitySidCandidate,
  isProtectedOrNeverTouchPath,
  readSandboxSidLedger,
  recordSandboxSid,
  resolveAclBackupDir,
  resolveAuthorizedRemovalSids,
  scanOrphanCapabilitySids,
  verifyRemainingAclMatchesBackup,
  type AceEntry,
  type AclInspection,
  type Win32AclRunner,
} from '../process/aclCleanup';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const UNINSTALL_SCRIPT = path.join(REPO_ROOT, 'scripts', 'acl-cleanup-uninstall.ps1');

function addSyntheticSandboxAce(
  dirPath: string,
  sid: string,
  options: { allowModify?: boolean; denyWrite?: boolean; protectStrict?: boolean } = {}
): void {
  const { allowModify = true, denyWrite = false, protectStrict = false } = options;
  const ps = `
$ErrorActionPreference = 'Stop'
$dir = $env:NEXUS_TEST_DIR
$sidStr = $env:NEXUS_TEST_SID
$allow = $env:NEXUS_TEST_ALLOW -eq '1'
$deny = $env:NEXUS_TEST_DENY -eq '1'
$strict = $env:NEXUS_TEST_STRICT -eq '1'
if ($strict) {
  $me = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
  & icacls.exe $dir /inheritance:r /grant:r "NT AUTHORITY\\SYSTEM:(OI)(CI)(F)" /grant:r "BUILTIN\\Administrators:(OI)(CI)(F)" /grant:r "$($me):(OI)(CI)(F)" | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "icacls strict setup failed: $LASTEXITCODE" }
}
$sid = New-Object System.Security.Principal.SecurityIdentifier($sidStr)
$item = Get-Item -LiteralPath $dir
$acl = $item.GetAccessControl([System.Security.AccessControl.AccessControlSections]::Access)
if ($allow) {
  $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule(
    $sid,
    [System.Security.AccessControl.FileSystemRights]::Modify,
    ([System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [System.Security.AccessControl.InheritanceFlags]::ObjectInherit),
    [System.Security.AccessControl.PropagationFlags]::None,
    [System.Security.AccessControl.AccessControlType]::Allow
  )))
}
if ($deny) {
  $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule(
    $sid,
    [System.Security.AccessControl.FileSystemRights]::Write,
    [System.Security.AccessControl.InheritanceFlags]::None,
    [System.Security.AccessControl.PropagationFlags]::None,
    [System.Security.AccessControl.AccessControlType]::Deny
  )))
}
$item.SetAccessControl($acl)
`;
  const encoded = Buffer.from(ps, 'utf16le').toString('base64');
  execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: {
        ...process.env,
        NEXUS_TEST_DIR: dirPath,
        NEXUS_TEST_SID: sid,
        NEXUS_TEST_ALLOW: allowModify ? '1' : '0',
        NEXUS_TEST_DENY: denyWrite ? '1' : '0',
        NEXUS_TEST_STRICT: protectStrict ? '1' : '0',
      },
    }
  );
}

test('判定规则：isCapabilitySidCandidate 只接受能力 SID 候选并拒绝内建 SID', () => {
  assert.equal(isCapabilitySidCandidate('S-1-5-21-3111111111-3222222222-3333333333-998877'), true);
  assert.equal(isCapabilitySidCandidate('S-1-15-3-1024-1111111111-2222222222-3333333333-4444444444'), true);
  assert.equal(isCapabilitySidCandidate('S-1-1-0'), false);
  assert.equal(isCapabilitySidCandidate('S-1-5-18'), false);
  assert.equal(isCapabilitySidCandidate('S-1-5-32-544'), false);
  assert.equal(isCapabilitySidCandidate('S-1-5-21-3111111111-3222222222-3333333333-500'), false);
  assert.equal(isCapabilitySidCandidate('not-a-sid'), false);
});

test('路径防线：拒绝宿主敏感路径与永不触碰目录', () => {
  const env = {
    USERPROFILE: 'C:\\Users\\tester',
    LOCALAPPDATA: 'C:\\Users\\tester\\AppData\\Local',
    SystemRoot: 'C:\\Windows',
    ProgramFiles: 'C:\\Program Files',
  };
  assert.equal(isProtectedOrNeverTouchPath('C:\\', env), true);
  assert.equal(isProtectedOrNeverTouchPath('H:\\', env), true);
  assert.equal(isProtectedOrNeverTouchPath('C:\\Users\\tester', env), true);
  assert.equal(isProtectedOrNeverTouchPath('C:\\Users\\tester\\.config', env), true);
  assert.equal(isProtectedOrNeverTouchPath('C:\\Users\\tester\\.config\\magpie', env), true);
  assert.equal(isProtectedOrNeverTouchPath('C:\\Users\\tester\\AppData\\Local', env), true);
  assert.equal(isProtectedOrNeverTouchPath('C:\\Windows\\System32', env), true);

  assert.equal(isProtectedOrNeverTouchPath('C:\\Users\\tester\\AppData\\Local\\NexusAgent\\worktrees\\p1\\t1', env), false);
  assert.equal(isProtectedOrNeverTouchPath('C:\\Users\\tester\\AppData\\Local\\Temp\\nexus-probe', env), false);
});

test('基线保护：resolveAuthorizedRemovalSids 绝不移除基线 SDDL/基线集合与当前用户 SID', () => {
  const capAdded = 'S-1-5-21-3111111111-3222222222-3333333333-998877';
  const capBaseline = 'S-1-5-21-3897464148-4067248002-2703028278-4130367285';
  const currentUser = 'S-1-5-21-3798511048-1361968760-2764451059-1001';
  const baselineSddl = `O:${currentUser}G:${currentUser}D:AI(A;OICIID;0x1301bf;;;${capBaseline})(A;OICIID;FA;;;SY)`;

  const res = resolveAuthorizedRemovalSids({
    explicitTargetSids: [capAdded, capBaseline, currentUser, 'S-1-5-18'],
    baselineSddl,
    currentUserSid: currentUser,
  });
  assert.deepEqual(res, [capAdded]);
});

test('校验逻辑：verifyRemainingAclMatchesBackup 检测基线损坏或目标 SID 残留', () => {
  const baseAceSys: AceEntry = {
    index: 0,
    aceType: 0,
    aceFlags: 3,
    isInherited: false,
    accessMask: 0x1f01ff,
    sid: 'S-1-5-18',
    lsaStatus: 'mapped',
  };
  const capAce: AceEntry = {
    index: 1,
    aceType: 0,
    aceFlags: 3,
    isInherited: false,
    accessMask: 0x1301bf,
    sid: 'S-1-5-21-3111111111-3222222222-3333333333-998877',
    lsaStatus: 'none_mapped',
  };
  const before: AclInspection = {
    path: 'H:\\wt\\a',
    sddl: 'D:P(A;OICI;FA;;;SY)(A;OICI;0x1301bf;;;S-1-5-21-3111111111-3222222222-3333333333-998877)',
    controlFlags: 0x1000,
    isProtected: true,
    ownerSid: 'S-1-5-32-544',
    groupSid: 'S-1-5-32-544',
    currentUserSid: 'S-1-5-21-1-2-3-1001',
    aces: [baseAceSys, capAce],
  };

  const cleanAfter: AclInspection = {
    ...before,
    sddl: 'D:P(A;OICI;FA;;;SY)',
    aces: [baseAceSys],
  };
  assert.deepEqual(verifyRemainingAclMatchesBackup(before, cleanAfter, [capAce.sid!]), { ok: true });

  const residualAfter: AclInspection = { ...before };
  assert.equal(verifyRemainingAclMatchesBackup(before, residualAfter, [capAce.sid!]).ok, false);

  const damagedAfter: AclInspection = { ...cleanAfter, isProtected: false };
  assert.equal(verifyRemainingAclMatchesBackup(before, damagedAfter, [capAce.sid!]).ok, false);
});

test('失败保护（mock）：任意步骤失败立即停止并保留 SDDL 备份', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'acl-failclosed-'));
  const targetDir = path.join(tmpRoot, 'wt');
  const dataDir = path.join(tmpRoot, 'data');
  fs.mkdirSync(targetDir, { recursive: true });
  const targetSid = 'S-1-5-21-3111111111-3222222222-3333333333-998877';

  try {
    const beforeState: AclInspection = {
      path: targetDir,
      sddl: `D:(A;OICI;0x1301bf;;;${targetSid})(A;OICI;FA;;;SY)`,
      controlFlags: 0,
      isProtected: false,
      ownerSid: 'S-1-5-21-1-2-3-1001',
      groupSid: 'S-1-5-21-1-2-3-1001',
      currentUserSid: 'S-1-5-21-1-2-3-1001',
      aces: [
        { index: 0, aceType: 0, aceFlags: 3, isInherited: false, accessMask: 0x1301bf, sid: targetSid, lsaStatus: 'none_mapped' },
        { index: 1, aceType: 0, aceFlags: 3, isInherited: false, accessMask: 0x1f01ff, sid: 'S-1-5-18', lsaStatus: 'mapped' },
      ],
    };

    const failingRemoveRunner: Win32AclRunner = {
      inspect: () => beforeState,
      removeSids: () => {
        throw new Error('Injected Win32 SetNamedSecurityInfoW failure');
      },
    };

    assert.throws(
      () =>
        cleanupTargetAcl({
          targetPath: targetDir,
          targetSids: [targetSid],
          dataDir,
          reason: 'worktree-reclaim',
          runner: failingRemoveRunner,
        }),
      (err: unknown) => {
        assert.ok(err instanceof AclCleanupError);
        assert.equal(err.step, 'remove');
        assert.ok(err.backupFile && fs.existsSync(err.backupFile));
        const saved = JSON.parse(fs.readFileSync(err.backupFile, 'utf8'));
        assert.equal(saved.status, 'failed');
        assert.equal(saved.sddl, beforeState.sddl);
        return true;
      }
    );

    // 第 ③ 步校验失败也必须停止并保留备份
    const badVerifyRunner: Win32AclRunner = {
      inspectCalls: 0,
      inspect() {
        (this as { inspectCalls: number }).inspectCalls += 1;
        return beforeState; // 目标 SID 仍未消失
      },
      removeSids: () => ({
        path: targetDir,
        dryRun: false,
        sddlBefore: beforeState.sddl,
        sddlAfter: beforeState.sddl,
        removedCount: 1,
        removedAces: [beforeState.aces[0]],
        skippedMappedSids: [],
        after: beforeState,
      }),
    } as Win32AclRunner & { inspectCalls: number };

    assert.throws(
      () =>
        cleanupTargetAcl({
          targetPath: targetDir,
          targetSids: [targetSid],
          dataDir,
          reason: 'worktree-reclaim',
          runner: badVerifyRunner,
        }),
      (err: unknown) => {
        assert.ok(err instanceof AclCleanupError);
        assert.equal(err.step, 'verify');
        assert.ok(err.backupFile && fs.existsSync(err.backupFile));
        const saved = JSON.parse(fs.readFileSync(err.backupFile, 'utf8'));
        assert.equal(saved.status, 'verification_failed');
        return true;
      }
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Windows 本机集成：含无映射能力 SID ACE 的测试目录（含严格继承保护目录）完整清理与校验', { skip: process.platform !== 'win32' }, () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-be310b-int-'));
  const dataDir = path.join(tmpRoot, 'data');
  const testDir = path.join(tmpRoot, 'worktree-normal');
  const strictDir = path.join(tmpRoot, 'worktree-strict');
  fs.mkdirSync(testDir, { recursive: true });
  fs.mkdirSync(strictDir, { recursive: true });

  const unmappedSid = 'S-1-5-21-3111111111-3222222222-3333333333-998877';

  try {
    // 1. 普通继承目录：捕获基线 -> 注入 Allow+Deny 无映射能力 SID ACE -> 验证 icacls 返回 1332
    const baselineNormal = captureAclState(testDir);
    addSyntheticSandboxAce(testDir, unmappedSid, { allowModify: true, denyWrite: true });
    const poisonedNormal = captureAclState(testDir);

    const addedSids = diffAddedCapabilitySids(baselineNormal, poisonedNormal);
    assert.deepEqual(addedSids, [unmappedSid]);

    const icaclsRes = spawnSync('icacls', [testDir, '/remove:g', `*${unmappedSid}`], {
      encoding: 'utf8',
      windowsHide: true,
    });
    assert.equal(icaclsRes.status, 1332, 'icacls /remove:g *SID 对无映射 SID 应复现 1332 失败');

    // 2. 执行 ① 备份 SDDL -> ② 按二进制 SID 移除 -> ③ 校验
    const resNormal = cleanupTargetAcl({
      targetPath: testDir,
      targetSids: [unmappedSid, 'S-1-5-18'], // 故意混入 SYSTEM，验证判定规则拒绝删除系统 SID
      baselineSids: baselineNormal.aces.map((a) => a.sid).filter((s): s is string => Boolean(s)),
      dataDir,
      reason: 'worktree-reclaim',
      runId: 'run-test-normal',
    });

    assert.equal(resNormal.status, 'cleaned');
    assert.equal(resNormal.removedCount, 2);
    assert.equal(resNormal.verified, true);
    assert.ok(resNormal.backupFile && fs.existsSync(resNormal.backupFile));
    assert.equal(resNormal.sddlBefore, poisonedNormal.sddl);
    assert.equal(resNormal.sddlAfter, baselineNormal.sddl);

    console.log(`[BE-310b testDir] BASELINE_SDDL=${baselineNormal.sddl}`);
    console.log(`[BE-310b testDir] POISONED_SDDL=${resNormal.sddlBefore}`);
    console.log(`[BE-310b testDir] CLEANED_SDDL=${resNormal.sddlAfter}`);

    const afterNormal = captureAclState(testDir);
    assert.equal(afterNormal.sddl, baselineNormal.sddl);
    assert.equal(
      afterNormal.aces.filter((a) => a.sid?.toUpperCase() === unmappedSid.toUpperCase()).length,
      0
    );

    // 3. 严格受保护目录（SE_DACL_PROTECTED）：确认移除后不破坏保护标记与基线
    addSyntheticSandboxAce(strictDir, unmappedSid, { allowModify: false, protectStrict: true });
    const baselineStrict = captureAclState(strictDir);
    assert.equal(baselineStrict.isProtected, true);
    addSyntheticSandboxAce(strictDir, unmappedSid, { allowModify: true, protectStrict: false });
    const poisonedStrict = captureAclState(strictDir);

    const resStrict = cleanupWorktreeAcl({
      worktreePath: strictDir,
      targetSids: [unmappedSid],
      dataDir,
      runId: 'run-test-strict',
    });
    assert.equal(resStrict[0].status, 'cleaned');
    assert.equal(resStrict[0].verified, true);
    assert.notEqual(resStrict[0].sddlBefore, resStrict[0].sddlAfter);
    const afterStrict = captureAclState(strictDir);
    assert.equal(afterStrict.isProtected, true);
    assert.equal(afterStrict.ownerSid, baselineStrict.ownerSid);
    assert.equal(afterStrict.groupSid, baselineStrict.groupSid);
    assert.equal(
      afterStrict.aces.filter((a) => a.sid?.toUpperCase() === unmappedSid.toUpperCase()).length,
      0
    );
    const sig = (a: AceEntry) => `${a.aceType}|${a.aceFlags}|${a.accessMask}|${a.sid}`;
    assert.deepEqual(afterStrict.aces.map(sig).sort(), baselineStrict.aces.map(sig).sort());
    console.log(`[BE-310b strictDir] POISONED_SDDL=${poisonedStrict.sddl}`);
    console.log(`[BE-310b strictDir] CLEANED_SDDL=${afterStrict.sddl}`);

    const backupFiles = fs.readdirSync(resolveAclBackupDir(dataDir));
    assert.ok(backupFiles.length >= 2);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Windows 本机集成：%TEMP% 探测目录与 APP-604 卸载脚本端到端清理与基线校验', { skip: process.platform !== 'win32' }, () => {
  const tempRoot = process.env.TEMP || os.tmpdir();
  const probeDir = fs.mkdtempSync(path.join(tempRoot, 'nexus-be310b-probe-'));
  const tmpDataRoot = fs.mkdtempSync(path.join(tempRoot, 'nexus-be310b-data-'));
  const worktreeDir = path.join(tmpDataRoot, 'worktrees', 'proj', 'wt-1');
  const managedDir = path.join(tmpDataRoot, 'codex-home-1');
  fs.mkdirSync(worktreeDir, { recursive: true });
  fs.mkdirSync(managedDir, { recursive: true });

  const probeSid = 'S-1-5-21-3444444444-3555555555-3666666666-776655';

  try {
    const probeBaseline = captureAclState(probeDir);
    const wtBaseline = captureAclState(worktreeDir);
    const managedBaseline = captureAclState(managedDir);

    // 给 %TEMP% 探测目录、worktree、托管目录写入无映射能力 SID ACE
    addSyntheticSandboxAce(probeDir, probeSid, { allowModify: true });
    addSyntheticSandboxAce(worktreeDir, probeSid, { allowModify: true, denyWrite: true });
    addSyntheticSandboxAce(managedDir, probeSid, { allowModify: true });

    const probePoisoned = captureAclState(probeDir);
    assert.notEqual(probePoisoned.sddl, probeBaseline.sddl);

    // 登记到产品 SID 账本（含基线 SID，确保不删 %TEMP% 原有继承 ACE）
    recordSandboxSid({
      dataDir: tmpDataRoot,
      targetPath: probeDir,
      scope: 'temp',
      sids: [probeSid],
      baselineSddl: probeBaseline.sddl,
      runId: 'probe-run',
    });
    recordSandboxSid({
      dataDir: tmpDataRoot,
      targetPath: worktreeDir,
      scope: 'worktree',
      sids: [probeSid],
      baselineSddl: wtBaseline.sddl,
      runId: 'probe-run',
    });
    recordSandboxSid({
      dataDir: tmpDataRoot,
      targetPath: managedDir,
      scope: 'managed',
      sids: [probeSid],
      baselineSddl: managedBaseline.sddl,
      runId: 'probe-run',
    });

    const ledger = readSandboxSidLedger(tmpDataRoot);
    assert.equal(ledger.entries.length, 3);

    // 调用 APP-604 卸载清理脚本入口
    const rawOut = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        UNINSTALL_SCRIPT,
        '-DataDir',
        tmpDataRoot,
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
    );
    const parsed = JSON.parse(rawOut.trim()) as {
      status: string;
      results: Array<{
        targetPath: string;
        status: string;
        removedCount: number;
        verified: boolean;
        sddlBefore: string;
        sddlAfter: string;
        backupFile: string;
      }>;
    };

    assert.equal(parsed.status, 'ok');
    assert.equal(parsed.results.length, 3);
    for (const r of parsed.results) {
      assert.equal(r.status, 'cleaned');
      assert.equal(r.verified, true);
      assert.ok(r.removedCount >= 1);
      assert.ok(fs.existsSync(r.backupFile));
    }

    // 校验 %TEMP% 探测目录、worktree、托管目录均恢复至基线 SDDL（基线与继承权限 0 损坏）
    const probeAfter = captureAclState(probeDir);
    const wtAfter = captureAclState(worktreeDir);
    const managedAfter = captureAclState(managedDir);

    assert.equal(probeAfter.sddl, probeBaseline.sddl);
    assert.equal(wtAfter.sddl, wtBaseline.sddl);
    assert.equal(managedAfter.sddl, managedBaseline.sddl);
    assert.equal(probeAfter.aces.filter((a) => a.sid === probeSid).length, 0);

    console.log(`[BE-310b %TEMP% probe] BASELINE_SDDL=${probeBaseline.sddl}`);
    console.log(`[BE-310b %TEMP% probe] POISONED_SDDL=${probePoisoned.sddl}`);
    console.log(`[BE-310b %TEMP% probe] CLEANED_SDDL=${probeAfter.sddl}`);

    // 也验证 cleanupScopeAcl 的幂等复跑为 no_op
    const rerun = cleanupScopeAcl({ dataDir: tmpDataRoot, includeTemp: false });
    assert.equal(rerun.length, 2);
    assert.ok(rerun.every((r) => r.status === 'no_op' && r.verified));
  } finally {
    fs.rmSync(probeDir, { recursive: true, force: true });
    fs.rmSync(tmpDataRoot, { recursive: true, force: true });
  }
});

test('Windows 本机集成：卸载脚本 -ConfirmOrphanSids 默认只列出不删除，确认后才按 3 步原子清理', { skip: process.platform !== 'win32' }, () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-be310b-orphan-'));
  const fakeTemp = path.join(tmpRoot, 'temp-root');
  const fakeChild = path.join(fakeTemp, 'child-dir');
  const dataDir = path.join(tmpRoot, 'data');
  fs.mkdirSync(fakeChild, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });

  const orphanSid = 'S-1-5-21-3555555555-3666666666-3777777777-887766';
  const baselineSid = 'S-1-5-21-3555555555-3666666666-3777777777-112233';

  try {
    addSyntheticSandboxAce(fakeTemp, baselineSid, { allowModify: true });
    addSyntheticSandboxAce(fakeTemp, orphanSid, { allowModify: true });
    const poisoned = captureAclState(fakeTemp);

    // scanOrphanCapabilitySids 应只列出显式、1332、能力 SID 且不在基线集合中的 ACE
    const scanned = scanOrphanCapabilitySids({
      targetPaths: [fakeTemp, fakeChild],
      includeTemp: false,
      dataDir,
      baselineSids: [baselineSid],
    });
    assert.equal(scanned.length, 1);
    assert.equal(scanned[0].targetPath, fakeTemp);
    assert.equal(scanned[0].sid, orphanSid);
    assert.equal(scanned[0].accessMaskHex, '0x1301bf');

    // 1) 不带 -ConfirmOrphanSids 且无账本记录：绝不删除任何 ACE
    const defaultRunRaw = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', UNINSTALL_SCRIPT, '-DataDir', dataDir, '-TempDir', fakeTemp, '-IncludeTempRoot'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
    );
    const defaultRun = JSON.parse(defaultRunRaw.trim()) as { status: string };
    assert.equal(defaultRun.status, 'no_recorded_targets');
    assert.equal(captureAclState(fakeTemp).sddl, poisoned.sddl);

    // 2) 带 -ConfirmOrphanSids 但未确认（默认只列出）：只输出清单，不删除任何 ACE
    const listOnlyRaw = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        UNINSTALL_SCRIPT,
        '-DataDir',
        dataDir,
        '-TempDir',
        fakeTemp,
        '-BaselineSid',
        baselineSid,
        '-ConfirmOrphanSids',
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
    );
    const listOnly = JSON.parse(listOnlyRaw.trim()) as {
      status: string;
      confirmed: boolean;
      orphanCandidates: Array<{ targetPath: string; sid: string; accessMaskHex: string }>;
      results: unknown[];
    };
    assert.equal(listOnly.status, 'orphan_list_only');
    assert.equal(listOnly.confirmed, false);
    assert.equal(listOnly.results.length, 0);
    assert.equal(listOnly.orphanCandidates.length, 1);
    assert.equal(listOnly.orphanCandidates[0].sid, orphanSid);
    assert.equal(listOnly.orphanCandidates[0].accessMaskHex, '0x1301bf');
    assert.equal(captureAclState(fakeTemp).sddl, poisoned.sddl);

    // 3) 显式确认后执行：仅删除确认的孤儿 SID，基线 SID 与其余 ACE 完好无损
    const confirmedRaw = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        UNINSTALL_SCRIPT,
        '-DataDir',
        dataDir,
        '-TempDir',
        fakeTemp,
        '-BaselineSid',
        baselineSid,
        '-ConfirmOrphanSids',
        '-ConfirmedOrphanSid',
        orphanSid,
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
    );
    const confirmed = JSON.parse(confirmedRaw.trim()) as {
      status: string;
      results: Array<{ targetPath: string; status: string; verified: boolean; removedCount: number; backupFile: string }>;
    };
    assert.equal(confirmed.status, 'ok');
    assert.equal(confirmed.results.length, 1);
    assert.equal(confirmed.results[0].status, 'cleaned');
    assert.equal(confirmed.results[0].verified, true);
    assert.ok(fs.existsSync(confirmed.results[0].backupFile));

    const after = captureAclState(fakeTemp);
    assert.equal(after.aces.filter((a) => a.sid === orphanSid).length, 0);
    assert.equal(after.aces.filter((a) => a.sid === baselineSid).length, 1);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Windows 本机集成（真实 Codex 样本）：清理直接能力 SID 并保留 %TEMP% 继承 SID 与其余基线 ACE', (t) => {
  const realSampleDir = process.env.NEXUS_ACL_REAL_SAMPLE_DIR?.trim();
  const realDirectSid = 'S-1-5-21-595098483-1794192258-4285465261-3290296018';
  const inheritedTempSid = 'S-1-5-21-3897464148-4067248002-2703028278-4130367285';

  if (process.platform !== 'win32') {
    t.skip('仅在 Windows 平台运行真实 Codex 样本集成测试');
    return;
  }
  if (!realSampleDir) {
    t.skip('未设置环境变量 NEXUS_ACL_REAL_SAMPLE_DIR，跳过真实 Codex 样本集成测试');
    return;
  }
  if (!fs.existsSync(realSampleDir)) {
    t.skip(`NEXUS_ACL_REAL_SAMPLE_DIR 指向的目录不存在：${realSampleDir}`);
    return;
  }

  const tmpDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-be310b-real-sample-'));
  try {
    const before = captureAclState(realSampleDir);
    const beforeIcacls = execFileSync('icacls', [realSampleDir], { encoding: 'utf8', windowsHide: true });
    const hadDirectSid = before.aces.some(
      (a) => a.sid?.toUpperCase() === realDirectSid.toUpperCase()
    );

    const res = cleanupTargetAcl({
      targetPath: realSampleDir,
      targetSids: [realDirectSid],
      baselineSids: [inheritedTempSid],
      dataDir: tmpDataRoot,
      reason: 'manual',
      runId: 'real-codex-sample-verify',
    });

    assert.equal(res.verified, true);
    assert.ok(res.backupFile && fs.existsSync(res.backupFile));
    if (hadDirectSid) {
      assert.equal(res.status, 'cleaned');
      assert.ok(res.removedCount >= 1);
    } else {
      assert.equal(res.status, 'no_op');
      assert.equal(res.removedCount, 0);
    }

    const after = captureAclState(realSampleDir);
    const afterIcacls = execFileSync('icacls', [realSampleDir], { encoding: 'utf8', windowsHide: true });

    // 1. 直接能力 SID 0 残留
    assert.equal(
      after.aces.filter((a) => a.sid?.toUpperCase() === realDirectSid.toUpperCase()).length,
      0
    );

    // 2. 其余 ACE（含继承自 %TEMP% 的 4130367285、CodexSandboxUsers、SYSTEM、Administrators、当前用户及可能存在的 KlausSandboxUsers）与清理前完全一致
    assert.deepEqual(verifyRemainingAclMatchesBackup(before, after, [realDirectSid]), { ok: true });
    assert.ok(
      after.aces.some((a) => a.sid?.toUpperCase() === inheritedTempSid.toUpperCase() && a.isInherited),
      '继承自 %TEMP% 的 4130367285 必须保留'
    );
    assert.ok(
      after.aces.some((a) => a.sid === 'S-1-5-18' && a.isInherited),
      'NT AUTHORITY\\SYSTEM 必须保留'
    );
    assert.ok(
      after.aces.some((a) => a.sid === 'S-1-5-32-544' && a.isInherited),
      'BUILTIN\\Administrators 必须保留'
    );
    if (before.currentUserSid) {
      assert.ok(
        after.aces.some((a) => a.sid?.toUpperCase() === before.currentUserSid?.toUpperCase()),
        '当前用户 SID 必须保留'
      );
    }
    const sig = (a: AceEntry) => `${a.aceType}|${a.aceFlags}|${a.accessMask}|${a.sid}`;
    const nonDirectBefore = before.aces.filter(
      (a) => a.sid?.toUpperCase() !== realDirectSid.toUpperCase()
    );
    assert.deepEqual(after.aces.map(sig), nonDirectBefore.map(sig));

    console.log(`[BE-310b real-codex-ws] BEFORE_SDDL=${before.sddl}`);
    console.log(`[BE-310b real-codex-ws] AFTER_SDDL=${after.sddl}`);
    console.log(`[BE-310b real-codex-ws] BACKUP_FILE=${res.backupFile}`);
    console.log(`[BE-310b real-codex-ws] BEFORE_ICACLS=\n${beforeIcacls.trim()}`);
    console.log(`[BE-310b real-codex-ws] AFTER_ICACLS=\n${afterIcacls.trim()}`);
  } finally {
    fs.rmSync(tmpDataRoot, { recursive: true, force: true });
  }
});
