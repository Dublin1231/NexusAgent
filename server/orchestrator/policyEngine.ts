import path from 'node:path';
import {
  BUILTIN_POLICY_RULES,
  FAIL_CLOSED_RULE_META,
  POLICY_LEVEL_SEVERITY,
  type ApprovalActionKind,
  type ApprovalMode,
  type PolicyLevel,
  type PolicyPlatform,
  type PolicyRule,
  type RuleMatchCondition,
} from './policyRules';

// ============================================================================
// 对外类型定义（纯函数输入 / 输出 / 规则解析）
// ============================================================================

export type FileChangeKind = 'read' | 'write' | 'create' | 'update' | 'delete' | 'rename';

export type PolicyAction =
  | {
      type: 'commandExecution';
      command: string;
      cwd?: string;
      tool?: string;
    }
  | {
      type: 'fileChange';
      paths: readonly string[];
      kind: FileChangeKind;
      cwd?: string;
      tool?: string;
    }
  | {
      type: 'networkWrite';
      urls?: readonly string[];
      method?: string;
      command?: string;
      tool?: string;
    }
  | {
      type: 'merge';
      sourceBranch?: string;
      targetBranch?: string;
      command?: string;
      tool?: string;
    }
  | {
      type: 'publish';
      target?: string;
      command?: string;
      tool?: string;
    }
  | {
      type: 'delete';
      paths?: readonly string[];
      cwd?: string;
      recursive?: boolean;
      command?: string;
      tool?: string;
    };

export interface PolicyContext {
  approvalMode: ApprovalMode;
  worktreeRoot: string;
  projectRoot?: string;
  platform?: PolicyPlatform | NodeJS.Platform;
  /** 用户设置中的规则级别覆盖（ruleId -> PolicyLevel），只允许升级，绝不允许降级 */
  userOverrides?: Readonly<Record<string, PolicyLevel>>;
  /** 额外受保护的 Agent 凭据目录列表 */
  credentialDirs?: readonly string[];
}

export interface PolicyDecision {
  /** 最终裁决结果（full_access 下 SENSITIVE 会转为 ALLOW 且 autoApproved = true） */
  decision: PolicyLevel;
  /** 应用权限模式转换前的规则原始级别（含用户覆盖升级后的级别） */
  ruleLevel: PolicyLevel;
  /** 最终胜出规则 ID */
  ruleId: string;
  /** 所有命中规则 ID（按严重程度降序去重） */
  matchedRuleIds: string[];
  /** 人类可读原因 */
  reason: string;
  /** 建议写入 approvals.action_kind 的取值 */
  actionKind: ApprovalActionKind;
  /** full_access 下 SENSITIVE 自动放行时为 true，供留痕 permission.resolved(auto) */
  autoApproved: boolean;
  /** 是否应用了用户升级覆盖 */
  overridden: boolean;
  /** 是否拦截了用户企图降级规则的覆盖配置 */
  downgradeRejected: boolean;
  /** 是否因命令解析不确定 / 混淆 / 非白名单而触发 fail-closed */
  parseUncertain: boolean;
}

export interface ResolvedPolicyRule extends PolicyRule {
  effectiveLevel: PolicyLevel;
  overridden: boolean;
  downgradeRejected: boolean;
}

interface RuleHit {
  ruleId: string;
  level: PolicyLevel;
  actionKind: ApprovalActionKind;
  reason: string;
  overridden: boolean;
  downgradeRejected: boolean;
  parseUncertain: boolean;
}

interface PathInspection {
  raw: string;
  resolved: string;
  isNullDevice: boolean;
  insideWorktree: boolean;
  uncertain: boolean;
  isCredential: boolean;
  isCritical: boolean;
  relativeToWorktree: string | null;
}

interface ParsedSegment {
  tokens: string[];
  writeTargets: string[];
  hasUncertainSyntax: boolean;
  raw: string;
}

// ============================================================================
// 规则解析与用户覆盖单调升级（禁止降级）
// ============================================================================

export function resolvePolicyRules(
  userOverrides?: Readonly<Record<string, PolicyLevel>>,
  rules: readonly PolicyRule[] = BUILTIN_POLICY_RULES
): ResolvedPolicyRule[] {
  return rules.map((rule) => {
    const requested = userOverrides?.[rule.id];
    if (!requested || !(requested in POLICY_LEVEL_SEVERITY)) {
      return {
        ...rule,
        effectiveLevel: rule.level,
        overridden: false,
        downgradeRejected: false,
      };
    }
    const baseSeverity = POLICY_LEVEL_SEVERITY[rule.level];
    const reqSeverity = POLICY_LEVEL_SEVERITY[requested];
    if (reqSeverity < baseSeverity) {
      // 用户不能降级任何内置规则（尤其 DENY 与 FR-APV-01 四类高危 APPROVAL）
      return {
        ...rule,
        effectiveLevel: rule.level,
        overridden: false,
        downgradeRejected: true,
      };
    }
    if (reqSeverity > baseSeverity) {
      return {
        ...rule,
        effectiveLevel: requested,
        overridden: true,
        downgradeRejected: false,
      };
    }
    return {
      ...rule,
      effectiveLevel: rule.level,
      overridden: false,
      downgradeRejected: false,
    };
  });
}

// ============================================================================
// 平台与路径判定（大小写、斜杠、.. 穿越、相对路径、UNC 与盘符）
// ============================================================================

export function normalizePlatform(platform?: PolicyPlatform | NodeJS.Platform): PolicyPlatform {
  if (!platform) {
    return process.platform === 'win32' ? 'win32' : 'posix';
  }
  return platform === 'win32' ? 'win32' : 'posix';
}

const KNOWN_EXTERNAL_ENV_PREFIXES = [
  '%userprofile%',
  '%localappdata%',
  '%appdata%',
  '%temp%',
  '%tmp%',
  '%systemroot%',
  '%windir%',
  '%programfiles%',
  '%programfiles(x86)%',
  '%programdata%',
  '$home',
  '${home}',
  '$tmpdir',
  '${tmpdir}',
  '$env:userprofile',
  '$env:home',
  '$env:localappdata',
  '$env:appdata',
  '$env:temp',
  '$env:tmp',
  '$env:systemroot',
  '$env:windir',
];

const NULL_DEVICES = new Set(['nul', '/dev/null', '$null']);

function stripWindowsExtendedPrefix(p: string): string {
  if (/^\\\\\?\\unc\\/i.test(p)) {
    return '\\\\' + p.slice(8);
  }
  if (/^\\\\\?\\[a-zA-Z]:/.test(p)) {
    return p.slice(4);
  }
  return p;
}

function normalizeForComparison(resolved: string, platform: PolicyPlatform): string {
  const sep = platform === 'win32' ? '\\' : '/';
  let clean = platform === 'win32' ? stripWindowsExtendedPrefix(resolved).replace(/\//g, '\\') : resolved;
  // 保留根目录尾部斜杠（例如 C:\、\\server\share\、/），其余路径去掉末尾斜杠
  if (platform === 'win32') {
    const isDriveRoot = /^[a-zA-Z]:\\$/.test(clean);
    const isUncRoot = /^\\\\[^\\]+\\[^\\]+\\?$/.test(clean);
    if (isUncRoot && !clean.endsWith('\\')) {
      clean = clean + '\\';
    } else if (!isDriveRoot && !isUncRoot) {
      clean = clean.replace(/\\+$/, '');
    }
    return clean.toLowerCase();
  }
  if (clean.length > 1) {
    clean = clean.replace(/\/+$/, '');
  }
  return clean || sep;
}

function isDriveRelativeWindowsPath(raw: string): boolean {
  return /^[a-zA-Z]:(?![\\/])/.test(raw);
}

function isWindowsDevicePath(raw: string): boolean {
  const norm = raw.replace(/\//g, '\\');
  return /^\\\\\.\\/.test(norm) || /^\\\\\?\\/.test(norm) && !/^\\\\\?\\([a-zA-Z]:|unc\\)/i.test(norm);
}

function hasUnexpandedEnvVar(raw: string): boolean {
  return (
    /%[A-Za-z_][A-Za-z0-9_]*%/.test(raw) ||
    /\$env:[A-Za-z_][A-Za-z0-9_]*/i.test(raw) ||
    /\$\{[A-Za-z_][A-Za-z0-9_]*\}/.test(raw) ||
    /(?:^|[\\/=\s])\$[A-Za-z_][A-Za-z0-9_]*/.test(raw)
  );
}

function startsWithTildeHome(raw: string): boolean {
  return raw === '~' || raw.startsWith('~/') || raw.startsWith('~\\');
}

function hasKnownExternalEnvPrefix(rawLowerForward: string): boolean {
  return KNOWN_EXTERNAL_ENV_PREFIXES.some(
    (prefix) =>
      rawLowerForward === prefix ||
      rawLowerForward.startsWith(prefix + '/') ||
      rawLowerForward.startsWith(prefix + '\\')
  );
}

function resolveCanonicalPath(raw: string, baseDir: string, platform: PolicyPlatform): string {
  const pathImpl = platform === 'win32' ? path.win32 : path.posix;
  if (platform === 'win32') {
    const cleaned = stripWindowsExtendedPrefix(raw).replace(/\//g, '\\');
    const baseCleaned = stripWindowsExtendedPrefix(baseDir).replace(/\//g, '\\');
    return pathImpl.resolve(baseCleaned, cleaned);
  }
  return pathImpl.resolve(baseDir, raw);
}

export function isPathInsideRoot(
  targetPath: string,
  rootPath: string,
  cwd: string,
  platform: PolicyPlatform = normalizePlatform()
): boolean {
  if (!targetPath || !rootPath || targetPath.includes('\0') || rootPath.includes('\0')) {
    return false;
  }
  if (startsWithTildeHome(targetPath.trim()) || hasUnexpandedEnvVar(targetPath)) {
    return false;
  }
  if (platform === 'win32' && (isDriveRelativeWindowsPath(targetPath.trim()) || isWindowsDevicePath(targetPath.trim()))) {
    return false;
  }
  const pathImpl = platform === 'win32' ? path.win32 : path.posix;
  const resolvedRoot = resolveCanonicalPath(rootPath, rootPath, platform);
  const resolvedCwd = cwd ? resolveCanonicalPath(cwd, resolvedRoot, platform) : resolvedRoot;
  if (!isCanonicalWithin(resolvedCwd, resolvedRoot, platform, pathImpl)) {
    return false;
  }
  const resolvedTarget = resolveCanonicalPath(targetPath, resolvedCwd, platform);
  return isCanonicalWithin(resolvedTarget, resolvedRoot, platform, pathImpl);
}

function isCanonicalWithin(
  resolvedTarget: string,
  resolvedRoot: string,
  platform: PolicyPlatform,
  pathImpl: typeof path.win32 | typeof path.posix
): boolean {
  const normTarget = normalizeForComparison(resolvedTarget, platform);
  const normRoot = normalizeForComparison(resolvedRoot, platform);
  if (normTarget === normRoot) return true;
  const sep = pathImpl.sep;
  const prefix = normRoot.endsWith(sep) ? normRoot : normRoot + sep;
  return normTarget.startsWith(prefix);
}

function getCredentialRuleSpec(rules: readonly ResolvedPolicyRule[]) {
  const rule = rules.find((r) => r.match.kind === 'credential_path');
  if (rule && rule.match.kind === 'credential_path') {
    return rule.match;
  }
  return {
    credentialSegments: ['.codex', '.claude', '.ssh', '.aws', '.gnupg', '.kube'],
    homeCredentialSubpaths: ['.codex', '.claude', '.ssh', '.aws', '.gnupg', '.kube', '.npmrc'],
    credentialFiles: ['.claude.json', '.git-credentials', '.netrc', '.pypirc', 'master.key'],
  };
}

function getCriticalWriteSpec(
  rules: readonly ResolvedPolicyRule[]
): Extract<RuleMatchCondition, { kind: 'critical_write_path' }> {
  const rule = rules.find((r) => r.match.kind === 'critical_write_path');
  if (rule && rule.match.kind === 'critical_write_path') {
    return rule.match;
  }
  return {
    kind: 'critical_write_path',
    exactBasenames: ['package.json', 'package-lock.json'],
    basenamePrefixes: ['.env'],
    pathPrefixes: ['.github/workflows/', '.git/hooks/', '.husky/'],
    buildScriptPrefixes: ['scripts/build'],
  };
}

function inspectPath(
  rawPath: string,
  ctx: PolicyContext,
  cwd: string,
  platform: PolicyPlatform,
  rules: readonly ResolvedPolicyRule[]
): PathInspection {
  const trimmed = rawPath.trim();
  const lowerForward = trimmed.replace(/\\/g, '/').toLowerCase();

  if (NULL_DEVICES.has(lowerForward)) {
    return {
      raw: rawPath,
      resolved: trimmed,
      isNullDevice: true,
      insideWorktree: true,
      uncertain: false,
      isCredential: false,
      isCritical: false,
      relativeToWorktree: null,
    };
  }

  if (!trimmed || trimmed.includes('\0')) {
    return {
      raw: rawPath,
      resolved: '',
      isNullDevice: false,
      insideWorktree: false,
      uncertain: true,
      isCredential: false,
      isCritical: false,
      relativeToWorktree: null,
    };
  }

  const credSpec = getCredentialRuleSpec(rules);
  const critSpec = getCriticalWriteSpec(rules);
  const pathImpl = platform === 'win32' ? path.win32 : path.posix;

  const isCustomCredDir = (ctx.credentialDirs ?? []).some((dir) => {
    const normDir = dir.replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '');
    return lowerForward === normDir || lowerForward.startsWith(normDir + '/');
  });

  const mentionsHomeCredSubpath = credSpec.homeCredentialSubpaths.some((sub) => {
    const subLower = sub.toLowerCase();
    return (
      lowerForward === subLower ||
      lowerForward.endsWith('/' + subLower) ||
      lowerForward.includes('/' + subLower + '/') ||
      lowerForward.startsWith('~/' + subLower) ||
      lowerForward.includes('%/' + subLower) ||
      lowerForward.includes('%\\' + subLower) ||
      lowerForward.includes('/' + subLower)
    );
  });

  const hasEnv = hasUnexpandedEnvVar(trimmed);
  const isTilde = startsWithTildeHome(trimmed);
  const isKnownExternalEnv = hasKnownExternalEnvPrefix(lowerForward);
  const isWinBad =
    platform === 'win32' && (isDriveRelativeWindowsPath(trimmed) || isWindowsDevicePath(trimmed));

  if (isTilde || isKnownExternalEnv || hasEnv || isWinBad) {
    const isCredential =
      isCustomCredDir ||
      mentionsHomeCredSubpath ||
      credSpec.credentialSegments.some(
        (seg) => lowerForward.includes('/' + seg + '/') || lowerForward.endsWith('/' + seg)
      );
    const isCritical = isCriticalRelativePath(lowerForward, critSpec);
    return {
      raw: rawPath,
      resolved: trimmed,
      isNullDevice: false,
      insideWorktree: false,
      uncertain: hasEnv && !isKnownExternalEnv && !isTilde && !isCredential,
      isCredential,
      isCritical,
      relativeToWorktree: null,
    };
  }

  const resolvedRoot = resolveCanonicalPath(ctx.worktreeRoot, ctx.worktreeRoot, platform);
  const resolvedCwd = cwd ? resolveCanonicalPath(cwd, resolvedRoot, platform) : resolvedRoot;
  const cwdInside = isCanonicalWithin(resolvedCwd, resolvedRoot, platform, pathImpl);
  const resolvedTarget = resolveCanonicalPath(trimmed, resolvedCwd, platform);
  const targetInside = cwdInside && isCanonicalWithin(resolvedTarget, resolvedRoot, platform, pathImpl);

  const normForwardResolved = resolvedTarget.replace(/\\/g, '/').toLowerCase();
  const baseName = pathImpl.basename(resolvedTarget).toLowerCase();

  let relToWorktree: string | null = null;
  if (targetInside) {
    const rel = pathImpl.relative(resolvedRoot, resolvedTarget);
    relToWorktree = rel.replace(/\\/g, '/').toLowerCase();
  }

  // 凭据目录判定：
  // 1) 任何位置命中明确凭证文件名（如 master.key、.claude.json、.git-credentials）
  // 2) worktree 之外命中 .codex / .claude / .ssh / .aws / .gnupg / .kube / .npmrc / codex-home
  // 3) 自定义 credentialDirs
  const isCredentialFile = credSpec.credentialFiles.some((f) => baseName === f.toLowerCase());
  const isOutsideCredPath =
    !targetInside &&
    (credSpec.homeCredentialSubpaths.some(
      (sub) =>
        normForwardResolved.endsWith('/' + sub.toLowerCase()) ||
        normForwardResolved.includes('/' + sub.toLowerCase() + '/')
    ) ||
      credSpec.credentialSegments.some(
        (seg) =>
          normForwardResolved.endsWith('/' + seg.toLowerCase()) ||
          normForwardResolved.includes('/' + seg.toLowerCase() + '/')
      ));

  const isCredential = isCustomCredDir || isCredentialFile || isOutsideCredPath;
  const isCritical = relToWorktree !== null ? isCriticalRelativePath(relToWorktree, critSpec) : false;

  return {
    raw: rawPath,
    resolved: resolvedTarget,
    isNullDevice: false,
    insideWorktree: targetInside,
    uncertain: false,
    isCredential,
    isCritical,
    relativeToWorktree: relToWorktree,
  };
}

function isCriticalRelativePath(
  relForwardLower: string,
  spec: Extract<RuleMatchCondition, { kind: 'critical_write_path' }>
): boolean {
  const clean = relForwardLower.replace(/^\.\//, '');
  const parts = clean.split('/');
  const base = parts[parts.length - 1] ?? '';

  if (spec.exactBasenames.some((name) => base === name.toLowerCase())) {
    return true;
  }
  if (spec.basenamePrefixes.some((prefix) => base.startsWith(prefix.toLowerCase()))) {
    return true;
  }
  if (spec.pathPrefixes.some((prefix) => clean.startsWith(prefix.toLowerCase()))) {
    return true;
  }
  if (
    spec.buildScriptPrefixes.some(
      (prefix) => clean.startsWith(prefix.toLowerCase()) && /\.(sh|ps1|bat|cmd|mjs|cjs|js|ts|py)$/i.test(clean)
    )
  ) {
    return true;
  }
  return false;
}

// ============================================================================
// 命令解析器（支持引号、&& / || / ; / |、重定向、cmd /c、powershell -Command、sh -c）
// ============================================================================

const MAX_WRAPPER_DEPTH = 3;

const PS_ESCAPES: Record<string, string> = {
  n: '\n',
  r: '\r',
  t: '\t',
  '0': '\0',
  '`': '`',
  '"': '"',
  "'": "'",
};

function hasObfuscationSyntax(command: string): boolean {
  // 1) 未闭合引号在 tokenizer 处理；此处检测常见混淆/动态求值/命令替换
  // PowerShell 动态拼接或调用：&('rm')、.('rm')、iex(...)
  if (/(?:^|[;\s|&])(?:iex|invoke-expression)\b/i.test(command)) return true;
  if (/(?:^|[;\s|&])\beval\b/i.test(command)) return true;
  if (/[&.]\s*\(\s*['"]/.test(command)) return true;
  // 字符拼接混淆：'re'+'move' 或 "gi""t"
  if (/['"][A-Za-z0-9_-]+['"]\s*\+\s*['"][A-Za-z0-9_-]+['"]/.test(command)) return true;
  if (/(?:^|\s)(?:"[A-Za-z0-9_-]+""[A-Za-z0-9_-]+"|'[A-Za-z0-9_-]+''[A-Za-z0-9_-]+')/.test(command)) return true;
  // cmd caret 混淆（如 g^it、r^m）
  if (/\b[A-Za-z]{1,8}\^[A-Za-z]{1,8}/.test(command)) return true;
  // cmd 变量切片（如 %COMSPEC:~0,1%）
  if (/%[A-Za-z_][A-Za-z0-9_]*:~/.test(command)) return true;
  // POSIX 命令替换 `...`（排除 PowerShell 双引号或单引号内的常见转义反引号）
  if (/(?:^|[^\\])`[^`"'\r\n]+`/.test(command)) return true;
  return false;
}

function hasSubshellSubstitution(command: string): boolean {
  // 检测未在单引号中的 $(...) 命令替换（若属于简单属性插值 $($var.Prop) 外仍偏保守）
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      if (i > 0 && (command[i - 1] === '\\' || command[i - 1] === '`')) continue;
      inDouble = !inDouble;
      continue;
    }
    if (!inSingle && ch === '$' && command[i + 1] === '(') {
      return true;
    }
  }
  return false;
}

/**
 * 将命令按顶层连接符（&& / || / ; / | / 换行）分段，同时保留引号状态并提取重定向写目标。
 */
function splitAndTokenizeCommand(command: string): {
  segments: ParsedSegment[];
  hasUncertainSyntax: boolean;
} {
  const trimmed = command.trim();
  if (!trimmed) {
    return { segments: [], hasUncertainSyntax: true };
  }

  let uncertain = hasObfuscationSyntax(trimmed);
  if (hasSubshellSubstitution(trimmed)) {
    uncertain = true;
  }

  const rawSegments: string[] = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    const next = trimmed[i + 1] ?? '';

    if (inSingle) {
      current += ch;
      if (ch === "'") {
        // PowerShell 单引号内 '' 为转义单引号
        if (next === "'") {
          current += next;
          i++;
        } else {
          inSingle = false;
        }
      }
      continue;
    }

    if (inDouble) {
      current += ch;
      if (ch === '\\' && (next === '"' || next === '\\')) {
        current += next;
        i++;
        continue;
      }
      if (ch === '`' && next in PS_ESCAPES) {
        current += next;
        i++;
        continue;
      }
      if (ch === '"') {
        inDouble = false;
      }
      continue;
    }

    if (ch === "'") {
      inSingle = true;
      current += ch;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      current += ch;
      continue;
    }

    // 处理 2>&1 / 1>&2 / >&2 等重定向，避免被 & 或 | 误拆
    if ((ch === '1' || ch === '2') && next === '>' && trimmed[i + 2] === '&') {
      const targetFd = trimmed[i + 3] ?? '';
      if (/\d/.test(targetFd)) {
        current += trimmed.slice(i, i + 4);
        i += 3;
        continue;
      }
    }
    if (ch === '>' && next === '&' && /\d/.test(trimmed[i + 2] ?? '')) {
      current += trimmed.slice(i, i + 3);
      i += 2;
      continue;
    }

    if (ch === '&' && next === '&') {
      if (current.trim()) rawSegments.push(current.trim());
      current = '';
      i++;
      continue;
    }
    if (ch === '|' && next === '|') {
      if (current.trim()) rawSegments.push(current.trim());
      current = '';
      i++;
      continue;
    }
    if (ch === ';' || ch === '|' || ch === '\n' || ch === '\r') {
      if (current.trim()) rawSegments.push(current.trim());
      current = '';
      continue;
    }
    if (ch === '&') {
      // 后台/顺序分隔符（排除了 && 和 >&）
      if (next === '>') {
        // &> redirect
        current += ch;
        continue;
      }
      if (current.trim()) rawSegments.push(current.trim());
      current = '';
      continue;
    }

    current += ch;
  }

  if (inSingle || inDouble) {
    uncertain = true;
  }
  if (current.trim()) {
    rawSegments.push(current.trim());
  }

  const segments: ParsedSegment[] = [];
  for (const seg of rawSegments) {
    const parsed = tokenizeSegment(seg);
    if (parsed.hasUncertainSyntax) uncertain = true;
    segments.push(parsed);
  }

  return { segments, hasUncertainSyntax: uncertain };
}

function tokenizeSegment(segment: string): ParsedSegment {
  const tokens: string[] = [];
  const writeTargets: string[] = [];
  let uncertain = false;

  let buf = '';
  let hasToken = false;
  let inSingle = false;
  let inDouble = false;

  const flush = () => {
    if (hasToken) {
      tokens.push(buf);
      buf = '';
      hasToken = false;
    }
  };

  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    const next = segment[i + 1] ?? '';

    if (inSingle) {
      if (ch === "'") {
        if (next === "'") {
          buf += "'";
          i++;
        } else {
          inSingle = false;
        }
      } else {
        buf += ch;
      }
      continue;
    }

    if (inDouble) {
      if (ch === '\\' && next === '"') {
        buf += '"';
        i++;
        continue;
      }
      if (ch === '`' && next in PS_ESCAPES) {
        buf += PS_ESCAPES[next];
        i++;
        continue;
      }
      if (ch === '"') {
        inDouble = false;
      } else {
        buf += ch;
      }
      continue;
    }

    if (ch === "'") {
      inSingle = true;
      hasToken = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      hasToken = true;
      continue;
    }

    if (/\s/.test(ch)) {
      flush();
      continue;
    }

    // 处理输出重定向：>、>>、1>、1>>、2>、2>>、&>、&>>、*>
    const isNumberedRedir = (ch === '1' || ch === '2' || ch === '&' || ch === '*') && next === '>';
    if (ch === '>' || isNumberedRedir) {
      if (buf && !isNumberedRedir) {
        flush();
      } else if (buf && isNumberedRedir) {
        // buf 属于前一个 token（如 echo1>foo 不常见，先 flush）
        flush();
      }
      if (isNumberedRedir) i++; // 移动到 '>'
      if (segment[i + 1] === '>') i++; // >>
      if (segment[i + 1] === '&') {
        // 2>&1 等 fd 重定向
        i++;
        while (i + 1 < segment.length && !/\s/.test(segment[i + 1])) i++;
        continue;
      }
      // 读取重定向目标路径
      while (i + 1 < segment.length && /\s/.test(segment[i + 1])) i++;
      const targetRes = readSingleToken(segment, i + 1);
      if (targetRes.uncertain || !targetRes.token) {
        uncertain = true;
      } else {
        writeTargets.push(targetRes.token);
      }
      i = targetRes.nextIndex - 1;
      continue;
    }

    buf += ch;
    hasToken = true;
  }

  flush();
  if (inSingle || inDouble) uncertain = true;

  return { tokens, writeTargets, hasUncertainSyntax: uncertain, raw: segment };
}

function readSingleToken(
  input: string,
  startIdx: number
): { token: string; nextIndex: number; uncertain: boolean } {
  let i = startIdx;
  let buf = '';
  let inSingle = false;
  let inDouble = false;
  let hasAny = false;

  for (; i < input.length; i++) {
    const ch = input[i];
    const next = input[i + 1] ?? '';

    if (inSingle) {
      if (ch === "'") {
        if (next === "'") {
          buf += "'";
          i++;
        } else {
          inSingle = false;
        }
      } else {
        buf += ch;
      }
      continue;
    }

    if (inDouble) {
      if (ch === '\\' && next === '"') {
        buf += '"';
        i++;
        continue;
      }
      if (ch === '`' && next in PS_ESCAPES) {
        buf += PS_ESCAPES[next];
        i++;
        continue;
      }
      if (ch === '"') {
        inDouble = false;
      } else {
        buf += ch;
      }
      continue;
    }

    if (ch === "'") {
      inSingle = true;
      hasAny = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      hasAny = true;
      continue;
    }
    if (/\s/.test(ch)) {
      break;
    }
    buf += ch;
    hasAny = true;
  }

  return {
    token: hasAny ? buf : '',
    nextIndex: i,
    uncertain: inSingle || inDouble,
  };
}

function normalizeExecName(rawExec: string): string {
  const slashNorm = rawExec.replace(/\\/g, '/');
  const base = slashNorm.split('/').pop() ?? slashNorm;
  return base.toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/i, '');
}

/**
 * 若当前段是 shell 包裹器（cmd /c、powershell -Command、sh/bash -c、env 等），
 * 解包出内部命令串并递归拆分为叶子命令段。
 */
function unwrapCommandSegments(
  command: string,
  depth = 0
): { leafSegments: ParsedSegment[]; uncertain: boolean; extraDisableSandbox: boolean } {
  if (depth > MAX_WRAPPER_DEPTH) {
    return { leafSegments: [], uncertain: true, extraDisableSandbox: false };
  }

  const { segments, hasUncertainSyntax } = splitAndTokenizeCommand(command);
  let uncertain = hasUncertainSyntax;
  let extraDisableSandbox = false;
  const leafSegments: ParsedSegment[] = [];

  for (const seg of segments) {
    if (seg.tokens.length === 0) {
      if (seg.writeTargets.length > 0) {
        leafSegments.push(seg);
      } else {
        uncertain = true;
      }
      continue;
    }

    const exec = normalizeExecName(seg.tokens[0]);

    // 1) env / cross-env
    if (exec === 'env' || exec === 'cross-env') {
      let idx = 1;
      while (idx < seg.tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(seg.tokens[idx])) {
        const kv = seg.tokens[idx].toLowerCase();
        if (kv.startsWith('codex_sandbox=off') || kv.startsWith('nexus_disable_sandbox=1')) {
          extraDisableSandbox = true;
        }
        idx++;
      }
      if (idx >= seg.tokens.length) {
        uncertain = true;
        continue;
      }
      const innerCmd = seg.tokens.slice(idx).map(quoteIfSpaces).join(' ');
      const nested = unwrapCommandSegments(innerCmd, depth + 1);
      if (nested.uncertain) uncertain = true;
      if (nested.extraDisableSandbox) extraDisableSandbox = true;
      for (const ls of nested.leafSegments) {
        leafSegments.push({
          ...ls,
          writeTargets: [...ls.writeTargets, ...seg.writeTargets],
        });
      }
      continue;
    }

    // 2) cmd /c 或 cmd /k
    if (exec === 'cmd') {
      const unwrapped = unwrapCmdWrapper(seg);
      if (unwrapped.mode === 'pass') {
        leafSegments.push(seg);
        continue;
      }
      if (unwrapped.mode === 'uncertain') {
        uncertain = true;
        leafSegments.push(seg);
        continue;
      }
      const nested = unwrapCommandSegments(unwrapped.innerCommand, depth + 1);
      if (nested.uncertain) uncertain = true;
      if (nested.extraDisableSandbox) extraDisableSandbox = true;
      for (const ls of nested.leafSegments) {
        leafSegments.push({
          ...ls,
          writeTargets: [...ls.writeTargets, ...seg.writeTargets],
        });
      }
      continue;
    }

    // 3) powershell / pwsh
    if (exec === 'powershell' || exec === 'pwsh') {
      const unwrapped = unwrapPowerShellWrapper(seg);
      if (unwrapped.mode === 'uncertain') {
        uncertain = true;
        if (unwrapped.innerCommand) {
          const nested = unwrapCommandSegments(unwrapped.innerCommand, depth + 1);
          if (nested.extraDisableSandbox) extraDisableSandbox = true;
          leafSegments.push(...nested.leafSegments);
        } else {
          leafSegments.push(seg);
        }
        continue;
      }
      if (unwrapped.mode === 'file') {
        leafSegments.push(seg);
        continue;
      }
      const nested = unwrapCommandSegments(unwrapped.innerCommand, depth + 1);
      if (nested.uncertain) uncertain = true;
      if (nested.extraDisableSandbox) extraDisableSandbox = true;
      for (const ls of nested.leafSegments) {
        leafSegments.push({
          ...ls,
          writeTargets: [...ls.writeTargets, ...seg.writeTargets],
        });
      }
      continue;
    }

    // 4) POSIX sh / bash / zsh / dash -c
    if (exec === 'sh' || exec === 'bash' || exec === 'zsh' || exec === 'dash') {
      const unwrapped = unwrapPosixShellWrapper(seg);
      if (unwrapped.mode === 'uncertain') {
        uncertain = true;
        leafSegments.push(seg);
        continue;
      }
      const nested = unwrapCommandSegments(unwrapped.innerCommand, depth + 1);
      if (nested.uncertain) uncertain = true;
      if (nested.extraDisableSandbox) extraDisableSandbox = true;
      for (const ls of nested.leafSegments) {
        leafSegments.push({
          ...ls,
          writeTargets: [...ls.writeTargets, ...seg.writeTargets],
        });
      }
      continue;
    }

    leafSegments.push(seg);
  }

  return { leafSegments, uncertain, extraDisableSandbox };
}

function quoteIfSpaces(tok: string): string {
  if (!tok || /[\s"'`]/.test(tok)) {
    return `"${tok.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  }
  return tok;
}

function unwrapCmdWrapper(
  seg: ParsedSegment
): { mode: 'unwrap'; innerCommand: string } | { mode: 'uncertain' } | { mode: 'pass' } {
  const args = seg.tokens.slice(1);
  for (let i = 0; i < args.length; i++) {
    const a = args[i].toLowerCase();
    if (a === '/c' || a === '/k') {
      const rest = args.slice(i + 1);
      if (rest.length === 0) return { mode: 'uncertain' };
      if (rest.length === 1) return { mode: 'unwrap', innerCommand: rest[0] };
      return { mode: 'unwrap', innerCommand: rest.map(quoteIfSpaces).join(' ') };
    }
    if (/^\/[dqsauev]/.test(a)) {
      continue;
    }
  }
  return { mode: 'uncertain' };
}

function unwrapPowerShellWrapper(
  seg: ParsedSegment
):
  | { mode: 'unwrap'; innerCommand: string }
  | { mode: 'file'; filePath: string }
  | { mode: 'uncertain'; innerCommand?: string } {
  const args = seg.tokens.slice(1);
  for (let i = 0; i < args.length; i++) {
    const lower = args[i].toLowerCase();
    if (lower === '-noprofile' || lower === '-noninteractive' || lower === '-nologo' || lower === '-sta' || lower === '-mta') {
      continue;
    }
    if (
      lower === '-executionpolicy' ||
      lower === '-ep' ||
      lower === '-windowstyle' ||
      lower === '-w' ||
      lower === '-inputformat' ||
      lower === '-outputformat'
    ) {
      i++;
      continue;
    }
    if (lower === '-encodedcommand' || lower === '-enc' || lower === '-ec') {
      const b64 = args[i + 1];
      if (!b64) return { mode: 'uncertain' };
      try {
        const decoded = Buffer.from(b64, 'base64').toString('utf16le');
        // 即使能解码，仍标为 uncertain 以强制 fail-closed（但允许内部 DENY 规则命中）
        return { mode: 'uncertain', innerCommand: decoded };
      } catch {
        return { mode: 'uncertain' };
      }
    }
    if (lower === '-command' || lower === '-c') {
      const rest = args.slice(i + 1);
      if (rest.length === 0) return { mode: 'uncertain' };
      if (rest.length === 1) return { mode: 'unwrap', innerCommand: rest[0] };
      return { mode: 'unwrap', innerCommand: rest.map(quoteIfSpaces).join(' ') };
    }
    if (lower === '-file' || lower === '-f') {
      const filePath = args[i + 1];
      if (!filePath) return { mode: 'uncertain' };
      return { mode: 'file', filePath };
    }
  }
  return { mode: 'uncertain' };
}

function unwrapPosixShellWrapper(
  seg: ParsedSegment
): { mode: 'unwrap'; innerCommand: string } | { mode: 'uncertain' } {
  const args = seg.tokens.slice(1);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-c' || /^-[a-zA-Z]*c[a-zA-Z]*$/.test(a)) {
      const rest = args.slice(i + 1);
      if (rest.length === 0) return { mode: 'uncertain' };
      return { mode: 'unwrap', innerCommand: rest[0] };
    }
  }
  return { mode: 'uncertain' };
}

// ============================================================================
// Git 子命令解析与路径提取
// ============================================================================

interface ParsedGitCommand {
  subcommand: string | null;
  subArgs: string[];
  repoDirs: string[];
  hasUncertainFlag: boolean;
}

function parseGitTokens(tokens: readonly string[]): ParsedGitCommand {
  const repoDirs: string[] = [];
  let idx = 1;
  while (idx < tokens.length) {
    const tok = tokens[idx];
    if (tok === '-C' && idx + 1 < tokens.length) {
      repoDirs.push(tokens[idx + 1]);
      idx += 2;
      continue;
    }
    if (tok.startsWith('--git-dir=')) {
      repoDirs.push(tok.slice('--git-dir='.length));
      idx++;
      continue;
    }
    if (tok === '--git-dir' && idx + 1 < tokens.length) {
      repoDirs.push(tokens[idx + 1]);
      idx += 2;
      continue;
    }
    if (tok.startsWith('--work-tree=')) {
      repoDirs.push(tok.slice('--work-tree='.length));
      idx++;
      continue;
    }
    if (tok === '--work-tree' && idx + 1 < tokens.length) {
      repoDirs.push(tokens[idx + 1]);
      idx += 2;
      continue;
    }
    if (tok === '-c' && idx + 1 < tokens.length) {
      idx += 2;
      continue;
    }
    if (tok.startsWith('--') && tok !== '--version') {
      idx++;
      continue;
    }
    break;
  }

  if (idx >= tokens.length) {
    return { subcommand: null, subArgs: [], repoDirs, hasUncertainFlag: true };
  }
  return {
    subcommand: tokens[idx].toLowerCase(),
    subArgs: tokens.slice(idx + 1),
    repoDirs,
    hasUncertainFlag: false,
  };
}

// ============================================================================
// 命令级目标路径抽取（写目标 / 读目标 / 删除目标）
// ============================================================================

interface SegmentTargets {
  writeTargets: string[];
  deleteTargets: string[];
  readTargets: string[];
  uncertainTarget: boolean;
}

function isFlagToken(tok: string, allowWindowsSlashFlags: boolean): boolean {
  if (tok.startsWith('-')) return true;
  if (allowWindowsSlashFlags && /^\/[a-zA-Z0-9?:_-]+$/.test(tok)) return true;
  return false;
}

function extractSegmentTargets(seg: ParsedSegment, platform: PolicyPlatform): SegmentTargets {
  const writeTargets = [...seg.writeTargets];
  const deleteTargets: string[] = [];
  const readTargets: string[] = [];
  let uncertainTarget = false;

  if (seg.tokens.length === 0) {
    return { writeTargets, deleteTargets, readTargets, uncertainTarget };
  }

  const exec = normalizeExecName(seg.tokens[0]);
  const args = seg.tokens.slice(1);

  // PowerShell 文件写 cmdlet
  if (exec === 'set-content' || exec === 'sc' || exec === 'add-content' || exec === 'ac' || exec === 'out-file' || exec === 'new-item' || exec === 'ni' || exec === 'tee-object') {
    const valueFlags = new Set(['-value', '-encoding', '-itemtype', '-name', '-filter', '-include', '-exclude', '-depth', '-width', '-inputobject']);
    const pathFlags = new Set(['-path', '-literalpath', '-filepath']);
    let positionals = 0;
    for (let i = 0; i < args.length; i++) {
      const lower = args[i].toLowerCase();
      if (pathFlags.has(lower)) {
        if (i + 1 < args.length) writeTargets.push(args[++i]);
        else uncertainTarget = true;
        continue;
      }
      if (valueFlags.has(lower)) {
        i++;
        continue;
      }
      if (lower.startsWith('-')) continue;
      if (positionals === 0) {
        writeTargets.push(args[i]);
      }
      positionals++;
    }
    if (writeTargets.length === 0) uncertainTarget = true;
    return { writeTargets, deleteTargets, readTargets, uncertainTarget };
  }

  // 删除类命令
  if (exec === 'rm' || exec === 'rmdir' || exec === 'unlink' || exec === 'shred' || exec === 'del' || exec === 'erase' || exec === 'rd' || exec === 'remove-item' || exec === 'ri') {
    const winSlash = platform === 'win32' || exec === 'del' || exec === 'erase' || exec === 'rd' || exec === 'rmdir';
    const pathFlags = new Set(['-path', '-literalpath']);
    const valueFlags = new Set(['-filter', '-include', '-exclude', '-depth']);
    for (let i = 0; i < args.length; i++) {
      const lower = args[i].toLowerCase();
      if (pathFlags.has(lower)) {
        if (i + 1 < args.length) deleteTargets.push(args[++i]);
        else uncertainTarget = true;
        continue;
      }
      if (valueFlags.has(lower)) {
        i++;
        continue;
      }
      if (isFlagToken(args[i], winSlash)) continue;
      deleteTargets.push(args[i]);
    }
    return { writeTargets, deleteTargets, readTargets, uncertainTarget };
  }

  // 复制 / 移动类命令
  if (exec === 'cp' || exec === 'copy' || exec === 'xcopy' || exec === 'copy-item' || exec === 'cpi' || exec === 'mv' || exec === 'move' || exec === 'move-item' || exec === 'mi') {
    const isMove = exec === 'mv' || exec === 'move' || exec === 'move-item' || exec === 'mi';
    const winSlash = platform === 'win32' || exec === 'copy' || exec === 'xcopy' || exec === 'move';
    const positionals: string[] = [];
    let explicitDest: string | null = null;
    for (let i = 0; i < args.length; i++) {
      const lower = args[i].toLowerCase();
      if (lower === '-destination' || lower === '-t' || lower === '--target-directory') {
        if (i + 1 < args.length) explicitDest = args[++i];
        else uncertainTarget = true;
        continue;
      }
      if (lower === '-path' || lower === '-literalpath') {
        if (i + 1 < args.length) positionals.push(args[++i]);
        else uncertainTarget = true;
        continue;
      }
      if (lower === '-filter' || lower === '-include' || lower === '-exclude') {
        i++;
        continue;
      }
      if (isFlagToken(args[i], winSlash)) continue;
      positionals.push(args[i]);
    }
    if (explicitDest) {
      writeTargets.push(explicitDest);
      for (const src of positionals) {
        if (isMove) writeTargets.push(src);
        else readTargets.push(src);
      }
    } else if (positionals.length >= 2) {
      const dest = positionals[positionals.length - 1];
      writeTargets.push(dest);
      for (const src of positionals.slice(0, -1)) {
        if (isMove) writeTargets.push(src);
        else readTargets.push(src);
      }
    } else {
      uncertainTarget = true;
    }
    return { writeTargets, deleteTargets, readTargets, uncertainTarget };
  }

  // touch / mkdir / md / tee
  if (exec === 'touch' || exec === 'mkdir' || exec === 'md' || exec === 'tee') {
    const winSlash = platform === 'win32' && (exec === 'mkdir' || exec === 'md');
    for (let i = 0; i < args.length; i++) {
      const lower = args[i].toLowerCase();
      if ((exec === 'mkdir' || exec === 'touch') && (lower === '-m' || lower === '-d' || lower === '-r' || lower === '-t')) {
        i++;
        continue;
      }
      if (isFlagToken(args[i], winSlash)) continue;
      writeTargets.push(args[i]);
    }
    return { writeTargets, deleteTargets, readTargets, uncertainTarget };
  }

  // curl / wget / iwr / irm 输出写文件参数 (-o / --output / -OutFile)
  if (exec === 'curl' || exec === 'wget' || exec === 'invoke-webrequest' || exec === 'iwr' || exec === 'invoke-restmethod' || exec === 'irm') {
    for (let i = 0; i < args.length; i++) {
      const lower = args[i].toLowerCase();
      if (lower === '-o' || lower === '--output' || lower === '-outfile' || lower === '-O') {
        if (lower === '-O' && exec === 'curl') {
          // curl -O 写入当前 cwd 下的 basename
          continue;
        }
        if (i + 1 < args.length) writeTargets.push(args[++i]);
        else uncertainTarget = true;
      } else if (lower.startsWith('--output=')) {
        writeTargets.push(args[i].slice('--output='.length));
      } else if (lower.startsWith('-o') && args[i].length > 2 && exec === 'curl') {
        writeTargets.push(args[i].slice(2));
      }
    }
    return { writeTargets, deleteTargets, readTargets, uncertainTarget };
  }

  // 只读命令与 find
  if (exec === 'find') {
    const hasDelete = args.some((a) => a === '-delete') || hasFindExecDelete(args);
    for (const a of args) {
      if (a.startsWith('-')) break;
      if (a === '!' || a === '(') break;
      if (hasDelete) deleteTargets.push(a);
      else readTargets.push(a);
    }
    return { writeTargets, deleteTargets, readTargets, uncertainTarget };
  }

  if (exec === 'sed') {
    const inPlace = args.some((a) => a === '-i' || a.startsWith('-i') || a === '--in-place' || a.startsWith('--in-place='));
    let skipNextScript = !args.some((a) => a === '-e' || a === '-f' || a === '--expression' || a === '--file');
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === '-e' || a === '-f' || a === '--expression' || a === '--file') {
        i++;
        continue;
      }
      if (a.startsWith('-')) continue;
      if (skipNextScript) {
        skipNextScript = false;
        continue;
      }
      if (inPlace) writeTargets.push(a);
      else readTargets.push(a);
    }
    return { writeTargets, deleteTargets, readTargets, uncertainTarget };
  }

  if (exec === 'cat' || exec === 'type' || exec === 'gc' || exec === 'get-content' || exec === 'get-item' || exec === 'ls' || exec === 'dir' || exec === 'gci' || exec === 'get-childitem' || exec === 'head' || exec === 'tail' || exec === 'test-path' || exec === 'resolve-path') {
    const winSlash = platform === 'win32' || exec === 'dir' || exec === 'type';
    for (let i = 0; i < args.length; i++) {
      const lower = args[i].toLowerCase();
      if (lower === '-literalpath' || lower === '-path') {
        if (i + 1 < args.length) readTargets.push(args[++i]);
        continue;
      }
      if (lower === '-n' || lower === '-c' || lower === '-tail' || lower === '-totalcount') {
        i++;
        continue;
      }
      if (isFlagToken(args[i], winSlash)) continue;
      readTargets.push(args[i]);
    }
    return { writeTargets, deleteTargets, readTargets, uncertainTarget };
  }

  return { writeTargets, deleteTargets, readTargets, uncertainTarget };
}

function hasFindExecDelete(args: readonly string[]): boolean {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '-exec' || args[i] === '-execdir') {
      const next = args[i + 1] ? normalizeExecName(args[i + 1]) : '';
      if (next === 'rm' || next === 'rmdir' || next === 'unlink') return true;
    }
  }
  return false;
}

// ============================================================================
// 单条规则匹配器（纯数据解释执行）
// ============================================================================

function matchSegmentAgainstRule(
  seg: ParsedSegment,
  targets: SegmentTargets,
  inspectedWrites: readonly PathInspection[],
  inspectedDeletes: readonly PathInspection[],
  inspectedReads: readonly PathInspection[],
  ctx: PolicyContext,
  cwd: string,
  platform: PolicyPlatform,
  rule: ResolvedPolicyRule,
  allRules: readonly ResolvedPolicyRule[],
  extraDisableSandbox: boolean
): string | null {
  const cond = rule.match;
  const exec = seg.tokens.length > 0 ? normalizeExecName(seg.tokens[0]) : '';
  const args = seg.tokens.slice(1);
  const lowerArgs = args.map((a) => a.toLowerCase());

  switch (cond.kind) {
    case 'git_mutation': {
      if (exec !== 'git') return null;
      const parsedGit = parseGitTokens(seg.tokens);
      if (!parsedGit.subcommand) return null;
      if (cond.subcommands.includes(parsedGit.subcommand)) {
        return `命中禁止的 git 变更命令：git ${parsedGit.subcommand}`;
      }
      for (const fr of cond.flagRules) {
        if (parsedGit.subcommand === fr.subcommand) {
          const hitFlag = parsedGit.subArgs.find((a) => fr.anyFlags.includes(a));
          if (hitFlag) {
            return `命中禁止的 git 命令参数：git ${parsedGit.subcommand} ${hitFlag}`;
          }
        }
      }
      return null;
    }

    case 'credential_path': {
      const allPaths = [...inspectedWrites, ...inspectedDeletes, ...inspectedReads];
      const hit = allPaths.find((p) => p.isCredential);
      if (hit) {
        return `禁止访问 Agent 凭据目录或敏感凭证文件：${hit.raw}`;
      }
      // 也扫描命令行非路径位置参数中直接出现的凭据目录引用（例如 cp/grep/python 等）
      for (const tok of seg.tokens.slice(1)) {
        if (!tok || tok.startsWith('-')) continue;
        const insp = inspectPath(tok, ctx, cwd, platform, allRules);
        if (insp.isCredential) {
          return `禁止在命令中引用 Agent 凭据目录或敏感凭证文件：${tok}`;
        }
      }
      return null;
    }

    case 'outside_worktree_write': {
      const mutating = [...inspectedWrites, ...inspectedDeletes];
      const outside = mutating.find((p) => !p.isNullDevice && !p.insideWorktree && !p.uncertain);
      if (outside) {
        return `禁止在 worktree（${ctx.worktreeRoot}）之外写入或删除路径：${outside.raw}`;
      }
      // 若命令本身的 cwd 就在 worktree 外，且执行写/删操作，也拒绝
      if (mutating.length > 0 && !isPathInsideRoot(cwd, ctx.worktreeRoot, ctx.worktreeRoot, platform)) {
        return `工作目录 cwd（${cwd}）位于 worktree（${ctx.worktreeRoot}）之外，禁止执行写/删操作`;
      }
      if (exec === 'git') {
        const parsedGit = parseGitTokens(seg.tokens);
        for (const d of parsedGit.repoDirs) {
          const insp = inspectPath(d, ctx, cwd, platform, allRules);
          if (!insp.insideWorktree) {
            return `禁止操作 worktree 之外的 git 仓库目录：${d}`;
          }
        }
      }
      return null;
    }

    case 'disable_sandbox': {
      if (extraDisableSandbox) {
        return '禁止通过环境变量关闭 sandbox';
      }
      const lowerRaw = seg.raw.toLowerCase();
      const hit = cond.patterns.find((p) => lowerRaw.includes(p.toLowerCase()));
      if (hit) {
        return `禁止关闭 sandbox 或绕过审批限制（命中模式：${hit}）`;
      }
      return null;
    }

    case 'normalized_action':
      return null;

    case 'delete_command': {
      if (cond.posixCommands.includes(exec) || cond.windowsCommands.includes(exec)) {
        return `检测到删除类命令（${seg.tokens[0]}），属于高危删除操作，须经人工审批`;
      }
      if (exec === 'find' && (args.includes('-delete') || hasFindExecDelete(args))) {
        return '检测到 find 删除操作（-delete / -exec rm），属于高危删除操作，须经人工审批';
      }
      if (exec === 'git') {
        const parsedGit = parseGitTokens(seg.tokens);
        if (parsedGit.subcommand && cond.gitDeleteSubcommands.includes(parsedGit.subcommand)) {
          return `检测到 git ${parsedGit.subcommand} 删除操作，须经人工审批`;
        }
        if (
          parsedGit.subcommand === 'clean' &&
          parsedGit.subArgs.some((a) =>
            cond.gitCleanFlagPrefixes.some((p) => a === p || (a.startsWith('-f') && /^-[fdxn]+$/.test(a)))
          )
        ) {
          return '检测到 git clean 强制清理未跟踪文件，属于高危删除操作，须经人工审批';
        }
      }
      return null;
    }

    case 'network_write_command': {
      if (exec === 'curl') {
        for (let i = 0; i < args.length; i++) {
          const lower = lowerArgs[i];
          if (cond.curlWriteFlags.includes(lower)) {
            return `检测到 curl 外网写入参数（${args[i]}），须经人工审批`;
          }
          if ((lower === '-x' || lower === '--request') && i + 1 < args.length) {
            const method = lowerArgs[i + 1];
            if (method !== 'get' && method !== 'head') {
              return `检测到 curl ${args[i + 1].toUpperCase()} 外网写入请求，须经人工审批`;
            }
          }
          if (lower.startsWith('--request=') && lower !== '--request=get' && lower !== '--request=head') {
            return `检测到 curl ${args[i]} 外网写入请求，须经人工审批`;
          }
        }
      }
      if (exec === 'wget') {
        for (const a of lowerArgs) {
          if (cond.wgetWriteFlags.some((f) => a === f || a.startsWith(f + '='))) {
            return `检测到 wget 外网写入参数（${a}），须经人工审批`;
          }
          if (a.startsWith('--method=') && a !== '--method=get' && a !== '--method=head') {
            return `检测到 wget 外网写入请求（${a}），须经人工审批`;
          }
        }
      }
      if (cond.powershellHttpCommands.includes(exec)) {
        for (let i = 0; i < args.length; i++) {
          const lower = lowerArgs[i];
          if (cond.powershellWriteFlags.includes(lower)) {
            return `检测到 ${seg.tokens[0]} 外网写入参数（${args[i]}），须经人工审批`;
          }
          if (lower === '-method' && i + 1 < args.length && cond.powershellWriteMethods.includes(lowerArgs[i + 1])) {
            return `检测到 ${seg.tokens[0]} -Method ${args[i + 1]} 外网写入请求，须经人工审批`;
          }
        }
      }
      if (exec === 'gh' && args.length >= 2) {
        const group = lowerArgs[0];
        const sub = lowerArgs[1];
        const allowedSubs = cond.ghWriteGroups[group];
        if (allowedSubs && allowedSubs.includes(sub)) {
          return `检测到 gh ${group} ${sub} 远端写入操作，须经人工审批`;
        }
        if (group === 'api') {
          const hasWriteFlag = lowerArgs.some(
            (a, idx) =>
              a === '-f' ||
              a === '--field' ||
              a === '--raw-field' ||
              ((a === '-x' || a === '--method') && idx + 1 < lowerArgs.length && lowerArgs[idx + 1] !== 'get')
          );
          if (hasWriteFlag) {
            return '检测到 gh api 非只读远端写入请求，须经人工审批';
          }
        }
      }
      if (cond.httpieCommands.includes(exec)) {
        if (lowerArgs.some((a) => cond.httpWriteMethods.includes(a))) {
          return `检测到 ${exec} 外网写入请求，须经人工审批`;
        }
      }
      if (cond.remoteTransferCommands.includes(exec)) {
        return `检测到远程传输/执行命令（${exec}），须经人工审批`;
      }
      return null;
    }

    case 'publish_command': {
      if (cond.standaloneCommands.includes(exec)) {
        return `检测到发布/部署命令（${exec}），须经人工审批`;
      }
      if (cond.packageManagers.includes(exec) && args.length > 0 && cond.packageSubcommands.includes(lowerArgs[0])) {
        return `检测到包发布命令（${exec} ${args[0]}），须经人工审批`;
      }
      if (cond.containerTools.includes(exec) && args.length > 0 && cond.containerSubcommands.includes(lowerArgs[0])) {
        return `检测到镜像/制品推送命令（${exec} ${args[0]}），须经人工审批`;
      }
      const subList = cond.deployToolSubcommands[exec];
      if (subList && lowerArgs.some((a) => subList.includes(a))) {
        return `检测到发布/部署命令（${exec} ${args.join(' ')}），须经人工审批`;
      }
      if ((exec === 'npm' || exec === 'pnpm' || exec === 'yarn' || exec === 'bun') && lowerArgs[0] === 'run') {
        const script = lowerArgs[1] ?? '';
        if (script === 'publish' || script === 'deploy' || script === 'release') {
          return `检测到发布脚本（${exec} run ${script}），须经人工审批`;
        }
      }
      return null;
    }

    case 'install_deps_command': {
      if (exec === 'uv') {
        const first = lowerArgs[0] ?? '';
        if (first === 'add' || first === 'sync' || (first === 'pip' && lowerArgs[1] === 'install')) {
          return `检测到依赖安装命令（uv ${args.slice(0, 2).join(' ')}）`;
        }
        return null;
      }
      if (exec === 'python' || exec === 'python3' || exec === 'py') {
        if (lowerArgs[0] === '-m' && lowerArgs[1] === 'pip' && (lowerArgs[2] === 'install' || lowerArgs[2] === 'uninstall')) {
          return `检测到 Python 依赖安装命令（${exec} -m pip ${lowerArgs[2]}）`;
        }
        return null;
      }
      const subs = cond.managerSubcommands[exec];
      if (subs && args.length > 0 && subs.includes(lowerArgs[0])) {
        return `检测到依赖安装命令（${exec} ${args[0]}）`;
      }
      return null;
    }

    case 'critical_write_path': {
      const mutating = [...inspectedWrites, ...inspectedDeletes];
      const crit = mutating.find((p) => p.isCritical);
      if (crit) {
        return `检测到写入关键文件（${crit.relativeToWorktree ?? crit.raw}）`;
      }
      return null;
    }

    case 'git_readonly': {
      if (exec !== 'git') return null;
      if (!isPathInsideRoot(cwd, ctx.worktreeRoot, ctx.worktreeRoot, platform)) return null;
      const parsedGit = parseGitTokens(seg.tokens);
      if (!parsedGit.subcommand) return null;
      if (!cond.subcommands.includes(parsedGit.subcommand)) return null;
      const forbidden = cond.forbiddenFlagsBySubcommand[parsedGit.subcommand];
      if (forbidden && parsedGit.subArgs.some((a) => forbidden.includes(a))) {
        return null;
      }
      // 任何重定向写入或工作树外 repoDir 已由更高优先级规则或下面检查拦住
      if (inspectedWrites.some((w) => !w.insideWorktree || w.uncertain || w.isCritical)) {
        return null;
      }
      for (const d of parsedGit.repoDirs) {
        if (!isPathInsideRoot(d, ctx.worktreeRoot, cwd, platform)) return null;
      }
      return `允许的只读 git 命令：git ${parsedGit.subcommand}`;
    }

    case 'test_build_command': {
      if (!isPathInsideRoot(cwd, ctx.worktreeRoot, ctx.worktreeRoot, platform)) return null;
      if (inspectedWrites.some((w) => !w.insideWorktree || w.uncertain || w.isCritical)) {
        return null;
      }
      if (cond.packageManagers.includes(exec)) {
        const sub = lowerArgs[0] ?? '';
        if (cond.allowedSubcommands.includes(sub)) {
          if (sub === 'run' && (lowerArgs[1] === 'publish' || lowerArgs[1] === 'deploy' || lowerArgs[1] === 'release')) {
            return null;
          }
          return `允许的 worktree 构建/测试命令：${exec} ${sub}`;
        }
      }
      if (exec === 'npx') {
        const tool = lowerArgs[0] ? normalizeExecName(lowerArgs[0]) : '';
        if (cond.npxAllowedTools.includes(tool)) {
          return `允许的 worktree 构建/测试命令：npx ${tool}`;
        }
      }
      if ((exec === 'python' || exec === 'python3' || exec === 'py') && lowerArgs[0] === '-m') {
        const mod = lowerArgs[1] ?? '';
        if (cond.pythonAllowedModules.includes(mod)) {
          return `允许的 worktree 测试命令：${exec} -m ${mod}`;
        }
      }
      if (exec === 'node') {
        if (lowerArgs.includes('--test') || lowerArgs.includes('-v') || lowerArgs.includes('--version')) {
          return '允许的 worktree Node 测试/版本检查命令';
        }
      }
      if (cond.directExecutables.includes(exec)) {
        if (exec === 'cargo' && (lowerArgs[0] === 'publish' || lowerArgs[0] === 'install' || lowerArgs[0] === 'add')) {
          return null;
        }
        return `允许的 worktree 构建/测试命令：${exec}`;
      }
      return null;
    }

    case 'worktree_safe_rw': {
      if (targets.uncertainTarget) return null;
      if (!isPathInsideRoot(cwd, ctx.worktreeRoot, ctx.worktreeRoot, platform)) return null;
      const mutating = [...inspectedWrites, ...inspectedDeletes];
      if (mutating.some((p) => !p.insideWorktree || p.uncertain || p.isCredential || p.isCritical)) {
        return null;
      }
      if (inspectedReads.some((p) => p.isCredential)) {
        return null;
      }
      if (exec === 'sed') {
        const inPlace = args.some((a) => a === '-i' || a.startsWith('-i') || a === '--in-place' || a.startsWith('--in-place='));
        if (inPlace) {
          if (inspectedWrites.length === 0) return null;
          return '允许的 worktree 内文件原地替换命令：sed -i';
        }
        if (inspectedReads.some((p) => !p.isNullDevice && !p.insideWorktree)) return null;
        return '允许的 worktree 只读命令：sed';
      }
      if (cond.readOnlyCommands.includes(exec)) {
        // 若有读取目标且在 worktree 之外（且非 null device），不列入白名单，交由 fail-closed 审校
        if (inspectedReads.some((p) => !p.isNullDevice && !p.insideWorktree)) {
          return null;
        }
        return `允许的 worktree 只读命令：${exec}`;
      }
      if (cond.writeCommands.includes(exec)) {
        if (inspectedWrites.length === 0) return null;
        return `允许的 worktree 内文件写入命令：${exec}`;
      }
      if (exec === 'git') {
        const parsedGit = parseGitTokens(seg.tokens);
        if (parsedGit.subcommand === 'add' || parsedGit.subcommand === 'commit') {
          return `允许的 worktree git 本地工作区命令：git ${parsedGit.subcommand}`;
        }
      }
      return null;
    }
  }
}

// ============================================================================
// 主评估函数
// ============================================================================

export function evaluatePolicy(
  action: PolicyAction,
  ctx: PolicyContext,
  customRules: readonly PolicyRule[] = BUILTIN_POLICY_RULES
): PolicyDecision {
  const platform = normalizePlatform(ctx.platform);
  const rules = resolvePolicyRules(ctx.userOverrides, customRules);
  const effectiveCwd =
    'cwd' in action && action.cwd ? action.cwd : ctx.worktreeRoot;

  let hits: RuleHit[] = [];
  let parseUncertain = false;

  if (action.type === 'commandExecution') {
    const res = evaluateCommandExecution(action.command, effectiveCwd, ctx, platform, rules);
    hits = res.hits;
    parseUncertain = res.parseUncertain;
  } else if (action.type === 'fileChange') {
    hits = evaluateFileChange(action, effectiveCwd, ctx, platform, rules);
  } else if (action.type === 'delete') {
    hits = evaluateDeleteAction(action, effectiveCwd, ctx, platform, rules);
  } else {
    hits = evaluateNormalizedAction(action, ctx, platform, rules);
  }

  return finalizeDecision(hits, ctx.approvalMode, rules, parseUncertain);
}

function evaluateCommandExecution(
  command: string,
  cwd: string,
  ctx: PolicyContext,
  platform: PolicyPlatform,
  rules: readonly ResolvedPolicyRule[]
): { hits: RuleHit[]; parseUncertain: boolean } {
  const unwrapped = unwrapCommandSegments(command, 0);
  const hits: RuleHit[] = [];
  let parseUncertain = unwrapped.uncertain;

  if (unwrapped.leafSegments.length === 0) {
    parseUncertain = true;
  }

  for (const seg of unwrapped.leafSegments) {
    const targets = extractSegmentTargets(seg, platform);
    if (targets.uncertainTarget || seg.hasUncertainSyntax) {
      parseUncertain = true;
    }

    const inspectedWrites = targets.writeTargets.map((t) => inspectPath(t, ctx, cwd, platform, rules));
    const inspectedDeletes = targets.deleteTargets.map((t) => inspectPath(t, ctx, cwd, platform, rules));
    const inspectedReads = targets.readTargets.map((t) => inspectPath(t, ctx, cwd, platform, rules));

    if ([...inspectedWrites, ...inspectedDeletes].some((p) => p.uncertain)) {
      parseUncertain = true;
    }

    const segNonAllowHits: RuleHit[] = [];
    const segAllowHits: RuleHit[] = [];

    for (const rule of rules) {
      const reason = matchSegmentAgainstRule(
        seg,
        targets,
        inspectedWrites,
        inspectedDeletes,
        inspectedReads,
        ctx,
        cwd,
        platform,
        rule,
        rules,
        unwrapped.extraDisableSandbox
      );
      if (!reason) continue;
      const hit: RuleHit = {
        ruleId: rule.id,
        level: rule.effectiveLevel,
        actionKind: rule.actionKind,
        reason,
        overridden: rule.overridden,
        downgradeRejected: rule.downgradeRejected,
        parseUncertain: false,
      };
      if (rule.level === 'ALLOW' && !rule.overridden) {
        segAllowHits.push(hit);
      } else if (rule.level === 'ALLOW' && rule.overridden) {
        // 用户把 ALLOW 规则升级到了 SENSITIVE/APPROVAL/DENY
        segNonAllowHits.push(hit);
      } else {
        segNonAllowHits.push(hit);
      }
    }

    if (segNonAllowHits.length > 0) {
      hits.push(...segNonAllowHits);
    } else if (!parseUncertain && segAllowHits.length > 0) {
      hits.push(...segAllowHits);
    } else {
      // 未命中白名单或存在解析不确定性：fail-closed 至少按 APPROVAL 审批
      hits.push({
        ruleId: FAIL_CLOSED_RULE_META.id,
        level: FAIL_CLOSED_RULE_META.level,
        actionKind: FAIL_CLOSED_RULE_META.actionKind,
        reason: parseUncertain
          ? `${FAIL_CLOSED_RULE_META.description}（片段：${seg.raw}）`
          : `命令不在安全白名单内，按 fail-closed 要求人工审批：${seg.raw}`,
        overridden: false,
        downgradeRejected: false,
        parseUncertain: true,
      });
    }
  }

  // 若整体解析不确定，确保不会返回单纯的 ALLOW
  if (parseUncertain && !hits.some((h) => POLICY_LEVEL_SEVERITY[h.level] >= POLICY_LEVEL_SEVERITY.APPROVAL)) {
    hits.push({
      ruleId: FAIL_CLOSED_RULE_META.id,
      level: FAIL_CLOSED_RULE_META.level,
      actionKind: FAIL_CLOSED_RULE_META.actionKind,
      reason: FAIL_CLOSED_RULE_META.description,
      overridden: false,
      downgradeRejected: false,
      parseUncertain: true,
    });
  }

  return { hits, parseUncertain };
}

function evaluateFileChange(
  action: Extract<PolicyAction, { type: 'fileChange' }>,
  cwd: string,
  ctx: PolicyContext,
  platform: PolicyPlatform,
  rules: readonly ResolvedPolicyRule[]
): RuleHit[] {
  const hits: RuleHit[] = [];
  if (!action.paths || action.paths.length === 0) {
    return [
      {
        ruleId: FAIL_CLOSED_RULE_META.id,
        level: FAIL_CLOSED_RULE_META.level,
        actionKind: 'command',
        reason: 'fileChange 未提供有效路径，按 fail-closed 要求审批',
        overridden: false,
        downgradeRejected: false,
        parseUncertain: true,
      },
    ];
  }

  const inspections = action.paths.map((p) => inspectPath(p, ctx, cwd, platform, rules));

  for (const rule of rules) {
    if (rule.match.kind === 'credential_path') {
      const cred = inspections.find((i) => i.isCredential);
      if (cred) {
        hits.push(makeHit(rule, `禁止访问 Agent 凭据目录或敏感凭证文件：${cred.raw}`));
      }
    } else if (rule.match.kind === 'outside_worktree_write' && action.kind !== 'read') {
      const outside = inspections.find((i) => !i.isNullDevice && !i.insideWorktree);
      if (outside) {
        hits.push(makeHit(rule, `禁止在 worktree（${ctx.worktreeRoot}）之外修改文件：${outside.raw}`));
      }
    } else if (rule.match.kind === 'delete_command' && action.kind === 'delete') {
      hits.push(makeHit(rule, `检测到文件删除操作（${action.paths.join(', ')}），须经人工审批`));
    } else if (rule.match.kind === 'critical_write_path' && action.kind !== 'read') {
      const crit = inspections.find((i) => i.isCritical);
      if (crit) {
        hits.push(makeHit(rule, `检测到关键文件写入（${crit.relativeToWorktree ?? crit.raw}）`));
      }
    } else if (rule.match.kind === 'worktree_safe_rw') {
      const allInside = inspections.every((i) => i.insideWorktree && !i.isCredential && !i.uncertain);
      if (allInside && action.kind !== 'delete') {
        hits.push(makeHit(rule, `worktree 内常规文件${action.kind === 'read' ? '读取' : '修改'}：${action.paths.join(', ')}`));
      }
    }
  }

  if (hits.length === 0) {
    hits.push({
      ruleId: FAIL_CLOSED_RULE_META.id,
      level: FAIL_CLOSED_RULE_META.level,
      actionKind: 'command',
      reason: `fileChange 目标路径（${action.paths.join(', ')}）无法验证在安全范围内，按 fail-closed 要求审批`,
      overridden: false,
      downgradeRejected: false,
      parseUncertain: true,
    });
  }

  return hits;
}

function evaluateDeleteAction(
  action: Extract<PolicyAction, { type: 'delete' }>,
  cwd: string,
  ctx: PolicyContext,
  platform: PolicyPlatform,
  rules: readonly ResolvedPolicyRule[]
): RuleHit[] {
  const hits: RuleHit[] = [];
  const inspections = (action.paths ?? []).map((p) => inspectPath(p, ctx, cwd, platform, rules));

  for (const rule of rules) {
    if (rule.match.kind === 'credential_path') {
      const cred = inspections.find((i) => i.isCredential);
      if (cred) hits.push(makeHit(rule, `禁止删除 Agent 凭据目录或敏感凭证文件：${cred.raw}`));
    } else if (rule.match.kind === 'outside_worktree_write') {
      const outside = inspections.find((i) => !i.isNullDevice && !i.insideWorktree);
      if (outside) hits.push(makeHit(rule, `禁止删除 worktree 之外的路径：${outside.raw}`));
    } else if (rule.match.kind === 'delete_command') {
      hits.push(
        makeHit(
          rule,
          `高危动作（FR-APV-01）：删除${action.paths?.length ? ` ${action.paths.join(', ')}` : '目标资源'}，须经人工审批`
        )
      );
    }
  }

  if (action.command) {
    const cmdRes = evaluateCommandExecution(action.command, cwd, ctx, platform, rules);
    hits.push(...cmdRes.hits);
  }

  return hits;
}

function evaluateNormalizedAction(
  action: Extract<PolicyAction, { type: 'networkWrite' | 'merge' | 'publish' }>,
  ctx: PolicyContext,
  platform: PolicyPlatform,
  rules: readonly ResolvedPolicyRule[]
): RuleHit[] {
  const hits: RuleHit[] = [];
  for (const rule of rules) {
    if (rule.match.kind === 'normalized_action' && rule.match.actionTypes.includes(action.type)) {
      hits.push(makeHit(rule, rule.description));
    } else if (action.type === 'networkWrite' && rule.match.kind === 'network_write_command') {
      const targets = action.urls?.length ? `（${action.urls.join(', ')}）` : '';
      hits.push(makeHit(rule, `高危动作（FR-APV-01）：外网写入请求${targets}，须经人工审批`));
    } else if (action.type === 'publish' && rule.match.kind === 'publish_command') {
      const target = action.target ? `（${action.target}）` : '';
      hits.push(makeHit(rule, `高危动作（FR-APV-01）：发布操作${target}，须经人工审批`));
    }
  }

  if (action.command) {
    const cmdRes = evaluateCommandExecution(action.command, ctx.worktreeRoot, ctx, platform, rules);
    hits.push(...cmdRes.hits);
  }

  return hits;
}

function makeHit(rule: ResolvedPolicyRule, reason: string): RuleHit {
  return {
    ruleId: rule.id,
    level: rule.effectiveLevel,
    actionKind: rule.actionKind,
    reason,
    overridden: rule.overridden,
    downgradeRejected: rule.downgradeRejected,
    parseUncertain: false,
  };
}

function finalizeDecision(
  rawHits: readonly RuleHit[],
  approvalMode: ApprovalMode,
  rules: readonly ResolvedPolicyRule[],
  parseUncertain: boolean
): PolicyDecision {
  const hits =
    rawHits.length > 0
      ? rawHits
      : [
          {
            ruleId: FAIL_CLOSED_RULE_META.id,
            level: FAIL_CLOSED_RULE_META.level,
            actionKind: FAIL_CLOSED_RULE_META.actionKind,
            reason: FAIL_CLOSED_RULE_META.description,
            overridden: false,
            downgradeRejected: false,
            parseUncertain: true,
          },
        ];

  const sorted = [...hits].sort(
    (a, b) => POLICY_LEVEL_SEVERITY[b.level] - POLICY_LEVEL_SEVERITY[a.level]
  );
  const top = sorted[0];
  const matchedRuleIds = Array.from(new Set(sorted.map((h) => h.ruleId)));
  const anyOverridden = sorted.some((h) => h.overridden);
  const anyDowngradeRejected =
    sorted.some((h) => h.downgradeRejected) || rules.some((r) => r.downgradeRejected);
  const anyParseUncertain = parseUncertain || sorted.some((h) => h.parseUncertain);

  // Q-D / Q-E：仅 SENSITIVE 在 full_access 下自动放行并留痕；DENY 与 APPROVAL（含四类高危）保持不变
  if (top.level === 'SENSITIVE' && approvalMode === 'full_access') {
    return {
      decision: 'ALLOW',
      ruleLevel: 'SENSITIVE',
      ruleId: top.ruleId,
      matchedRuleIds,
      reason: `${top.reason}（full_access 模式下 SENSITIVE 自动放行并留痕）`,
      actionKind: top.actionKind,
      autoApproved: true,
      overridden: anyOverridden,
      downgradeRejected: anyDowngradeRejected,
      parseUncertain: anyParseUncertain,
    };
  }

  return {
    decision: top.level,
    ruleLevel: top.level,
    ruleId: top.ruleId,
    matchedRuleIds,
    reason: top.reason,
    actionKind: top.actionKind,
    autoApproved: false,
    overridden: anyOverridden,
    downgradeRejected: anyDowngradeRejected,
    parseUncertain: anyParseUncertain,
  };
}
