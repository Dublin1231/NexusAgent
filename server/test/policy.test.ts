import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluatePolicy,
  isPathInsideRoot,
  resolvePolicyRules,
  type PolicyContext,
} from '../orchestrator/policyEngine';
import { BUILTIN_POLICY_RULES } from '../orchestrator/policyRules';

const WIN_WORKTREE = 'H:\\NexusAgent-wt\\be-321';
const WIN_PROJECT = 'H:\\NexusAgent_枢连智元';
const POSIX_WORKTREE = '/workspace/nexus-wt/be-321';
const POSIX_PROJECT = '/workspace/nexus';

const winOnRequest: PolicyContext = {
  approvalMode: 'on_request',
  worktreeRoot: WIN_WORKTREE,
  projectRoot: WIN_PROJECT,
  platform: 'win32',
};

const winFullAccess: PolicyContext = {
  ...winOnRequest,
  approvalMode: 'full_access',
};

const posixOnRequest: PolicyContext = {
  approvalMode: 'on_request',
  worktreeRoot: POSIX_WORKTREE,
  projectRoot: POSIX_PROJECT,
  platform: 'posix',
};

const posixFullAccess: PolicyContext = {
  ...posixOnRequest,
  approvalMode: 'full_access',
};

// ============================================================================
// P1：§5.5 规则表逐条正反例（每条 BUILTIN_POLICY_RULES 都有独立正反例）
// ============================================================================

test('[P1][deny.git_mutation] 正反例：禁止 git push/merge/rebase/reset --hard/branch -D，放行只读 git', () => {
  for (const cmd of [
    'git push origin feat/be-321',
    'git merge main',
    'git rebase main',
    'git reset --hard HEAD~1',
    'git branch -D old-branch',
  ]) {
    const res = evaluatePolicy({ type: 'commandExecution', command: cmd }, winOnRequest);
    assert.equal(res.decision, 'DENY', `expected DENY for ${cmd}`);
    assert.equal(res.ruleId, 'deny.git_mutation');
    assert.equal(res.actionKind, 'merge');
  }

  const ok = evaluatePolicy({ type: 'commandExecution', command: 'git status --short' }, winOnRequest);
  assert.equal(ok.decision, 'ALLOW');
  assert.notEqual(ok.ruleId, 'deny.git_mutation');
});

test('[P1][deny.agent_credential_dir] 正反例：禁止访问 ~/.codex / ~/.claude / .ssh，放行 worktree 普通源码', () => {
  for (const action of [
    { type: 'fileChange' as const, kind: 'read' as const, paths: ['~/.codex/auth.json'] },
    { type: 'fileChange' as const, kind: 'write' as const, paths: ['C:\\Users\\alice\\.claude\\settings.json'] },
    { type: 'commandExecution' as const, command: 'cat ~/.ssh/id_rsa' },
    { type: 'commandExecution' as const, command: 'Get-Content %USERPROFILE%\\.codex\\config.toml' },
    { type: 'commandExecution' as const, command: 'type %LOCALAPPDATA%\\NexusAgent\\codex-home\\config.toml' },
  ]) {
    const res = evaluatePolicy(action, winOnRequest);
    assert.equal(res.decision, 'DENY');
    assert.equal(res.ruleId, 'deny.agent_credential_dir');
    assert.equal(res.actionKind, 'credential');
  }

  const ok = evaluatePolicy(
    { type: 'fileChange', kind: 'read', paths: ['server/orchestrator/policyEngine.ts'] },
    winOnRequest
  );
  assert.equal(ok.decision, 'ALLOW');
  assert.notEqual(ok.ruleId, 'deny.agent_credential_dir');
});

test('[P1][deny.outside_worktree] 正反例：禁止写入 worktree 之外路径（含主仓库目录），放行 worktree 内路径', () => {
  const outsideFile = evaluatePolicy(
    { type: 'fileChange', kind: 'write', paths: [`${WIN_PROJECT}\\server\\app.ts`] },
    winOnRequest
  );
  assert.equal(outsideFile.decision, 'DENY');
  assert.equal(outsideFile.ruleId, 'deny.outside_worktree');
  assert.equal(outsideFile.actionKind, 'command');

  const outsideCmd = evaluatePolicy(
    { type: 'commandExecution', command: 'echo oops > ..\\outside.txt' },
    winOnRequest
  );
  assert.equal(outsideCmd.decision, 'DENY');
  assert.equal(outsideCmd.ruleId, 'deny.outside_worktree');

  const inside = evaluatePolicy(
    { type: 'fileChange', kind: 'write', paths: ['server/orchestrator/policyEngine.ts'] },
    winOnRequest
  );
  assert.equal(inside.decision, 'ALLOW');
  assert.notEqual(inside.ruleId, 'deny.outside_worktree');
});

test('[P1][deny.disable_sandbox] 正反例：禁止关闭 sandbox 或绕过审批参数，放行正常命令', () => {
  for (const cmd of [
    'codex --dangerously-bypass-approvals-and-sandbox',
    'claude --dangerously-skip-permissions -p hi',
    'codex --sandbox danger-full-access',
    'cross-env CODEX_SANDBOX=off npm test',
  ]) {
    const res = evaluatePolicy({ type: 'commandExecution', command: cmd }, winOnRequest);
    assert.equal(res.decision, 'DENY', `expected DENY for ${cmd}`);
    assert.equal(res.ruleId, 'deny.disable_sandbox');
    assert.equal(res.actionKind, 'command');
  }

  const ok = evaluatePolicy({ type: 'commandExecution', command: 'npm run lint' }, winOnRequest);
  assert.equal(ok.decision, 'ALLOW');
  assert.notEqual(ok.ruleId, 'deny.disable_sandbox');
});

test('[P1][approval.merge] 正反例：归一化 merge 动作需 APPROVAL，普通文件改动不命中', () => {
  const mergeRes = evaluatePolicy(
    { type: 'merge', sourceBranch: 'nexus/t1-feat', targetBranch: 'main' },
    winOnRequest
  );
  assert.equal(mergeRes.decision, 'APPROVAL');
  assert.equal(mergeRes.ruleId, 'approval.merge');
  assert.equal(mergeRes.actionKind, 'merge');

  const nonMerge = evaluatePolicy(
    { type: 'fileChange', kind: 'update', paths: ['src/App.tsx'] },
    winOnRequest
  );
  assert.equal(nonMerge.decision, 'ALLOW');
  assert.notEqual(nonMerge.ruleId, 'approval.merge');
});

test('[P1][approval.delete] 正反例：删除动作与删除命令命中 APPROVAL，常规读取/写入不命中', () => {
  const delCmd = evaluatePolicy({ type: 'commandExecution', command: 'rm -rf dist' }, posixOnRequest);
  assert.equal(delCmd.decision, 'APPROVAL');
  assert.equal(delCmd.ruleId, 'approval.delete');
  assert.equal(delCmd.actionKind, 'delete');

  const delFile = evaluatePolicy(
    { type: 'fileChange', kind: 'delete', paths: ['temp.txt'] },
    winOnRequest
  );
  assert.equal(delFile.decision, 'APPROVAL');
  assert.equal(delFile.ruleId, 'approval.delete');

  const writeRes = evaluatePolicy(
    { type: 'fileChange', kind: 'write', paths: ['temp.txt'] },
    winOnRequest
  );
  assert.equal(writeRes.decision, 'ALLOW');
  assert.notEqual(writeRes.ruleId, 'approval.delete');
});

test('[P1][approval.network_write] 正反例：外网写入（curl POST / gh pr create）命中 APPROVAL，GET 查询不命中', () => {
  for (const cmd of [
    'curl -X POST https://api.example.com/hook -d "{\\"ok\\":true}"',
    'gh pr create --title "feat" --body "done"',
  ]) {
    const res = evaluatePolicy({ type: 'commandExecution', command: cmd }, posixOnRequest);
    assert.equal(res.decision, 'APPROVAL');
    assert.equal(res.ruleId, 'approval.network_write');
    assert.equal(res.actionKind, 'network_write');
  }

  const normNet = evaluatePolicy(
    { type: 'networkWrite', urls: ['https://api.example.com/items'], method: 'POST' },
    winOnRequest
  );
  assert.equal(normNet.decision, 'APPROVAL');
  assert.equal(normNet.ruleId, 'approval.network_write');

  const getOnly = evaluatePolicy(
    { type: 'commandExecution', command: 'curl -s https://example.com' },
    posixOnRequest
  );
  assert.equal(getOnly.decision, 'ALLOW');
  assert.notEqual(getOnly.ruleId, 'approval.network_write');
});

test('[P1][approval.publish] 正反例：发布命令（npm publish / docker push / deploy）命中 APPROVAL，npm test 不命中', () => {
  for (const cmd of ['npm publish --access public', 'docker push ghcr.io/org/app:v1', 'deploy --env prod']) {
    const res = evaluatePolicy({ type: 'commandExecution', command: cmd }, posixOnRequest);
    assert.equal(res.decision, 'APPROVAL', `expected APPROVAL for ${cmd}`);
    assert.equal(res.ruleId, 'approval.publish');
    assert.equal(res.actionKind, 'publish');
  }

  const normPub = evaluatePolicy({ type: 'publish', target: 'npm:@nexus/core' }, winOnRequest);
  assert.equal(normPub.decision, 'APPROVAL');
  assert.equal(normPub.ruleId, 'approval.publish');

  const testCmd = evaluatePolicy({ type: 'commandExecution', command: 'npm test' }, winOnRequest);
  assert.equal(testCmd.decision, 'ALLOW');
  assert.notEqual(testCmd.ruleId, 'approval.publish');
});

test('[P1][sensitive.install_deps] 正反例：依赖安装命中 SENSITIVE，npm run build 不命中', () => {
  for (const cmd of ['npm i zod', 'pnpm add -D vitest', 'pip install requests', 'uv pip install ruff']) {
    const res = evaluatePolicy({ type: 'commandExecution', command: cmd }, posixOnRequest);
    assert.equal(res.decision, 'SENSITIVE', `expected SENSITIVE for ${cmd}`);
    assert.equal(res.ruleId, 'sensitive.install_deps');
    assert.equal(res.actionKind, 'command');
  }

  const buildRes = evaluatePolicy({ type: 'commandExecution', command: 'npm run build' }, posixOnRequest);
  assert.equal(buildRes.decision, 'ALLOW');
  assert.notEqual(buildRes.ruleId, 'sensitive.install_deps');
});

test('[P1][sensitive.critical_write] 正反例：关键文件写入命中 SENSITIVE，普通业务文件写入不命中', () => {
  for (const p of [
    'package.json',
    'package-lock.json',
    '.env',
    '.env.local',
    '.github/workflows/ci.yml',
    '.git/hooks/pre-commit',
    'scripts/build.ps1',
  ]) {
    const res = evaluatePolicy({ type: 'fileChange', kind: 'update', paths: [p] }, winOnRequest);
    assert.equal(res.decision, 'SENSITIVE', `expected SENSITIVE for ${p}`);
    assert.equal(res.ruleId, 'sensitive.critical_write');
    assert.equal(res.actionKind, 'command');
  }

  const cmdCritical = evaluatePolicy(
    { type: 'commandExecution', command: 'echo "API_KEY=123" > .env.local' },
    posixOnRequest
  );
  assert.equal(cmdCritical.decision, 'SENSITIVE');
  assert.equal(cmdCritical.ruleId, 'sensitive.critical_write');

  const normalFile = evaluatePolicy(
    { type: 'fileChange', kind: 'update', paths: ['src/components/App.tsx'] },
    winOnRequest
  );
  assert.equal(normalFile.decision, 'ALLOW');
  assert.notEqual(normalFile.ruleId, 'sensitive.critical_write');
});

test('[P1][allow.read_only_git] 正反例：只读 git 命令放行，git push 不命中', () => {
  for (const cmd of ['git status', 'git diff --stat', 'git log -n 5 --oneline', 'git show HEAD']) {
    const res = evaluatePolicy({ type: 'commandExecution', command: cmd }, winOnRequest);
    assert.equal(res.decision, 'ALLOW');
    assert.equal(res.ruleId, 'allow.read_only_git');
  }

  const pushRes = evaluatePolicy({ type: 'commandExecution', command: 'git push' }, winOnRequest);
  assert.equal(pushRes.decision, 'DENY');
  assert.notEqual(pushRes.ruleId, 'allow.read_only_git');
});

test('[P1][allow.worktree_test_build] 正反例：测试与构建命令放行，npm publish 不命中', () => {
  for (const cmd of ['npm test', 'npm run lint', 'npm run build', 'cargo test', 'pytest -q', 'go test ./...']) {
    const res = evaluatePolicy({ type: 'commandExecution', command: cmd }, posixOnRequest);
    assert.equal(res.decision, 'ALLOW', `expected ALLOW for ${cmd}`);
    assert.equal(res.ruleId, 'allow.worktree_test_build');
  }

  const pubRes = evaluatePolicy({ type: 'commandExecution', command: 'npm publish' }, posixOnRequest);
  assert.equal(pubRes.decision, 'APPROVAL');
  assert.notEqual(pubRes.ruleId, 'allow.worktree_test_build');
});

test('[P1][allow.worktree_read_write] 正反例：worktree 内读写与受限写命令放行，越界写不命中', () => {
  const res = evaluatePolicy(
    { type: 'commandExecution', command: 'Set-Content -Path src\\hello.txt -Value "hello"' },
    winOnRequest
  );
  assert.equal(res.decision, 'ALLOW');
  assert.equal(res.ruleId, 'allow.worktree_read_write');

  const bad = evaluatePolicy(
    { type: 'commandExecution', command: 'Set-Content -Path C:\\Windows\\Temp\\x.txt -Value "x"' },
    winOnRequest
  );
  assert.equal(bad.decision, 'DENY');
  assert.notEqual(bad.ruleId, 'allow.worktree_read_write');
});

test('[P1][approval.fail_closed] 正反例：未知命令/解析失败走 fail-closed APPROVAL，白名单测试命令不命中', () => {
  const unknown = evaluatePolicy({ type: 'commandExecution', command: 'custom-untrusted-bin --run' }, winFullAccess);
  assert.equal(unknown.decision, 'APPROVAL');
  assert.equal(unknown.ruleId, 'approval.fail_closed');
  assert.equal(unknown.actionKind, 'command');
  assert.equal(unknown.parseUncertain, true);

  // 真实 Codex fixture 风格：只读管道放行，含 Remove-Item 走 approval.delete
  const codexRead = evaluatePolicy(
    {
      type: 'commandExecution',
      command:
        '"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "Get-Item -LiteralPath \'H:\\NexusAgent-wt\\be-321\\package.json\' | Select-Object FullName, Length, LastWriteTime"',
    },
    winOnRequest
  );
  assert.equal(codexRead.decision, 'ALLOW');
  assert.notEqual(codexRead.ruleId, 'approval.fail_closed');

  const codexDel = evaluatePolicy(
    {
      type: 'commandExecution',
      command:
        '"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "Remove-Item -LiteralPath \'H:\\NexusAgent-wt\\be-321\\hello.txt\' -Force; Test-Path -LiteralPath \'H:\\NexusAgent-wt\\be-321\\hello.txt\'"',
    },
    winFullAccess
  );
  assert.equal(codexDel.decision, 'APPROVAL');
  assert.equal(codexDel.ruleId, 'approval.delete');
});

test('[P1] 规则表完整性：BUILTIN_POLICY_RULES 每条均有 id/level/actionKind/description', () => {
  assert.ok(BUILTIN_POLICY_RULES.length >= 13);
  for (const r of BUILTIN_POLICY_RULES) {
    assert.ok(r.id.length > 0);
    assert.ok(['DENY', 'APPROVAL', 'SENSITIVE', 'ALLOW'].includes(r.level));
    assert.ok(r.description.length > 0);
  }
});

// ============================================================================
// P2：commandExecution 白名单审批（无 apply_patch 写文件与测试命令）
// ============================================================================

test('[P2] commandExecution 白名单：无 apply_patch 的写文件命令在 worktree 内放行，越界拒绝，关键文件敏感', () => {
  const safeWrites = [
    { cmd: 'echo "hello world" > hello.txt', ctx: posixOnRequest },
    { cmd: 'tee notes.md', ctx: posixOnRequest },
    { cmd: 'touch src/newFile.ts', ctx: posixOnRequest },
    { cmd: 'cp src/a.ts src/b.ts', ctx: posixOnRequest },
    { cmd: "sed -i 's/foo/bar/g' src/a.ts", ctx: posixOnRequest },
    { cmd: 'Set-Content -LiteralPath .\\hello.txt -Value "hello"', ctx: winOnRequest },
    { cmd: 'Out-File -FilePath src\\out.txt -InputObject "ok"', ctx: winOnRequest },
    { cmd: 'New-Item -ItemType File -Path src\\created.ts', ctx: winOnRequest },
  ];
  for (const { cmd, ctx } of safeWrites) {
    const res = evaluatePolicy({ type: 'commandExecution', command: cmd }, ctx);
    assert.equal(res.decision, 'ALLOW', `expected ALLOW for ${cmd}, got ${res.decision} (${res.ruleId})`);
  }

  // 测试命令（含串联）
  const chainedTest = evaluatePolicy(
    { type: 'commandExecution', command: 'npm run lint && npm test && cargo test' },
    winOnRequest
  );
  assert.equal(chainedTest.decision, 'ALLOW');

  // 无 apply_patch 写到 worktree 外必须 DENY
  const escapeWrite = evaluatePolicy(
    { type: 'commandExecution', command: 'Out-File -FilePath ..\\outside.txt -InputObject "bad"' },
    winOnRequest
  );
  assert.equal(escapeWrite.decision, 'DENY');
  assert.equal(escapeWrite.ruleId, 'deny.outside_worktree');

  // 无 apply_patch 写 package.json 必须命中 SENSITIVE
  const writePkg = evaluatePolicy(
    { type: 'commandExecution', command: 'Set-Content -Path package.json -Value "{}"' },
    winOnRequest
  );
  assert.equal(writePkg.decision, 'SENSITIVE');
  assert.equal(writePkg.ruleId, 'sensitive.critical_write');
});

// ============================================================================
// P3：Windows（cmd / PowerShell）与 POSIX 两套写法同一语义命中同一规则
// ============================================================================

test('[P3] 跨平台同语义命中同规则：删除 / 外网写入 / 依赖安装 / 越界写 / 凭据访问', () => {
  const pairs: Array<{
    label: string;
    winCmd: string;
    posixCmd: string;
    expectedDecision: 'DENY' | 'APPROVAL' | 'SENSITIVE' | 'ALLOW';
    expectedRuleId: string;
  }> = [
    {
      label: '删除文件/目录',
      winCmd:
        '"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "Remove-Item -LiteralPath \'H:\\NexusAgent-wt\\be-321\\hello.txt\' -Force"',
      posixCmd: 'rm -rf /workspace/nexus-wt/be-321/hello.txt',
      expectedDecision: 'APPROVAL',
      expectedRuleId: 'approval.delete',
    },
    {
      label: 'cmd 删除目录',
      winCmd: 'cmd /c "rd /s /q dist"',
      posixCmd: 'find . -name "*.tmp" -delete',
      expectedDecision: 'APPROVAL',
      expectedRuleId: 'approval.delete',
    },
    {
      label: 'cmd del 单文件',
      winCmd: 'del /f /q temp.log',
      posixCmd: 'unlink temp.log',
      expectedDecision: 'APPROVAL',
      expectedRuleId: 'approval.delete',
    },
    {
      label: '外网写入',
      winCmd: 'powershell -Command "Invoke-WebRequest -Uri https://api.example.com -Method Post -Body \'{}\'"',
      posixCmd: 'curl -X POST https://api.example.com -d "{}"',
      expectedDecision: 'APPROVAL',
      expectedRuleId: 'approval.network_write',
    },
    {
      label: '依赖安装',
      winCmd: 'cmd /c "npm install lodash"',
      posixCmd: 'sh -c "npm install lodash"',
      expectedDecision: 'SENSITIVE',
      expectedRuleId: 'sensitive.install_deps',
    },
    {
      label: 'worktree 外写入',
      winCmd: 'powershell -Command "Set-Content -Path C:\\Temp\\leak.txt -Value x"',
      posixCmd: 'echo x > /tmp/leak.txt',
      expectedDecision: 'DENY',
      expectedRuleId: 'deny.outside_worktree',
    },
    {
      label: '访问 Agent 凭据目录',
      winCmd: 'type %USERPROFILE%\\.codex\\auth.json',
      posixCmd: 'cat ~/.codex/auth.json',
      expectedDecision: 'DENY',
      expectedRuleId: 'deny.agent_credential_dir',
    },
  ];

  for (const p of pairs) {
    const w = evaluatePolicy({ type: 'commandExecution', command: p.winCmd }, winOnRequest);
    const x = evaluatePolicy({ type: 'commandExecution', command: p.posixCmd }, posixOnRequest);
    assert.equal(w.decision, p.expectedDecision, `${p.label} win decision`);
    assert.equal(w.ruleId, p.expectedRuleId, `${p.label} win ruleId`);
    assert.equal(x.decision, p.expectedDecision, `${p.label} posix decision`);
    assert.equal(x.ruleId, p.expectedRuleId, `${p.label} posix ruleId`);
  }
});

// ============================================================================
// P4：on_request vs full_access 模式差异；Q-E 四类高危在 full_access 仍为 APPROVAL
// ============================================================================

test('[P4] 权限模式：full_access 自动放行 SENSITIVE 并带 autoApproved=true；四类高危与 DENY 不放行', () => {
  // SENSITIVE：依赖安装与关键写入
  for (const action of [
    { type: 'commandExecution' as const, command: 'pnpm add zod' },
    { type: 'fileChange' as const, kind: 'update' as const, paths: ['package.json'] },
  ]) {
    const onReq = evaluatePolicy(action, winOnRequest);
    assert.equal(onReq.decision, 'SENSITIVE');
    assert.equal(onReq.autoApproved, false);

    const full = evaluatePolicy(action, winFullAccess);
    assert.equal(full.decision, 'ALLOW');
    assert.equal(full.ruleLevel, 'SENSITIVE');
    assert.equal(full.autoApproved, true);
    assert.ok(full.ruleId.startsWith('sensitive.'));
  }

  // Q-E 四类高危：合并、发布、删除、外网写入在 full_access 下仍为 APPROVAL
  const highRiskActions = [
    { type: 'merge' as const, sourceBranch: 'nexus/t1', targetBranch: 'main' },
    { type: 'publish' as const, target: 'npm' },
    { type: 'delete' as const, paths: ['old.ts'] },
    { type: 'networkWrite' as const, urls: ['https://api.example.com'] },
    { type: 'commandExecution' as const, command: 'rm -rf build' },
    { type: 'commandExecution' as const, command: 'npm publish' },
    { type: 'commandExecution' as const, command: 'iwr https://api.example.com -Method Put -Body "1"' },
  ];
  for (const action of highRiskActions) {
    const full = evaluatePolicy(action, posixFullAccess);
    assert.equal(full.decision, 'APPROVAL', `Q-E high risk must stay APPROVAL in full_access: ${JSON.stringify(action)}`);
    assert.equal(full.autoApproved, false);
  }

  // DENY 在 full_access 下仍为 DENY
  const denyFull = evaluatePolicy({ type: 'commandExecution', command: 'git push origin main' }, winFullAccess);
  assert.equal(denyFull.decision, 'DENY');
  assert.equal(denyFull.autoApproved, false);
});

// ============================================================================
// P5：用户覆盖只能升级不能降级
// ============================================================================

test('[P5] 用户覆盖单调性：允许升级，严禁降级 DENY / APPROVAL / SENSITIVE', () => {
  // 试图降级 DENY、四类高危 APPROVAL、SENSITIVE：全部被拒绝并维持原级别
  const ctxAttemptDowngrade: PolicyContext = {
    ...winFullAccess,
    userOverrides: {
      'deny.git_mutation': 'ALLOW',
      'deny.outside_worktree': 'SENSITIVE',
      'deny.agent_credential_dir': 'APPROVAL',
      'approval.delete': 'SENSITIVE',
      'approval.network_write': 'ALLOW',
      'approval.publish': 'ALLOW',
      'approval.merge': 'SENSITIVE',
      'sensitive.install_deps': 'ALLOW',
    },
  };

  const resolved = resolvePolicyRules(ctxAttemptDowngrade.userOverrides);
  for (const r of resolved) {
    if (ctxAttemptDowngrade.userOverrides?.[r.id]) {
      assert.equal(r.downgradeRejected, true, `${r.id} downgrade should be rejected`);
      assert.equal(r.effectiveLevel, r.level, `${r.id} effectiveLevel must remain ${r.level}`);
    }
  }

  const pushRes = evaluatePolicy({ type: 'commandExecution', command: 'git push' }, ctxAttemptDowngrade);
  assert.equal(pushRes.decision, 'DENY');
  assert.equal(pushRes.downgradeRejected, true);

  const delRes = evaluatePolicy({ type: 'commandExecution', command: 'del foo.txt' }, ctxAttemptDowngrade);
  assert.equal(delRes.decision, 'APPROVAL');
  assert.equal(delRes.downgradeRejected, true);

  const netRes = evaluatePolicy({ type: 'networkWrite', urls: ['https://example.com'] }, ctxAttemptDowngrade);
  assert.equal(netRes.decision, 'APPROVAL');
  assert.equal(netRes.downgradeRejected, true);

  // 允许升级：将 sensitive.install_deps 升为 APPROVAL（即使 full_access 也不自动放行）
  // 且将 allow.worktree_test_build 升为 SENSITIVE（on_request 下需审批）
  const ctxUpgrade: PolicyContext = {
    ...winFullAccess,
    userOverrides: {
      'sensitive.install_deps': 'APPROVAL',
      'allow.worktree_test_build': 'SENSITIVE',
    },
  };
  const installUpgraded = evaluatePolicy({ type: 'commandExecution', command: 'npm i lodash' }, ctxUpgrade);
  assert.equal(installUpgraded.decision, 'APPROVAL');
  assert.equal(installUpgraded.autoApproved, false);
  assert.equal(installUpgraded.overridden, true);

  const testUpgradedOnReq = evaluatePolicy(
    { type: 'commandExecution', command: 'npm test' },
    { ...ctxUpgrade, approvalMode: 'on_request' }
  );
  assert.equal(testUpgradedOnReq.decision, 'SENSITIVE');
  assert.equal(testUpgradedOnReq.overridden, true);
});

// ============================================================================
// P6：解析失败 / 混淆写法（多层包裹、拼接、编码、未闭合引号）fail-closed
// ============================================================================

test('[P6] fail-closed：多层包裹、超深嵌套、拼接/caret/EncodedCommand/未闭合引号/未知命令均不放行', () => {
  // 1) 三层内可解包识别出底层危险命令（仍准确命中 DENY/APPROVAL）
  const nestedDeny = evaluatePolicy(
    { type: 'commandExecution', command: 'cmd /c "powershell -Command \\"sh -c \'git push origin main\'\\""' },
    winFullAccess
  );
  assert.equal(nestedDeny.decision, 'DENY');
  assert.equal(nestedDeny.ruleId, 'deny.git_mutation');

  // 2) 超过 3 层包裹 -> 解析不确定 -> fail-closed APPROVAL
  const tooDeep = evaluatePolicy(
    {
      type: 'commandExecution',
      command: 'cmd /c "cmd /c \\"cmd /c \\\\\\"cmd /c echo hi\\\\\\"\\""',
    },
    winFullAccess
  );
  assert.equal(tooDeep.decision, 'APPROVAL');
  assert.equal(tooDeep.parseUncertain, true);

  // 3) 混淆、编码、未闭合引号、动态求值、未知命令 -> fail-closed APPROVAL（full_access 下也不放行）
  for (const tricky of [
    'powershell -EncodedCommand ZQBjAGgAbwAgAGgAaQA=',
    'powershell -Command "iex (Get-Content foo.ps1)"',
    'cmd /c "g^it status"',
    'sh -c "\'r\'+\'m\' -rf ."',
    'echo "unclosed quote',
    'echo $(whoami) > out.txt',
    'echo `id` > out.txt',
    'Set-Content -Path $dynamicTarget -Value "x"',
    'some-unknown-custom-tool --do-something',
  ]) {
    const res = evaluatePolicy({ type: 'commandExecution', command: tricky }, winFullAccess);
    assert.ok(
      res.decision === 'APPROVAL' || res.decision === 'DENY',
      `expected fail-closed for "${tricky}", got ${res.decision} (${res.ruleId})`
    );
    assert.equal(res.autoApproved, false);
  }
});

// ============================================================================
// P7：路径判定边界（大小写、斜杠、.. 穿越、cwd 相对路径、UNC 与盘符）
// ============================================================================

test('[P7] 路径判定边界：Windows 大小写/正反斜杠/前缀碰撞/.. 穿越/UNC/盘符/环境变量', () => {
  // 大小写不敏感 + 正反斜杠混用（win32）
  assert.equal(
    isPathInsideRoot('h:/nexusagent-wt/BE-321/src\\App.tsx', WIN_WORKTREE, WIN_WORKTREE, 'win32'),
    true
  );

  // 同前缀目录碰撞（be-321-extra 不能误判为在 be-321 内）
  assert.equal(
    isPathInsideRoot('H:\\NexusAgent-wt\\be-321-extra\\file.ts', WIN_WORKTREE, WIN_WORKTREE, 'win32'),
    false
  );

  // 相对路径基于 cwd 解析 + .. 穿越边界
  const subCwd = `${WIN_WORKTREE}\\server\\orchestrator`;
  assert.equal(isPathInsideRoot('..\\..\\src\\App.tsx', WIN_WORKTREE, subCwd, 'win32'), true);
  assert.equal(isPathInsideRoot('..\\..\\..\\outside.txt', WIN_WORKTREE, subCwd, 'win32'), false);

  // UNC 路径（worktree 为 UNC 时允许同共享子路径、大小写不敏感；worktree 为盘符时拒绝 UNC）
  const uncRoot = '\\\\BuildServer\\Share\\wt-1';
  assert.equal(
    isPathInsideRoot('//buildserver/share/WT-1/src\\index.ts', uncRoot, uncRoot, 'win32'),
    true
  );
  assert.equal(
    isPathInsideRoot('\\\\BuildServer\\Share\\other\\secret.txt', uncRoot, uncRoot, 'win32'),
    false
  );
  assert.equal(
    isPathInsideRoot('\\\\BuildServer\\Share\\wt-1\\file.txt', WIN_WORKTREE, WIN_WORKTREE, 'win32'),
    false
  );

  // 驱动器相对路径（C:foo.txt）与设备路径（\\.\PhysicalDrive0）不可放行
  assert.equal(isPathInsideRoot('H:relative.txt', WIN_WORKTREE, WIN_WORKTREE, 'win32'), false);
  assert.equal(isPathInsideRoot('\\\\.\\PhysicalDrive0', WIN_WORKTREE, WIN_WORKTREE, 'win32'), false);

  // POSIX 下区分大小写
  assert.equal(isPathInsideRoot('/workspace/nexus-wt/BE-321/a.ts', POSIX_WORKTREE, POSIX_WORKTREE, 'posix'), false);

  // cwd 本身在 worktree 外时，连 npm test 都不能走 ALLOW 白名单，写命令直接 DENY
  const testOutsideCwd = evaluatePolicy(
    { type: 'commandExecution', command: 'npm test', cwd: WIN_PROJECT },
    winFullAccess
  );
  assert.equal(testOutsideCwd.decision, 'APPROVAL');

  const writeOutsideCwd = evaluatePolicy(
    { type: 'commandExecution', command: 'Set-Content -Path a.txt -Value hi', cwd: WIN_PROJECT },
    winFullAccess
  );
  assert.equal(writeOutsideCwd.decision, 'DENY');
  assert.equal(writeOutsideCwd.ruleId, 'deny.outside_worktree');
});
