import React, { useState, useEffect } from 'react';
import {
  Mail,
  Lock,
  User as UserIcon,
  Shield,
  ArrowRight,
  Eye,
  EyeOff,
  GitBranch,
  FolderGit2,
  Hash,
  Users,
  ArrowLeft,
} from 'lucide-react';
import { useUiStore } from '../../stores';
import { CustomSelect } from '../common/CustomSelect';
import { BrandLogo } from '../common/BrandLogo';
import { generateNotionistAvatar } from '../../utils/avatarGenerator';
import logoHorizontalUrl from '../../assets/brand/logo-horizontal-96.png';

import { validatePasswordSpec } from '../../utils/soloCompanyHelpers';

interface AuthModalProps {
  isStandalone?: boolean;
}

interface AiTeamTemplatePreset {
  id: string;
  templateName: string;
  founderName: string;
  email: string;
  avatar: string;
  agentsSummary: string;
  tag: string;
}

const AI_TEAM_TEMPLATES: AiTeamTemplatePreset[] = [
  {
    id: 'tpl-fullstack',
    templateName: '全栈产品研发 AI 团队',
    founderName: '独立开发者 · 陈默',
    email: 'founder@nexus-agent.dev',
    avatar: generateNotionistAvatar('bearded-architect-20'),
    agentsSummary: '内置：总管 Router + 架构师 + 全栈研发 + 自动化测试 (4 名 AI 成员)',
    tag: '研发模板',
  },
  {
    id: 'tpl-growth',
    templateName: '内容增长与新媒体 AI 团队',
    founderName: '品牌主理人 · 林夕',
    email: 'growth@nexus-agent.dev',
    avatar: generateNotionistAvatar('scientist-chic-5'),
    agentsSummary: '内置：总管 Router + 选题策划 + 视觉文案 + 渠道投放复盘 (无代码仓库依赖)',
    tag: '增长模板',
  },
  {
    id: 'tpl-bizops',
    templateName: '商业分析与自动化运营团队',
    founderName: '一人公司主理人 · 周航',
    email: 'ops@nexus-agent.dev',
    avatar: generateNotionistAvatar('hoodie-coder-7'),
    agentsSummary: '内置：总管 Router + 竞品情报 + 客户成功 + 成本预算审计',
    tag: '运营模板',
  },
];

export const NexusLogo: React.FC<{ className?: string }> = ({
  className = 'h-8 sm:h-9 w-auto object-contain select-none',
}) => (
  <img
    src={logoHorizontalUrl}
    alt="NexusAgent 枢联智元"
    loading="eager"
    decoding="sync"
    className={className}
    draggable={false}
  />
);

const AgentWorkspaceShowcase: React.FC = () => {
  const [activeChannel, setActiveChannel] = useState<'all' | 'meeting' | 'collab'>('all');
  const [activeTab, setActiveTab] = useState<'diff' | 'topology'>('diff');
  const [activeStep, setActiveStep] = useState(2);

  useEffect(() => {
    const timer = setInterval(() => {
      setActiveStep((prev) => (prev >= 3 ? 1 : prev + 1));
    }, 3600);
    return () => clearInterval(timer);
  }, []);

  const channelConfigs = {
    all: {
      name: 'all',
      badge: '公开 · Space 主频道',
      topic: '全员任务分发、需求对齐与多智能体架构评审',
      prompt:
        '@Arch-Agent @Sec-Auditor 评估 OAuth2 令牌轮换与 PKCE 改造方案，并同步更新 core-gateway 仓库的鉴权中间件。',
      agentName: 'Arch-Agent',
      agentRole: '系统架构师',
      reply:
        '已完成 PKCE 状态机与 Refresh Token 旋转策略校验，正在向 @Backend-Dev 下发网关层补丁并在沙箱运行回归测试。',
    },
    meeting: {
      name: '架构评审会议',
      badge: '公开 · 会议频道',
      topic: '对齐微服务拆分边界与接口契约，达成一致后转入协同研发',
      prompt:
        '请各位 Agent 先对齐 v2.4 会话网关的限流阈值与错误码契约，确认无异议后输出最终 ADR 决议文档。',
      agentName: 'Sec-Auditor',
      agentRole: '安全审计专家',
      reply:
        '已核对 429 退避策略与幂等键签名规范，建议将滑动窗口设置为 60s / 1200 req，已同步至会议纪要。',
    },
    collab: {
      name: '网关协同研发',
      badge: '私有 · 协同频道',
      topic: '聚焦 nexus-core 仓库网关分支的实时结对编程与单测联调',
      prompt:
        '执行 auth_session_guard.ts 的并发竞态修复，确保 Redis 分布式锁在超时场景下安全释放。',
      agentName: 'Backend-Dev',
      agentRole: '核心研发智能体',
      reply:
        '已提交 Lua 原子解锁脚本与 14 组高并发边界测试，沙箱集成验证全部通过，耗时 310ms。',
    },
  };

  const currentChannel = channelConfigs[activeChannel];

  const steps = [
    {
      id: 1,
      agent: 'Arch-Agent',
      role: '架构对齐',
      task: '解析频道上下文与 Codex 仓库依赖图谱',
      time: '120ms',
    },
    {
      id: 2,
      agent: 'Sec-Auditor',
      role: '安全契约',
      task: '校验零信任令牌轮换与边界参数策略',
      time: '240ms',
    },
    {
      id: 3,
      agent: 'Backend-Dev',
      role: '代码变更',
      task: '生成 Patch 并在防误写工作区通过 14 项单测',
      time: '310ms',
    },
  ];

  return (
    <div className="w-full rounded-[22px] bg-[var(--color-surface)] p-2.5 sm:p-3 shadow-[inset_0_0_0_1px_var(--color-border),0_20px_48px_rgba(15,18,15,0.06)]">
      <div className="rounded-[15px] bg-[var(--color-panel)] shadow-[inset_0_0_0_1px_var(--color-border)] overflow-hidden">
        {/* Top bar matching NexusAgent Workbench */}
        <div className="px-4 py-2.5 bg-[var(--color-surface)] border-b border-[var(--color-border)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <BrandLogo theme="light" size={22} className="w-5.5 h-5.5" />
            <span className="text-[13px] font-semibold text-[var(--color-text)] truncate">
              NexusAgent 多角色协同空间
            </span>
            <span className="text-[10.5px] px-1.5 py-0.2 rounded-[4px] bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] font-medium shrink-0">
              Space
            </span>
          </div>

          {/* Codex Repo Pill */}
          <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-[7px] bg-[var(--color-panel)] shadow-[inset_0_0_0_1px_var(--color-border)] text-[11.5px] text-[var(--color-text-secondary)] font-mono shrink-0">
            <FolderGit2 className="w-3.5 h-3.5 text-[var(--color-text)]" />
            <span>nexus-org/core-gateway</span>
            <span className="text-[var(--color-border-strong)]">/</span>
            <GitBranch className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            <span className="text-[var(--color-text)] font-medium">feat/oauth-pkce</span>
          </div>
        </div>

        {/* Interactive Channel Bar */}
        <div className="px-4 py-2 bg-[var(--color-panel)] border-b border-[var(--color-border)] flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5">
            {(
              [
                { id: 'all', label: 'all' },
                { id: 'meeting', label: '架构评审会议' },
                { id: 'collab', label: '网关协同研发' },
              ] as const
            ).map((ch) => {
              const isSelected = activeChannel === ch.id;
              return (
                <button
                  key={ch.id}
                  type="button"
                  onClick={() => setActiveChannel(ch.id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-[7px] text-[12px] font-medium transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-[var(--color-surface)] text-[var(--color-text)] font-semibold shadow-[inset_0_0_0_1px_var(--color-border)]'
                      : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text)]'
                  }`}
                >
                  <Hash className="w-3 h-3 opacity-70" />
                  <span>{ch.label}</span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-1 rounded-[7px] bg-[var(--color-surface-muted)] p-0.5">
            <button
              type="button"
              onClick={() => setActiveTab('diff')}
              className={`px-2.5 py-0.5 rounded-[5px] text-[11.5px] font-medium transition-colors cursor-pointer ${
                activeTab === 'diff'
                  ? 'bg-[var(--color-surface)] text-[var(--color-text)] font-semibold'
                  : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
              }`}
            >
              代码演进
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('topology')}
              className={`px-2.5 py-0.5 rounded-[5px] text-[11.5px] font-medium transition-colors cursor-pointer ${
                activeTab === 'topology'
                  ? 'bg-[var(--color-surface)] text-[var(--color-text)] font-semibold'
                  : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
              }`}
            >
              协同拓扑
            </button>
          </div>
        </div>

        {/* Workspace Body */}
        <div className="p-3.5 space-y-2.5">
          {/* Channel Context Banner */}
          <div className="px-3.5 py-2 rounded-[9px] bg-[var(--color-surface)] shadow-[inset_0_0_0_1px_var(--color-border)] flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-[12px] font-semibold text-[var(--color-text)]">
                  #{currentChannel.name}
                </span>
                <span className="text-[10.5px] px-1.5 py-0.2 rounded-[4px] bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)]">
                  {currentChannel.badge}
                </span>
              </div>
              <p className="text-[11.5px] text-[var(--color-text-secondary)] truncate mt-0.5">
                {currentChannel.topic}
              </p>
            </div>
            <div className="flex items-center -space-x-1 shrink-0">
              <span className="w-6 h-6 rounded-full bg-[var(--color-surface-muted)] text-[10.5px] font-semibold text-[var(--color-text)] flex items-center justify-center ring-2 ring-[var(--color-surface)]">
                A
              </span>
              <span className="w-6 h-6 rounded-full bg-[var(--color-surface-muted)] text-[10.5px] font-semibold text-[var(--color-text)] flex items-center justify-center ring-2 ring-[var(--color-surface)]">
                S
              </span>
              <span className="w-6 h-6 rounded-full bg-[var(--color-surface-muted)] text-[10.5px] font-semibold text-[var(--color-text)] flex items-center justify-center ring-2 ring-[var(--color-surface)]">
                B
              </span>
            </div>
          </div>

          {/* Human Directive & Agent Response */}
          <div className="space-y-2">
            <div className="p-3 rounded-[11px] bg-[var(--color-surface)] shadow-[inset_0_0_0_1px_var(--color-border)]">
              <div className="flex items-center justify-between mb-1">
                <span className="text-[12px] font-semibold text-[var(--color-text)]">
                  研发指令 · 人类架构师
                </span>
                <span className="text-[11px] text-[var(--color-text-muted)] font-mono">
                  刚刚
                </span>
              </div>
              <p className="text-[12.5px] text-[var(--color-text-secondary)] leading-snug">
                {currentChannel.prompt}
              </p>
            </div>

            <div className="p-3 rounded-[11px] bg-[var(--color-surface)] shadow-[inset_0_0_0_1px_var(--color-border)]">
              <div className="flex items-center justify-between mb-1">
                <div className="flex items-center gap-1.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                  <span className="text-[12px] font-semibold text-[var(--color-text)]">
                    {currentChannel.agentName}
                  </span>
                  <span className="text-[11px] text-[var(--color-text-muted)]">
                    {currentChannel.agentRole}
                  </span>
                </div>
                <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">
                  已同步至 Codex 分支
                </span>
              </div>
              <p className="text-[12.5px] text-[var(--color-text-secondary)] leading-snug">
                {currentChannel.reply}
              </p>
            </div>
          </div>

          {/* Bottom Live Panel: Code Diff or Agent Topology */}
          {activeTab === 'diff' ? (
            <div className="rounded-[11px] bg-[var(--color-surface)] shadow-[inset_0_0_0_1px_var(--color-border)] overflow-hidden">
              <div className="px-3 py-1.5 bg-[var(--color-surface-muted)]/60 border-b border-[var(--color-border)] flex items-center justify-between text-[11.5px] font-mono">
                <span className="text-[var(--color-text)] font-medium truncate">
                  src/gateway/auth_session_guard.ts
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="text-emerald-600 dark:text-emerald-400 font-semibold">+18</span>
                  <span className="text-rose-500 font-semibold">-3</span>
                </div>
              </div>
              <div className="p-2.5 font-mono text-[11.5px] leading-[1.65] space-y-1 text-[var(--color-text-secondary)]">
                <div className="px-2 py-0.5 rounded-[4px] bg-rose-500/8 text-rose-600 dark:text-rose-400">
                  - const token = await sessionStore.get(req.sessionId);
                </div>
                <div className="px-2 py-0.5 rounded-[4px] bg-emerald-500/10 text-emerald-700 dark:text-emerald-300">
                  + const token = await pkceVerifier.rotateAndVerify(req.sessionId, req.codeVerifier);
                </div>
                <div className="px-2 py-0.5 rounded-[4px] bg-emerald-500/10 text-emerald-700 dark:text-emerald-300">
                  + await auditTrail.recordChannelSync(req.channelId, token.fingerprint);
                </div>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-3 gap-2">
              {steps.map((step) => {
                const isDone = activeStep >= step.id;
                return (
                  <button
                    key={step.id}
                    type="button"
                    onClick={() => setActiveStep(step.id)}
                    className={`p-2.5 rounded-[10px] text-left transition-colors cursor-pointer ${
                      isDone
                        ? 'bg-[var(--color-surface)] shadow-[inset_0_0_0_1px_var(--color-border-strong)]'
                        : 'bg-[var(--color-surface)]/60 shadow-[inset_0_0_0_1px_var(--color-border)] opacity-75'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-[11.5px] font-semibold text-[var(--color-text)]">
                        {step.agent}
                      </span>
                      <span className="text-[10px] font-mono text-emerald-600 dark:text-emerald-400">
                        {step.time}
                      </span>
                    </div>
                    <div className="text-[11px] text-[var(--color-text-secondary)] line-clamp-2 leading-snug">
                      {step.task}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export const AuthModal: React.FC<AuthModalProps> = ({ isStandalone = false }) => {
  const {
    isAuthModalOpen,
    setIsAuthModalOpen,
    authModalMode,
    setAuthModalMode,
    currentUser,
    setUserAvatar,
    login,
    register,
    addToast,
  } = useUiStore((s) => ({
    isAuthModalOpen: s.isAuthModalOpen,
    setIsAuthModalOpen: s.setIsAuthModalOpen,
    authModalMode: s.authModalMode,
    setAuthModalMode: s.setAuthModalMode,
    currentUser: s.currentUser,
    setUserAvatar: s.setUserAvatar,
    login: s.login,
    register: s.register,
    addToast: s.addToast,
  }));

  const [email, setEmail] = useState('founder@nexus-agent.dev');
  const [password, setPassword] = useState('••••••••••••');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [name, setName] = useState('');
  const [agreeTerms, setAgreeTerms] = useState(true);
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('tpl-fullstack');

  if (!isStandalone && !isAuthModalOpen) return null;

  const mode = authModalMode;
  const setMode = setAuthModalMode;
  const canClose = currentUser.isLoggedIn;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password.trim()) {
      addToast('请填写完整的邮箱与密码信息', '邮箱与安全密码均不能为空', 'warning');
      return;
    }

    if (mode === 'register') {
      if (!name.trim()) {
        addToast('请输入您的称呼或主理人名称', '创建你的 AI 团队需填写主理人名称', 'warning');
        return;
      }
      const pwdCheck = validatePasswordSpec(password);
      if (!pwdCheck.valid) {
        addToast(pwdCheck.error || '密码长度需在 8 到 32 位字符之间', '严格对齐后端 SPEC 8~32 位校验规则', 'warning');
        return;
      }
      if (password !== confirmPassword) {
        addToast('两次输入的密码不一致', '请重新核对确认密码', 'warning');
        return;
      }
      if (!agreeTerms) {
        addToast('请先同意服务条款', '需勾选同意服务条款与高危审批安全规范', 'warning');
        return;
      }

      setIsSubmitting(true);
      setTimeout(() => {
        setIsSubmitting(false);
        register({
          email: email.trim(),
          name: name.trim(),
          password,
          role: '主理人 (Founder)',
        });
      }, 220);
    } else {
      const matchedTpl = AI_TEAM_TEMPLATES.find(
        (tpl) => tpl.email.toLowerCase() === email.trim().toLowerCase()
      );
      setIsSubmitting(true);
      setTimeout(() => {
        setIsSubmitting(false);
        if (matchedTpl) {
          setUserAvatar(matchedTpl.avatar);
          login(matchedTpl.email, matchedTpl.founderName, '主理人 (Founder)', matchedTpl.templateName);
        } else {
          const prefix = email.split('@')[0] || '一人公司主理人';
          login(email.trim(), prefix, '主理人 (Founder)', '全栈产品研发 AI 团队');
        }
      }, 220);
    }
  };

  const handleQuickTemplateLogin = (tpl: AiTeamTemplatePreset) => {
    setSelectedTemplateId(tpl.id);
    setEmail(tpl.email);
    setPassword('••••••••••••');
    setUserAvatar(tpl.avatar);
    login(tpl.email, tpl.founderName, '主理人 (Founder)', tpl.templateName);
  };

  const handleOAuthLogin = (provider: 'GitHub' | 'Google') => {
    login(
      `founder.${provider.toLowerCase()}@nexus-agent.dev`,
      `${provider} 创作者`,
      '主理人 (Founder)',
      '全栈产品研发 AI 团队'
    );
  };

  return (
    <div className="fixed inset-0 z-50 min-h-screen w-full overflow-y-auto bg-[var(--color-bg)] text-[var(--color-text)] select-none flex flex-col justify-between font-sans antialiased">
      {/* Top Navigation Bar - Preserves header > div > div (CSS selector 2) */}
      <header className="w-full max-w-[1620px] 2xl:max-w-[1720px] mx-auto px-6 sm:px-10 lg:px-12 xl:px-16 pt-4 pb-1.5 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-3.5">
          <div className="flex items-center">
            <NexusLogo className="h-8.5 sm:h-9.5 w-auto object-contain select-none" />
          </div>
          <span className="hidden sm:inline-flex items-center px-2.5 py-1 rounded-[6px] bg-[var(--color-surface-muted)] text-[12px] font-medium text-[var(--color-text-secondary)]">
            一人公司 · 你的专属 AI 团队工作台
          </span>
        </div>

        <div className="flex items-center gap-3">
          <div className="hidden md:flex items-center gap-2 px-3.5 py-1.5 rounded-[8px] bg-[var(--color-surface)] shadow-[inset_0_0_0_1px_var(--color-border)] text-[12px] text-[var(--color-text-secondary)]">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
            <span>总管 Router 就绪 · 成本预算实时可控</span>
          </div>
          {canClose && (
            <button
              type="button"
              onClick={() => setIsAuthModalOpen(false)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-[8px] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12.5px] font-medium text-[var(--color-text)] shadow-[inset_0_0_0_1px_var(--color-border)] transition-colors cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5 text-[var(--color-text-secondary)]" />
              <span>返回工作台</span>
            </button>
          )}
        </div>
      </header>

      {/* Main Content Split Layout - Preserves main > div:nth-of-type(1) and main > div:nth-of-type(2) > div:nth-of-type(1) (CSS selector 1) */}
      <main className="w-full max-w-[1620px] 2xl:max-w-[1720px] mx-auto px-6 sm:px-10 lg:px-12 xl:px-16 py-2 lg:py-2.5 flex-1 grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 xl:gap-14 items-center">
        {/* Left Column: Brand Value & Interactive Workbench Preview (CSS selector 2) */}
        <div className="lg:col-span-7 flex flex-col justify-center space-y-3">
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-2 px-3 py-0.5 rounded-[7px] bg-[var(--color-surface)] shadow-[inset_0_0_0_1px_var(--color-border)]">
              <span className="w-1.5 h-1.5 rounded-full bg-blue-600" />
              <span className="text-[12px] font-medium text-[var(--color-text-secondary)]">
                今日决策收件箱 · 总管 Router 自动派发 · 研发与业务项目双栖
              </span>
            </div>

            <h1 className="text-[26px] sm:text-[30px] lg:text-[34px] xl:text-[36px] font-semibold tracking-tight text-[var(--color-text)] leading-[1.2]">
              一人即团队，调度
              <span className="block text-[var(--color-text-secondary)] font-normal mt-0.5">
                你的专属 AI 团队全天候自主协同交付
              </span>
            </h1>

            <p className="text-[13px] sm:text-[13.5px] xl:text-[14px] text-[var(--color-text-secondary)] leading-relaxed max-w-[760px]">
              在这家一人公司里，你是唯一的决策者，所有的架构、研发、增长策划与测试都是你的 AI 成员。平时直接向「总管」交代目标，需要拍板时在「收件箱」一键审批。
            </p>
          </div>

          {/* Interactive Workbench Preview matching current system UI */}
          <AgentWorkspaceShowcase />

          {/* Bottom Capability Highlights */}
          <div className="grid grid-cols-3 gap-2.5 pt-0.5">
            <div className="p-2.5 rounded-[11px] bg-[var(--color-surface)] shadow-[inset_0_0_0_1px_var(--color-border)]">
              <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--color-text)]">
                <Hash className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                <span>今日待办决策收件箱</span>
              </div>
              <p className="text-[11px] text-[var(--color-text-secondary)] mt-0.5 leading-snug">
                聚合待审批、待干预运行与阻塞任务，登录后第一眼拍板
              </p>
            </div>
            <div className="p-2.5 rounded-[11px] bg-[var(--color-surface)] shadow-[inset_0_0_0_1px_var(--color-border)]">
              <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--color-text)]">
                <FolderGit2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span>总管 Router 默认委派</span>
              </div>
              <p className="text-[11px] text-[var(--color-text-secondary)] mt-0.5 leading-snug">
                你只说目标，总管自动估算成本并拆解派发给各 AI 成员
              </p>
            </div>
            <div className="p-2.5 rounded-[11px] bg-[var(--color-surface)] shadow-[inset_0_0_0_1px_var(--color-border)]">
              <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--color-text)]">
                <Users className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                <span>研发与业务项目解耦</span>
              </div>
              <p className="text-[11px] text-[var(--color-text-secondary)] mt-0.5 leading-snug">
                研发项目直连代码仓库，非研发业务项目无需绑定 Git
              </p>
            </div>
          </div>
        </div>

        {/* Right Column: Auth Card - Preserves main > div:nth-of-type(2) > div:nth-of-type(1) (CSS selector 1) */}
        <div className="lg:col-span-5 w-full max-w-[520px] xl:max-w-[550px] mx-auto lg:ml-auto">
          <div className="w-full h-[640px] rounded-[24px] bg-[var(--color-surface)] p-6 sm:p-7 shadow-[inset_0_0_0_1px_var(--color-border),0_20px_48px_rgba(15,18,15,0.06)] flex flex-col justify-between overflow-hidden">
            {/* Card Header */}
            <div className="mb-2 shrink-0">
              <div className="flex items-center justify-between gap-2 mb-1">
                <h2 className="text-[20px] font-semibold text-[var(--color-text)] tracking-tight">
                  {mode === 'login' ? '进入你的 AI 团队工作台' : '组建你的专属 AI 团队'}
                </h2>
                <span className="text-[11px] font-mono px-2.5 py-0.5 rounded-[5px] bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] font-medium">
                  你的 AI 团队
                </span>
              </div>
              <p className="text-[12.5px] text-[var(--color-text-secondary)] truncate">
                {mode === 'login'
                  ? '登录主理人账号，或从下方选择预设 AI 团队模板一键开箱体验'
                  : '一人即公司：无需选择人类工种，注册即配齐整支 AI 团队'}
              </p>
            </div>

            {/* Mode Segmented Switcher (Outer radius 12px = Inner radius 8px + Padding 4px) */}
            <div className="grid grid-cols-2 p-1 rounded-[12px] bg-[var(--color-surface-muted)] mb-3 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  if (!password) setPassword('••••••••••••');
                }}
                className={`py-1.5 text-[13px] font-medium rounded-[8px] transition-colors cursor-pointer ${
                  mode === 'login'
                    ? 'bg-[var(--color-surface)] text-[var(--color-text)] font-semibold'
                    : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
                }`}
              >
                账号登录
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('register');
                  setPassword('');
                  setConfirmPassword('');
                }}
                className={`py-1.5 text-[13px] font-medium rounded-[8px] transition-colors cursor-pointer ${
                  mode === 'register'
                    ? 'bg-[var(--color-surface)] text-[var(--color-text)] font-semibold'
                    : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
                }`}
              >
                注册新账号
              </button>
            </div>

            {/* Form - Fixed height flex-1 container so Login and Register never jump in height */}
            <form onSubmit={handleSubmit} className="flex-1 flex flex-col justify-between min-h-0">
              {mode === 'login' ? (
                <>
                  <div className="space-y-2.5">
                    <div>
                      <label className="block text-[12px] font-medium text-[var(--color-text)] mb-1">
                        主理人邮箱
                      </label>
                      <div className="relative">
                        <Mail className="w-4 h-4 text-[var(--color-text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="email"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder="founder@nexus-agent.dev"
                          className="w-full h-9.5 pl-9 pr-3.5 bg-[var(--color-panel)] rounded-[9px] text-[13px] text-[var(--color-text)] placeholder:text-[var(--color-text-muted)] shadow-[inset_0_0_0_1px_var(--color-border)] focus:bg-[var(--color-surface)] focus:outline-none transition-colors"
                        />
                      </div>
                    </div>

                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="block text-[12px] font-medium text-[var(--color-text)]">
                          安全密码
                        </label>
                        <button
                          type="button"
                          onClick={() =>
                            addToast(
                              '重置链接已发送',
                              '密码重置邮件已发送至您的邮箱，请查收',
                              'warning'
                            )
                          }
                          className="text-[11.5px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] transition-colors cursor-pointer"
                        >
                          忘记密码？
                        </button>
                      </div>
                      <div className="relative">
                        <Lock className="w-4 h-4 text-[var(--color-text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type={showPassword ? 'text' : 'password'}
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="请输入 8~32 位安全密码"
                          className="w-full h-9.5 pl-9 pr-9.5 bg-[var(--color-panel)] rounded-[9px] text-[13px] text-[var(--color-text)] placeholder:text-[var(--color-text-muted)] shadow-[inset_0_0_0_1px_var(--color-border)] focus:bg-[var(--color-surface)] focus:outline-none transition-colors"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword(!showPassword)}
                          aria-label={showPassword ? '隐藏密码' : '显示密码'}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-[6px] text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
                        >
                          {showPassword ? (
                            <EyeOff className="w-4 h-4" />
                          ) : (
                            <Eye className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={isSubmitting}
                      className="w-full h-9.5 bg-[var(--color-text)] hover:opacity-90 disabled:opacity-50 text-[var(--color-surface)] font-medium rounded-[9px] text-[13px] transition-opacity flex items-center justify-center gap-2 cursor-pointer mt-0.5"
                    >
                      <span>{isSubmitting ? '正在唤醒你的 AI 团队...' : '进入我的 AI 团队工作台'}</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {/* Preset AI Team Templates Switcher */}
                  <div className="pt-2 border-t border-[var(--color-border)]">
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-[11.5px] font-medium text-[var(--color-text-secondary)]">
                        预设 AI 团队模板（免密一键挂载进入）
                      </span>
                      <span className="text-[10.5px] font-mono text-[var(--color-text-muted)]">
                        3 套整建制团队
                      </span>
                    </div>

                    <div className="space-y-1">
                      {AI_TEAM_TEMPLATES.map((tpl) => {
                        const isSelected = selectedTemplateId === tpl.id;
                        return (
                          <button
                            key={tpl.id}
                            type="button"
                            onClick={() => handleQuickTemplateLogin(tpl)}
                            className={`w-full py-1.5 px-2.5 rounded-[9px] transition-colors flex items-center justify-between text-left cursor-pointer ${
                              isSelected
                                ? 'bg-[var(--color-surface-muted)] text-[var(--color-text)]'
                                : 'bg-[var(--color-panel)] hover:bg-[var(--color-surface-hover)] text-[var(--color-text)]'
                            }`}
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <img
                                src={tpl.avatar}
                                alt={tpl.templateName}
                                className="w-6.5 h-6.5 rounded-full object-cover bg-[var(--color-surface)] shrink-0"
                              />
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="text-[12px] font-semibold text-[var(--color-text)] truncate">
                                    {tpl.templateName}
                                  </span>
                                  <span className="text-[10px] px-1.5 py-0.2 rounded-[4px] bg-[var(--color-surface)] text-[var(--color-text-secondary)] font-medium shrink-0">
                                    {tpl.tag}
                                  </span>
                                </div>
                                <p className="text-[10.5px] text-[var(--color-text-secondary)] truncate">
                                  {tpl.agentsSummary}
                                </p>
                              </div>
                            </div>
                            <ArrowRight className="w-3.5 h-3.5 text-[var(--color-text-muted)] shrink-0 ml-2" />
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <div className="space-y-2.5">
                    <div>
                      <label className="block text-[12px] font-medium text-[var(--color-text)] mb-1">
                        你的称呼 / 主理人名称
                      </label>
                      <div className="relative">
                        <UserIcon className="w-3.5 h-3.5 text-[var(--color-text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="text"
                          value={name}
                          onChange={(e) => setName(e.target.value)}
                          placeholder="如：Alex / 独立主理人（团队成员由 AI 担任）"
                          className="w-full h-9 pl-8 pr-3 bg-[var(--color-panel)] rounded-[8px] text-[13px] text-[var(--color-text)] placeholder:text-[var(--color-text-muted)] shadow-[inset_0_0_0_1px_var(--color-border)] focus:bg-[var(--color-surface)] focus:outline-none transition-colors"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-[12px] font-medium text-[var(--color-text)] mb-1">
                        登录邮箱
                      </label>
                      <div className="relative">
                        <Mail className="w-3.5 h-3.5 text-[var(--color-text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="email"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder="founder@nexus-agent.dev"
                          className="w-full h-9 pl-8 pr-3 bg-[var(--color-panel)] rounded-[8px] text-[13px] text-[var(--color-text)] placeholder:text-[var(--color-text-muted)] shadow-[inset_0_0_0_1px_var(--color-border)] focus:bg-[var(--color-surface)] focus:outline-none transition-colors"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-[12px] font-medium text-[var(--color-text)] mb-1">
                        安全密码 <span className="text-[11px] font-normal text-[var(--color-text-secondary)]">(8 ~ 32 位字符)</span>
                      </label>
                      <div className="relative">
                        <Lock className="w-3.5 h-3.5 text-[var(--color-text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type={showPassword ? 'text' : 'password'}
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="请输入 8 到 32 位字符"
                          className="w-full h-9 pl-8 pr-9 bg-[var(--color-panel)] rounded-[8px] text-[13px] text-[var(--color-text)] placeholder:text-[var(--color-text-muted)] shadow-[inset_0_0_0_1px_var(--color-border)] focus:bg-[var(--color-surface)] focus:outline-none transition-colors"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword(!showPassword)}
                          aria-label={showPassword ? '隐藏密码' : '显示密码'}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-[5px] text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
                        >
                          {showPassword ? (
                            <EyeOff className="w-3.5 h-3.5" />
                          ) : (
                            <Eye className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </div>

                    <div>
                      <label className="block text-[12px] font-medium text-[var(--color-text)] mb-1">
                        确认密码
                      </label>
                      <div className="relative">
                        <Shield className="w-3.5 h-3.5 text-[var(--color-text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type={showPassword ? 'text' : 'password'}
                          value={confirmPassword}
                          onChange={(e) => setConfirmPassword(e.target.value)}
                          placeholder="请再次输入 8~32 位密码"
                          className="w-full h-9 pl-8 pr-3 bg-[var(--color-panel)] rounded-[8px] text-[13px] text-[var(--color-text)] placeholder:text-[var(--color-text-muted)] shadow-[inset_0_0_0_1px_var(--color-border)] focus:bg-[var(--color-surface)] focus:outline-none transition-colors"
                        />
                      </div>
                    </div>

                    <label className="flex items-start gap-2 pt-0.5 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={agreeTerms}
                        onChange={(e) => setAgreeTerms(e.target.checked)}
                        className="mt-0.5 rounded border-[var(--color-border-strong)] text-[var(--color-text)] focus:ring-0"
                      />
                      <span className="text-[11.5px] text-[var(--color-text-secondary)] leading-relaxed">
                        我已阅读并同意{' '}
                        <span className="text-[var(--color-text)] font-medium underline underline-offset-2">
                          《枢联智元服务条款》
                        </span>{' '}
                        与{' '}
                        <span className="text-[var(--color-text)] font-medium underline underline-offset-2">
                          《AI 团队执行与成本安全规范》
                        </span>
                      </span>
                    </label>
                  </div>

                  <button
                    type="submit"
                    disabled={isSubmitting}
                    className="w-full h-9.5 bg-[var(--color-text)] hover:opacity-90 disabled:opacity-50 text-[var(--color-surface)] font-medium rounded-[9px] text-[13px] transition-opacity flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <span>{isSubmitting ? '正在组建 AI 团队...' : '完成注册并唤醒 AI 团队'}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </>
              )}
            </form>

            {/* Bottom Enterprise OAuth - Pinned at identical bottom position in both modes */}
            <div className="pt-2.5 mt-2 border-t border-[var(--color-border)] shrink-0">
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => handleOAuthLogin('GitHub')}
                  className="h-8.5 px-3 rounded-[8px] bg-[var(--color-panel)] hover:bg-[var(--color-surface-hover)] text-[12px] font-medium text-[var(--color-text)] transition-colors flex items-center justify-center gap-2 cursor-pointer"
                >
                  <svg className="w-3.5 h-3.5 fill-current" viewBox="0 0 24 24">
                    <path
                      fillRule="evenodd"
                      clipRule="evenodd"
                      d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z"
                    />
                  </svg>
                  <span>GitHub 接入</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleOAuthLogin('Google')}
                  className="h-8.5 px-3 rounded-[8px] bg-[var(--color-panel)] hover:bg-[var(--color-surface-hover)] text-[12px] font-medium text-[var(--color-text)] transition-colors flex items-center justify-center gap-2 cursor-pointer"
                >
                  <svg className="w-3.5 h-3.5" viewBox="0 0 24 24">
                    <path
                      fill="#4285F4"
                      d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17z"
                    />
                    <path
                      fill="#34A853"
                      d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14z"
                    />
                    <path
                      fill="#EA4335"
                      d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96z"
                    />
                  </svg>
                  <span>Google 接入</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </main>

      {/* Footer */}
      <footer className="w-full max-w-[1620px] 2xl:max-w-[1720px] mx-auto px-6 sm:px-10 lg:px-12 xl:px-16 py-3.5 flex flex-col sm:flex-row items-center justify-between gap-2 text-[12px] text-[var(--color-text-muted)] shrink-0">
        <div>© 2026 NexusAgent 枢联智元 · 多智能体协同研发工作台</div>
        <div className="flex items-center gap-4">
          <span>防误写 + 高危审批 + 进程可回收</span>
          <span>·</span>
          <span>端到端审计追踪</span>
          <span>·</span>
          <span>遵循 ISO/IEC 27001 规范</span>
        </div>
      </footer>
    </div>
  );
};
