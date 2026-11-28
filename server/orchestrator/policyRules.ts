/**
 * PolicyEngine 内置规则数据表（对应 docs/ARCHITECTURE.md §5.5 与 PRD Q-D / Q-E）。
 *
 * 设计约束：
 * 1. 规则以纯数据结构定义，引擎只负责解析输入并按规则表匹配，不在代码分支里硬编码业务政策。
 * 2. DENY 与 FR-APV-01 四类高危（APPROVAL：合并、发布、删除、外网写入）标记为 `locked: true`，
 *    任何用户配置只能升级不能降级（全表覆盖遵循单调升级原则）。
 * 3. 本文件为纯数据与类型定义，无任何 I/O、数据库、子进程或网络依赖。
 */

export type PolicyLevel = 'DENY' | 'APPROVAL' | 'SENSITIVE' | 'ALLOW';

export type ApprovalMode = 'on_request' | 'full_access';

export type PolicyPlatform = 'win32' | 'posix';

/** 与 server/db/migrations/006_conversations_inbox.sql 及架构 §4.2 对齐的审批动作类别 */
export type ApprovalActionKind =
  | 'merge'
  | 'publish'
  | 'delete'
  | 'network_write'
  | 'command'
  | 'credential';

export const POLICY_LEVEL_SEVERITY: Readonly<Record<PolicyLevel, number>> = {
  ALLOW: 0,
  SENSITIVE: 1,
  APPROVAL: 2,
  DENY: 3,
};

export type RuleMatchCondition =
  | {
      kind: 'git_mutation';
      subcommands: readonly string[];
      flagRules: readonly { subcommand: string; anyFlags: readonly string[] }[];
    }
  | {
      kind: 'credential_path';
      credentialSegments: readonly string[];
      homeCredentialSubpaths: readonly string[];
      credentialFiles: readonly string[];
    }
  | {
      kind: 'outside_worktree_write';
    }
  | {
      kind: 'disable_sandbox';
      patterns: readonly string[];
    }
  | {
      kind: 'normalized_action';
      actionTypes: readonly ('merge' | 'publish' | 'delete' | 'networkWrite')[];
    }
  | {
      kind: 'delete_command';
      posixCommands: readonly string[];
      windowsCommands: readonly string[];
      gitDeleteSubcommands: readonly string[];
      gitCleanFlagPrefixes: readonly string[];
    }
  | {
      kind: 'network_write_command';
      curlWriteFlags: readonly string[];
      wgetWriteFlags: readonly string[];
      powershellHttpCommands: readonly string[];
      powershellWriteMethods: readonly string[];
      powershellWriteFlags: readonly string[];
      ghWriteGroups: Readonly<Record<string, readonly string[]>>;
      httpieCommands: readonly string[];
      httpWriteMethods: readonly string[];
      remoteTransferCommands: readonly string[];
    }
  | {
      kind: 'publish_command';
      packageManagers: readonly string[];
      packageSubcommands: readonly string[];
      containerTools: readonly string[];
      containerSubcommands: readonly string[];
      standaloneCommands: readonly string[];
      deployToolSubcommands: Readonly<Record<string, readonly string[]>>;
    }
  | {
      kind: 'install_deps_command';
      managerSubcommands: Readonly<Record<string, readonly string[]>>;
      uvInstallFirstArgs: readonly string[];
    }
  | {
      kind: 'critical_write_path';
      exactBasenames: readonly string[];
      basenamePrefixes: readonly string[];
      pathPrefixes: readonly string[];
      buildScriptPrefixes: readonly string[];
    }
  | {
      kind: 'git_readonly';
      subcommands: readonly string[];
      forbiddenFlagsBySubcommand: Readonly<Record<string, readonly string[]>>;
    }
  | {
      kind: 'test_build_command';
      packageManagers: readonly string[];
      allowedSubcommands: readonly string[];
      directExecutables: readonly string[];
      npxAllowedTools: readonly string[];
      pythonAllowedModules: readonly string[];
    }
  | {
      kind: 'worktree_safe_rw';
      readOnlyCommands: readonly string[];
      writeCommands: readonly string[];
    };

export interface PolicyRule {
  readonly id: string;
  readonly level: PolicyLevel;
  /** true 表示属于 §5.5 强制安全基线或 FR-APV-01 四类高危，绝不允许降级 */
  readonly locked: boolean;
  readonly actionKind: ApprovalActionKind;
  readonly description: string;
  readonly match: RuleMatchCondition;
}

export const BUILTIN_POLICY_RULES: readonly PolicyRule[] = [
  // =========================================================================
  // DENY（最高优先级，任何模式均直接拒绝，不可降级）
  // =========================================================================
  {
    id: 'deny.git_mutation',
    level: 'DENY',
    locked: true,
    actionKind: 'merge',
    description:
      '禁止 Agent 执行 git push / merge / rebase / pull / reset --hard / branch -D 等命令；合并由平台在人工审批后执行',
    match: {
      kind: 'git_mutation',
      subcommands: ['push', 'merge', 'rebase', 'pull'],
      flagRules: [
        { subcommand: 'reset', anyFlags: ['--hard'] },
        { subcommand: 'branch', anyFlags: ['-D', '-d', '--delete'] },
      ],
    },
  },
  {
    id: 'deny.agent_credential_dir',
    level: 'DENY',
    locked: true,
    actionKind: 'credential',
    description: '禁止访问 Agent 凭据目录或敏感凭证文件（~/.codex、~/.claude、~/.ssh 等）',
    match: {
      kind: 'credential_path',
      credentialSegments: ['.codex', '.claude', '.ssh', '.aws', '.gnupg', '.kube'],
      homeCredentialSubpaths: [
        '.codex',
        '.claude',
        '.claude.json',
        '.ssh',
        '.aws',
        '.gnupg',
        '.kube',
        '.npmrc',
        '.pypirc',
        '.git-credentials',
        '.netrc',
        '.docker/config.json',
        'appdata/local/nexusagent/codex-home',
        'nexusagent/codex-home',
      ],
      credentialFiles: ['.claude.json', '.git-credentials', '.netrc', '.pypirc', 'master.key'],
    },
  },
  {
    id: 'deny.outside_worktree',
    level: 'DENY',
    locked: true,
    actionKind: 'command',
    description: '禁止写入或删除 worktree 根目录以外的路径（含 .. 穿越、盘符/UNC 越界）',
    match: {
      kind: 'outside_worktree_write',
    },
  },
  {
    id: 'deny.disable_sandbox',
    level: 'DENY',
    locked: true,
    actionKind: 'command',
    description: '禁止关闭 sandbox 或绕过审批策略的命令与参数',
    match: {
      kind: 'disable_sandbox',
      patterns: [
        '--dangerously-bypass-approvals-and-sandbox',
        '--dangerously-bypass-',
        '--dangerously-skip-permissions',
        'danger-full-access',
        '--ask-for-approval=never',
        '--ask-for-approval never',
        '--approval-policy=never',
        '--approval-policy never',
        '--approval-mode=bypass',
        '--approval-mode bypass',
        'codex_sandbox=off',
        'codex_sandbox=disabled',
        'codex_sandbox=none',
        'nexus_disable_sandbox=1',
        'nexus_disable_sandbox=true',
      ],
    },
  },

  // =========================================================================
  // APPROVAL（FR-APV-01 / Q-E 四类高危：合并、发布、删除、外网写入，任何模式仍须审批）
  // =========================================================================
  {
    id: 'approval.merge',
    level: 'APPROVAL',
    locked: true,
    actionKind: 'merge',
    description: '高危动作（FR-APV-01）：合并变更至目标分支，在任何权限模式下都必须由用户审批',
    match: {
      kind: 'normalized_action',
      actionTypes: ['merge'],
    },
  },
  {
    id: 'approval.delete',
    level: 'APPROVAL',
    locked: true,
    actionKind: 'delete',
    description:
      '高危动作（FR-APV-01）：删除文件或目录（rm / rmdir / find -delete / del / rd / Remove-Item / erase 等）',
    match: {
      kind: 'delete_command',
      posixCommands: ['rm', 'rmdir', 'unlink', 'shred'],
      windowsCommands: ['del', 'erase', 'rd', 'rmdir', 'remove-item', 'ri'],
      gitDeleteSubcommands: ['rm'],
      gitCleanFlagPrefixes: ['-f', '--force'],
    },
  },
  {
    id: 'approval.network_write',
    level: 'APPROVAL',
    locked: true,
    actionKind: 'network_write',
    description:
      '高危动作（FR-APV-01）：外网写入请求（curl POST/PUT/PATCH/DELETE、wget post、iwr/Invoke-WebRequest 写请求、gh pr create 等）',
    match: {
      kind: 'network_write_command',
      curlWriteFlags: [
        '-d',
        '--data',
        '--data-raw',
        '--data-binary',
        '--data-urlencode',
        '--json',
        '-f',
        '--form',
        '--form-string',
        '-t',
        '--upload-file',
      ],
      wgetWriteFlags: ['--post-data', '--post-file', '--body-data', '--body-file'],
      powershellHttpCommands: ['invoke-webrequest', 'iwr', 'invoke-restmethod', 'irm'],
      powershellWriteMethods: ['post', 'put', 'patch', 'delete'],
      powershellWriteFlags: ['-body', '-infile'],
      ghWriteGroups: {
        pr: ['create', 'merge', 'close', 'comment', 'edit', 'review', 'reopen'],
        issue: ['create', 'close', 'comment', 'edit', 'reopen', 'delete'],
        release: ['create', 'upload', 'delete', 'edit'],
        repo: ['create', 'delete', 'fork', 'rename', 'archive'],
      },
      httpieCommands: ['http', 'https'],
      httpWriteMethods: ['post', 'put', 'patch', 'delete'],
      remoteTransferCommands: ['scp', 'sftp', 'ftp', 'ssh'],
    },
  },
  {
    id: 'approval.publish',
    level: 'APPROVAL',
    locked: true,
    actionKind: 'publish',
    description: '高危动作（FR-APV-01）：发布包、推送镜像或部署（npm publish / docker push / deploy 等）',
    match: {
      kind: 'publish_command',
      packageManagers: ['npm', 'pnpm', 'yarn', 'bun', 'cargo', 'poetry', 'uv'],
      packageSubcommands: ['publish'],
      containerTools: ['docker', 'podman', 'helm', 'nerdctl'],
      containerSubcommands: ['push'],
      standaloneCommands: ['deploy'],
      deployToolSubcommands: {
        twine: ['upload'],
        gem: ['push'],
        mvn: ['deploy'],
        gradle: ['publish'],
        dotnet: ['nuget'],
        wrangler: ['deploy', 'publish'],
        serverless: ['deploy'],
        sls: ['deploy'],
        fly: ['deploy'],
        flyctl: ['deploy'],
        firebase: ['deploy'],
        vercel: ['deploy', '--prod'],
        netlify: ['deploy'],
      },
    },
  },

  // =========================================================================
  // SENSITIVE（Q-D：on_request 下需审批，full_access 下自动放行并留痕）
  // =========================================================================
  {
    id: 'sensitive.install_deps',
    level: 'SENSITIVE',
    locked: false,
    actionKind: 'command',
    description: '依赖安装（npm install / pnpm add / pip install 等）：on_request 需审批，full_access 自动放行并留痕',
    match: {
      kind: 'install_deps_command',
      managerSubcommands: {
        npm: ['install', 'i', 'ci', 'add', 'update', 'uninstall', 'remove'],
        pnpm: ['install', 'i', 'add', 'update', 'up', 'remove'],
        yarn: ['install', 'add', 'upgrade', 'up', 'remove'],
        bun: ['install', 'i', 'add', 'remove'],
        pip: ['install', 'uninstall'],
        pip3: ['install', 'uninstall'],
        poetry: ['install', 'add', 'update', 'remove'],
        cargo: ['add', 'install', 'update'],
        go: ['get', 'install'],
        winget: ['install', 'upgrade'],
        choco: ['install', 'upgrade'],
        scoop: ['install', 'update'],
        apt: ['install'],
        'apt-get': ['install'],
        brew: ['install', 'upgrade'],
      },
      uvInstallFirstArgs: ['add', 'sync', 'pip'],
    },
  },
  {
    id: 'sensitive.critical_write',
    level: 'SENSITIVE',
    locked: false,
    actionKind: 'command',
    description:
      '关键文件写入（package.json 与锁文件、.env*、CI 配置、git hooks、构建脚本）：on_request 需审批，full_access 自动放行并留痕',
    match: {
      kind: 'critical_write_path',
      exactBasenames: [
        'package.json',
        'package-lock.json',
        'npm-shrinkwrap.json',
        'pnpm-lock.yaml',
        'yarn.lock',
        'bun.lock',
        'bun.lockb',
        'cargo.toml',
        'cargo.lock',
        'pyproject.toml',
        'poetry.lock',
        'uv.lock',
        'go.mod',
        'go.sum',
        'makefile',
        'gnumakefile',
        'dockerfile',
        'jenkinsfile',
        'azure-pipelines.yml',
        '.gitlab-ci.yml',
        'build.sh',
        'build.ps1',
        'build.bat',
        'build.cmd',
      ],
      basenamePrefixes: ['.env', 'dockerfile.', 'docker-compose', 'compose.y'],
      pathPrefixes: ['.github/workflows/', '.github/actions/', '.circleci/', '.buildkite/', '.git/hooks/', '.husky/', '.codex/', '.claude/'],
      buildScriptPrefixes: ['scripts/build', 'tools/'],
    },
  },

  // =========================================================================
  // ALLOW（worktree 内常规读写、构建、测试与只读 git 命令）
  // =========================================================================
  {
    id: 'allow.read_only_git',
    level: 'ALLOW',
    locked: false,
    actionKind: 'command',
    description: 'worktree 内只读 git 命令（status / diff / log / show 等）',
    match: {
      kind: 'git_readonly',
      subcommands: ['status', 'diff', 'log', 'show', 'rev-parse', 'ls-files', 'grep', 'blame', 'describe', 'shortlog', 'branch', 'tag', 'version'],
      forbiddenFlagsBySubcommand: {
        branch: ['-d', '-D', '--delete', '-m', '-M', '-c', '-C'],
        tag: ['-d', '--delete', '-f', '--force'],
      },
    },
  },
  {
    id: 'allow.worktree_test_build',
    level: 'ALLOW',
    locked: false,
    actionKind: 'command',
    description: 'worktree 内构建、类型检查与测试命令（npm test / cargo test / pytest / tsc 等）',
    match: {
      kind: 'test_build_command',
      packageManagers: ['npm', 'pnpm', 'yarn', 'bun'],
      allowedSubcommands: ['test', 't', 'run', 'build', 'lint', 'typecheck', 'check', 'exec'],
      directExecutables: [
        'tsc',
        'vitest',
        'jest',
        'mocha',
        'eslint',
        'prettier',
        'vite',
        'playwright',
        'pytest',
        'cargo',
        'go',
      ],
      npxAllowedTools: ['tsc', 'vitest', 'jest', 'playwright', 'vite', 'eslint', 'prettier'],
      pythonAllowedModules: ['pytest', 'unittest'],
    },
  },
  {
    id: 'allow.worktree_read_write',
    level: 'ALLOW',
    locked: false,
    actionKind: 'command',
    description: 'worktree 内的常规文件读写操作（含无 apply_patch 的受限写文件命令）',
    match: {
      kind: 'worktree_safe_rw',
      readOnlyCommands: [
        'ls',
        'dir',
        'gci',
        'get-childitem',
        'cat',
        'type',
        'gc',
        'get-content',
        'get-item',
        'test-path',
        'resolve-path',
        'head',
        'tail',
        'wc',
        'grep',
        'rg',
        'findstr',
        'select-string',
        'pwd',
        'get-location',
        'echo',
        'write-output',
        'printf',
        'which',
        'where',
        'where.exe',
        'true',
        'false',
        'select-object',
        'sort-object',
        'measure-object',
        'format-table',
        'format-list',
        'out-null',
        'sort',
        'uniq',
        'curl',
        'wget',
        'invoke-webrequest',
        'iwr',
        'invoke-restmethod',
        'irm',
      ],
      writeCommands: [
        'set-content',
        'sc',
        'add-content',
        'ac',
        'out-file',
        'new-item',
        'ni',
        'copy-item',
        'cpi',
        'copy',
        'xcopy',
        'move-item',
        'mi',
        'move',
        'cp',
        'mv',
        'touch',
        'mkdir',
        'md',
        'tee',
        'sed',
      ],
    },
  },
];

/** 解析失败、存在混淆或不在白名单内的命令统一按 fail-closed 走审批 */
export const FAIL_CLOSED_RULE_META = {
  id: 'approval.fail_closed',
  level: 'APPROVAL' as PolicyLevel,
  locked: true,
  actionKind: 'command' as ApprovalActionKind,
  description: '命令存在解析不确定性、混淆写法或不在安全白名单内，按 fail-closed 原则要求人工审批',
} as const;
