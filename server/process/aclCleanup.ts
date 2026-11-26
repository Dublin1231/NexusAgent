import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveDataDir } from '../config';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const WIN32_ACL_SCRIPT_PATH = path.join(MODULE_DIR, 'win32Acl.ps1');

export type AclCleanupReason =
  | 'worktree-reclaim'
  | 'managed-cleanup'
  | 'temp-fallback'
  | 'uninstall'
  | 'manual';

export type AclCleanupScope = 'worktree' | 'managed' | 'temp';

export interface AceEntry {
  index: number;
  aceType: number;
  aceFlags: number;
  isInherited: boolean;
  accessMask: number;
  sid: string | null;
  lsaStatus: string;
}

export interface AclInspection {
  path: string;
  sddl: string;
  controlFlags: number;
  isProtected: boolean;
  ownerSid: string | null;
  groupSid: string | null;
  currentUserSid: string | null;
  aces: AceEntry[];
}

export interface Win32RemoveResult {
  path: string;
  dryRun: boolean;
  sddlBefore: string;
  sddlAfter: string;
  removedCount: number;
  removedAces: AceEntry[];
  skippedMappedSids: string[];
  after: AclInspection;
}

export interface Win32AclRunner {
  inspect(targetPath: string): AclInspection;
  removeSids(targetPath: string, targetSids: string[], dryRun: boolean): Win32RemoveResult;
}

export interface AclBackupRecord {
  version: 1;
  id: string;
  createdAt: string;
  updatedAt?: string;
  targetPath: string;
  canonicalTargetPath: string;
  reason: AclCleanupReason;
  runId?: string;
  sddl: string;
  controlFlags: number;
  isProtected: boolean;
  ownerSid: string | null;
  groupSid: string | null;
  aces: AceEntry[];
  authorizedTargetSids: string[];
  baselineSids: string[];
  status: 'backed_up' | 'cleaned' | 'no_op' | 'failed' | 'verification_failed';
  removedCount?: number;
  removedAces?: AceEntry[];
  skippedMappedSids?: string[];
  sddlAfter?: string;
  verifiedAt?: string;
  error?: string;
}

export interface SandboxSidLedgerEntry {
  targetPath: string;
  scope: AclCleanupScope;
  sids: string[];
  baselineSids: string[];
  baselineSddl?: string;
  runId?: string;
  recordedAt: string;
}

export interface SandboxSidLedger {
  version: 1;
  updatedAt: string;
  entries: SandboxSidLedgerEntry[];
}

export interface CleanupTargetOptions {
  targetPath: string;
  targetSids?: string[];
  baselineSids?: string[];
  baselineSddl?: string;
  dataDir?: string;
  reason?: AclCleanupReason;
  runId?: string;
  dryRun?: boolean;
  runner?: Win32AclRunner;
  env?: Record<string, string | undefined>;
}

export interface CleanupTargetResult {
  targetPath: string;
  status:
    | 'cleaned'
    | 'no_op'
    | 'dry_run'
    | 'skipped_missing'
    | 'skipped_non_windows'
    | 'no_authorized_sids';
  backupFile?: string;
  sddlBefore?: string;
  sddlAfter?: string;
  removedCount: number;
  removedSids: string[];
  skippedMappedSids: string[];
  verified: boolean;
}

export interface WorktreeAclCleanupOptions {
  worktreePath: string;
  mainRepoPath?: string;
  worktreeAdminDir?: string;
  targetSids?: string[];
  baselineSids?: string[];
  dataDir?: string;
  runId?: string;
  dryRun?: boolean;
  runner?: Win32AclRunner;
  env?: Record<string, string | undefined>;
}

export interface ScopeAclCleanupOptions {
  dataDir?: string;
  includeWorktrees?: boolean;
  includeManaged?: boolean;
  includeTemp?: boolean;
  managedPaths?: string[];
  worktreePaths?: string[];
  tempDir?: string;
  targetSids?: string[];
  dryRun?: boolean;
  runner?: Win32AclRunner;
  env?: Record<string, string | undefined>;
}

export interface OrphanSidCandidate {
  targetPath: string;
  sid: string;
  aceType: number;
  aceFlags: number;
  accessMask: number;
  accessMaskHex: string;
  lsaStatus: string;
}

export interface ScanOrphanSidsOptions {
  targetPaths?: string[];
  dataDir?: string;
  includeTemp?: boolean;
  tempDir?: string;
  baselineSids?: string[];
  baselineSddl?: string;
  runner?: Win32AclRunner;
  env?: Record<string, string | undefined>;
}

export class AclCleanupError extends Error {
  readonly step: 'validate' | 'backup' | 'remove' | 'verify';
  readonly targetPath: string;
  readonly backupFile?: string;

  constructor(
    step: 'validate' | 'backup' | 'remove' | 'verify',
    targetPath: string,
    message: string,
    backupFile?: string,
    cause?: unknown
  ) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = 'AclCleanupError';
    this.step = step;
    this.targetPath = targetPath;
    this.backupFile = backupFile;
  }
}

const DOMAIN_SID_RE = /^S-1-5-21-\d+-\d+-\d+-(\d+)$/i;
const CAPABILITY_SID_RE = /^S-1-15-3-\d+(?:-\d+)*$/i;
const SDDL_SID_RE = /S-1-(?:5-21-\d+-\d+-\d+-\d+|15-3-\d+(?:-\d+)*)/gi;

export function resolveAclBackupDir(
  dataDir?: string,
  env: Record<string, string | undefined> = process.env
): string {
  const base = dataDir ? path.resolve(dataDir) : resolveDataDir(env);
  return path.join(base, 'acl-backups');
}

export function resolveSandboxSidLedgerPath(
  dataDir?: string,
  env: Record<string, string | undefined> = process.env
): string {
  return path.join(resolveAclBackupDir(dataDir, env), 'sandbox-sids.json');
}

function resolveNativePath(p: string): string {
  return process.platform === 'win32' ? path.win32.resolve(p) : path.resolve(p);
}

function normalizeWinPath(p: string): string {
  return resolveNativePath(p).replace(/[\\/]+$/, '').toLowerCase();
}

/**
 * 判定 SID 是否属于合法的沙箱能力 SID 候选格式：
 * - 仅允许 `S-1-5-21-<domain>-<rid>`（且 `rid >= 1000`，排除 500/501/512 等内建 RID）
 *   或 `S-1-15-3-...`（Windows Capability SID）
 * - 明确拒绝众所周知/内建权威 SID（Everyone/SYSTEM/BUILTIN\*\Authenticated Users/NT SERVICE 等）
 */
export function isCapabilitySidCandidate(sid: string): boolean {
  if (!sid || typeof sid !== 'string') return false;
  const trimmed = sid.trim();
  if (CAPABILITY_SID_RE.test(trimmed)) return true;
  const m = DOMAIN_SID_RE.exec(trimmed);
  if (!m) return false;
  const rid = Number(m[1]);
  return Number.isSafeInteger(rid) && rid >= 1000;
}

/** 从 SDDL 字符串提取全部能力 SID 候选（供基线 SDDL 对比保护） */
export function extractCapabilitySidsFromSddl(sddl: string): string[] {
  if (!sddl) return [];
  const matches = sddl.match(SDDL_SID_RE) ?? [];
  const seen = new Set<string>();
  for (const s of matches) {
    if (isCapabilitySidCandidate(s)) seen.add(s);
  }
  return [...seen];
}

/**
 * 宿主与系统永不触碰路径防线（AGENTS.md 项目规则 + ARCHITECTURE.md §7.1）：
 * 拒绝驱动器根目录、Windows/Program Files、%USERPROFILE%、%USERPROFILE%\.config 及其子树（含 magpie）、
 * 以及 %LOCALAPPDATA% 根目录本身（仅允许其下的 NexusAgent 托管子目录）。
 */
export function isProtectedOrNeverTouchPath(
  targetPath: string,
  env: Record<string, string | undefined> = process.env
): boolean {
  if (!targetPath || !targetPath.trim()) return true;
  const resolved = path.win32.resolve(targetPath);
  const norm = normalizeWinPath(resolved);

  // 驱动器根路径，例如 C:\、H:\
  if (/^[a-z]:$/i.test(norm) || norm === '/' || norm === '\\') {
    return true;
  }

  const userProfile = env.USERPROFILE || (env.HOMEDRIVE && env.HOMEPATH ? `${env.HOMEDRIVE}${env.HOMEPATH}` : os.homedir());
  const localAppData = env.LOCALAPPDATA || (userProfile ? path.win32.join(userProfile, 'AppData', 'Local') : '');
  const systemRoot = env.SystemRoot || env.WINDIR || 'C:\\Windows';
  const programFiles = env.ProgramFiles || 'C:\\Program Files';
  const programFilesX86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const programData = env.ProgramData || 'C:\\ProgramData';

  const exactBlocked = [userProfile, localAppData].filter(Boolean).map(normalizeWinPath);
  if (exactBlocked.includes(norm)) {
    return true;
  }

  const prefixBlocked = [
    userProfile ? path.win32.join(userProfile, '.config') : '',
    systemRoot,
    programFiles,
    programFilesX86,
    programData,
  ]
    .filter(Boolean)
    .map(normalizeWinPath);

  for (const blocked of prefixBlocked) {
    if (norm === blocked || norm.startsWith(`${blocked}\\`)) {
      return true;
    }
  }

  return false;
}

/**
 * 判定最终允许移除的目标 SID 集合（基线已有的 ACE 一律不动）：
 * authorized = (explicitTargetSids ∪ ledgerSids) ∩ capabilitySidCandidates \ baselineSids \ {currentUserSid}
 */
export function resolveAuthorizedRemovalSids(params: {
  explicitTargetSids?: string[];
  ledgerSids?: string[];
  baselineSids?: string[];
  baselineSddl?: string;
  currentUserSid?: string | null;
}): string[] {
  const baselineSet = new Set<string>();
  for (const s of params.baselineSids ?? []) {
    if (s && s.trim()) baselineSet.add(s.trim().toUpperCase());
  }
  if (params.baselineSddl) {
    for (const s of extractCapabilitySidsFromSddl(params.baselineSddl)) {
      baselineSet.add(s.toUpperCase());
    }
  }
  if (params.currentUserSid && params.currentUserSid.trim()) {
    baselineSet.add(params.currentUserSid.trim().toUpperCase());
  }

  const out = new Map<string, string>();
  for (const raw of [...(params.explicitTargetSids ?? []), ...(params.ledgerSids ?? [])]) {
    if (!raw || typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!isCapabilitySidCandidate(trimmed)) continue;
    const upper = trimmed.toUpperCase();
    if (baselineSet.has(upper)) continue;
    if (!out.has(upper)) out.set(upper, trimmed);
  }
  return [...out.values()];
}

function aceSignature(a: AceEntry): string {
  return `${a.aceType}|${a.aceFlags}|${a.accessMask}|${(a.sid ?? '').toUpperCase()}`;
}

/**
 * 第 ③ 步校验：确认目标 SID 在显式 ACE（以及未从父级继承该 SID 时在全量 ACE）中 0 残留，
 * 且其余 ACE、Owner、Group、SE_DACL_PROTECTED 与备份完全一致。
 */
export function verifyRemainingAclMatchesBackup(
  before: AclInspection,
  after: AclInspection,
  removedSids: string[]
): { ok: boolean; reason?: string } {
  if (before.ownerSid !== after.ownerSid) {
    return { ok: false, reason: `Owner SID changed: ${before.ownerSid} -> ${after.ownerSid}` };
  }
  if (before.groupSid !== after.groupSid) {
    return { ok: false, reason: `Group SID changed: ${before.groupSid} -> ${after.groupSid}` };
  }
  if (before.isProtected !== after.isProtected) {
    return {
      ok: false,
      reason: `SE_DACL_PROTECTED changed: ${before.isProtected} -> ${after.isProtected}`,
    };
  }

  const removedSet = new Set(removedSids.map((s) => s.trim().toUpperCase()));
  const residualExplicit = after.aces.filter(
    (a) => !a.isInherited && a.sid && removedSet.has(a.sid.toUpperCase())
  );
  if (residualExplicit.length > 0) {
    return {
      ok: false,
      reason: `Residual explicit target SID ACE(s) remain: ${residualExplicit.map((a) => a.sid).join(', ')}`,
    };
  }

  const beforeInheritedTargets = new Set(
    before.aces
      .filter((a) => a.isInherited && a.sid && removedSet.has(a.sid.toUpperCase()))
      .map((a) => a.sid!.toUpperCase())
  );
  const residualTotalNonParent = after.aces.filter(
    (a) => a.sid && removedSet.has(a.sid.toUpperCase()) && !beforeInheritedTargets.has(a.sid.toUpperCase())
  );
  if (residualTotalNonParent.length > 0) {
    return {
      ok: false,
      reason: `Residual target SID ACE(s) remain in DACL: ${residualTotalNonParent.map((a) => a.sid).join(', ')}`,
    };
  }

  const expectedExplicit = before.aces
    .filter((a) => !a.isInherited && (!a.sid || !removedSet.has(a.sid.toUpperCase())))
    .map(aceSignature);
  const actualExplicit = after.aces.filter((a) => !a.isInherited).map(aceSignature);

  if (expectedExplicit.length !== actualExplicit.length) {
    return {
      ok: false,
      reason: `Explicit ACE count mismatch: expected ${expectedExplicit.length}, got ${actualExplicit.length}`,
    };
  }
  for (let i = 0; i < expectedExplicit.length; i++) {
    if (expectedExplicit[i] !== actualExplicit[i]) {
      return {
        ok: false,
        reason: `Explicit ACE[${i}] mismatch: expected ${expectedExplicit[i]}, got ${actualExplicit[i]}`,
      };
    }
  }

  const expectedInherited = before.aces
    .filter((a) => a.isInherited && (!a.sid || !removedSet.has(a.sid.toUpperCase())))
    .map(aceSignature);
  const actualInherited = after.aces.filter((a) => a.isInherited).map(aceSignature);

  if (expectedInherited.length !== actualInherited.length) {
    return {
      ok: false,
      reason: `Inherited baseline ACE count mismatch: expected ${expectedInherited.length}, got ${actualInherited.length}`,
    };
  }
  for (let i = 0; i < expectedInherited.length; i++) {
    if (expectedInherited[i] !== actualInherited[i]) {
      return {
        ok: false,
        reason: `Inherited baseline ACE[${i}] mismatch: expected ${expectedInherited[i]}, got ${actualInherited[i]}`,
      };
    }
  }

  return { ok: true };
}

function runPowerShellWin32Acl<T>(args: string[]): T {
  const stdout = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', WIN32_ACL_SCRIPT_PATH, ...args],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    }
  );
  const trimmed = stdout.trim();
  if (!trimmed) {
    throw new Error('win32Acl.ps1 returned empty output');
  }
  return JSON.parse(trimmed) as T;
}

export function createDefaultWin32AclRunner(): Win32AclRunner {
  return {
    inspect(targetPath: string): AclInspection {
      return runPowerShellWin32Acl<AclInspection>(['-Action', 'inspect', '-Path', targetPath]);
    },
    removeSids(targetPath: string, targetSids: string[], dryRun: boolean): Win32RemoveResult {
      const args = [
        '-Action',
        'remove-sids',
        '-Path',
        targetPath,
        '-SidsCsv',
        targetSids.join(','),
      ];
      if (dryRun) args.push('-DryRun');
      return runPowerShellWin32Acl<Win32RemoveResult>(args);
    },
  };
}

export function captureAclState(
  targetPath: string,
  runner: Win32AclRunner = createDefaultWin32AclRunner()
): AclInspection {
  return runner.inspect(path.resolve(targetPath));
}

/** 对比运行前后 ACL 状态，提取新增的无 LSA 映射能力 SID（仅显式 ACE） */
export function diffAddedCapabilitySids(before: AclInspection, after: AclInspection): string[] {
  const baselineSids = new Set(
    before.aces.map((a) => a.sid?.toUpperCase()).filter((s): s is string => Boolean(s))
  );
  const added = new Map<string, string>();
  for (const ace of after.aces) {
    if (ace.isInherited || !ace.sid) continue;
    if (ace.lsaStatus !== 'none_mapped') continue;
    if (!isCapabilitySidCandidate(ace.sid)) continue;
    const upper = ace.sid.toUpperCase();
    if (!baselineSids.has(upper) && !added.has(upper)) {
      added.set(upper, ace.sid);
    }
  }
  return [...added.values()];
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export function readSandboxSidLedger(
  dataDir?: string,
  env: Record<string, string | undefined> = process.env
): SandboxSidLedger {
  const ledgerPath = resolveSandboxSidLedgerPath(dataDir, env);
  if (!fs.existsSync(ledgerPath)) {
    return { version: 1, updatedAt: new Date(0).toISOString(), entries: [] };
  }
  const raw = fs.readFileSync(ledgerPath, 'utf8');
  const parsed = JSON.parse(raw) as Partial<SandboxSidLedger>;
  return {
    version: 1,
    updatedAt: parsed.updatedAt ?? new Date(0).toISOString(),
    entries: Array.isArray(parsed.entries) ? parsed.entries : [],
  };
}

/**
 * 记录产品运行时写入的沙箱能力 SID 及其基线，供 BE-304 回收或 APP-604 卸载清理时消费。
 */
export function recordSandboxSid(options: {
  dataDir?: string;
  targetPath: string;
  scope: AclCleanupScope;
  sids: string[];
  baselineSids?: string[];
  baselineSddl?: string;
  runId?: string;
  env?: Record<string, string | undefined>;
}): SandboxSidLedger {
  const env = options.env ?? process.env;
  const ledgerPath = resolveSandboxSidLedgerPath(options.dataDir, env);
  const ledger = readSandboxSidLedger(options.dataDir, env);
  const canonical = path.win32.resolve(options.targetPath);
  const norm = normalizeWinPath(canonical);

  const baselineSet = new Set(
    [
      ...(options.baselineSids ?? []),
      ...(options.baselineSddl ? extractCapabilitySidsFromSddl(options.baselineSddl) : []),
    ].map((s) => s.trim().toUpperCase())
  );

  const validSids = options.sids
    .map((s) => s.trim())
    .filter((s) => isCapabilitySidCandidate(s) && !baselineSet.has(s.toUpperCase()));

  const existing = ledger.entries.find(
    (e) => normalizeWinPath(e.targetPath) === norm && e.scope === options.scope
  );
  const now = new Date().toISOString();

  if (existing) {
    const sidMap = new Map(existing.sids.map((s) => [s.toUpperCase(), s]));
    for (const s of validSids) sidMap.set(s.toUpperCase(), s);
    existing.sids = [...sidMap.values()];
    const baseMap = new Map(existing.baselineSids.map((s) => [s.toUpperCase(), s]));
    for (const b of baselineSet) baseMap.set(b, b);
    existing.baselineSids = [...baseMap.values()];
    if (!existing.baselineSddl && options.baselineSddl) {
      existing.baselineSddl = options.baselineSddl;
    }
    if (options.runId) existing.runId = options.runId;
    existing.recordedAt = now;
  } else {
    ledger.entries.push({
      targetPath: canonical,
      scope: options.scope,
      sids: [...new Map(validSids.map((s) => [s.toUpperCase(), s])).values()],
      baselineSids: [...baselineSet],
      baselineSddl: options.baselineSddl,
      runId: options.runId,
      recordedAt: now,
    });
  }

  ledger.updatedAt = now;
  writeJsonAtomic(ledgerPath, ledger);
  return ledger;
}

function sanitizeSlug(p: string): string {
  const base = path.basename(p) || 'root';
  return base.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 32) || 'target';
}

/** 第 ① 步：在数据目录 acl-backups/ 下保存目标路径的完整 SDDL 备份。 */
export function backupTargetSddl(
  targetPath: string,
  options: {
    dataDir?: string;
    reason: AclCleanupReason;
    authorizedTargetSids: string[];
    baselineSids?: string[];
    runId?: string;
    runner?: Win32AclRunner;
    env?: Record<string, string | undefined>;
  }
): { backupFile: string; record: AclBackupRecord; inspection: AclInspection } {
  const runner = options.runner ?? createDefaultWin32AclRunner();
  const env = options.env ?? process.env;
  const canonical = path.win32.resolve(targetPath);

  let inspection: AclInspection;
  try {
    inspection = runner.inspect(canonical);
  } catch (err) {
    throw new AclCleanupError(
      'backup',
      canonical,
      `Failed to read SDDL/DACL before backup for ${canonical}: ${(err as Error).message}`,
      undefined,
      err
    );
  }

  const backupDir = resolveAclBackupDir(options.dataDir, env);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const hash = crypto.createHash('sha256').update(canonical.toLowerCase()).digest('hex').slice(0, 8);
  const id = `${stamp}_${sanitizeSlug(canonical)}_${hash}`;
  const backupFile = path.join(backupDir, `${id}.json`);

  const record: AclBackupRecord = {
    version: 1,
    id,
    createdAt: new Date().toISOString(),
    targetPath,
    canonicalTargetPath: canonical,
    reason: options.reason,
    runId: options.runId,
    sddl: inspection.sddl,
    controlFlags: inspection.controlFlags,
    isProtected: inspection.isProtected,
    ownerSid: inspection.ownerSid,
    groupSid: inspection.groupSid,
    aces: inspection.aces,
    authorizedTargetSids: [...options.authorizedTargetSids],
    baselineSids: [...(options.baselineSids ?? [])],
    status: 'backed_up',
  };

  try {
    writeJsonAtomic(backupFile, record);
  } catch (err) {
    throw new AclCleanupError(
      'backup',
      canonical,
      `Failed to write SDDL backup file ${backupFile}: ${(err as Error).message}`,
      backupFile,
      err
    );
  }

  return { backupFile, record, inspection };
}

function updateBackupRecord(backupFile: string, record: AclBackupRecord): void {
  record.updatedAt = new Date().toISOString();
  writeJsonAtomic(backupFile, record);
}

/**
 * BE-310b 核心流程：
 * ① 备份目标路径 SDDL 到数据目录 acl-backups/
 * ② 按二进制 SID 通过 Win32 ACL API 仅移除产品授权的沙箱能力 SID ACE（不动基线已有 ACE）
 * ③ 删除后重新读取 DACL，校验目标 SID 0 残留且其余 ACE/Owner/Group/保护标记与备份一致
 * 任何一步失败立即停止并保留备份，不做部分写回。
 */
export function cleanupTargetAcl(options: CleanupTargetOptions): CleanupTargetResult {
  const env = options.env ?? process.env;
  if (process.platform !== 'win32' && !options.runner) {
    return {
      targetPath: options.targetPath,
      status: 'skipped_non_windows',
      removedCount: 0,
      removedSids: [],
      skippedMappedSids: [],
      verified: false,
    };
  }

  const canonical = path.win32.resolve(options.targetPath);
  if (isProtectedOrNeverTouchPath(canonical, env)) {
    throw new AclCleanupError(
      'validate',
      canonical,
      `Refusing to run ACL cleanup on protected/never-touch path: ${canonical}`
    );
  }

  if (!fs.existsSync(canonical)) {
    return {
      targetPath: canonical,
      status: 'skipped_missing',
      removedCount: 0,
      removedSids: [],
      skippedMappedSids: [],
      verified: false,
    };
  }

  const ledger = readSandboxSidLedger(options.dataDir, env);
  const norm = normalizeWinPath(canonical);
  const ledgerMatches = ledger.entries.filter((e) => normalizeWinPath(e.targetPath) === norm);
  const ledgerSids = ledgerMatches.flatMap((e) => e.sids);
  const ledgerBaselineSids = ledgerMatches.flatMap((e) => e.baselineSids);
  const ledgerBaselineSddl = ledgerMatches.find((e) => e.baselineSddl)?.baselineSddl;

  const combinedBaselineSids = [...(options.baselineSids ?? []), ...ledgerBaselineSids];
  const authorizedSids = resolveAuthorizedRemovalSids({
    explicitTargetSids: options.targetSids,
    ledgerSids,
    baselineSids: combinedBaselineSids,
    baselineSddl: options.baselineSddl ?? ledgerBaselineSddl,
  });

  if (authorizedSids.length === 0) {
    return {
      targetPath: canonical,
      status: 'no_authorized_sids',
      removedCount: 0,
      removedSids: [],
      skippedMappedSids: [],
      verified: false,
    };
  }

  const runner = options.runner ?? createDefaultWin32AclRunner();

  // 第 ① 步：备份目标路径 SDDL
  const { backupFile, record, inspection: before } = backupTargetSddl(canonical, {
    dataDir: options.dataDir,
    reason: options.reason ?? 'manual',
    authorizedTargetSids: authorizedSids,
    baselineSids: combinedBaselineSids,
    runId: options.runId,
    runner,
    env,
  });

  // 再次用运行时获取的 currentUserSid 与基线过滤授权列表
  const finalAuthorizedSids = resolveAuthorizedRemovalSids({
    explicitTargetSids: authorizedSids,
    baselineSids: combinedBaselineSids,
    baselineSddl: options.baselineSddl ?? ledgerBaselineSddl,
    currentUserSid: before.currentUserSid,
  });

  if (finalAuthorizedSids.length === 0) {
    record.status = 'no_op';
    record.sddlAfter = before.sddl;
    record.verifiedAt = new Date().toISOString();
    updateBackupRecord(backupFile, record);
    return {
      targetPath: canonical,
      status: 'no_op',
      backupFile,
      sddlBefore: before.sddl,
      sddlAfter: before.sddl,
      removedCount: 0,
      removedSids: [],
      skippedMappedSids: [],
      verified: true,
    };
  }

  // 第 ② 步：按二进制 SID 移除显式 ACE
  let removeRes: Win32RemoveResult;
  try {
    removeRes = runner.removeSids(canonical, finalAuthorizedSids, Boolean(options.dryRun));
  } catch (err) {
    record.status = 'failed';
    record.error = (err as Error).message;
    updateBackupRecord(backupFile, record);
    throw new AclCleanupError(
      'remove',
      canonical,
      `ACL removal failed for ${canonical} (backup preserved at ${backupFile}): ${(err as Error).message}`,
      backupFile,
      err
    );
  }

  if (options.dryRun) {
    return {
      targetPath: canonical,
      status: 'dry_run',
      backupFile,
      sddlBefore: before.sddl,
      sddlAfter: before.sddl,
      removedCount: removeRes.removedCount,
      removedSids: [...new Set(removeRes.removedAces.map((a) => a.sid).filter((s): s is string => Boolean(s)))],
      skippedMappedSids: removeRes.skippedMappedSids,
      verified: false,
    };
  }

  // 第 ③ 步：重新读取 DACL 并校验 0 残留与基线一致
  let after: AclInspection;
  try {
    after = runner.inspect(canonical);
  } catch (err) {
    record.status = 'verification_failed';
    record.error = `Post-cleanup DACL re-read failed: ${(err as Error).message}`;
    updateBackupRecord(backupFile, record);
    throw new AclCleanupError(
      'verify',
      canonical,
      `Failed to re-read DACL after cleanup for ${canonical} (backup preserved at ${backupFile}): ${(err as Error).message}`,
      backupFile,
      err
    );
  }

  const removedSids = [
    ...new Set(removeRes.removedAces.map((a) => a.sid).filter((s): s is string => Boolean(s))),
  ];
  const verifyTargetSids = removedSids.length > 0 ? removedSids : finalAuthorizedSids;
  const verification = verifyRemainingAclMatchesBackup(before, after, verifyTargetSids);
  if (!verification.ok) {
    record.status = 'verification_failed';
    record.sddlAfter = after.sddl;
    record.error = verification.reason;
    updateBackupRecord(backupFile, record);
    throw new AclCleanupError(
      'verify',
      canonical,
      `Post-cleanup DACL verification failed for ${canonical} (backup preserved at ${backupFile}): ${verification.reason}`,
      backupFile
    );
  }

  record.status = removeRes.removedCount > 0 ? 'cleaned' : 'no_op';
  record.removedCount = removeRes.removedCount;
  record.removedAces = removeRes.removedAces;
  record.skippedMappedSids = removeRes.skippedMappedSids;
  record.sddlAfter = after.sddl;
  record.verifiedAt = new Date().toISOString();
  updateBackupRecord(backupFile, record);

  return {
    targetPath: canonical,
    status: removeRes.removedCount > 0 ? 'cleaned' : 'no_op',
    backupFile,
    sddlBefore: before.sddl,
    sddlAfter: after.sddl,
    removedCount: removeRes.removedCount,
    removedSids,
    skippedMappedSids: removeRes.skippedMappedSids,
    verified: true,
  };
}

/**
 * 供 BE-304 WorktreeService 在 worktree 回收前/后调用的标准化接口。
 * 依次清理 worktree 根目录、worktree/.git 与（可选）主仓库 .git/worktrees/<name>。
 */
export function cleanupWorktreeAcl(options: WorktreeAclCleanupOptions): CleanupTargetResult[] {
  const candidates = [options.worktreePath, path.join(options.worktreePath, '.git')];
  if (options.worktreeAdminDir) {
    candidates.push(options.worktreeAdminDir);
  } else if (options.mainRepoPath) {
    const wtName = path.basename(options.worktreePath);
    candidates.push(path.join(options.mainRepoPath, '.git', 'worktrees', wtName));
  }

  const results: CleanupTargetResult[] = [];
  for (const targetPath of [...new Set(candidates.map((p) => path.resolve(p)))]) {
    results.push(
      cleanupTargetAcl({
        targetPath,
        targetSids: options.targetSids,
        baselineSids: options.baselineSids,
        dataDir: options.dataDir,
        reason: 'worktree-reclaim',
        runId: options.runId,
        dryRun: options.dryRun,
        runner: options.runner,
        env: options.env,
      })
    );
  }
  return results;
}

/**
 * 范围清理入口（worktree 目录 + 托管目录 + %TEMP% 兜底历史残留），供 APP-604 卸载或运维调用。
 */
export function cleanupScopeAcl(options: ScopeAclCleanupOptions = {}): CleanupTargetResult[] {
  const env = options.env ?? process.env;
  const dataDir = options.dataDir ? path.resolve(options.dataDir) : resolveDataDir(env);
  const ledger = readSandboxSidLedger(dataDir, env);

  const includeWorktrees = options.includeWorktrees ?? true;
  const includeManaged = options.includeManaged ?? true;
  const includeTemp = options.includeTemp ?? true;

  const targets: Array<{ path: string; reason: AclCleanupReason; sids?: string[] }> = [];
  const seen = new Set<string>();
  const pushTarget = (p: string, reason: AclCleanupReason, sids?: string[]) => {
    const resolved = path.win32.resolve(p);
    const norm = normalizeWinPath(resolved);
    if (seen.has(norm)) return;
    seen.add(norm);
    targets.push({ path: resolved, reason, sids });
  };

  if (includeWorktrees) {
    for (const entry of ledger.entries.filter((e) => e.scope === 'worktree')) {
      pushTarget(entry.targetPath, 'worktree-reclaim', entry.sids);
    }
    for (const p of options.worktreePaths ?? []) {
      pushTarget(p, 'worktree-reclaim', options.targetSids);
    }
  }

  if (includeManaged) {
    for (const entry of ledger.entries.filter((e) => e.scope === 'managed')) {
      pushTarget(entry.targetPath, 'managed-cleanup', entry.sids);
    }
    for (const p of options.managedPaths ?? []) {
      pushTarget(p, 'managed-cleanup', options.targetSids);
    }
  }

  if (includeTemp) {
    for (const entry of ledger.entries.filter((e) => e.scope === 'temp')) {
      pushTarget(entry.targetPath, 'temp-fallback', entry.sids);
    }
    const tempDir = options.tempDir ?? env.TEMP ?? env.TMP ?? os.tmpdir();
    if (tempDir && (options.targetSids?.length || ledger.entries.some((e) => e.sids.length > 0))) {
      const allRecordedSids = [
        ...(options.targetSids ?? []),
        ...ledger.entries.flatMap((e) => e.sids),
      ];
      pushTarget(tempDir, 'temp-fallback', allRecordedSids);
    }
  }

  const results: CleanupTargetResult[] = [];
  for (const t of targets) {
    results.push(
      cleanupTargetAcl({
        targetPath: t.path,
        targetSids: [...(options.targetSids ?? []), ...(t.sids ?? [])],
        dataDir,
        reason: t.reason,
        dryRun: options.dryRun,
        runner: options.runner,
        env,
      })
    );
  }
  return results;
}

/**
 * 扫描目标范围内「显式、非继承、LookupAccountSid 返回 1332（none_mapped）、
 * 格式为能力 SID 候选、且不在基线集合与当前用户 SID 内」的孤儿 ACE 候选。
 * 仅只读扫描与列清单，不做任何写操作。
 */
export function scanOrphanCapabilitySids(
  options: ScanOrphanSidsOptions = {}
): OrphanSidCandidate[] {
  const env = options.env ?? process.env;
  if (process.platform !== 'win32' && !options.runner) {
    return [];
  }

  const dataDir = options.dataDir ? path.resolve(options.dataDir) : resolveDataDir(env);
  const ledger = readSandboxSidLedger(dataDir, env);
  const runner = options.runner ?? createDefaultWin32AclRunner();

  const rawPaths: string[] = [
    ...(options.targetPaths ?? []),
    ...ledger.entries.map((e) => e.targetPath),
  ];
  if (options.includeTemp ?? true) {
    const tempDir = options.tempDir ?? env.TEMP ?? env.TMP ?? os.tmpdir();
    if (tempDir) rawPaths.push(tempDir);
  }

  const seenPaths = new Set<string>();
  const candidates: OrphanSidCandidate[] = [];

  for (const rawPath of rawPaths) {
    if (!rawPath || !rawPath.trim()) continue;
    const canonical = path.win32.resolve(rawPath);
    const norm = normalizeWinPath(canonical);
    if (seenPaths.has(norm)) continue;
    seenPaths.add(norm);

    if (isProtectedOrNeverTouchPath(canonical, env)) continue;
    if (!fs.existsSync(canonical)) continue;

    const inspection = runner.inspect(canonical);
    const ledgerMatches = ledger.entries.filter((e) => normalizeWinPath(e.targetPath) === norm);
    const baselineSet = new Set<string>();
    for (const s of options.baselineSids ?? []) {
      if (s && s.trim()) baselineSet.add(s.trim().toUpperCase());
    }
    if (options.baselineSddl) {
      for (const s of extractCapabilitySidsFromSddl(options.baselineSddl)) {
        baselineSet.add(s.toUpperCase());
      }
    }
    for (const entry of ledgerMatches) {
      for (const s of entry.baselineSids) {
        if (s && s.trim()) baselineSet.add(s.trim().toUpperCase());
      }
      if (entry.baselineSddl) {
        for (const s of extractCapabilitySidsFromSddl(entry.baselineSddl)) {
          baselineSet.add(s.toUpperCase());
        }
      }
    }
    if (inspection.currentUserSid) {
      baselineSet.add(inspection.currentUserSid.trim().toUpperCase());
    }

    for (const ace of inspection.aces) {
      if (ace.isInherited || !ace.sid) continue;
      if (ace.lsaStatus !== 'none_mapped') continue;
      if (!isCapabilitySidCandidate(ace.sid)) continue;
      if (baselineSet.has(ace.sid.toUpperCase())) continue;
      candidates.push({
        targetPath: canonical,
        sid: ace.sid,
        aceType: ace.aceType,
        aceFlags: ace.aceFlags,
        accessMask: ace.accessMask,
        accessMaskHex: `0x${(ace.accessMask >>> 0).toString(16)}`,
        lsaStatus: ace.lsaStatus,
      });
    }
  }

  return candidates;
}
