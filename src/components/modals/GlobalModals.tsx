import React, { useState, useEffect, useRef } from 'react';
import {
  Search,
  X,
  MessageSquare,
  ClipboardList,
  GitFork,
  Box,
  FileText,
  Settings,
  PlayCircle,
  AlertTriangle,
  Trash2,
  Rocket,
  CheckCircle2,
  Sparkles,
  FilePlus,
  Cpu,
  Globe,
  Check,
} from 'lucide-react';
import {
  useEvidenceStore,
  useGoalsStore,
  useRunsStore,
  useSettingsStore,
  useUiStore,
  type ConfirmDialogState,
} from '../../stores';
import { ModuleId } from '../../types/platform';

export const GlobalSearchModal: React.FC = () => {
  const { isSearchOpen, setIsSearchOpen, navigateToEntity } = useUiStore((s) => ({
    isSearchOpen: s.isSearchOpen,
    setIsSearchOpen: s.setIsSearchOpen,
    navigateToEntity: s.navigateToEntity,
  }));
  const { tasks, conversations } = useGoalsStore((s) => ({
    tasks: s.tasks,
    conversations: s.conversations,
  }));
  const { workflows, runs } = useRunsStore((s) => ({
    workflows: s.workflows,
    runs: s.runs,
  }));
  const evidenceFiles = useEvidenceStore((s) => s.evidenceFiles);
  const agents = useSettingsStore((s) => s.agents);

  const [query, setQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState<
    'all' | 'chat' | 'tasks' | 'workflows' | 'agents' | 'files' | 'settings'
  >('all');
  const [selectedIndex, setSelectedIndex] = useState(0);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query, activeCategory]);

  if (!isSearchOpen) return null;

  const q = query.trim().toLowerCase();

  const matchedTasks = tasks.filter(
    (t) =>
      !q ||
      t.title.toLowerCase().includes(q) ||
      t.number.toLowerCase().includes(q) ||
      t.ownerName.toLowerCase().includes(q)
  );

  const matchedWorkflows = workflows.filter(
    (w) =>
      !q ||
      w.name.toLowerCase().includes(q) ||
      w.description.toLowerCase().includes(q) ||
      w.category.toLowerCase().includes(q)
  );

  const matchedRuns = runs.filter(
    (r) =>
      !q ||
      r.title.toLowerCase().includes(q) ||
      r.agentName.toLowerCase().includes(q) ||
      r.currentStepTitle.toLowerCase().includes(q)
  );

  const matchedFiles = evidenceFiles.filter(
    (f) =>
      !q ||
      f.name.toLowerCase().includes(q) ||
      f.taskTitle.toLowerCase().includes(q)
  );

  const matchedAgents = agents.filter(
    (a) =>
      !q ||
      a.name.toLowerCase().includes(q) ||
      a.description.toLowerCase().includes(q) ||
      a.roleType.toLowerCase().includes(q)
  );

  const matchedConvs = conversations.filter(
    (c) => !q || c.title.toLowerCase().includes(q) || (c.subtitle && c.subtitle.toLowerCase().includes(q))
  );

  const handleGo = (module: ModuleId, entityId?: string, subTab?: string) => {
    navigateToEntity(module, entityId, subTab);
    setIsSearchOpen(false);
  };

  const categories: {
    id: 'all' | 'chat' | 'tasks' | 'workflows' | 'agents' | 'files' | 'settings';
    label: string;
  }[] = [
    { id: 'all', label: '全部结果' },
    { id: 'chat', label: '对话' },
    { id: 'tasks', label: '任务' },
    { id: 'workflows', label: '工作流' },
    { id: 'agents', label: '智能体' },
    { id: 'files', label: '存证' },
    { id: 'settings', label: '设置' },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-20 bg-black/40 backdrop-blur-[1px]"
      onClick={() => setIsSearchOpen(false)}
    >
      <div
        className="w-[640px] max-w-[92vw] bg-[var(--color-surface)] border border-[var(--color-border)] rounded-[12px] shadow-2xl overflow-hidden flex flex-col max-h-[78vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Search Bar */}
        <div className="px-4 py-3.5 border-b border-[var(--color-border)] flex items-center gap-3">
          <Search className="w-4 h-4 text-[var(--color-text-muted)] shrink-0" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索任务、流水线、存证文件、智能体或设置..."
            autoFocus
            className="flex-1 bg-transparent text-[14px] text-[var(--color-text)] placeholder:text-[var(--color-text-muted)] focus:outline-none"
          />
          {query && (
            <button
              onClick={() => setQuery('')}
              className="text-[11px] text-[var(--color-text-muted)] hover:text-[var(--color-text)] px-1.5 py-0.5 cursor-pointer"
            >
              清空
            </button>
          )}
          <span className="px-2 py-0.5 rounded-[4px] bg-[var(--color-surface-muted)] border border-[var(--color-border)] text-[11px] font-mono text-[var(--color-text-secondary)]">
            ESC
          </span>
        </div>

        {/* Category Tabs */}
        <div className="px-4 py-2 border-b border-[var(--color-border)] flex items-center gap-1.5 bg-[var(--color-bg)] overflow-x-auto">
          {categories.map((cat) => (
            <button
              key={cat.id}
              onClick={() => setActiveCategory(cat.id)}
              className={`px-2.5 py-1 rounded-[6px] text-[12px] font-medium transition-colors cursor-pointer ${
                activeCategory === cat.id
                  ? 'bg-[var(--color-text)] text-[var(--color-surface)]'
                  : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
              }`}
            >
              {cat.label}
            </button>
          ))}
        </div>

        {/* Results Container */}
        <div className="flex-1 overflow-y-auto p-3 space-y-4">
          {/* Tasks Section */}
          {(activeCategory === 'all' || activeCategory === 'tasks') && matchedTasks.length > 0 && (
            <div>
              <div className="px-2.5 pb-1.5 text-[11px] font-semibold text-[var(--color-text-muted)] uppercase tracking-wider">
                研发任务拓扑
              </div>
              <div className="space-y-1">
                {matchedTasks.slice(0, 3).map((t, idx) => (
                  <button
                    key={t.id}
                    onClick={() => handleGo('tasks', t.id)}
                    onMouseEnter={() => setSelectedIndex(idx)}
                    className={`w-full flex items-center justify-between px-3 py-2.5 rounded-[8px] text-left transition-colors cursor-pointer ${
                      selectedIndex === idx
                        ? 'bg-[var(--color-surface-hover)]'
                        : 'hover:bg-[var(--color-surface-hover)]'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <ClipboardList className="w-4 h-4 text-[var(--color-text-secondary)] shrink-0" />
                      <span className="text-[13px] font-medium text-[var(--color-text)] truncate">
                        {t.number} {t.title}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0 text-[12px] text-[var(--color-text-secondary)]">
                      <span>
                        {t.status} · {t.ownerName}
                      </span>
                      {selectedIndex === idx && (
                        <span className="text-[11px] font-mono text-[var(--color-text-muted)]">↵ 回车</span>
                      )}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Workflows Section */}
          {(activeCategory === 'all' || activeCategory === 'workflows') && matchedWorkflows.length > 0 && (
            <div>
              <div className="px-2.5 pb-1.5 text-[11px] font-semibold text-[var(--color-text-muted)] uppercase tracking-wider">
                工作流流水线
              </div>
              <div className="space-y-1">
                {matchedWorkflows.slice(0, 3).map((w) => (
                  <button
                    key={w.id}
                    onClick={() => handleGo('workflows', w.id, 'editor')}
                    className="w-full flex items-center justify-between px-3 py-2.5 rounded-[8px] text-left hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <GitFork className="w-4 h-4 text-[var(--color-text-secondary)] shrink-0" />
                      <span className="text-[13px] font-medium text-[var(--color-text)] truncate">
                        {w.name}
                      </span>
                    </div>
                    <span className="text-[12px] text-[var(--color-text-secondary)] shrink-0">
                      {w.status} · {w.category}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Run Records Section */}
          {(activeCategory === 'all' || activeCategory === 'tasks') && matchedRuns.length > 0 && (
            <div>
              <div className="px-2.5 pb-1.5 text-[11px] font-semibold text-[var(--color-text-muted)] uppercase tracking-wider">
                智能体运行实例
              </div>
              <div className="space-y-1">
                {matchedRuns.slice(0, 2).map((r) => (
                  <button
                    key={r.id}
                    onClick={() => handleGo('runs', r.id)}
                    className="w-full flex items-center justify-between px-3 py-2.5 rounded-[8px] text-left hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <PlayCircle
                        className={`w-4 h-4 shrink-0 ${
                          r.status === '待人工干预'
                            ? 'text-[var(--color-danger)]'
                            : 'text-[var(--color-text-secondary)]'
                        }`}
                      />
                      <span className="text-[13px] font-medium text-[var(--color-text)] truncate">
                        {r.agentName} · {r.title}
                      </span>
                    </div>
                    <span className="text-[12px] text-[var(--color-text-secondary)] shrink-0">
                      {r.startedAt} · {r.currentStepTitle}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Evidence Files Section */}
          {(activeCategory === 'all' || activeCategory === 'files') && matchedFiles.length > 0 && (
            <div>
              <div className="px-2.5 pb-1.5 text-[11px] font-semibold text-[var(--color-text-muted)] uppercase tracking-wider">
                交付物与证据存证
              </div>
              <div className="space-y-1">
                {matchedFiles.slice(0, 3).map((f) => (
                  <button
                    key={f.id}
                    onClick={() => handleGo('files', f.id)}
                    className="w-full flex items-center justify-between px-3 py-2.5 rounded-[8px] text-left hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <FileText className="w-4 h-4 text-[var(--color-text-secondary)] shrink-0" />
                      <span className="text-[13px] font-mono text-[var(--color-text)] truncate">
                        {f.name}
                      </span>
                    </div>
                    <span className="text-[12px] text-[var(--color-text-secondary)] shrink-0">
                      {f.size} · {f.updatedAt}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Agents Section */}
          {(activeCategory === 'agents' || (activeCategory === 'all' && q)) &&
            matchedAgents.length > 0 && (
              <div>
                <div className="px-2.5 pb-1.5 text-[11px] font-semibold text-[var(--color-text-muted)] uppercase tracking-wider">
                  执行者配置
                </div>
                <div className="space-y-1">
                  {matchedAgents.map((a) => (
                    <button
                      key={a.id}
                      onClick={() => handleGo('agents', a.id, 'overview')}
                      className="w-full flex items-center justify-between px-3 py-2.5 rounded-[8px] text-left hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <Box className="w-4 h-4 text-[var(--color-text-secondary)] shrink-0" />
                        <span className="text-[13px] font-medium text-[var(--color-text)]">
                          {a.name}
                        </span>
                      </div>
                      <span className="text-[12px] text-[var(--color-text-secondary)]">
                        {a.modelConfig.primaryModel} · {a.currentVersion}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

          {/* Conversations Section */}
          {activeCategory === 'chat' && matchedConvs.length > 0 && (
            <div>
              <div className="px-2.5 pb-1.5 text-[11px] font-semibold text-[var(--color-text-muted)] uppercase tracking-wider">
                多轮会话
              </div>
              <div className="space-y-1">
                {matchedConvs.map((c) => (
                  <button
                    key={c.id}
                    onClick={() => handleGo('chat', c.id)}
                    className="w-full flex items-center justify-between px-3 py-2.5 rounded-[8px] text-left hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <MessageSquare className="w-4 h-4 text-[var(--color-text-secondary)] shrink-0" />
                      <span className="text-[13px] font-medium text-[var(--color-text)]">
                        {c.title}
                      </span>
                    </div>
                    <span className="text-[12px] text-[var(--color-text-secondary)]">
                      {c.goalKind === 'collab' || c.mode === 'router' ? '团队协作目标' : '独立完成'} · {c.updatedAt}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Settings Quick Commands */}
          {activeCategory === 'settings' && (
            <div>
              <div className="px-2.5 pb-1.5 text-[11px] font-semibold text-[var(--color-text-muted)] uppercase tracking-wider">
                快捷设置指令
              </div>
              <div className="space-y-1">
                {[
                  { id: 'approvals', label: '待审批中心', desc: '查看生产发布及高危操作审批单' },
                  { id: 'models', label: '模型服务设置', desc: '配置 OpenAI / DeepSeek / Gemini 访问凭证' },
                  { id: 'connectors', label: '外部连接器与 MCP', desc: '查看 GitHub / 企微 / 终端沙箱连接' },
                  { id: 'costs', label: '成本与预算控制', desc: '查看月度 Token 消耗及 80% 预警策略' },
                ].map((item) => (
                  <button
                    key={item.id}
                    onClick={() => handleGo('settings', undefined, item.id)}
                    className="w-full flex items-center justify-between px-3 py-2.5 rounded-[8px] text-left hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5">
                      <Settings className="w-4 h-4 text-[var(--color-text-secondary)]" />
                      <span className="text-[13px] font-medium text-[var(--color-text)]">
                        {item.label}
                      </span>
                    </div>
                    <span className="text-[12px] text-[var(--color-text-secondary)]">{item.desc}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Bottom Shortcut Legend */}
        <div className="px-4 py-2.5 border-t border-[var(--color-border)] bg-[var(--color-bg)] flex items-center justify-between text-[11px] text-[var(--color-text-secondary)]">
          <div className="flex items-center gap-4">
            <span>↑↓ 导航</span>
            <span>↵ 打开</span>
            <span>Tab 切换分类</span>
          </div>
          <span>ESC 退出</span>
        </div>
      </div>
    </div>
  );
};

export { CreateAgentModal } from './CreateAgentModal';

export const ConfirmationDialogModal: React.FC = () => {
  const { confirmDialog, setConfirmDialog, addToast } = useUiStore((s) => ({
    confirmDialog: s.confirmDialog,
    setConfirmDialog: s.setConfirmDialog,
    addToast: s.addToast,
  }));
  const { publishWorkflow, activeWorkflowId, workflows, terminateRun, activeRunId } =
    useRunsStore((s) => ({
      publishWorkflow: s.publishWorkflow,
      activeWorkflowId: s.activeWorkflowId,
      workflows: s.workflows,
      terminateRun: s.terminateRun,
      activeRunId: s.activeRunId,
    }));
  const evidenceFiles = useEvidenceStore((s) => s.evidenceFiles);
  const { conversations, tasks, removeProject } = useGoalsStore((s) => ({
    conversations: s.conversations,
    tasks: s.tasks,
    removeProject: s.removeProject,
  }));
  const devSpecsVisible = useSettingsStore((s) => s.devSpecsVisible);
  const isRealDataMode = useSettingsStore((s) => s.isRealDataMode);

  const cleanupCandidates = evidenceFiles.filter((f) => f.status !== '已核验').slice(0, 3);
  const targetWorkflow = workflows.find((w) => w.id === (confirmDialog.targetId || activeWorkflowId));
  const memoryEntryCount = conversations.length + tasks.length;

  const [deleteConfirmInput, setDeleteConfirmInput] = useState('');
  const [terminateReason, setTerminateReason] = useState('');

  if (confirmDialog.type === 'none') return null;
  if (isRealDataMode && confirmDialog.type === 'delete_files') return null;
  if (isRealDataMode && confirmDialog.type === 'clear_memory') return null;
  if (isRealDataMode && confirmDialog.type === 'publish_workflow' && !targetWorkflow) return null;

  const close = () => {
    setDeleteConfirmInput('');
    setTerminateReason('');
    setConfirmDialog({ type: 'none' });
  };

  const switchDialogType = (type: ConfirmDialogState['type']) => {
    setConfirmDialog({ ...confirmDialog, type });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-[1px] p-4"
      onClick={close}
    >
      <div
        className="w-[480px] max-w-[94vw] bg-[var(--color-surface)] border border-[var(--color-border)] rounded-[12px] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Switcher Bar (仅在 ?dev=1 开发者规范演示模式展示) */}
        {devSpecsVisible && (
          <div className="px-4 py-2 bg-[var(--color-bg)] border-b border-[var(--color-border)] flex items-center justify-between text-[11px]">
            <span className="text-[var(--color-text-muted)] font-medium">高危对话框规范演示:</span>
            <div className="flex items-center gap-1">
              {[
                { id: 'delete_files', label: '批量删除' },
                { id: 'publish_workflow', label: '版本发布' },
                { id: 'terminate_run', label: '终止运行' },
                { id: 'clear_memory', label: '清空记忆' },
                { id: 'remove_project', label: '移除项目' },
              ]
                .filter(
                  (item) =>
                    !isRealDataMode ||
                    (item.id !== 'delete_files' && item.id !== 'clear_memory')
                )
                .map((item) => (
                  <button
                    key={item.id}
                    onClick={() => switchDialogType(item.id as ConfirmDialogState['type'])}
                    className={`px-2 py-0.5 rounded text-[11px] transition-colors cursor-pointer ${
                      confirmDialog.type === item.id
                        ? 'bg-[var(--color-text)] text-[var(--color-surface)] font-medium'
                        : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
            </div>
          </div>
        )}

        {/* 1. 批量删除二次确认 */}
        {confirmDialog.type === 'delete_files' && (
          <div className="p-6 space-y-4">
            <div className="flex items-start gap-3.5">
              <div className="w-9 h-9 rounded-full bg-[var(--color-danger-bg)] text-[var(--color-danger)] flex items-center justify-center shrink-0">
                <Trash2 className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-[16px] font-semibold text-[var(--color-text)]">
                  确认批量删除所选历史存证文件？
                </h3>
                <p className="text-[13px] text-[var(--color-text-secondary)] mt-1 leading-relaxed">
                  此操作不可逆！包含以下 {cleanupCandidates.length} 个未锁定文件及沙箱对应副本，将在证据中心彻底销毁。
                </p>
              </div>
            </div>

            <div className="p-3 rounded-[8px] bg-[var(--color-surface-muted)] border border-[var(--color-border)] space-y-2 text-[12px]">
              {cleanupCandidates.length > 0 ? (
                cleanupCandidates.map((ef) => (
                  <div key={ef.id} className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[var(--color-text)] truncate">{ef.name}</span>
                    <span className="text-[var(--color-text-secondary)] shrink-0">{ef.size}</span>
                  </div>
                ))
              ) : (
                <div className="text-[var(--color-text-secondary)]">当前没有待清理的未锁定文件</div>
              )}
            </div>

            <div>
              <label className="block text-[12px] text-[var(--color-text-secondary)] mb-1.5">
                请在下方输入 <span className="font-mono font-semibold text-[var(--color-danger)]">DELETE</span> 确认执行：
              </label>
              <input
                type="text"
                value={deleteConfirmInput}
                onChange={(e) => setDeleteConfirmInput(e.target.value)}
                placeholder="输入 DELETE"
                className="w-full h-9 px-3 rounded-[6px] bg-[var(--color-surface)] border border-[var(--color-danger)]/50 text-[13px] font-mono text-[var(--color-text)] focus:outline-none focus:border-[var(--color-danger)]"
              />
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                onClick={close}
                className="px-4 py-1.5 rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] text-[13px] font-medium text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] cursor-pointer"
              >
                取消
              </button>
              <button
                disabled={deleteConfirmInput !== 'DELETE'}
                onClick={() => {
                  addToast('清理成功（演示）', `已清理 ${cleanupCandidates.length} 项未锁定文件`, 'warning');
                  close();
                }}
                className="px-4 py-1.5 rounded-[6px] bg-[var(--color-danger)] text-white text-[13px] font-medium hover:opacity-90 disabled:opacity-40 cursor-pointer"
              >
                确认彻底删除
              </button>
            </div>
          </div>
        )}

        {/* 2. 版本发布确认 */}
        {confirmDialog.type === 'publish_workflow' && (
          <div className="p-6 space-y-4">
            <div className="flex items-start gap-3.5">
              <div className="w-9 h-9 rounded-full bg-[var(--color-surface-muted)] text-[var(--color-text)] flex items-center justify-center shrink-0">
                <Rocket className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-[16px] font-semibold text-[var(--color-text)]">
                  发布正式生产版本？
                </h3>
                <p className="text-[13px] text-[var(--color-text-secondary)] mt-1 leading-relaxed">
                  即将把草稿固化并推送到团队工程流：{confirmDialog.title || '流水线'}
                </p>
              </div>
            </div>

            <div className="p-3.5 rounded-[8px] bg-[var(--color-surface-muted)] border border-[var(--color-border)] space-y-2.5 text-[12px]">
              <div className="flex items-center justify-between">
                <span className="text-[var(--color-text-secondary)]">当前版本</span>
                <span className="font-mono text-[var(--color-text)]">
                  {targetWorkflow?.version || 'v1.0'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[var(--color-text-secondary)]">目标发布版本</span>
                <span className="font-mono font-medium text-[var(--color-success)]">
                  {confirmDialog.version || targetWorkflow?.version || 'v1.4'} (发布)
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[var(--color-text-secondary)]">流水线节点规模</span>
                <span className="inline-flex items-center gap-1.5 font-medium text-[var(--color-success)]">
                  <span className="w-2 h-2 rounded-full bg-[var(--color-success)]" />
                  {targetWorkflow ? `${targetWorkflow.nodes.length} 个节点校验就绪` : '演示基线就绪'}
                </span>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                onClick={close}
                className="px-4 py-1.5 rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] text-[13px] font-medium text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] cursor-pointer"
              >
                取消
              </button>
              <button
                onClick={() => {
                  publishWorkflow(confirmDialog.targetId || activeWorkflowId);
                  close();
                }}
                className="px-4 py-1.5 rounded-[6px] bg-[var(--color-text)] text-[var(--color-surface)] text-[13px] font-medium hover:opacity-90 cursor-pointer"
              >
                确认发布版本 {confirmDialog.version || 'v2.3'}
              </button>
            </div>
          </div>
        )}

        {/* 3. 终止运行确认 */}
        {confirmDialog.type === 'terminate_run' && (
          <div className="p-6 space-y-4">
            <div className="flex items-start gap-3.5">
              <div className="w-9 h-9 rounded-full bg-[var(--color-warning-bg)] text-[var(--color-warning)] flex items-center justify-center shrink-0">
                <AlertTriangle className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-[16px] font-semibold text-[var(--color-text)]">
                  终止正在运行的智能体任务？
                </h3>
                <p className="text-[13px] text-[var(--color-text-secondary)] mt-1 leading-relaxed">
                  当前沙箱正在执行自动化测试，终止后将丢失中间进度并释放相关端口。
                </p>
              </div>
            </div>

            <div>
              <input
                type="text"
                value={terminateReason}
                onChange={(e) => setTerminateReason(e.target.value)}
                placeholder="选填终止原因 (例如：重新调整提示词)..."
                className="w-full h-9 px-3 rounded-[6px] bg-[var(--color-surface)] border border-[var(--color-border)] text-[13px] text-[var(--color-text)] focus:outline-none focus:border-[var(--color-text)]"
              />
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                onClick={close}
                className="px-4 py-1.5 rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] text-[13px] font-medium text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] cursor-pointer"
              >
                取消
              </button>
              <button
                onClick={() => {
                  terminateRun(confirmDialog.targetId || activeRunId, terminateReason);
                  close();
                }}
                className="px-4 py-1.5 rounded-[6px] bg-[var(--color-danger)] text-white text-[13px] font-medium hover:opacity-90 cursor-pointer"
              >
                立即终止执行
              </button>
            </div>
          </div>
        )}

        {/* 4. 清空记忆确认 */}
        {confirmDialog.type === 'clear_memory' && (
          <div className="p-6 space-y-4">
            <div className="flex items-start gap-3.5">
              <div className="w-9 h-9 rounded-full bg-[var(--color-danger-bg)] text-[var(--color-danger)] flex items-center justify-center shrink-0">
                <Trash2 className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-[16px] font-semibold text-[var(--color-text)]">
                  确认清空长期记忆向量缓存？
                </h3>
                <p className="text-[13px] text-[var(--color-text-secondary)] mt-1 leading-relaxed">
                  将永久清空当前工作区关联的 {memoryEntryCount} 条会话与任务上下文缓存（演示操作）。
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                onClick={close}
                className="px-4 py-1.5 rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] text-[13px] font-medium text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] cursor-pointer"
              >
                取消
              </button>
              <button
                onClick={() => {
                  addToast('记忆已清空（演示）', `已释放 ${memoryEntryCount} 条上下文记录`, 'warning');
                  close();
                }}
                className="px-4 py-1.5 rounded-[6px] bg-[var(--color-danger)] text-white text-[13px] font-medium hover:opacity-90 cursor-pointer"
              >
                确认清空记忆
              </button>
            </div>
          </div>
        )}

        {/* 5. 移除项目记录确认 */}
        {confirmDialog.type === 'remove_project' && (
          <div className="p-6 space-y-4">
            <div className="flex items-start gap-3.5">
              <div className="w-9 h-9 rounded-full bg-[var(--color-danger-bg)] text-[var(--color-danger)] flex items-center justify-center shrink-0">
                <Trash2 className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-[16px] font-semibold text-[var(--color-text)]">
                  确认移除「{confirmDialog.title || '该项目'}」记录？
                </h3>
                <p className="text-[13px] text-[var(--color-text-secondary)] mt-1 leading-relaxed">
                  仅从工作台最近项目列表中移除关联记录，<strong>不会删除磁盘上的本地文件夹或任何文件</strong>。
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={close}
                className="px-4 py-1.5 rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] text-[13px] font-medium text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                data-testid="confirm-remove-project-btn"
                onClick={() => {
                  if (confirmDialog.targetId) {
                    removeProject(confirmDialog.targetId);
                  } else {
                    addToast('项目记录已移除', '磁盘文件未受影响', 'warning');
                  }
                  close();
                }}
                className="px-4 py-1.5 rounded-[6px] bg-[var(--color-danger)] text-white text-[13px] font-medium hover:opacity-90 cursor-pointer"
              >
                确认移除记录
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export const CreateWorkflowModal: React.FC = () => {
  const { createWorkflowModal, setCreateWorkflowModal, addToast } = useUiStore((s) => ({
    createWorkflowModal: s.createWorkflowModal,
    setCreateWorkflowModal: s.setCreateWorkflowModal,
    addToast: s.addToast,
  }));
  const createWorkflowDraft = useRunsStore((s) => s.createWorkflowDraft);
  const isRealDataMode = useSettingsStore((s) => s.isRealDataMode);
  const [wfName, setWfName] = useState('企业级自动化研发流水线');
  const [wfDesc, setWfDesc] = useState('包含静态代码检查、前后端联调测试、人工审批及生产部署存证。');
  const [aiPrompt, setAiPrompt] = useState('根据客服系统的微服务架构，生成一个包含断网恢复测试与安全审批的 CI/CD 流程');
  const [isGenerating, setIsGenerating] = useState(false);

  if (createWorkflowModal === 'none') return null;

  const handleCreate = () => {
    createWorkflowDraft(wfName, wfDesc, undefined, createWorkflowModal === 'ai');
    setCreateWorkflowModal('none');
  };

  const handleAiGenerate = async () => {
    if (isRealDataMode) {
      addToast('AI 流水线生成未接入后端', 'real 模式不提供本地兜底生成', 'warning');
      return;
    }
    setIsGenerating(true);
    try {
      const res = await fetch('/api/gemini/generate-workflow', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: aiPrompt }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data && data.workflow) {
          createWorkflowDraft(data.workflow.name, data.workflow.description, undefined, true);
          setCreateWorkflowModal('none');
          setIsGenerating(false);
          return;
        }
      }
    } catch {
      // demo 模式沿用本地兜底生成
    }

    setTimeout(() => {
      createWorkflowDraft('AI 生成：智能客服断网容灾与发布流水线', aiPrompt, undefined, true);
      setCreateWorkflowModal('none');
      setIsGenerating(false);
      addToast('AI 流水线生成成功', '已根据架构拓扑建立 5 节点 DAG');
    }, 600);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[1px] p-4"
      onClick={() => setCreateWorkflowModal('none')}
    >
      <div
        className="w-[560px] max-w-[95vw] bg-[var(--color-surface)] border border-[var(--color-border)] rounded-[12px] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-4 border-b border-[var(--color-border)] flex items-center justify-between">
          <div className="flex items-center gap-2">
            {createWorkflowModal === 'ai' ? (
              <Sparkles className="w-5 h-5 text-[var(--color-warning)]" />
            ) : (
              <GitFork className="w-5 h-5 text-[var(--color-text)]" />
            )}
            <h2 className="text-[17px] font-semibold text-[var(--color-text)]">
              {createWorkflowModal === 'ai' ? 'AI 辅助生成研发工作流' : '创建新工作流流水线'}
            </h2>
          </div>
          <button
            onClick={() => setCreateWorkflowModal('none')}
            className="text-[var(--color-text-muted)] hover:text-[var(--color-text)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-4">
          {createWorkflowModal === 'ai' ? (
            <>
              <div>
                <label className="block text-[13px] font-medium text-[var(--color-text)] mb-1.5">
                  输入业务需求与流水线目标
                </label>
                <textarea
                  rows={3}
                  value={aiPrompt}
                  onChange={(e) => setAiPrompt(e.target.value)}
                  placeholder="例如：为客服平台生成一个监听 PR、运行单元测试、由架构师审批并打 Tag 的发布流程..."
                  className="w-full p-3 rounded-[8px] bg-[var(--color-bg)] border border-[var(--color-border)] text-[13px] text-[var(--color-text)] focus:outline-none focus:border-[var(--color-text)]"
                />
              </div>
              <div className="p-3.5 rounded-[8px] bg-[var(--color-surface-muted)] text-[12px] text-[var(--color-text-secondary)] space-y-1">
                <div className="font-semibold text-[var(--color-text)]">智能拓扑规划特性：</div>
                <div>• 自动推断触发器条件与前置单测命令</div>
                <div>• 自动根据企业高危规则插入双人人工审批节点</div>
                <div>• 自动在交付末端绑定 SHA-256 存证签名任务</div>
              </div>
            </>
          ) : (
            <>
              <div>
                <label className="block text-[13px] font-medium text-[var(--color-text)] mb-1.5">
                  流水线名称
                </label>
                <input
                  type="text"
                  value={wfName}
                  onChange={(e) => setWfName(e.target.value)}
                  className="w-full h-9 px-3 rounded-[6px] bg-[var(--color-surface)] border border-[var(--color-border)] text-[13px] text-[var(--color-text)] focus:outline-none focus:border-[var(--color-text)]"
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-[var(--color-text)] mb-1.5">
                  业务描述与目标
                </label>
                <textarea
                  rows={2}
                  value={wfDesc}
                  onChange={(e) => setWfDesc(e.target.value)}
                  className="w-full p-3 rounded-[6px] bg-[var(--color-surface)] border border-[var(--color-border)] text-[13px] text-[var(--color-text)] focus:outline-none focus:border-[var(--color-text)]"
                />
              </div>
            </>
          )}
        </div>

        <div className="px-6 py-3.5 border-t border-[var(--color-border)] bg-[var(--color-bg)] flex items-center justify-end gap-2.5">
          <button
            onClick={() => setCreateWorkflowModal('none')}
            className="px-4 py-1.5 rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] text-[13px] font-medium text-[var(--color-text-secondary)] hover:text-[var(--color-text)] cursor-pointer"
          >
            取消
          </button>
          <button
            disabled={isGenerating}
            onClick={createWorkflowModal === 'ai' ? handleAiGenerate : handleCreate}
            className="px-4 py-1.5 rounded-[6px] bg-[var(--color-text)] text-[var(--color-surface)] text-[13px] font-medium hover:opacity-90 cursor-pointer disabled:opacity-50"
          >
            {isGenerating ? 'AI 正在分析生成中...' : createWorkflowModal === 'ai' ? '生成并进入画布' : '创建并进入画布'}
          </button>
        </div>
      </div>
    </div>
  );
};

const TOAST_AUTO_DISMISS_MS = 3000;

interface ToastCardProps {
  id: string;
  title: string;
  description?: string;
  type: 'success' | 'warning' | 'danger' | 'info';
  onDismiss: (id: string) => void;
}

const ToastCard: React.FC<ToastCardProps> = ({ id, title, description, type, onDismiss }) => {
  const [hovered, setHovered] = useState(false);
  const remainingRef = useRef<number>(TOAST_AUTO_DISMISS_MS);
  const startedAtRef = useRef<number>(Date.now());

  useEffect(() => {
    if (hovered) return;
    startedAtRef.current = Date.now();
    const timer = window.setTimeout(() => {
      onDismiss(id);
    }, Math.max(80, remainingRef.current));

    return () => {
      window.clearTimeout(timer);
      const elapsed = Date.now() - startedAtRef.current;
      remainingRef.current = Math.max(0, remainingRef.current - elapsed);
    };
  }, [hovered, id, onDismiss]);

  return (
    <div
      role="status"
      data-testid="toast-item"
      data-toast-paused={hovered ? 'true' : 'false'}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className="pointer-events-auto px-4 py-2.5 rounded-[11px] bg-[var(--color-surface-elevated)] border border-[var(--color-border)] shadow-[var(--shadow-elevated)] flex items-start gap-2.5 max-w-[400px] animate-in fade-in slide-in-from-top-2"
    >
      {type === 'success' && (
        <CheckCircle2 className="w-4 h-4 text-[var(--color-success)] shrink-0 mt-0.5" />
      )}
      {type === 'warning' && (
        <AlertTriangle className="w-4 h-4 text-[var(--color-warning)] shrink-0 mt-0.5" />
      )}
      {type === 'danger' && (
        <AlertTriangle className="w-4 h-4 text-[var(--color-danger)] shrink-0 mt-0.5" />
      )}
      <div className="flex-1 min-w-0">
        <div className="text-[13px] font-medium text-[var(--color-text)]">{title}</div>
        {description && (
          <div className="text-[11.5px] text-[var(--color-text-secondary)] mt-0.5 leading-relaxed">
            {description}
          </div>
        )}
      </div>
      <button
        type="button"
        aria-label="关闭提示"
        data-testid="toast-close-btn"
        onClick={() => onDismiss(id)}
        className="text-[var(--color-text-muted)] hover:text-[var(--color-text)] p-0.5 cursor-pointer shrink-0"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
};

export const ToastContainer: React.FC = () => {
  const { toasts, removeToast } = useUiStore((s) => ({
    toasts: s.toasts,
    removeToast: s.removeToast,
  }));
  if (toasts.length === 0) return null;

  return (
    <div
      data-testid="toast-container"
      className="fixed top-14 left-1/2 -translate-x-1/2 z-50 flex flex-col items-center gap-2 pointer-events-none"
    >
      {toasts.map((t) => (
        <ToastCard
          key={t.id}
          id={t.id}
          title={t.title}
          description={t.description}
          type={t.type}
          onDismiss={removeToast}
        />
      ))}
    </div>
  );
};
