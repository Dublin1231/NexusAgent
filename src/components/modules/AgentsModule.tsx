import React, { useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Plus,
  Search,
  User,
  Layers,
  Code2,
  Terminal,
  ShieldCheck,
  Link2,
  Copy,
  MoreHorizontal,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  ChevronRight,
  Send,
  Play,
  BarChart2,
  Folder,
  GitBranch,
  Globe,
  ClipboardList,
  BookOpen,
  Database,
  Trash2,
  Info,
  X,
  List,
  FileText,
  Loader2,
  Sparkles,
  Zap,
  Camera,
} from 'lucide-react';
import { useGoalsStore, useSettingsStore, useUiStore } from '../../stores';
import { ProjectTopBar, SystemStateViewport } from '../layout/ProjectTopBar';
import { AgentTabId, AgentConfig, AgentToolConfig } from '../../types/platform';
import { MarkdownView } from '../common/MarkdownView';
import { CustomSelect } from '../common/CustomSelect';
import { AvatarPickerModal } from '../modals/AvatarPickerModal';

const AGENT_TABS: { id: AgentTabId; label: string }[] = [
  { id: 'overview', label: '概览' },
  { id: 'basic', label: '基础配置' },
  { id: 'instructions', label: '系统提示词' },
  { id: 'model', label: '模型参数' },
  { id: 'tools', label: '工具链与授权' },
  { id: 'knowledge', label: '知识与记忆' },
  { id: 'permissions', label: '安全红线' },
  { id: 'collaboration', label: '协作拓扑' },
  { id: 'evaluation', label: '基准评测' },
  { id: 'versions', label: '版本管理' },
];

export const AgentsModule: React.FC = () => {
  const {
    agents,
    activeAgentId,
    setActiveAgentId,
    activeAgentTab,
    setActiveAgentTab,
    agentSubView,
    setAgentSubView,
    updateAgent,
    runAgentEvaluation,
    isRealDataMode,
  } = useSettingsStore((s) => ({
    agents: s.agents,
    activeAgentId: s.activeAgentId,
    setActiveAgentId: s.setActiveAgentId,
    activeAgentTab: s.activeAgentTab,
    setActiveAgentTab: s.setActiveAgentTab,
    agentSubView: s.agentSubView,
    setAgentSubView: s.setAgentSubView,
    updateAgent: s.updateAgent,
    runAgentEvaluation: s.runAgentEvaluation,
    isRealDataMode: s.isRealDataMode,
  }));
  const createNewConversation = useGoalsStore((s) => s.createNewConversation);
  const {
    setIsCreateAgentOpen,
    setConfirmDialog,
    navigateToEntity,
    systemStateMode,
    addToast,
  } = useUiStore((s) => ({
    setIsCreateAgentOpen: s.setIsCreateAgentOpen,
    setConfirmDialog: s.setConfirmDialog,
    navigateToEntity: s.navigateToEntity,
    systemStateMode: s.systemStateMode,
    addToast: s.addToast,
  }));

  const [sidebarSearch, setSidebarSearch] = useState('');
  const [toolSearch, setToolSearch] = useState('');
  const [quickTestInput, setQuickTestInput] = useState('');
  const [quickTestReply, setQuickTestReply] = useState(
    '您好！我是系统架构师智能体。已准备就绪，可以为您进行模块拆分评审或接口设计验证。'
  );
  const [isTestingAgent, setIsTestingAgent] = useState<boolean>(false);
  const [testStats, setTestStats] = useState<{ latency: string; tokens: number } | null>(null);
  const [diffModalVersion, setDiffModalVersion] = useState<{ version: string; diff: string } | null>(null);
  const [newRuleInput, setNewRuleInput] = useState('');
  const [promptPreviewMode, setPromptPreviewMode] = useState<'edit' | 'preview'>('edit');
  const [isAvatarPickerOpen, setIsAvatarPickerOpen] = useState<boolean>(false);

  const currentAgent = agents.find((a) => a.id === activeAgentId) || agents[0];

  const handleRunAgentPromptTest = (customPrompt?: string) => {
    const prompt = customPrompt || quickTestInput;
    if (!prompt.trim() || isTestingAgent) return;
    setIsTestingAgent(true);
    addToast('沙箱正在模拟执行提示词', `正在调用 ${currentAgent.modelConfig.primaryModel}`);
    setTimeout(() => {
      setQuickTestReply(
        `### 🎯 智能体「${currentAgent.name}」响应解析\n\n- **意图理解**：针对「${prompt}」，已依据系统提示词边界完成语义校验。\n- **方案落地**：采用高可用分层架构，已核验向下兼容性与安全红线合规。\n- **生成契约**：\n\`\`\`json\n{\n  "agent": "${currentAgent.name}",\n  "status": "APPROVED",\n  "model": "${currentAgent.modelConfig.primaryModel}",\n  "auditSignature": "sha256:4a8f9c1b2d"\n}\n\`\`\`\n\n已通过单测断言并留存审计存证。`
      );
      setTestStats({ latency: '380ms', tokens: 294 });
      setIsTestingAgent(false);
      addToast('评测模拟完成', '响应结果已生成');
    }, 700);
  };

  const systemAgents = agents.filter(
    (a) => a.roleType === '系统内置' && a.name.toLowerCase().includes(sidebarSearch.toLowerCase())
  );
  const customAgents = agents.filter(
    (a) => a.roleType === '自定义角色' && a.name.toLowerCase().includes(sidebarSearch.toLowerCase())
  );

  const renderAgentIcon = (iconType: AgentConfig['iconType'], avatar?: string) => {
    if (avatar) {
      return (
        <img
          src={avatar}
          alt="Avatar"
          className="w-4 h-4 rounded-full object-cover shrink-0 bg-[#ededef]"
        />
      );
    }
    switch (iconType) {
      case 'architect':
        return <Layers className="w-4 h-4 text-[var(--color-text-secondary)] shrink-0" />;
      case 'fe':
        return <Code2 className="w-4 h-4 text-[var(--color-text-secondary)] shrink-0" />;
      case 'be':
        return <Terminal className="w-4 h-4 text-[var(--color-text-secondary)] shrink-0" />;
      case 'qa':
        return <ShieldCheck className="w-4 h-4 text-[var(--color-text-secondary)] shrink-0" />;
      case 'ops':
        return <Link2 className="w-4 h-4 text-[var(--color-text-secondary)] shrink-0" />;
      default:
        return <User className="w-4 h-4 text-[var(--color-text-secondary)] shrink-0" />;
    }
  };

  const renderStatusDot = (status: AgentConfig['status']) => {
    if (status === '活跃' || status === '就绪') {
      return <span className="w-2 h-2 rounded-full bg-[var(--color-success)] shrink-0" />;
    }
    return <span className="w-2 h-2 rounded-full bg-[var(--color-text-secondary)]/50 shrink-0" />;
  };

  return (
    <div className="flex-1 flex h-screen overflow-hidden bg-[var(--color-bg)]">
      {/* Left Agent Module Sidebar */}
      <aside className="w-[250px] shrink-0 h-full border-r border-[var(--color-border)] bg-[var(--color-bg)] flex flex-col select-none">
        <div className="p-4 pb-2 flex items-center justify-between">
          <h2 className="text-[20px] font-semibold text-[var(--color-text)]">智能体管理</h2>
          <button
            onClick={() => setAgentSubView(agentSubView === 'detail' ? 'table' : 'detail')}
            title="切换列表与详情视图"
            className="px-2 py-1 rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] text-[11.5px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] flex items-center gap-1 cursor-pointer"
          >
            <List className="w-3.5 h-3.5" />
            <span>{agentSubView === 'detail' ? '表格视图' : '配置视图'}</span>
          </button>
        </div>

        <div className="px-3 space-y-2.5 mb-3">
          <div className="relative">
            <Search className="w-4 h-4 text-[var(--color-text-secondary)] absolute left-3 top-2.5 pointer-events-none" />
            <input
              type="text"
              value={sidebarSearch}
              onChange={(e) => setSidebarSearch(e.target.value)}
              placeholder="搜索智能体..."
              className="w-full h-9 pl-9 pr-3 rounded-[8px] bg-[#EFECE6]/70 dark:bg-[var(--color-surface)] border border-transparent focus:border-[var(--color-border)] text-[13px] text-[var(--color-text)] placeholder:text-[var(--color-text-secondary)] focus:outline-none"
            />
          </div>
          <button
            onClick={() => setIsCreateAgentOpen(true)}
            className="w-full h-9 px-3 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] text-[13px] font-medium flex items-center justify-center gap-1.5 hover:opacity-90 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>新建智能体</span>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-2 pb-4 space-y-5">
          {/* System Roles */}
          <div>
            <div className="px-2.5 py-1 text-[12px] font-medium text-[var(--color-text-secondary)]">
              系统预置角色
            </div>
            <div className="space-y-0.5 mt-0.5">
              {systemAgents.map((ag) => {
                const active = ag.id === currentAgent.id && agentSubView === 'detail';
                return (
                  <button
                    key={ag.id}
                    onClick={() => {
                      setActiveAgentId(ag.id);
                      setAgentSubView('detail');
                    }}
                    className={`w-full px-2.5 py-2 rounded-[8px] flex items-center justify-between text-[13px] transition-colors cursor-pointer ${
                      active
                        ? 'bg-[var(--color-surface-muted)] font-medium text-[var(--color-text)] border border-[var(--color-border)] shadow-2xs'
                        : 'text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] border border-transparent'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {renderAgentIcon(ag.iconType, ag.avatar)}
                      <span className="truncate">{ag.name}</span>
                    </div>
                    {renderStatusDot(ag.status)}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Custom Roles */}
          <div>
            <div className="px-2.5 py-1 text-[12px] font-medium text-[var(--color-text-secondary)]">
              自定义角色
            </div>
            <div className="space-y-0.5 mt-0.5">
              {customAgents.map((ag) => {
                const active = ag.id === currentAgent.id && agentSubView === 'detail';
                return (
                  <button
                    key={ag.id}
                    onClick={() => {
                      setActiveAgentId(ag.id);
                      setAgentSubView('detail');
                    }}
                    className={`w-full px-2.5 py-2 rounded-[8px] flex items-center justify-between text-[13px] transition-colors cursor-pointer ${
                      active
                        ? 'bg-[var(--color-surface-muted)] font-medium text-[var(--color-text)] border border-[var(--color-border)] shadow-2xs'
                        : 'text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] border border-transparent'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {renderAgentIcon(ag.iconType, ag.avatar)}
                      <span className="truncate">{ag.name}</span>
                    </div>
                    {renderStatusDot(ag.status)}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden">
        <ProjectTopBar />

        {systemStateMode !== 'normal' && systemStateMode !== 'service_unavailable' ? (
          <SystemStateViewport />
        ) : agentSubView === 'table' ? (
          /* Agent Management Table View */
          <div className="flex-1 overflow-y-auto px-8 py-6 bg-[var(--color-surface)]">
            <div className="max-w-[960px] mx-auto space-y-5">
              <div className="flex items-center justify-between">
                <h1 className="text-[28px] leading-[36px] font-semibold text-[var(--color-text)]">
                  智能体配置清单
                </h1>
                <button
                  onClick={() => setIsCreateAgentOpen(true)}
                  className="h-9 px-4 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] text-[13px] font-medium flex items-center gap-1.5 hover:opacity-90 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>创建新角色</span>
                </button>
              </div>

              <div className="rounded-[12px] border border-[var(--color-border)] overflow-hidden">
                <table className="w-full text-left border-collapse text-[13px]">
                  <thead>
                    <tr className="border-b border-[var(--color-border)] bg-[var(--color-bg)] text-[12px] text-[var(--color-text-secondary)]">
                      <th className="py-3 px-4 font-medium">角色名称</th>
                      <th className="py-3 px-3 font-medium">状态</th>
                      <th className="py-3 px-3 font-medium">基模</th>
                      <th className="py-3 px-3 font-medium">运行时</th>
                      <th className="py-3 px-3 font-medium">版本更新</th>
                      <th className="py-3 px-4 font-medium text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--color-border)]">
                    {agents.map((ag) => (
                      <tr
                        key={ag.id}
                        onClick={() => {
                          setActiveAgentId(ag.id);
                          setAgentSubView('detail');
                        }}
                        className="hover:bg-[var(--color-surface-hover)] cursor-pointer"
                      >
                        <td className="py-3.5 px-4 font-semibold text-[var(--color-text)] flex items-center gap-2.5">
                          {renderAgentIcon(ag.iconType, ag.avatar)}
                          <span>{ag.name}</span>
                        </td>
                        <td className="py-3.5 px-3">
                          <span className="inline-flex items-center gap-1.5 text-[12.5px]">
                            {renderStatusDot(ag.status)}
                            <span>{ag.status}</span>
                          </span>
                        </td>
                        <td className="py-3.5 px-3 font-mono text-[12.5px]">
                          {ag.modelConfig.primaryModel}
                        </td>
                        <td className="py-3.5 px-3 text-[var(--color-text-secondary)]">
                          {ag.runtime}
                        </td>
                        <td className="py-3.5 px-3 font-mono text-[12px] text-[var(--color-text-secondary)] tabular-nums">
                          {ag.updatedAt}
                        </td>
                        <td className="py-3.5 px-4 text-right">
                          <MoreHorizontal className="w-4 h-4 text-[var(--color-text-secondary)] inline" />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        ) : (
          /* Agent Detail & Configuration View */
          <div className="flex-1 flex flex-col min-h-0 overflow-hidden bg-[var(--color-surface)]">
            {/* Agent Top Header + 10 Tabs */}
            <div className="px-8 pt-6 pb-0 border-b border-[var(--color-border)] shrink-0">
              <div className="flex items-start justify-between gap-4">
                <div className="flex items-start gap-4">
                  {/* Clickable Agent Avatar */}
                  <div
                    onClick={() => setIsAvatarPickerOpen(true)}
                    className="w-13 h-13 rounded-full bg-[#ededef] border border-[var(--color-border)] shrink-0 overflow-hidden cursor-pointer hover:scale-105 active:scale-95 transition-all relative group flex items-center justify-center shadow-xs"
                    title="点击更换头像"
                  >
                    {currentAgent.avatar ? (
                      <img src={currentAgent.avatar} alt={currentAgent.name} className="w-full h-full object-cover" />
                    ) : (
                      renderAgentIcon(currentAgent.iconType)
                    )}
                    <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white rounded-full">
                      <Camera className="w-4 h-4" />
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center gap-2.5">
                      <h1 className="text-[28px] leading-[36px] font-semibold text-[var(--color-text)]">
                        {currentAgent.name}
                      </h1>
                      <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--color-success)] whitespace-nowrap">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        正常运行
                      </span>
                      <span className="text-[12px] text-[var(--color-text-secondary)] font-mono border-l border-[var(--color-border)] pl-2.5">
                        {currentAgent.roleType}
                      </span>
                    </div>
                    <p className="text-[13px] text-[var(--color-text-secondary)] mt-1">
                      {currentAgent.description}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    onClick={() => addToast('复制配置', `已复制 ${currentAgent.name} 的规范为 JSON`)}
                    className="h-9 px-3.5 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[13px] font-medium text-[var(--color-text)] flex items-center gap-1.5 cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>复制配置</span>
                  </button>
                  <button
                    onClick={() => addToast('测试发布', '已通过评测用例并部署至沙箱')}
                    className="h-9 px-4 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] text-[13px] font-medium hover:opacity-90 cursor-pointer"
                  >
                    发布新版本
                  </button>
                  <button
                    onClick={() => setIsCreateAgentOpen(true)}
                    title="更多操作"
                    className="h-9 w-9 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] flex items-center justify-center text-[var(--color-text-secondary)] cursor-pointer"
                  >
                    <MoreHorizontal className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Tabs Bar */}
              <div className="flex items-center gap-6 mt-5 overflow-x-auto text-[13.5px]">
                {AGENT_TABS.map((tab) => (
                  <button
                    key={tab.id}
                    onClick={() => setActiveAgentTab(tab.id)}
                    className={`pb-2.5 font-medium border-b-2 -mb-[1px] transition-colors cursor-pointer whitespace-nowrap ${
                      activeAgentTab === tab.id
                        ? 'border-[var(--color-text)] text-[var(--color-text)]'
                        : 'border-transparent text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Tab Content Body */}
            <div className="flex-1 overflow-y-auto">
              {/* TAB 1: OVERVIEW */}
              {activeAgentTab === 'overview' && (
                <div className="flex min-h-full">
                  <div className="flex-1 px-8 py-6 space-y-5 max-w-[780px]">
                    {/* Release Status Card */}
                    <div className="p-5 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)]">
                      <h3 className="text-[15px] font-semibold text-[var(--color-text)] mb-3.5">
                        版本发布状态
                      </h3>
                      <div className="flex items-center justify-between gap-6 flex-wrap">
                        <div className="flex items-start gap-3">
                          <div className="w-9 h-9 rounded-[8px] bg-[var(--color-bg)] border border-[var(--color-border)] flex items-center justify-center shrink-0">
                            <ClipboardList className="w-4 h-4 text-[var(--color-text-secondary)]" />
                          </div>
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="font-semibold text-[14px]">
                                草稿版本 {currentAgent.draftVersion}
                              </span>
                              <span className="px-2 py-0.5 rounded bg-[var(--color-warning-bg)] text-[11px] font-medium text-[var(--color-warning)]">
                                {currentAgent.unpublishedChanges} 项待发布改动
                              </span>
                            </div>
                            <p className="text-[12px] text-[var(--color-text-secondary)] mt-0.5">
                              已通过基准评测用例集验证
                            </p>
                          </div>
                        </div>

                        <div className="h-9 w-[1px] bg-[var(--color-border)] hidden md:block" />

                        <div className="flex items-start gap-3">
                          <div className="w-9 h-9 rounded-[8px] bg-[var(--color-bg)] border border-[var(--color-border)] flex items-center justify-center shrink-0">
                            <Layers className="w-4 h-4 text-[var(--color-text-secondary)]" />
                          </div>
                          <div>
                            <div className="font-semibold text-[14px]">
                              线上已发布 {currentAgent.currentVersion}
                            </div>
                            <p className="text-[12px] text-[var(--color-text-secondary)] mt-0.5">
                              生效于 2026-10-08 14:12
                            </p>
                          </div>
                        </div>

                        <button
                          onClick={() => setActiveAgentTab('versions')}
                          className="h-9 px-3.5 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[13px] font-medium flex items-center gap-1 cursor-pointer"
                        >
                          <span>查看版本明细</span>
                          <ChevronRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Identity & Responsibilities */}
                    <div className="p-5 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] space-y-3.5">
                      <h3 className="text-[15px] font-semibold text-[var(--color-text)]">
                        角色身份与协作职责
                      </h3>
                      <div className="grid grid-cols-4 gap-3">
                        {[
                          { label: '角色名称', val: currentAgent.name },
                          { label: '角色类型', val: currentAgent.roleType },
                          { label: '责任归属人', val: currentAgent.owner },
                          { label: '生效版本', val: currentAgent.currentVersion },
                        ].map((box) => (
                          <div
                            key={box.label}
                            className="p-3 rounded-[8px] bg-[var(--color-bg)] border border-[var(--color-border)]"
                          >
                            <div className="text-[11.5px] text-[var(--color-text-secondary)]">
                              {box.label}
                            </div>
                            <div className="font-semibold text-[13.5px] text-[var(--color-text)] mt-0.5">
                              {box.val}
                            </div>
                          </div>
                        ))}
                      </div>

                      <div className="space-y-2 text-[13px]">
                        <div className="flex items-center gap-4">
                          <span className="w-16 text-[var(--color-text-secondary)] shrink-0">
                            角色定位
                          </span>
                          <div className="flex-1 p-2.5 rounded-[8px] bg-[var(--color-bg)] border border-[var(--color-border)] text-[var(--color-text)]">
                            负责工程全局架构、接口协议编排、EventStore 事件源机制及技术可行性评估
                          </div>
                        </div>
                        <div className="flex items-center gap-4">
                          <span className="w-16 text-[var(--color-text-secondary)] shrink-0">
                            工作风格
                          </span>
                          <div className="flex-1 p-2.5 rounded-[8px] bg-[var(--color-bg)] border border-[var(--color-border)] text-[var(--color-text)]">
                            严谨稳健，优先考量系统可用性、接口向下兼容与高并发容灾能力
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Configuration Status 8-card Grid */}
                    <div className="p-5 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)]">
                      <h3 className="text-[15px] font-semibold text-[var(--color-text)] mb-3.5">
                        配置项就绪状态
                      </h3>
                      <div className="grid grid-cols-2 gap-3">
                        {[
                          { tab: 'instructions' as AgentTabId, title: '系统提示词', summary: '已配置角色与格式', ok: true },
                          { tab: 'permissions' as AgentTabId, title: '权限与红线', summary: '2 项敏感高危限制', ok: false },
                          { tab: 'model' as AgentTabId, title: '模型参数', summary: `${currentAgent.modelConfig.primaryModel} (主)`, ok: true },
                          { tab: 'collaboration' as AgentTabId, title: '协作拓扑', summary: '4 个上下游角色', ok: true },
                          { tab: 'tools' as AgentTabId, title: '工具链授权', summary: '5 项工具已连接', ok: false },
                          { tab: 'evaluation' as AgentTabId, title: '基准评测', summary: `用例通过率 ${currentAgent.passRate}`, ok: true },
                          { tab: 'knowledge' as AgentTabId, title: '知识库挂载', summary: '3 组工程知识索引', ok: true },
                          { tab: 'versions' as AgentTabId, title: '版本发布', summary: `草稿 ${currentAgent.draftVersion} 待发布`, ok: true },
                        ].map((item) => (
                          <button
                            key={item.tab}
                            onClick={() => setActiveAgentTab(item.tab)}
                            className="p-3 rounded-[10px] border border-[var(--color-border)] hover:bg-[var(--color-surface-hover)] flex items-center justify-between text-left transition-colors cursor-pointer"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="font-semibold text-[13.5px] text-[var(--color-text)] shrink-0">
                                {item.title}
                              </span>
                              {item.ok ? (
                                <CheckCircle2 className="w-3.5 h-3.5 text-[var(--color-success)] shrink-0" />
                              ) : (
                                <AlertTriangle className="w-3.5 h-3.5 text-[var(--color-warning)] shrink-0" />
                              )}
                              <span className="text-[12px] text-[var(--color-text-secondary)] truncate">
                                {item.summary}
                              </span>
                            </div>
                            <ChevronRight className="w-4 h-4 text-[var(--color-text-secondary)] shrink-0" />
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Safety Boundaries */}
                    <div className="p-5 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)]">
                      <h3 className="text-[15px] font-semibold text-[var(--color-text)] mb-3.5">
                        运行安全红线与边界
                      </h3>
                      <div className="grid grid-cols-4 gap-3">
                        <div className="p-3 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-bg)]">
                          <div className="flex items-center gap-1.5 font-semibold text-[12.5px] text-[var(--color-text)] mb-1">
                            <CheckCircle2 className="w-3.5 h-3.5 text-[var(--color-success)]" />
                            <span>文件读写</span>
                          </div>
                          <p className="text-[11.5px] text-[var(--color-text-secondary)]">
                            允许访问工程工作区源码
                          </p>
                        </div>
                        <div className="p-3 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-bg)]">
                          <div className="flex items-center gap-1.5 font-semibold text-[12.5px] text-[var(--color-text)] mb-1">
                            <CheckCircle2 className="w-3.5 h-3.5 text-[var(--color-success)]" />
                            <span>终端执行</span>
                          </div>
                          <p className="text-[11.5px] text-[var(--color-text-secondary)]">
                            限制安全命令白名单
                          </p>
                        </div>
                        <div className="p-3 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-bg)]">
                          <div className="flex items-center gap-1.5 font-semibold text-[12.5px] text-[var(--color-text)] mb-1">
                            <XCircle className="w-3.5 h-3.5 text-[var(--color-danger)]" />
                            <span>直推 main</span>
                          </div>
                          <p className="text-[11.5px] text-[var(--color-text-secondary)]">
                            禁止无审批推送到主分支
                          </p>
                        </div>
                        <div className="p-3 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-bg)]">
                          <div className="flex items-center gap-1.5 font-semibold text-[12.5px] text-[var(--color-text)] mb-1">
                            <AlertTriangle className="w-3.5 h-3.5 text-[var(--color-warning)]" />
                            <span>外网访问</span>
                          </div>
                          <p className="text-[11.5px] text-[var(--color-text-secondary)]">
                            仅限安全技术文档域名
                          </p>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Right Overview Sidebar */}
                  <aside className="w-[360px] shrink-0 border-l border-[var(--color-border)] bg-[var(--color-bg)] p-5 space-y-5">
                    <div className="p-4 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)]">
                      <div className="font-semibold text-[15px] text-[var(--color-text)] mb-3">
                        上下游协同拓扑
                      </div>
                      <div className="flex flex-col items-center space-y-2 text-[12.5px] py-2">
                        <div className="px-4 py-2 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-bg)] text-center">
                          <div className="font-semibold">产品经理</div>
                          <div className="text-[11px] text-[var(--color-text-secondary)]">
                            上游输入：需求 PRD 规格
                          </div>
                        </div>
                        <div className="text-[var(--color-text-secondary)]">↓</div>
                        <div className="px-5 py-2 rounded-[8px] border-2 border-[var(--color-text)] bg-[var(--color-surface)] font-semibold">
                          {currentAgent.name} (当前)
                        </div>
                        <div className="text-[var(--color-text-secondary)]">↓</div>
                        <div className="grid grid-cols-2 gap-2 w-full">
                          <div className="p-2 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-bg)] text-center">
                            <div className="font-semibold">前端研发</div>
                            <div className="text-[11px] text-[var(--color-text-secondary)]">
                              分发组件需求
                            </div>
                          </div>
                          <div className="p-2 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-bg)] text-center">
                            <div className="font-semibold">后端研发</div>
                            <div className="text-[11px] text-[var(--color-text-secondary)]">
                              分发接口服务
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Quick Test Playground Card */}
                    <div className="p-4 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] space-y-3">
                      <div className="flex items-center justify-between">
                        <div className="font-semibold text-[15px] text-[var(--color-text)] flex items-center gap-1.5">
                          <Zap className="w-4 h-4 text-amber-500 fill-amber-500" />
                          <span>即时效果评测沙箱</span>
                        </div>
                        {testStats && (
                          <div className="text-[11px] font-mono text-[var(--color-text-secondary)]">
                            {testStats.latency} · {testStats.tokens} tokens
                          </div>
                        )}
                      </div>

                      {/* Preset Chips */}
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {[
                          '微服务接口契约审计',
                          'EventStore 架构拆分',
                          '边界容灾降级规范',
                        ].map((promptChip) => (
                          <button
                            key={promptChip}
                            onClick={() => {
                              setQuickTestInput(promptChip);
                              handleRunAgentPromptTest(promptChip);
                            }}
                            className="px-2 py-0.5 rounded-[4px] border border-[var(--color-border)] bg-[var(--color-bg)] hover:bg-[var(--color-surface-hover)] text-[11px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] transition-colors cursor-pointer"
                          >
                            {promptChip}
                          </button>
                        ))}
                      </div>

                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={quickTestInput}
                          onChange={(e) => setQuickTestInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              handleRunAgentPromptTest();
                            }
                          }}
                          placeholder={`向 ${currentAgent.name} 提问测试...`}
                          className="flex-1 h-9 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-bg)] text-[13px] focus:outline-none"
                        />
                        <button
                          onClick={() => handleRunAgentPromptTest()}
                          disabled={isTestingAgent}
                          className="w-9 h-9 rounded-full bg-[var(--color-text)] text-[var(--color-surface)] flex items-center justify-center cursor-pointer hover:opacity-90 disabled:opacity-50 transition-opacity shrink-0"
                          title="运行评测测试"
                        >
                          {isTestingAgent ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Send className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>

                      <div className="text-[11.5px] text-[var(--color-text-secondary)] flex items-center justify-between">
                        <span>测试沙箱即时模拟响应:</span>
                        <div className="flex items-center gap-2">
                          {isTestingAgent && (
                            <span className="text-emerald-600 font-mono flex items-center gap-1 text-[11px]">
                              <Loader2 className="w-3 h-3 animate-spin" />
                              生成中...
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard.writeText(quickTestReply);
                              addToast('文案已复制', '已复制沙箱响应文本');
                            }}
                            className="inline-flex items-center gap-1 text-[11px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] transition-colors cursor-pointer"
                            title="复制测试文案"
                          >
                            <Copy className="w-3 h-3" />
                            <span>复制</span>
                          </button>
                        </div>
                      </div>

                      <div className="p-3 rounded-[8px] bg-[var(--color-bg)] border border-[var(--color-border)] text-[12.5px] max-h-[200px] overflow-y-auto">
                        <MarkdownView content={quickTestReply} showToggle={false} className="!p-0 border-0 shadow-none !bg-transparent" />
                      </div>

                      <div className="flex items-center gap-2 pt-1">
                        <button
                          onClick={() => createNewConversation('single', currentAgent.id)}
                          className="flex-1 h-9 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] text-[12.5px] font-medium flex items-center justify-center gap-1.5 cursor-pointer hover:opacity-90 transition-opacity"
                        >
                          <Play className="w-3.5 h-3.5" />
                          <span>发起正式会话</span>
                        </button>
                        <button
                          onClick={() => setActiveAgentTab('evaluation')}
                          className="flex-1 h-9 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12.5px] font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <BarChart2 className="w-3.5 h-3.5" />
                          <span>运行评测集</span>
                        </button>
                      </div>
                    </div>
                  </aside>
                </div>
              )}

              {/* TAB 2: BASIC SETTINGS */}
              {activeAgentTab === 'basic' && (
                <div className="px-8 py-6 max-w-[760px] space-y-6">
                  <div>
                    <h2 className="text-[20px] font-semibold text-[var(--color-text)]">基础配置</h2>
                    <p className="text-[13px] text-[var(--color-text-secondary)] mt-0.5">
                      定义智能体的基本识别信息、行为风格与工作规则
                    </p>
                  </div>

                  <div className="p-5 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] space-y-4">
                    <div className="font-semibold text-[14px]">角色名与简介</div>
                    <div className="grid grid-cols-[80px_1fr] items-center gap-4">
                      <label className="text-[13px] text-[var(--color-text-secondary)]">角色头像</label>
                      <div className="flex items-center gap-3">
                        <div
                          onClick={() => setIsAvatarPickerOpen(true)}
                          className="w-11 h-11 rounded-full bg-[#ededef] border border-[var(--color-border)] shrink-0 overflow-hidden cursor-pointer hover:scale-105 active:scale-95 transition-all relative group flex items-center justify-center shadow-xs"
                          title="点击更换头像"
                        >
                          {currentAgent.avatar ? (
                            <img src={currentAgent.avatar} alt={currentAgent.name} className="w-full h-full object-cover" />
                          ) : (
                            renderAgentIcon(currentAgent.iconType)
                          )}
                          <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white rounded-full">
                            <Camera className="w-3.5 h-3.5" />
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => setIsAvatarPickerOpen(true)}
                          className="h-8 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12.5px] font-medium text-[var(--color-text)] cursor-pointer"
                        >
                          更换头像
                        </button>
                      </div>
                    </div>
                    <div className="grid grid-cols-[80px_1fr] items-center gap-4">
                      <label className="text-[13px] text-[var(--color-text-secondary)]">名称</label>
                      <input
                        type="text"
                        value={currentAgent.name}
                        onChange={(e) =>
                          updateAgent(currentAgent.id, (prev) => ({ ...prev, name: e.target.value }))
                        }
                        className="h-9 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] text-[13.5px]"
                      />
                    </div>
                    <div className="grid grid-cols-[80px_1fr] items-start gap-4">
                      <label className="text-[13px] text-[var(--color-text-secondary)] pt-2">
                        职责描述
                      </label>
                      <textarea
                        rows={2}
                        value={currentAgent.description}
                        onChange={(e) =>
                          updateAgent(currentAgent.id, (prev) => ({
                            ...prev,
                            description: e.target.value,
                          }))
                        }
                        className="p-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] text-[13.5px]"
                      />
                    </div>
                    <div className="grid grid-cols-[80px_1fr] items-center gap-4">
                      <label className="text-[13px] text-[var(--color-text-secondary)]">
                        工作风格
                      </label>
                      <input
                        type="text"
                        value={currentAgent.workStyle}
                        onChange={(e) =>
                          updateAgent(currentAgent.id, (prev) => ({
                            ...prev,
                            workStyle: e.target.value,
                          }))
                        }
                        className="h-9 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] text-[13.5px]"
                      />
                    </div>
                  </div>

                  {/* Work Rules */}
                  <div className="p-5 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] space-y-3">
                    <div className="font-semibold text-[14px]">工作纪律与规范约束</div>
                    <div className="p-3.5 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-bg)] space-y-2 text-[13.5px]">
                      {currentAgent.basicRules.map((rule, idx) => (
                        <div key={idx} className="flex items-center justify-between">
                          <span>
                            {idx + 1}. {rule}
                          </span>
                        </div>
                      ))}
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={newRuleInput}
                        onChange={(e) => setNewRuleInput(e.target.value)}
                        placeholder="新增一条必须遵守的工程规则..."
                        className="flex-1 h-9 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] text-[13px]"
                      />
                      <button
                        onClick={() => {
                          if (!newRuleInput.trim()) return;
                          updateAgent(currentAgent.id, (prev) => ({
                            ...prev,
                            basicRules: [...prev.basicRules, newRuleInput.trim()],
                          }));
                          setNewRuleInput('');
                          addToast('已添加规则');
                        }}
                        className="h-9 px-3.5 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[13px] font-medium flex items-center gap-1 cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>添加规则</span>
                      </button>
                    </div>
                  </div>

                  {/* Scope */}
                  <div className="p-5 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] space-y-3">
                    <div className="font-semibold text-[14px]">角色作用域</div>
                    <div className="grid grid-cols-2 gap-4">
                      {(['全局项目', '限定模块'] as const).map((sc) => (
                        <button
                          key={sc}
                          onClick={() =>
                            updateAgent(currentAgent.id, (prev) => ({ ...prev, scope: sc }))
                          }
                          className={`p-3.5 rounded-[10px] border text-left flex items-start gap-2.5 cursor-pointer ${
                            currentAgent.scope === sc
                              ? 'border-[var(--color-text)] bg-[var(--color-bg)]'
                              : 'border-[var(--color-border)]'
                          }`}
                        >
                          <span
                            className={`w-4 h-4 rounded-full border flex items-center justify-center mt-0.5 ${
                              currentAgent.scope === sc
                                ? 'border-[var(--color-success)] bg-[var(--color-success)] text-white'
                                : 'border-[var(--color-text-secondary)]'
                            }`}
                          >
                            {currentAgent.scope === sc && (
                              <span className="w-1.5 h-1.5 rounded-full bg-white" />
                            )}
                          </span>
                          <div>
                            <div className="font-semibold text-[13.5px]">{sc}</div>
                            <div className="text-[12px] text-[var(--color-text-secondary)]">
                              {sc === '全局项目'
                                ? '允许跨仓库模块与全链路任务流协同'
                                : '仅限于分配的指定工作区与子目录'}
                            </div>
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 3: INSTRUCTIONS */}
              {activeAgentTab === 'instructions' && (
                <div className="px-8 py-6 max-w-[780px] space-y-5">
                  <div className="flex items-start justify-between">
                    <div>
                      <h2 className="text-[20px] font-semibold text-[var(--color-text)]">
                        系统提示词与执行规范
                      </h2>
                      <p className="text-[13px] text-[var(--color-text-secondary)] mt-0.5">
                        结构化配置智能体的系统级 Prompt，引导其角色定位与输出结构
                      </p>
                    </div>

                    {/* Segmented Edit vs Preview Switcher */}
                    <div className="flex items-center gap-1 p-1 rounded-[8px] bg-[var(--color-surface-muted)] border border-[var(--color-border)] text-[12px]">
                      <button
                        type="button"
                        onClick={() => setPromptPreviewMode('edit')}
                        className={`px-3 py-1 rounded-[6px] font-medium transition-colors cursor-pointer ${
                          promptPreviewMode === 'edit'
                            ? 'bg-[var(--color-surface)] text-[var(--color-text)] shadow-xs'
                            : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
                        }`}
                      >
                        编辑配置
                      </button>
                      <button
                        type="button"
                        onClick={() => setPromptPreviewMode('preview')}
                        className={`px-3 py-1 rounded-[6px] font-medium transition-colors cursor-pointer ${
                          promptPreviewMode === 'preview'
                            ? 'bg-[var(--color-surface)] text-[var(--color-text)] shadow-xs'
                            : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
                        }`}
                      >
                        Markdown 渲染预览
                      </button>
                    </div>
                  </div>

                  {/* Variables Helper Toolbar */}
                  <div className="p-3 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-bg)] flex items-center gap-2 flex-wrap text-[12px]">
                    <span className="text-[var(--color-text-secondary)] text-[11.5px]">可用动态上下文注入槽:</span>
                    {['{{user_request}}', '{{current_branch}}', '{{project_context}}', '{{git_diff}}', '{{rule_invariants}}'].map((v) => (
                      <button
                        key={v}
                        onClick={() => {
                          updateAgent(currentAgent.id, (prev) => ({
                            ...prev,
                            instructions: {
                              ...prev.instructions,
                              principles: `${prev.instructions.principles}\n- 注入参数: ${v}`,
                            },
                          }));
                          addToast('已插入变量槽', v);
                        }}
                        className="px-2 py-0.5 rounded-[6px] bg-[var(--color-surface)] border border-[var(--color-border)] font-mono text-[11px] text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] cursor-pointer"
                      >
                        {v}
                      </button>
                    ))}
                  </div>

                  {promptPreviewMode === 'preview' ? (
                    <div className="space-y-3">
                      <div className="text-[13px] font-semibold text-[var(--color-text)]">
                        运行时组装后的系统提示词渲染预览 (Markdown)
                      </div>
                      <MarkdownView
                        content={`### 1. 角色定位 (System Role)\n${currentAgent.instructions.role || '未配置'}\n\n### 2. 核心交付目标 (Core Objectives)\n${currentAgent.instructions.goal || '未配置'}\n\n### 3. 原则红线与规范约束 (Principles & Guardrails)\n${currentAgent.instructions.principles || '未配置'}\n\n### 4. 输出格式规约 (Output Specifications)\n${currentAgent.instructions.outputFormat || '未配置'}`}
                        maxHeight="420px"
                        showToggle={true}
                      />
                    </div>
                  ) : (
                    <div className="p-5 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] divide-y divide-[var(--color-border)]">
                      {[
                        {
                          key: 'role' as const,
                          label: '角色定位',
                          placeholder: '清晰阐明智能体专业背景与领域能力...',
                        },
                        {
                          key: 'goal' as const,
                          label: '核心目标',
                          placeholder: '明确该角色的首要交付指标与产出物...',
                        },
                        {
                          key: 'principles' as const,
                          label: '原则红线',
                          placeholder: '严禁违背的代码规范、安全禁令和行为红线...',
                        },
                        {
                          key: 'outputFormat' as const,
                          label: '输出格式',
                          placeholder: '要求使用 Markdown / Unified Diff / JSON 等结构格式...',
                        },
                      ].map((field) => {
                        const val = currentAgent.instructions[field.key];
                        return (
                          <div
                            key={field.key}
                            className="py-4 first:pt-0 last:pb-0 grid grid-cols-[110px_1fr] items-start gap-4"
                          >
                            <label className="text-[14px] font-semibold text-[var(--color-text)] pt-2">
                              {field.label}
                            </label>
                            <div className="relative">
                              <textarea
                                rows={3}
                                value={val}
                                placeholder={field.placeholder}
                                onChange={(e) =>
                                  updateAgent(currentAgent.id, (prev) => ({
                                    ...prev,
                                    unpublishedChanges: prev.unpublishedChanges + 1,
                                    instructions: {
                                      ...prev.instructions,
                                      [field.key]: e.target.value,
                                    },
                                  }))
                                }
                                className="w-full p-3 pb-6 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] text-[13.5px] text-[var(--color-text)] placeholder:text-[var(--color-text-secondary)] focus:outline-none focus:border-[var(--color-text)]"
                              />
                              <span className="absolute right-3 bottom-2.5 text-[11.5px] font-mono text-[var(--color-text-secondary)] tabular-nums">
                                {val.length} / 2000
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Bottom Auto-save & Actions Bar */}
                  <div className="flex items-center justify-between pt-2">
                    <div className="flex items-center gap-2 text-[12.5px] text-[var(--color-text-secondary)]">
                      <CheckCircle2 className="w-4 h-4 text-[var(--color-success)]" />
                      <span className="text-[var(--color-success)] font-medium">草稿已自动保存</span>
                      <span>1 秒前</span>
                    </div>
                    <div className="flex items-center gap-2.5">
                      <button
                        onClick={() => addToast('恢复线上版本', '已回退到 v2.3 正式版本')}
                        className="h-9 px-4 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[13px] font-medium text-[var(--color-text)] cursor-pointer"
                      >
                        回滚至线上版
                      </button>
                      <button
                        onClick={() => addToast('保存成功', '已更新至草稿版本 v2.4')}
                        className="h-9 px-4 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] text-[13px] font-medium hover:opacity-90 cursor-pointer"
                      >
                        保存草稿
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 4: MODEL */}
              {activeAgentTab === 'model' && (
                <div className="px-8 py-6 max-w-[780px] space-y-5">
                  <div>
                    <h2 className="text-[20px] font-semibold text-[var(--color-text)]">模型与参数</h2>
                    <p className="text-[13px] text-[var(--color-text-secondary)] mt-0.5">
                      选择底层大模型及推理温度、上下文窗口与自动故障降级方案
                    </p>
                  </div>

                  <div className="p-5 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] divide-y divide-[var(--color-border)]">
                    {/* Primary Model */}
                    <div className="py-3.5 first:pt-0 flex items-center justify-between gap-4">
                      <div>
                        <div className="font-semibold text-[14px] text-[var(--color-text)]">
                          主用基准模型
                        </div>
                        <div className="text-[12.5px] text-[var(--color-text-secondary)]">
                          首选用于处理复杂任务与代码生成的核心大模型
                        </div>
                      </div>
                      <CustomSelect
                        ariaLabel="主用模型"
                        size="md"
                        align="right"
                        className="w-48"
                        value={currentAgent.modelConfig.primaryModel}
                        options={[
                          { value: 'GPT-4o', label: 'GPT-4o' },
                          { value: 'DeepSeek-R1', label: 'DeepSeek-R1' },
                          { value: 'Claude 3.5 Sonnet', label: 'Claude 3.5 Sonnet' },
                          { value: 'GPT-4o-mini', label: 'GPT-4o-mini' },
                        ]}
                        onChange={(val) =>
                          updateAgent(currentAgent.id, (prev) => ({
                            ...prev,
                            modelConfig: { ...prev.modelConfig, primaryModel: val },
                          }))
                        }
                      />
                    </div>

                    {/* Fallback Model */}
                    <div className="py-3.5 flex items-center justify-between gap-4">
                      <div>
                        <div className="font-semibold text-[14px] text-[var(--color-text)]">
                          备用降级模型
                        </div>
                        <div className="text-[12.5px] text-[var(--color-text-secondary)]">
                          当主模型超时或遭遇服务中断时自动无缝接管
                        </div>
                      </div>
                      <CustomSelect
                        ariaLabel="备用模型"
                        size="md"
                        align="right"
                        className="w-48"
                        value={currentAgent.modelConfig.fallbackModel}
                        options={[
                          { value: '无备用', label: '无备用' },
                          { value: 'DeepSeek-V3', label: 'DeepSeek-V3' },
                          { value: 'GPT-4o-mini', label: 'GPT-4o-mini' },
                        ]}
                        onChange={(val) => {
                          if (val === currentAgent.modelConfig.primaryModel) {
                            addToast('冲突提醒', '降级模型不能与主模型相同', 'warning');
                            return;
                          }
                          updateAgent(currentAgent.id, (prev) => ({
                            ...prev,
                            modelConfig: { ...prev.modelConfig, fallbackModel: val },
                          }));
                        }}
                      />
                    </div>

                    {/* Reasoning Effort */}
                    <div className="py-3.5 flex items-center justify-between gap-4">
                      <div>
                        <div className="font-semibold text-[14px] text-[var(--color-text)]">
                          推理思考强度
                        </div>
                        <div className="text-[12.5px] text-[var(--color-text-secondary)]">
                          控制模型在输出前自我反思与思维链推导的深度
                        </div>
                      </div>
                      <CustomSelect
                        ariaLabel="思考强度"
                        size="md"
                        align="right"
                        className="w-48"
                        value={currentAgent.modelConfig.reasoningEffort}
                        options={[
                          { value: '低延时', label: '低延时 (适合简单指令)' },
                          { value: '中等', label: '中等 (标准研发任务)' },
                          { value: '深度思考', label: '深度思考 (高难度架构设计)' },
                        ]}
                        onChange={(val) =>
                          updateAgent(currentAgent.id, (prev) => ({
                            ...prev,
                            modelConfig: {
                              ...prev.modelConfig,
                              reasoningEffort: val as '低延时' | '中等' | '深度思考',
                            },
                          }))
                        }
                      />
                    </div>

                    {/* Context Length */}
                    <div className="py-3.5 flex items-center justify-between gap-4">
                      <div>
                        <div className="font-semibold text-[14px] text-[var(--color-text)]">
                          上下文窗口
                        </div>
                        <div className="text-[12.5px] text-[var(--color-text-secondary)]">
                          会话保留的历史 Token 规模容量
                        </div>
                      </div>
                      <CustomSelect
                        ariaLabel="上下文长度"
                        size="md"
                        align="right"
                        className="w-48"
                        value={currentAgent.modelConfig.contextWindow}
                        options={[
                          { value: '128K', label: '128K Tokens' },
                          { value: '64K', label: '64K Tokens' },
                          { value: '32K', label: '32K Tokens' },
                        ]}
                        onChange={(val) =>
                          updateAgent(currentAgent.id, (prev) => ({
                            ...prev,
                            modelConfig: {
                              ...prev.modelConfig,
                              contextWindow: val as '128K' | '64K' | '32K',
                            },
                          }))
                        }
                      />
                    </div>

                    {/* Temperature */}
                    <div className="py-3.5 last:pb-0 flex items-center justify-between gap-4">
                      <div>
                        <div className="font-semibold text-[14px] text-[var(--color-text)]">
                          采样温度 (Temperature)
                        </div>
                        <div className="text-[12.5px] text-[var(--color-text-secondary)]">
                          较低温度提高答案确定性与代码严格度，较高温度增加发散性
                        </div>
                      </div>
                      <div className="w-48 flex items-center gap-3">
                        <input
                          type="range"
                          min="0"
                          max="1"
                          step="0.1"
                          value={currentAgent.modelConfig.temperature}
                          onChange={(e) =>
                            updateAgent(currentAgent.id, (prev) => ({
                              ...prev,
                              modelConfig: {
                                ...prev.modelConfig,
                                temperature: parseFloat(e.target.value),
                              },
                            }))
                          }
                          className="flex-1 accent-[var(--color-text)] cursor-pointer"
                        />
                        <span className="font-mono text-[13px] tabular-nums w-7 text-right">
                          {currentAgent.modelConfig.temperature.toFixed(1)}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Failover Card */}
                  <div className="p-5 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] space-y-3">
                    <div className="font-semibold text-[14px] text-[var(--color-text)]">
                      高可用容灾保障
                    </div>
                    <div className="flex items-center justify-between">
                      <div>
                        <div className="font-medium text-[13.5px] text-[var(--color-text)]">
                          自动故障转移 (Failover)
                        </div>
                        <div className="text-[12.5px] text-[var(--color-text-secondary)]">
                          当接口返回 502/504 或频率限制时，自动切换至备选模型重试
                        </div>
                      </div>
                      <button
                        role="switch"
                        aria-checked={currentAgent.modelConfig.autoFallback}
                        onClick={() =>
                          updateAgent(currentAgent.id, (prev) => ({
                            ...prev,
                            modelConfig: {
                              ...prev.modelConfig,
                              autoFallback: !prev.modelConfig.autoFallback,
                            },
                          }))
                        }
                        className={`w-10 h-6 rounded-full p-0.5 transition-colors cursor-pointer ${
                          currentAgent.modelConfig.autoFallback
                            ? 'bg-[var(--color-text)]'
                            : 'bg-[var(--color-border)]'
                        }`}
                      >
                        <span
                          className={`block w-5 h-5 rounded-full bg-[var(--color-surface)] transition-transform ${
                            currentAgent.modelConfig.autoFallback
                              ? 'translate-x-4'
                              : 'translate-x-0'
                          }`}
                        />
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center justify-between pt-2">
                    <div className="flex items-center gap-2 text-[12.5px] text-[var(--color-text-secondary)]">
                      <CheckCircle2 className="w-4 h-4 text-[var(--color-success)]" />
                      <span className="text-[var(--color-success)] font-medium">配置已同步</span>
                      <span>1 秒前</span>
                    </div>
                    <div className="flex items-center gap-2.5">
                      <button
                        onClick={() => addToast('参数已重置')}
                        className="h-9 px-4 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[13px] font-medium cursor-pointer"
                      >
                        重置默认值
                      </button>
                      <button
                        onClick={() => addToast('参数已保存')}
                        className="h-9 px-4 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] text-[13px] font-medium hover:opacity-90 cursor-pointer"
                      >
                        保存参数
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 5: TOOLS */}
              {activeAgentTab === 'tools' && (
                <div className="px-8 py-6 max-w-[780px] space-y-5">
                  <div>
                    <h2 className="text-[20px] font-semibold text-[var(--color-text)]">
                      工具链与调用授权
                    </h2>
                    <p className="text-[13px] text-[var(--color-text-secondary)] mt-0.5">
                      控制智能体调用沙箱工具的权限等级（只读、按需确认、完全授权、高危审批）
                    </p>
                  </div>

                  <div className="relative">
                    <Search className="w-4 h-4 text-[var(--color-text-secondary)] absolute left-3.5 top-3 pointer-events-none" />
                    <input
                      type="text"
                      value={toolSearch}
                      onChange={(e) => setToolSearch(e.target.value)}
                      placeholder="搜索可用工具..."
                      className="w-full h-10 pl-10 pr-4 rounded-[8px] bg-[var(--color-bg)] border border-[var(--color-border)] text-[13px] focus:outline-none"
                    />
                  </div>

                  <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] divide-y divide-[var(--color-border)]">
                    {currentAgent.tools
                      .filter((t) => t.name.includes(toolSearch) || t.description.includes(toolSearch))
                      .map((tool) => (
                        <div
                          key={tool.id}
                          className="p-4 flex items-center justify-between gap-4"
                        >
                          <div className="flex items-center gap-3.5">
                            <div className="w-9 h-9 rounded-[8px] bg-[var(--color-bg)] border border-[var(--color-border)] flex items-center justify-center shrink-0">
                              {tool.name === '文件系统探测' && <Folder className="w-4 h-4" />}
                              {tool.name === '终端执行环境' && <Terminal className="w-4 h-4" />}
                              {tool.name === 'Git 版本控制' && <GitBranch className="w-4 h-4" />}
                              {tool.name === '浏览器外网访问' && <Globe className="w-4 h-4" />}
                              {tool.name === '任务看板总线' && <ClipboardList className="w-4 h-4" />}
                            </div>
                            <div>
                              <div className="font-semibold text-[14px] text-[var(--color-text)]">
                                {tool.name}
                              </div>
                              <div className="text-[12.5px] text-[var(--color-text-secondary)]">
                                {tool.description}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-4 shrink-0">
                            <span className="inline-flex items-center gap-1.5 text-[12.5px] text-[var(--color-text-secondary)]">
                              <span className="w-2 h-2 rounded-full bg-[var(--color-success)]" />
                              已连接
                            </span>
                            <CustomSelect
                              ariaLabel={`${tool.name} 授权等级`}
                              size="sm"
                              align="right"
                              className="w-28"
                              value={tool.permission}
                              options={[
                                { value: '只读授权', label: '只读授权' },
                                { value: '按需确认', label: '按需确认' },
                                { value: '完全授权', label: '完全授权' },
                                { value: '高危审批', label: '高危审批' },
                                { value: '已禁用', label: '已禁用' },
                              ]}
                              onChange={(val) => {
                                const newPerm = val as AgentToolConfig['permission'];
                                updateAgent(currentAgent.id, (prev) => ({
                                  ...prev,
                                  tools: prev.tools.map((pt) =>
                                    pt.id === tool.id ? { ...pt, permission: newPerm } : pt
                                  ),
                                }));
                                addToast('权限已更新', `${tool.name} 设为 ${newPerm}`);
                              }}
                            />
                          </div>
                        </div>
                      ))}
                  </div>

                  <div>
                    <button
                      onClick={() => navigateToEntity('settings', 'connectors')}
                      className="text-[13px] font-medium text-[var(--color-text)] hover:underline flex items-center gap-1.5 cursor-pointer"
                    >
                      <Link2 className="w-4 h-4" />
                      <span>配置更多外部连接器与沙箱扩展</span>
                    </button>
                  </div>
                </div>
              )}

              {/* TAB 6: KNOWLEDGE & MEMORY */}
              {activeAgentTab === 'knowledge' && (
                <div className="px-8 py-6 max-w-[780px] space-y-6">
                  <div>
                    <h2 className="text-[20px] font-semibold text-[var(--color-text)]">
                      工程知识库与记忆
                    </h2>
                    <p className="text-[13px] text-[var(--color-text-secondary)] mt-0.5">
                      管理智能体可检索的文档集、代码拓扑索引及长期跨会话记忆
                    </p>
                  </div>

                  {/* Knowledge Sources */}
                  <div className="space-y-3">
                    <h3 className="text-[15px] font-semibold text-[var(--color-text)]">
                      挂载知识源
                    </h3>
                    <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] divide-y divide-[var(--color-border)]">
                      {[
                        {
                          key: 'projectDocs' as const,
                          title: '项目文档与需求库',
                          desc: '包含 PRD、交互设计稿与业务规则说明',
                          icon: FileText,
                          options: ['全量文档', '核心文档', '限定目录'],
                        },
                        {
                          key: 'archSpecs' as const,
                          title: '系统架构设计规范',
                          desc: '数据库表结构定义、SSE/EventStore 协议规约',
                          icon: BookOpen,
                          options: ['架构专区', '全量规范', '无'],
                        },
                        {
                          key: 'codeIndex' as const,
                          title: '代码语义向量索引',
                          desc: '工程全仓 AST 语义切片与符号表索引',
                          icon: Code2,
                          options: ['核心仓库', 'src 目录', '无'],
                        },
                      ].map((kItem) => {
                        const Icon = kItem.icon;
                        const conf = currentAgent.knowledge[kItem.key];
                        return (
                          <div
                            key={kItem.key}
                            className="p-4 flex items-center justify-between gap-4"
                          >
                            <div className="flex items-center gap-3.5">
                              <div className="w-9 h-9 rounded-[8px] bg-[var(--color-bg)] border border-[var(--color-border)] flex items-center justify-center">
                                <Icon className="w-4 h-4" />
                              </div>
                              <div>
                                <div className="font-semibold text-[14px] text-[var(--color-text)]">
                                  {kItem.title}
                                </div>
                                <div className="text-[12.5px] text-[var(--color-text-secondary)]">
                                  {kItem.desc}
                                </div>
                              </div>
                            </div>

                            <div className="flex items-center gap-3">
                              <button
                                role="switch"
                                aria-checked={conf.enabled}
                                onClick={() =>
                                  updateAgent(currentAgent.id, (prev) => ({
                                    ...prev,
                                    knowledge: {
                                      ...prev.knowledge,
                                      [kItem.key]: { ...conf, enabled: !conf.enabled },
                                    },
                                  }))
                                }
                                className={`w-10 h-6 rounded-full p-0.5 transition-colors cursor-pointer ${
                                  conf.enabled ? 'bg-[var(--color-text)]' : 'bg-[var(--color-border)]'
                                }`}
                              >
                                <span
                                  className={`block w-5 h-5 rounded-full bg-[var(--color-surface)] transition-transform ${
                                    conf.enabled ? 'translate-x-4' : 'translate-x-0'
                                  }`}
                                />
                              </button>
                              <CustomSelect
                                ariaLabel={`${kItem.title} 检索范围`}
                                size="sm"
                                align="right"
                                className="w-28"
                                value={conf.scope}
                                options={kItem.options.map((op) => ({ value: op, label: op }))}
                                onChange={(val) =>
                                  updateAgent(currentAgent.id, (prev) => ({
                                    ...prev,
                                    knowledge: {
                                      ...prev.knowledge,
                                      [kItem.key]: { ...conf, scope: val },
                                    },
                                  }))
                                }
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Memory */}
                  <div className="space-y-3">
                    <h3 className="text-[15px] font-semibold text-[var(--color-text)]">长期记忆机制</h3>
                    <div className="p-4 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] flex items-center justify-between">
                      <div className="flex items-center gap-3.5">
                        <div className="w-9 h-9 rounded-[8px] bg-[var(--color-bg)] border border-[var(--color-border)] flex items-center justify-center">
                          <Database className="w-4 h-4" />
                        </div>
                        <div>
                          <div className="font-semibold text-[14px] text-[var(--color-text)]">
                            跨会话记忆保留
                          </div>
                          <div className="text-[12.5px] text-[var(--color-text-secondary)]">
                            记忆开发者的个性化架构偏好、常用库与已解决卡点
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-3">
                        <button
                          role="switch"
                          aria-checked={currentAgent.knowledge.memoryEnabled}
                          onClick={() =>
                            updateAgent(currentAgent.id, (prev) => ({
                              ...prev,
                              knowledge: {
                                ...prev.knowledge,
                                memoryEnabled: !prev.knowledge.memoryEnabled,
                              },
                            }))
                          }
                          className={`w-10 h-6 rounded-full p-0.5 transition-colors cursor-pointer ${
                            currentAgent.knowledge.memoryEnabled
                              ? 'bg-[var(--color-text)]'
                              : 'bg-[var(--color-border)]'
                          }`}
                        >
                          <span
                            className={`block w-5 h-5 rounded-full bg-[var(--color-surface)] transition-transform ${
                              currentAgent.knowledge.memoryEnabled
                                ? 'translate-x-4'
                                : 'translate-x-0'
                            }`}
                          />
                        </button>
                        <CustomSelect
                          ariaLabel="记忆保留周期"
                          size="sm"
                          align="right"
                          className="w-28"
                          value={currentAgent.knowledge.memoryRetention}
                          options={[
                            { value: '7天', label: '7天' },
                            { value: '30天', label: '30天' },
                            { value: '90天', label: '90天' },
                            { value: '永久保留', label: '永久保留' },
                          ]}
                          onChange={(val) =>
                            updateAgent(currentAgent.id, (prev) => ({
                              ...prev,
                              knowledge: {
                                ...prev.knowledge,
                                memoryRetention: val as '7天' | '30天' | '90天' | '永久保留',
                              },
                            }))
                          }
                        />
                      </div>
                    </div>

                    {!isRealDataMode && (
                      <div className="flex justify-end">
                        <button
                          data-testid="agents-clear-memory-btn"
                          onClick={() =>
                            setConfirmDialog({
                              type: 'clear_memory',
                              targetId: currentAgent.id,
                              title: `清空 ${currentAgent.name} 记忆数据`,
                            })
                          }
                          className="h-9 px-3.5 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[13px] font-medium text-[var(--color-text)] flex items-center gap-1.5 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>一键清空记忆缓存</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* TAB 7: PERMISSIONS */}
              {activeAgentTab === 'permissions' && (
                <div className="px-8 py-6 max-w-[780px] space-y-5">
                  <div>
                    <h2 className="text-[20px] font-semibold text-[var(--color-text)]">安全红线与权限策略</h2>
                    <p className="text-[13px] text-[var(--color-text-secondary)] mt-0.5">
                      定义工作区隔离与审批策略，防止越权写入、高危命令未审执行与无核验生产提交
                    </p>
                  </div>

                  <div className="p-5 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] divide-y divide-[var(--color-border)]">
                    {[
                      {
                        key: 'projectFiles' as const,
                        title: '工程文件操作',
                        desc: '限制可写入的代码仓库工作区目录（防误写）',
                        warn: false,
                        options: ['读写授权', '只读授权', '限定目录'],
                      },
                      {
                        key: 'terminalCommands' as const,
                        title: '终端命令执行',
                        desc: '允许自动放行或需高危审批的命令范围（进程可回收）',
                        warn: true,
                        options: ['安全命令白名单', '仅保留高危审批', '高危双人审批', '完全禁用'],
                      },
                      {
                        key: 'gitOperations' as const,
                        title: 'Git 仓库权限',
                        desc: '分支检出、提 PR 与合并操作边界',
                        warn: false,
                        options: ['禁止直接推送到 main', '允许全部分支', '只读拉取分支'],
                      },
                      {
                        key: 'browserAccess' as const,
                        title: '外网命令审批',
                        desc: '仅拦截可识别的外网命令并触发高危审批（不作 OS 层断网）',
                        warn: true,
                        options: ['限制安全技术域名', '高危命令审批放行', '禁止可识别外网命令'],
                      },
                      {
                        key: 'externalMessages' as const,
                        title: '外部通知推送',
                        desc: '向企业微信、钉钉或外部 Webhook 发起调用',
                        warn: false,
                        options: ['只读权限', '允许推送通知'],
                      },
                    ].map((perm) => (
                      <div
                        key={perm.key}
                        className="py-4 first:pt-0 last:pb-0 flex items-center justify-between gap-4"
                      >
                        <div>
                          <div className="font-semibold text-[14px] text-[var(--color-text)]">
                            {perm.title}
                          </div>
                          <div className="text-[12.5px] text-[var(--color-text-secondary)]">
                            {perm.desc}
                          </div>
                        </div>

                        <div className="flex items-center gap-2.5">
                          {perm.warn && (
                            <span className="w-2 h-2 rounded-full bg-[var(--color-warning)]" />
                          )}
                          <CustomSelect
                            ariaLabel={perm.title}
                            size="md"
                            align="right"
                            className="w-56"
                            value={currentAgent.permissions[perm.key]}
                            options={perm.options.map((o) => ({ value: o, label: o }))}
                            onChange={(val) => {
                              updateAgent(currentAgent.id, (prev) => ({
                                ...prev,
                                permissions: {
                                  ...prev.permissions,
                                  [perm.key]: val,
                                },
                              }));
                              addToast('红线策略已更新', `针对 ${perm.title} 的规则已生效`);
                            }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-[12.5px] text-[var(--color-text-secondary)]">
                      <Info className="w-4 h-4" />
                      <span>命中高危红线的可识别命令将触发审批或拦截，并记录审计日志</span>
                    </div>
                    <button
                      onClick={() =>
                        addToast(
                          '防护策略生效中',
                          '当前权限配置已对齐安全红线策略'
                        )
                      }
                      className="h-9 px-4 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[13px] font-medium cursor-pointer"
                    >
                      校验策略与进程回收
                    </button>
                  </div>
                </div>
              )}

              {/* TAB 8: COLLABORATION */}
              {activeAgentTab === 'collaboration' && (
                <div className="px-8 py-6 max-w-[780px] space-y-5">
                  <div>
                    <h2 className="text-[20px] font-semibold text-[var(--color-text)]">多智能体协同拓扑</h2>
                    <p className="text-[13px] text-[var(--color-text-secondary)] mt-0.5">
                      定义智能体在任务流中的上游依赖、下游分发与代码评审接力关系
                    </p>
                  </div>

                  {/* Visual Collaboration Graph Card */}
                  <div className="p-6 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)]">
                    <div className="mb-4">
                      <div className="font-semibold text-[14px] text-[var(--color-text)]">
                        协同任务流转链条
                      </div>
                      <div className="text-[12.5px] text-[var(--color-text-secondary)]">
                        基于研发阶段状态机，任务完成时将按拓扑自动流转
                      </div>
                    </div>

                    <div className="flex flex-col items-center py-2">
                      {/* Upstream */}
                      <div className="px-6 py-2.5 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] flex items-center gap-2 font-semibold text-[13.5px]">
                        <User className="w-4 h-4" />
                        <span>{currentAgent.collaboration.upstream}</span>
                      </div>
                      <div className="text-[11px] text-[var(--color-text-secondary)] mt-1">
                        上游输入（需求 PRD 终稿）
                      </div>
                      <div className="text-[var(--color-text-secondary)] my-1">↓</div>

                      {/* Current */}
                      <div className="px-8 py-2.5 rounded-[10px] bg-[#E8E9E4] dark:bg-[#262826] border border-[var(--color-border)] flex items-center gap-2 font-semibold text-[14px]">
                        <Layers className="w-4 h-4" />
                        <span>{currentAgent.name} (当前节点)</span>
                      </div>
                      <div className="text-[11px] text-[var(--color-text-secondary)] mt-1">
                        核心产出（架构图与接口规约）
                      </div>

                      {/* Split Branches */}
                      <div className="w-full max-w-[540px] grid grid-cols-4 gap-3 mt-4 pt-3 border-t border-[var(--color-border)]">
                        <div className="flex flex-col items-center">
                          <div className="w-full py-2 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] text-center font-semibold text-[13px]">
                            前端研发
                          </div>
                          <span className="text-[11px] text-[var(--color-text-secondary)] mt-1">
                            下游分发
                          </span>
                        </div>
                        <div className="flex flex-col items-center">
                          <div className="w-full py-2 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] text-center font-semibold text-[13px]">
                            后端研发
                          </div>
                          <span className="text-[11px] text-[var(--color-text-secondary)] mt-1">
                            下游分发
                          </span>
                        </div>
                        <div className="flex flex-col items-center">
                          <div className="w-full py-2 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] text-center font-semibold text-[13px]">
                            {currentAgent.collaboration.reviewer}
                          </div>
                          <span className="text-[11px] text-[var(--color-text-secondary)] mt-1">
                            代码评审人
                          </span>
                        </div>
                        <div className="flex flex-col items-center">
                          <div className="w-full py-2 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] text-center font-semibold text-[13px]">
                            {currentAgent.collaboration.handoff}
                          </div>
                          <span className="text-[11px] text-[var(--color-text-secondary)] mt-1">
                            终审交付流转
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Collaboration Rules Form */}
                  <div className="p-5 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] divide-y divide-[var(--color-border)]">
                    <div className="py-3.5 first:pt-0 flex items-center justify-between">
                      <div>
                        <div className="font-semibold text-[14px]">上游依赖角色</div>
                        <div className="text-[12.5px] text-[var(--color-text-secondary)]">
                          必须等待其输出物存证完毕后方可认领
                        </div>
                      </div>
                      <CustomSelect
                        ariaLabel="上游角色"
                        size="md"
                        align="right"
                        className="w-48"
                        value={currentAgent.collaboration.upstream}
                        options={[
                          { value: '产品经理', label: '产品经理' },
                          { value: '技术总监', label: '技术总监' },
                        ]}
                        onChange={(val) =>
                          updateAgent(currentAgent.id, (prev) => ({
                            ...prev,
                            collaboration: { ...prev.collaboration, upstream: val },
                          }))
                        }
                      />
                    </div>

                    <div className="py-3.5 flex items-center justify-between">
                      <div>
                        <div className="font-semibold text-[14px]">下游并行承接者</div>
                        <div className="text-[12.5px] text-[var(--color-text-secondary)]">
                          架构方案确立后自动触发并派发的责任智能体
                        </div>
                      </div>
                      <CustomSelect
                        ariaLabel="下游角色"
                        size="md"
                        align="right"
                        className="w-48"
                        defaultValue="前端研发 + 后端研发 (并行)"
                        options={[
                          { value: '前端研发 + 后端研发 (并行)', label: '前端研发 + 后端研发 (并行)' },
                          { value: '测试工程师 (串行)', label: '测试工程师 (串行)' },
                        ]}
                      />
                    </div>

                    <div className="py-3.5 last:pb-0 flex items-center justify-between">
                      <div>
                        <div className="font-semibold text-[14px]">指定代码评审人</div>
                        <div className="text-[12.5px] text-[var(--color-text-secondary)]">
                          产生 Unified Diff 补丁时必须通知复核的角色
                        </div>
                      </div>
                      <CustomSelect
                        ariaLabel="评审人"
                        size="md"
                        align="right"
                        className="w-48"
                        value={currentAgent.collaboration.reviewer}
                        options={[
                          { value: '技术总监', label: '技术总监' },
                          { value: '系统架构师', label: '系统架构师' },
                          { value: '安全专家', label: '安全专家' },
                        ]}
                        onChange={(val) =>
                          updateAgent(currentAgent.id, (prev) => ({
                            ...prev,
                            collaboration: { ...prev.collaboration, reviewer: val },
                          }))
                        }
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 9: EVALUATION */}
              {activeAgentTab === 'evaluation' && (
                <div className="px-8 py-6 max-w-[780px] space-y-5">
                  <div>
                    <h2 className="text-[20px] font-semibold text-[var(--color-text)]">基准自动化评测集</h2>
                    <p className="text-[13px] text-[var(--color-text-secondary)] mt-0.5">
                      综合通过率 {currentAgent.passRate}，共 12 项端到端用例，保障 {currentAgent.draftVersion} 版本发布质量
                    </p>
                  </div>

                  <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] overflow-hidden">
                    <table className="w-full text-left border-collapse text-[13.5px]">
                      <thead>
                        <tr className="border-b border-[var(--color-border)] bg-[var(--color-bg)] text-[12px] text-[var(--color-text-secondary)]">
                          <th className="py-3 px-5 font-medium">评测用例名称</th>
                          <th className="py-3 px-4 font-medium">执行状态</th>
                          <th className="py-3 px-4 font-medium">最后评测时间</th>
                          <th className="py-3 px-5 font-medium text-right">操作</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--color-border)]">
                        {currentAgent.evaluations.map((ev) => (
                          <tr key={ev.id} className="hover:bg-[var(--color-surface-hover)]">
                            <td className="py-4 px-5 font-semibold text-[var(--color-text)]">
                              {ev.name}
                            </td>
                            <td className="py-4 px-4">
                              <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[var(--color-success)]">
                                <CheckCircle2 className="w-4 h-4" />
                                {ev.status}
                              </span>
                            </td>
                            <td className="py-4 px-4 font-mono text-[12.5px] text-[var(--color-text-secondary)] tabular-nums">
                              {ev.lastRunAt}
                            </td>
                            <td className="py-4 px-5 text-right">
                              <button
                                onClick={() => runAgentEvaluation(currentAgent.id, ev.id)}
                                className="h-8 px-3.5 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12.5px] font-medium text-[var(--color-text)] cursor-pointer"
                              >
                                单项重测
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="flex items-center justify-between pt-2">
                    <div className="flex items-center gap-2 text-[12.5px] text-[var(--color-text-secondary)]">
                      <CheckCircle2 className="w-4 h-4 text-[var(--color-success)]" />
                      <span className="text-[var(--color-success)] font-medium">评测集全量通过</span>
                      <span>1 分钟前</span>
                    </div>
                    <button
                      onClick={() => runAgentEvaluation(currentAgent.id)}
                      className="h-9 px-4 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] text-[13px] font-medium hover:opacity-90 cursor-pointer"
                    >
                      重新运行全部评测
                    </button>
                  </div>
                </div>
              )}

              {/* TAB 10: VERSIONS */}
              {activeAgentTab === 'versions' && (
                <div className="px-8 py-6 max-w-[780px] space-y-5">
                  <div className="flex items-center justify-between">
                    <h2 className="text-[20px] font-semibold text-[var(--color-text)]">版本发布历史</h2>
                    {!isRealDataMode && (
                      <button
                        onClick={() =>
                          setConfirmDialog({
                            type: 'publish_workflow',
                            targetId: currentAgent.id,
                            title: `${currentAgent.name} ${currentAgent.draftVersion}`,
                            version: currentAgent.draftVersion,
                            changesCount: currentAgent.unpublishedChanges || 3,
                          })
                        }
                        className="h-9 px-4 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] text-[13px] font-medium hover:opacity-90 cursor-pointer"
                      >
                        发布当前草稿版本
                      </button>
                    )}
                  </div>

                  {/* Current Published vs Draft Summary Banner */}
                  <div className="p-5 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-bg)] grid grid-cols-2 divide-x divide-[var(--color-border)]">
                    <div className="pr-6">
                      <div className="text-[12px] text-[var(--color-text-secondary)] mb-1">
                        生产线上生效版本
                      </div>
                      <div className="flex items-center gap-2.5">
                        <span className="text-[24px] font-semibold font-mono text-[var(--color-text)]">
                          {currentAgent.currentVersion}
                        </span>
                        <span className="inline-flex items-center gap-1 text-[13px] font-medium text-[var(--color-success)]">
                          <CheckCircle2 className="w-4 h-4" />
                          稳定运行中
                        </span>
                      </div>
                    </div>
                    <div className="pl-6">
                      <div className="text-[12px] text-[var(--color-text-secondary)] mb-1">
                        待发布草稿版本
                      </div>
                      <div className="flex items-center gap-2.5">
                        <span className="text-[24px] font-semibold font-mono text-[var(--color-text)]">
                          {currentAgent.draftVersion}
                        </span>
                        <span className="text-[13px] text-[var(--color-text-secondary)]">
                          包含 {currentAgent.unpublishedChanges} 处配置改动
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Version Timeline */}
                  <div className="space-y-4 pt-2">
                    {currentAgent.versions.map((ver, idx) => (
                      <div
                        key={ver.version}
                        className="flex items-start gap-3.5 pb-4 border-b border-[var(--color-border)] last:border-b-0"
                      >
                        <div className="pt-1.5">
                          {ver.status === '已发布' ? (
                            <span className="w-3 h-3 rounded-full bg-[var(--color-success)] inline-block" />
                          ) : ver.status === '草稿' ? (
                            <span className="w-3 h-3 rounded-full border-2 border-[var(--color-text-secondary)] inline-block" />
                          ) : (
                            <span className="w-3 h-3 rounded-full bg-[var(--color-text-secondary)]/50 inline-block" />
                          )}
                        </div>

                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-[15px] font-mono text-[var(--color-text)]">
                              {ver.version}
                            </span>
                            <span
                              className={`text-[12.5px] font-medium ${
                                ver.status === '已发布'
                                  ? 'text-[var(--color-success)]'
                                  : 'text-[var(--color-text)]'
                              }`}
                            >
                              {ver.status === '已发布' ? '· 生产版本' : ver.status}
                            </span>
                          </div>
                          <div className="text-[12px] text-[var(--color-text-secondary)] font-mono mt-0.5">
                            {ver.updatedAt} · {ver.author}
                          </div>
                          <p className="text-[13.5px] text-[var(--color-text)] mt-1.5">
                            {ver.summary}
                          </p>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            onClick={() =>
                              setDiffModalVersion({
                                version: ver.version,
                                diff: ver.diffPreview,
                              })
                            }
                            className="h-8 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12.5px] font-medium cursor-pointer"
                          >
                            查看变更对比
                          </button>
                          {idx > 1 && (
                            <button
                              onClick={() =>
                                addToast(`已回滚至 ${ver.version} 基础版本`, '草稿内容已覆盖')
                              }
                              className="h-8 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12.5px] font-medium cursor-pointer"
                            >
                              回滚此版
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Version Diff Modal */}
      {diffModalVersion && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-6">
          <div className="w-full max-w-[600px] rounded-[14px] border border-[var(--color-border)] bg-[var(--color-surface)] p-6 shadow-xl">
            <div className="flex items-center justify-between pb-3 border-b border-[var(--color-border)]">
              <h3 className="text-[17px] font-semibold">
                {currentAgent.name} · {diffModalVersion.version} 变更对比
              </h3>
              <button
                onClick={() => setDiffModalVersion(null)}
                className="text-[var(--color-text-secondary)] hover:text-[var(--color-text)] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <pre className="my-4 p-4 rounded-[10px] bg-[var(--color-bg)] border border-[var(--color-border)] font-mono text-[12.5px] leading-[22px] whitespace-pre-wrap">
              {diffModalVersion.diff}
            </pre>

            <div className="flex justify-end">
              <button
                onClick={() => setDiffModalVersion(null)}
                className="px-4 py-2 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] text-[13px] font-medium cursor-pointer"
              >
                关闭
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Avatar Picker Modal */}
      <AvatarPickerModal
        isOpen={isAvatarPickerOpen}
        onClose={() => setIsAvatarPickerOpen(false)}
        onSelect={(newAvatar) => {
          updateAgent(currentAgent.id, (prev) => ({ ...prev, avatar: newAvatar }));
          addToast('头像已更新', `已为 ${currentAgent.name} 设置新头像`);
        }}
        currentAvatar={currentAgent.avatar}
      />
    </div>
  );
};
