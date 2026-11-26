import React, { useState } from 'react';
import {
  X,
  Hash,
  Lock,
  Globe,
  Search,
  Check,
  FolderGit2,
  GitBranch,
  Terminal,
  Sparkles,
  Bot,
} from 'lucide-react';
import { AgentConfig } from '../../types/platform';
import {
  CreateChannelInput,
  validateCreateChannelInput,
  filterSelectableAgents,
} from '../../utils/spaceHelpers';
import { validateCreateProjectByType } from '../../utils/soloCompanyHelpers';
import { CustomSelect } from '../common/CustomSelect';
import { generateNotionistAvatar } from '../../utils/avatarGenerator';

export interface SelectableSpaceAgent {
  id: string;
  name: string;
  displayName: string;
  description: string;
  avatar: string;
  badge?: string;
}

export function buildSelectableSpaceAgents(agents: AgentConfig[]): SelectableSpaceAgent[] {
  const presets: SelectableSpaceAgent[] = [
    {
      id: 'agent-codex',
      name: 'Codex',
      displayName: 'Codex 核心引擎',
      description: '代码库全量索引、沙箱执行与 Sub-Agent 子代理并行调度',
      avatar: generateNotionistAvatar('codex-engine-lead'),
      badge: 'Codex',
    },
    {
      id: 'agent-assistant',
      name: '助理',
      displayName: '工程协调助理',
      description: '私信答疑、需求澄清、向下级角色拆解并指派研发任务',
      avatar: generateNotionistAvatar('turban-scholar-1'),
      badge: '助理',
    },
  ];

  const mapped = agents.map((a) => ({
    id: a.id,
    name: a.name,
    displayName: a.displayName || a.name,
    description: a.description,
    avatar: a.avatar || generateNotionistAvatar(a.id),
    badge: a.roleType,
  }));

  const seen = new Set<string>();
  return [...presets, ...mapped].filter((item) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

interface CreateChannelModalProps {
  isOpen: boolean;
  onClose: () => void;
  existingChannelNames: string[];
  agents: AgentConfig[];
  onCreateChannel: (input: CreateChannelInput) => void;
}

export const CreateChannelModal: React.FC<CreateChannelModalProps> = ({
  isOpen,
  onClose,
  existingChannelNames,
  agents,
  onCreateChannel,
}) => {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [visibility, setVisibility] = useState<'public' | 'private'>('public');
  const [agentSearch, setAgentSearch] = useState('');
  const [selectedAgentIds, setSelectedAgentIds] = useState<string[]>([
    'agent-codex',
    'agent-assistant',
    'agent-arch',
  ]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (!isOpen) return null;

  const allSpaceAgents = buildSelectableSpaceAgents(agents);
  const filteredAgents = filterSelectableAgents(allSpaceAgents, agentSearch);

  const toggleAgent = (id: string) => {
    setSelectedAgentIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const validation = validateCreateChannelInput(
      {
        name,
        description,
        visibility,
        agentIds: selectedAgentIds,
      },
      existingChannelNames
    );
    if (!validation.valid) {
      setErrorMsg(validation.error || '请检查输入项');
      return;
    }

    onCreateChannel({
      name: validation.normalizedName,
      description:
        description.trim() ||
        `#${validation.normalizedName} 协同频道，供多智能体围绕该主题讨论与流转任务`,
      visibility,
      agentIds: selectedAgentIds,
    });
    setName('');
    setDescription('');
    setVisibility('public');
    setAgentSearch('');
    setErrorMsg(null);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-[2px] p-4 animate-in fade-in duration-150"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="创建频道"
        onClick={(e) => e.stopPropagation()}
        className="w-[520px] max-w-[95vw] max-h-[86vh] rounded-[16px] bg-[var(--color-surface-elevated)] shadow-[inset_0_0_0_1px_var(--color-border),0_20px_50px_rgba(0,0,0,0.18)] flex flex-col overflow-hidden text-[var(--color-text)]"
      >
        {/* Header */}
        <div className="px-6 py-3.5 shadow-[inset_0_-1px_0_0_var(--color-border)] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-[8px] bg-[var(--color-surface-muted)] flex items-center justify-center text-[var(--color-text)]">
              <Hash className="w-4 h-4" />
            </div>
            <h2 className="text-[15.5px] font-semibold text-[var(--color-text)]">创建频道</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭创建频道弹窗"
            className="w-7 h-7 rounded-[6px] flex items-center justify-center text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0">
          <div className="px-6 py-4 space-y-3.5 overflow-y-auto flex-1 min-h-0">
          {/* 1. 名称 * */}
          <div>
            <label className="block text-[13px] font-semibold text-[var(--color-text)] mb-1.5">
              名称 <span className="text-[var(--color-danger)]">*</span>
            </label>
            <div className="relative flex items-center">
              <span className="absolute left-3 text-[var(--color-text-muted)] font-mono text-[14px] select-none">
                #
              </span>
              <input
                type="text"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (errorMsg) setErrorMsg(null);
                }}
                placeholder="如 设计讨论 / dev"
                aria-label="频道名称"
                autoFocus
                className="w-full h-9 pl-7 pr-3 rounded-[8px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-surface)] text-[13px] text-[var(--color-text)] placeholder:text-[var(--color-text-muted)]"
              />
            </div>
            {errorMsg && (
              <p className="text-[12px] text-[var(--color-danger)] mt-1">{errorMsg}</p>
            )}
          </div>

          {/* 2. 用途描述 (给 AI 当上下文:这个频道是干嘛的) */}
          <div>
            <label className="block text-[13px] font-semibold text-[var(--color-text)] mb-1.5">
              用途描述{' '}
              <span className="font-normal text-[12px] text-[var(--color-text-secondary)]">
                (给 AI 当上下文：这个频道是干嘛的)
              </span>
            </label>
            <textarea
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="如:前端设计相关讨论,@设计类 agent 在此协作"
              aria-label="用途描述"
              className="w-full p-2.5 rounded-[8px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-surface)] text-[13px] text-[var(--color-text)] placeholder:text-[var(--color-text-muted)] resize-none"
            />
          </div>

          {/* 3. 可见性 */}
          <div>
            <label className="block text-[13px] font-semibold text-[var(--color-text)] mb-1.5">
              可见性
            </label>
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => setVisibility('public')}
                className={`w-full p-3 rounded-[10px] flex items-start gap-3 text-left transition-colors cursor-pointer ${
                  visibility === 'public'
                    ? 'bg-[var(--color-surface-muted)] shadow-[inset_0_0_0_1.5px_var(--color-text)]'
                    : 'bg-[var(--color-surface)] shadow-[inset_0_0_0_1px_var(--color-border)] hover:bg-[var(--color-surface-hover)]'
                }`}
              >
                <Globe className="w-4 h-4 mt-0.5 text-[var(--color-text)] shrink-0" />
                <div className="flex-1 min-w-0">
                  <div className="text-[13px] font-semibold text-[var(--color-text)]">公开</div>
                  <div className="text-[12px] text-[var(--color-text-secondary)] mt-0.5">
                    所有 Space agent 均可发现；Human 始终可访问
                  </div>
                </div>
                <div
                  className={`w-4 h-4 rounded-full mt-0.5 flex items-center justify-center ${
                    visibility === 'public'
                      ? 'bg-[var(--color-text)] text-[var(--color-surface)]'
                      : 'shadow-[inset_0_0_0_1px_var(--color-border-strong)]'
                  }`}
                >
                  {visibility === 'public' && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                </div>
              </button>

              <button
                type="button"
                onClick={() => setVisibility('private')}
                className={`w-full p-3 rounded-[10px] flex items-start gap-3 text-left transition-colors cursor-pointer ${
                  visibility === 'private'
                    ? 'bg-[var(--color-surface-muted)] shadow-[inset_0_0_0_1.5px_var(--color-text)]'
                    : 'bg-[var(--color-surface)] shadow-[inset_0_0_0_1px_var(--color-border)] hover:bg-[var(--color-surface-hover)]'
                }`}
              >
                <Lock className="w-4 h-4 mt-0.5 text-[var(--color-text)] shrink-0" />
                <div className="flex-1 min-w-0">
                  <div className="text-[13px] font-semibold text-[var(--color-text)]">私有</div>
                  <div className="text-[12px] text-[var(--color-text-secondary)] mt-0.5">
                    仅选中的 agent 可发现；Human 始终可访问
                  </div>
                </div>
                <div
                  className={`w-4 h-4 rounded-full mt-0.5 flex items-center justify-center ${
                    visibility === 'private'
                      ? 'bg-[var(--color-text)] text-[var(--color-surface)]'
                      : 'shadow-[inset_0_0_0_1px_var(--color-border-strong)]'
                  }`}
                >
                  {visibility === 'private' && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                </div>
              </button>
            </div>
          </div>

          {/* 4. 初始 Agents (可选) */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-[13px] font-semibold text-[var(--color-text)]">
                初始 Agents <span className="font-normal text-[12px] text-[var(--color-text-secondary)]">(可选)</span>
              </label>
              <span className="text-[11.5px] text-[var(--color-text-secondary)] font-mono tabular-nums">
                已选 {selectedAgentIds.length} 个
              </span>
            </div>

            {/* Search input */}
            <div className="relative mb-2">
              <Search className="w-3.5 h-3.5 text-[var(--color-text-secondary)] absolute left-3 top-2.5 pointer-events-none" />
              <input
                type="text"
                value={agentSearch}
                onChange={(e) => setAgentSearch(e.target.value)}
                placeholder="按名字搜索 agent…"
                aria-label="按名字搜索 agent"
                className="w-full h-8 pl-8 pr-3 rounded-[8px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-surface)] text-[12.5px] text-[var(--color-text)] placeholder:text-[var(--color-text-muted)]"
              />
            </div>

            {/* Quick preset tags: Agents -> Codex / 助理 */}
            <div className="flex items-center gap-1.5 mb-2 flex-wrap">
              <span className="text-[11.5px] text-[var(--color-text-secondary)] mr-1">Agents:</span>
              {allSpaceAgents.slice(0, 5).map((ag) => {
                const active = selectedAgentIds.includes(ag.id);
                return (
                  <button
                    key={ag.id}
                    type="button"
                    onClick={() => toggleAgent(ag.id)}
                    className={`h-6 px-2 rounded-[6px] text-[11.5px] font-medium flex items-center gap-1 transition-colors cursor-pointer ${
                      active
                        ? 'bg-[var(--color-text)] text-[var(--color-surface)]'
                        : 'bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
                    }`}
                  >
                    <span>{ag.name}</span>
                    {active && <Check className="w-3 h-3" />}
                  </button>
                );
              })}
            </div>

            {/* Agent checklist */}
            <div className="max-h-36 overflow-y-auto rounded-[10px] p-1 shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-surface)] space-y-0.5">
              {filteredAgents.map((ag) => {
                const checked = selectedAgentIds.includes(ag.id);
                return (
                  <button
                    key={ag.id}
                    type="button"
                    onClick={() => toggleAgent(ag.id)}
                    className={`w-full px-2.5 py-1.5 rounded-[6px] flex items-center justify-between gap-2.5 text-left transition-colors cursor-pointer ${
                      checked
                        ? 'bg-[var(--color-surface-muted)] text-[var(--color-text)]'
                        : 'hover:bg-[var(--color-surface-hover)] text-[var(--color-text-secondary)]'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <img
                        src={ag.avatar}
                        alt={ag.name}
                        className="w-6 h-6 rounded-full object-cover bg-[#ededef] shrink-0"
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="text-[12.5px] font-semibold text-[var(--color-text)] truncate">
                            {ag.name}
                          </span>
                          <span className="text-[11px] text-[var(--color-text-muted)] truncate">
                            {ag.displayName}
                          </span>
                        </div>
                        <div className="text-[11px] text-[var(--color-text-secondary)] truncate">
                          {ag.description}
                        </div>
                      </div>
                    </div>
                    <div
                      className={`w-4 h-4 rounded-[4px] shrink-0 flex items-center justify-center ${
                        checked
                          ? 'bg-[var(--color-text)] text-[var(--color-surface)]'
                          : 'shadow-[inset_0_0_0_1px_var(--color-border-strong)]'
                      }`}
                    >
                      {checked && <Check className="w-3 h-3 stroke-[2.5]" />}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
          </div>

          {/* Sticky Footer */}
          <div className="px-6 py-3.5 shadow-[inset_0_1px_0_0_var(--color-border)] bg-[var(--color-surface-elevated)] flex items-center justify-end gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="h-8 px-3.5 rounded-[8px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12.5px] font-medium text-[var(--color-text-secondary)] cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              className="h-8 px-4 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] hover:opacity-90 text-[12.5px] font-medium cursor-pointer"
            >
              创建频道
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

interface CreateCodexProjectModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCreateProject: (input: {
    name: string;
    projectType?: 'dev' | 'business';
    directory: string;
    branch: string;
    candidateBranch?: string;
    businessGoal?: string;
  }) => void;
}

export const CreateCodexProjectModal: React.FC<CreateCodexProjectModalProps> = ({
  isOpen,
  onClose,
  onCreateProject,
}) => {
  const [name, setName] = useState('');
  const [projectType, setProjectType] = useState<'dev' | 'business'>('dev');
  const [sourceType, setSourceType] = useState<'git' | 'local' | 'template'>('git');
  const [directory, setDirectory] = useState('/workspace/codex-payment-service');
  const [branch, setBranch] = useState('main');
  const [runtimePreset, setRuntimePreset] = useState('Node.js 22 + TypeScript (Codex Default)');
  const [setupScript, setSetupScript] = useState('npm ci && npm run build');
  const [businessGoal, setBusinessGoal] = useState('小红书与私域矩阵全自动内容产出与线索转化');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const validation = validateCreateProjectByType({
      name,
      projectType,
      directory,
      branch,
      businessGoal,
    });
    if (!validation.valid) {
      setErrorMsg(validation.error || '请检查项目信息');
      return;
    }

    onCreateProject({
      name: validation.normalized.name,
      projectType: validation.normalized.projectType,
      directory: validation.normalized.directory,
      branch: validation.normalized.branch,
      candidateBranch: projectType === 'dev' ? 'work/codex-agent' : 'workflow/active',
      businessGoal: projectType === 'business' ? validation.normalized.businessGoal : undefined,
    });
    setName('');
    setErrorMsg(null);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-[2px] p-4 animate-in fade-in duration-150"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="创建项目空间"
        onClick={(e) => e.stopPropagation()}
        className="w-[540px] max-w-[95vw] max-h-[88vh] rounded-[16px] bg-[var(--color-surface-elevated)] shadow-[inset_0_0_0_1px_var(--color-border),0_20px_50px_rgba(0,0,0,0.18)] flex flex-col overflow-hidden text-[var(--color-text)]"
      >
        <div className="px-6 py-3.5 shadow-[inset_0_-1px_0_0_var(--color-border)] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-[8px] bg-[var(--color-surface-muted)] flex items-center justify-center text-[var(--color-text)]">
              <FolderGit2 className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-[15px] font-semibold text-[var(--color-text)]">
                创建项目空间 (研发项目 / 业务项目)
              </h2>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭创建项目弹窗"
            className="w-7 h-7 rounded-[6px] flex items-center justify-center text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0">
          <div className="px-6 py-4 space-y-3.5 overflow-y-auto flex-1 min-h-0">
            {/* Project Type Switcher: 研发项目 vs 业务项目 */}
            <div>
              <label className="block text-[12.5px] font-semibold text-[var(--color-text)] mb-1.5">
                项目类型 <span className="text-[var(--color-danger)]">*</span>
              </label>
              <div
                data-testid="project-type-switcher"
                className="grid grid-cols-2 gap-1.5 p-1 rounded-[10px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-bg)]"
              >
                <button
                  type="button"
                  onClick={() => {
                    setProjectType('dev');
                    setErrorMsg(null);
                  }}
                  className={`py-2 px-3 rounded-[7px] text-left transition-colors cursor-pointer ${
                    projectType === 'dev'
                      ? 'bg-[var(--color-surface)] text-[var(--color-text)] shadow-2xs'
                      : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
                  }`}
                >
                  <div className="text-[12.5px] font-semibold">研发项目 (绑定代码库)</div>
                  <div className="text-[11px] text-[var(--color-text-secondary)] mt-0.5">
                    挂载 Git 仓库、分支与受控工作区（防误写 + 高危审批 + 进程可回收）
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setProjectType('business');
                    setErrorMsg(null);
                  }}
                  className={`py-2 px-3 rounded-[7px] text-left transition-colors cursor-pointer ${
                    projectType === 'business'
                      ? 'bg-[var(--color-surface)] text-[var(--color-text)] shadow-2xs'
                      : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
                  }`}
                >
                  <div className="text-[12.5px] font-semibold">业务项目 (非研发业务线)</div>
                  <div className="text-[11px] text-[var(--color-text-secondary)] mt-0.5">
                    无需代码库，面向内容增长、市场研究与运营自动化
                  </div>
                </button>
              </div>
            </div>

            <div>
              <label className="block text-[12.5px] font-semibold text-[var(--color-text)] mb-1.5">
                项目名称 <span className="text-[var(--color-danger)]">*</span>
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (projectType === 'dev') {
                    setDirectory(`/workspace/${e.target.value.trim() || 'new-repo'}`);
                  }
                  if (errorMsg) setErrorMsg(null);
                }}
                placeholder={
                  projectType === 'dev'
                    ? '如 codex-order-hub / 智能网关引擎'
                    : '如 Q4 品牌增长与内容获客 / 跨境选品商业调研'
                }
                aria-label="项目库名称"
                autoFocus
                className="w-full h-9 px-3 rounded-[8px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-surface)] text-[13px] text-[var(--color-text)]"
              />
              {errorMsg && (
                <p className="text-[12px] text-[var(--color-danger)] mt-1">{errorMsg}</p>
              )}
            </div>

            {projectType === 'dev' ? (
              <>
                {/* Source Switcher */}
                <div>
                  <label className="block text-[12.5px] font-semibold text-[var(--color-text)] mb-1.5">
                    代码库接入方式
                  </label>
                  <div className="grid grid-cols-3 gap-1.5 p-1 rounded-[10px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-bg)]">
                    {[
                      { id: 'git' as const, label: 'Git 仓库克隆' },
                      { id: 'local' as const, label: '本地工作区目录' },
                      { id: 'template' as const, label: 'Codex 脚手架' },
                    ].map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setSourceType(tab.id)}
                        className={`py-1.5 rounded-[6px] text-[12px] font-medium transition-colors cursor-pointer ${
                          sourceType === tab.id
                            ? 'bg-[var(--color-surface)] text-[var(--color-text)] shadow-2xs'
                            : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-3">
                  <div className="col-span-2">
                    <label className="block text-[12.5px] font-semibold text-[var(--color-text)] mb-1.5">
                      {sourceType === 'git' ? '仓库地址 / 本地挂载路径' : '工作区目录'}
                    </label>
                    <input
                      type="text"
                      value={directory}
                      onChange={(e) => setDirectory(e.target.value)}
                      aria-label="工作区路径"
                      className="w-full h-9 px-3 rounded-[8px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-surface)] font-mono text-[12.5px] text-[var(--color-text)]"
                    />
                  </div>

                  <div>
                    <label className="block text-[12.5px] font-semibold text-[var(--color-text)] mb-1.5">
                      基准分支
                    </label>
                    <CustomSelect
                      ariaLabel="基准分支"
                      size="md"
                      className="w-full font-mono"
                      value={branch}
                      options={[
                        { value: 'main', label: 'main' },
                        { value: 'develop', label: 'develop' },
                        { value: 'work/integration', label: 'work/integration' },
                      ]}
                      onChange={(val) => setBranch(val)}
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[12.5px] font-semibold text-[var(--color-text)] mb-1.5">
                    Codex 容器运行时与预装工具链
                  </label>
                  <CustomSelect
                    ariaLabel="Codex 容器运行时"
                    size="md"
                    className="w-full"
                    value={runtimePreset}
                    options={[
                      {
                        value: 'Node.js 22 + TypeScript (Codex Default)',
                        label: 'Node.js 22 + TypeScript (Codex Default)',
                      },
                      {
                        value: 'Python 3.12 + PyTorch + FastAPI',
                        label: 'Python 3.12 + PyTorch + FastAPI',
                      },
                      {
                        value: 'Go 1.23 + Docker Worktree Sandbox',
                        label: 'Go 1.23 + Docker Worktree Sandbox',
                      },
                    ]}
                    onChange={(val) => setRuntimePreset(val)}
                  />
                </div>

                <div>
                  <label className="block text-[12.5px] font-semibold text-[var(--color-text)] mb-1.5">
                    容器初始化脚本 (Setup Command)
                  </label>
                  <div className="relative flex items-center">
                    <Terminal className="w-3.5 h-3.5 text-[var(--color-text-muted)] absolute left-3 pointer-events-none" />
                    <input
                      type="text"
                      value={setupScript}
                      onChange={(e) => setSetupScript(e.target.value)}
                      aria-label="容器初始化脚本"
                      className="w-full h-9 pl-8 pr-3 rounded-[8px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-surface)] font-mono text-[12.5px] text-[var(--color-text)]"
                    />
                  </div>
                </div>
              </>
            ) : (
              /* 业务项目：不显示代码仓库和分支，提供业务目标与交付上下文 */
              <div className="space-y-3.5">
                <div className="p-3.5 rounded-[10px] bg-[var(--color-panel)] shadow-[inset_0_0_0_1px_var(--color-border)] text-[12px] text-[var(--color-text-secondary)]">
                  <div className="font-semibold text-[var(--color-text)] mb-1">
                    非研发业务空间已解耦 Git 仓库绑定
                  </div>
                  <p>
                    无需填写工程目录、代码分支或容器构建脚本。对话框将自动隐藏代码库选择器，并切换为品牌内容、竞品研究与增长转化类快捷指令。
                  </p>
                </div>

                <div>
                  <label className="block text-[12.5px] font-semibold text-[var(--color-text)] mb-1.5">
                    业务目标与核心交付指标 (给 AI 团队的全局上下文)
                  </label>
                  <textarea
                    rows={3}
                    value={businessGoal}
                    onChange={(e) => setBusinessGoal(e.target.value)}
                    placeholder="如：围绕 Q4 冬季新品发布，每周自动产出 15 篇多渠道种草内容并输出竞品价格监控周报..."
                    aria-label="业务目标与核心交付指标"
                    className="w-full p-3 rounded-[8px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-surface)] text-[13px] text-[var(--color-text)] resize-none"
                  />
                </div>
              </div>
            )}
          </div>

          <div className="px-6 py-3.5 shadow-[inset_0_1px_0_0_var(--color-border)] bg-[var(--color-surface-elevated)] flex items-center justify-end gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="h-8 px-3.5 rounded-[8px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12.5px] font-medium text-[var(--color-text-secondary)] cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              className="h-8 px-4 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] hover:opacity-90 text-[12.5px] font-medium cursor-pointer"
            >
              {projectType === 'dev' ? '创建并挂载研发项目' : '创建业务项目空间'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

