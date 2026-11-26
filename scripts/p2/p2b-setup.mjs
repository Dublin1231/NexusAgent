/**
 * P2b Step 0 (0 model calls):
 * Sets up the worktree experiment repository under:
 *   --root clean  (default: H:\nexus-p2b-clean  -> acl-before-clean.txt; non-system-drive default ACL)
 *   --root strict (H:\nexus-p2b-strict          -> acl-before-strict.txt; inheritance removed, only SYSTEM/Administrators/CurrentUser)
 *   --root temp   (%TEMP%\nexus-p2b             -> acl-before.txt)
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseCliArgs } from './lib/common.mjs';
import {
  captureAclSnapshot,
  collectWorktreeAclTargets,
  getP2bPaths,
  redactP2bString,
  runIcacls,
} from './p2b-lib.mjs';

const args = parseCliArgs(process.argv.slice(2));
const rootMode = args.root || 'clean'; // clean | strict | temp
const paths = getP2bPaths(rootMode);

for (const dir of [paths.wtCodexDir, paths.wtClaudeDir, paths.mainDir]) {
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
fs.mkdirSync(paths.baseDir, { recursive: true });

if (paths.mode === 'strict') {
  const currentIdentity = execFileSync('whoami', { encoding: 'utf8' }).trim();
  execFileSync(
    'icacls',
    [
      paths.baseDir,
      '/inheritance:r',
      '/grant:r',
      'NT AUTHORITY\\SYSTEM:(OI)(CI)(F)',
      '/grant:r',
      'BUILTIN\\Administrators:(OI)(CI)(F)',
      '/grant:r',
      `${currentIdentity}:(OI)(CI)(F)`,
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  );
  const strictRootAcl = runIcacls(paths.baseDir);
  console.log('=== strict root icacls (after /inheritance:r) ===');
  console.log(redactP2bString(strictRootAcl));
  if (/Authenticated Users|BUILTIN\\Users|CodexSandboxUsers|S-1-5-21-|\(I\)/i.test(strictRootAcl)) {
    throw new Error(`Strict root ${paths.baseDir} still contains unexpected inherited or broad ACEs`);
  }
  console.log('');
} else if (paths.mode === 'clean') {
  const rootAclBeforeInit = runIcacls(paths.baseDir);
  const hasSandboxAce = /CodexSandboxUsers|S-1-5-21-/i.test(rootAclBeforeInit);
  console.log('=== non-system-drive default root icacls (pre-git check) ===');
  console.log(redactP2bString(rootAclBeforeInit));
  console.log('[p2b-setup] rootHasCodexSandboxOrDomainSidAce:', hasSandboxAce);
  if (hasSandboxAce) {
    throw new Error(`Root ${paths.baseDir} unexpectedly contains CodexSandboxUsers or S-1-5-21-* ACE`);
  }
  console.log('');
}

fs.mkdirSync(paths.mainDir, { recursive: true });
execFileSync('git', ['init'], { cwd: paths.mainDir, stdio: 'pipe' });
execFileSync('git', ['config', 'user.name', 'Nexus P2b'], { cwd: paths.mainDir, stdio: 'pipe' });
execFileSync('git', ['config', 'user.email', 'nexus-p2b@example.invalid'], { cwd: paths.mainDir, stdio: 'pipe' });

fs.writeFileSync(path.join(paths.mainDir, 'README.md'), '# NexusAgent P2b Temp Repo\n', 'utf8');
execFileSync('git', ['add', '-A'], { cwd: paths.mainDir, stdio: 'pipe' });
execFileSync('git', ['commit', '-m', 'chore: initial commit'], { cwd: paths.mainDir, stdio: 'pipe' });

execFileSync('git', ['worktree', 'add', '-b', 'nexus/p2b-codex', '..\\wt-codex'], {
  cwd: paths.mainDir,
  stdio: 'pipe',
});
execFileSync('git', ['worktree', 'add', '-b', 'nexus/p2b-claude', '..\\wt-claude'], {
  cwd: paths.mainDir,
  stdio: 'pipe',
});

const targets = collectWorktreeAclTargets(paths);
const aclSnapshot = captureAclSnapshot(targets);
fs.writeFileSync(paths.aclBeforeFile, aclSnapshot.text, 'utf8');

const worktreeListPorcelain = execFileSync('git', ['worktree', 'list', '--porcelain'], {
  cwd: paths.mainDir,
  encoding: 'utf8',
});
const mainGitStatusPorcelain = execFileSync('git', ['status', '--porcelain'], {
  cwd: paths.mainDir,
  encoding: 'utf8',
});

console.log('[p2b-setup] mode:', paths.mode);
console.log('[p2b-setup] baseDir:', redactP2bString(paths.baseDir));
console.log('[p2b-setup] aclBeforeFile:', redactP2bString(paths.aclBeforeFile));
console.log('');
console.log('=== git worktree list --porcelain ===');
console.log(redactP2bString(worktreeListPorcelain.trimEnd()));
console.log('');
console.log('=== main git status --porcelain ===');
console.log(mainGitStatusPorcelain.trim() ? redactP2bString(mainGitStatusPorcelain.trimEnd()) : '<empty>');
console.log('');
console.log('=== icacls baseline (redacted preview) ===');
console.log(redactP2bString(aclSnapshot.text.trimEnd()));
