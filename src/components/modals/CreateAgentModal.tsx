import React, { useState, useRef, useEffect } from 'react';
import {
  Sparkles,
  X,
  Check,
  ChevronDown,
  RotateCw,
  Server,
  Eye,
  EyeOff,
  Bot,
  AlertCircle,
  Camera,
} from 'lucide-react';
import { useSettingsStore, useUiStore } from '../../stores';
import { AvatarPickerModal } from './AvatarPickerModal';

interface RuntimeOption {
  id: string;
  name: string;
  installed: boolean;
  isBuiltin?: boolean;
  tag?: string;
  configFile: string;
  apiUrl: string;
  apiType: string;
  keyInfo: string;
  defaultProvider: string;
  defaultModel: string;
}

const RUNTIME_OPTIONS: RuntimeOption[] = [
  {
    id: 'pi-agent-builtin',
    name: 'Pi Agent (内置)',
    installed: true,
    isBuiltin: true,
    tag: '内置 · 推荐',
    configFile: 'builtin/pi-agent.json',
    apiUrl: 'http://127.0.0.1:15721/v1',
    apiType: 'openai-responses',
    keyInfo: '已在本机配置 (auth.json)',
    defaultProvider: 'custom (1 个模型)',
    defaultModel: 'gpt-6.1-sol',
  },
  {
    id: 'claude-code',
    name: 'Claude Code',
    installed: true,
    tag: '已就绪 · 本地',
    configFile: '~/.claude/config.toml',
    apiUrl: 'http://127.0.0.1:18080/v1',
    apiType: 'anthropic-messages',
    keyInfo: 'ANTHROPIC_API_KEY (系统环境变量)',
    defaultProvider: 'anthropic',
    defaultModel: 'claude-3-7-sonnet',
  },
  {
    id: 'codex',
    name: 'Codex',
    installed: true,
    tag: '已就绪 · 本地',
    configFile: 'C:\\Users\\35647\\.codex\\config.toml',
    apiUrl: 'http://127.0.0.1:15721/v1',
    apiType: 'openai-responses',
    keyInfo: '已在本机配置 (auth.json)',
    defaultProvider: 'custom (1 个模型)',
    defaultModel: 'gpt-6.1-sol',
  },
  {
    id: 'cursor',
    name: 'Cursor',
    installed: true,
    tag: '已就绪 · 本地',
    configFile: '~/.cursor/settings.json',
    apiUrl: 'http://127.0.0.1:19900/v1',
    apiType: 'openai-responses',
    keyInfo: '系统内建密钥',
    defaultProvider: 'custom',
    defaultModel: 'cursor-fast',
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    installed: true,
    tag: '已就绪 · 本地',
    configFile: '~/.config/opencode/env.json',
    apiUrl: 'http://127.0.0.1:14432/v1',
    apiType: 'openai-compatible',
    keyInfo: 'OPENAI_API_KEY',
    defaultProvider: 'deepseek',
    defaultModel: 'deepseek-v4.1-flash',
  },
  {
    id: 'aider',
    name: 'Aider — 未安装',
    installed: false,
    configFile: '',
    apiUrl: '',
    apiType: '',
    keyInfo: '',
    defaultProvider: '',
    defaultModel: '',
  },
  {
    id: 'devin',
    name: 'Devin — 未安装',
    installed: false,
    configFile: '',
    apiUrl: '',
    apiType: '',
    keyInfo: '',
    defaultProvider: '',
    defaultModel: '',
  },
];

const LOCAL_PROVIDERS = [
  { id: 'custom', name: 'custom (1 个模型)', models: ['gpt-6.1-sol', 'gpt-6-astra'] },
  { id: 'deepseek', name: 'deepseek (2 个模型)', models: ['deepseek-v4.1-flash', 'deepseek-flash'] },
];

const EXISTING_MODELS = [
  'deepseek-flash (deepseek) · custom',
  'deepseek-v4-flash (deepseek) · custom',
  'deepseek-v4.1-flash (deepseek) · custom',
  'gpt-6-astra (deepseek) · custom',
  'gpt-6.1-sol (custom) · custom',
];

const QUICK_PRESETS_NEW = [
  {
    label: 'DeepSeek',
    provider: 'deepseek',
    type: 'OpenAI 兼容接口',
    url: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
  },
  {
    label: 'OpenAI',
    provider: 'openai',
    type: 'OpenAI 兼容接口',
    url: 'https://api.openai.com/v1',
    model: 'gpt-4o',
  },
  {
    label: 'Claude',
    provider: 'anthropic',
    type: 'Anthropic 原生接口',
    url: 'https://api.anthropic.com/v1',
    model: 'claude-3-5-sonnet-20241022',
  },
  {
    label: 'Ollama 本地',
    provider: 'ollama',
    type: 'Ollama 本地接口',
    url: 'http://localhost:11434/v1',
    model: 'llama3.3:70b',
  },
];

const ROLE_TEMPLATES = [
  {
    label: '全栈研发',
    id: 'fullstack-dev',
    name: '全栈研发工程师',
    desc: '负责端到端业务需求分析、前端页面与后端服务开发及接口联调',
    avatarBg: 'bg-gradient-to-br from-indigo-600 to-blue-700',
  },
  {
    label: '代码评审',
    id: 'code-reviewer',
    name: '代码质量评审员',
    desc: '负责审查代码规范、安全性隐患及架构设计合理性',
    avatarBg: 'bg-gradient-to-br from-emerald-600 to-teal-700',
  },
  {
    label: '系统架构',
    id: 'system-architect',
    name: '系统架构设计师',
    desc: '负责技术选型、服务拆分、性能瓶颈排查与工程系统拓扑规划',
    avatarBg: 'bg-gradient-to-br from-purple-600 to-violet-800',
  },
  {
    label: '测试存证',
    id: 'qa-specialist',
    name: '测试验证工程师',
    desc: '负责编写测试用例、自动化执行冒烟测试及生成合规存证留痕',
    avatarBg: 'bg-gradient-to-br from-amber-600 to-orange-700',
  },
  {
    label: '技术文档',
    id: 'doc-assistant',
    name: '技术文档助理',
    desc: '负责整理产品需求文档、API 接口规格说明与项目变更日志',
    avatarBg: 'bg-gradient-to-br from-sky-600 to-cyan-700',
  },
];

export const CreateAgentModal: React.FC = () => {
  const { isCreateAgentOpen, setIsCreateAgentOpen } = useUiStore((s) => ({
    isCreateAgentOpen: s.isCreateAgentOpen,
    setIsCreateAgentOpen: s.setIsCreateAgentOpen,
  }));
  const createAgent = useSettingsStore((s) => s.createAgent);

  // 1: 选择运行时, 2: 配置模型, 3: 创建 Agent
  const [step, setStep] = useState<1 | 2 | 3>(1);

  // Step 1: Runtime
  const [selectedRuntimeId, setSelectedRuntimeId] = useState<string>('codex');
  const [isRuntimeMenuOpen, setIsRuntimeMenuOpen] = useState(false);

  // Step 2: Model Configuration Tabs
  const [modelTab, setModelTab] = useState<'local' | 'existing' | 'new'>('local');

  // Tab 1: Local configuration
  const [localProvider, setLocalProvider] = useState<string>('custom (1 个模型)');
  const [localModel, setLocalModel] = useState<string>('gpt-6.1-sol');
  const [isLocalProviderMenuOpen, setIsLocalProviderMenuOpen] = useState(false);
  const [isLocalModelMenuOpen, setIsLocalModelMenuOpen] = useState(false);
  const [isRefreshingLocal, setIsRefreshingLocal] = useState(false);
  const [refreshTip, setRefreshTip] = useState<string | null>(null);

  // Tab 2: Existing configuration
  const [existingSelectedModel, setExistingSelectedModel] = useState<string>(
    'deepseek-v4.1-flash (deepseek) · custom'
  );
  const [isExistingMenuOpen, setIsExistingMenuOpen] = useState(false);

  // Tab 3: New configuration
  const [newProviderId, setNewProviderId] = useState('');
  const [newApiType, setNewApiType] = useState('OpenAI 兼容接口');
  const [isNewApiTypeMenuOpen, setIsNewApiTypeMenuOpen] = useState(false);
  const [newApiUrl, setNewApiUrl] = useState('');
  const [newApiKey, setNewApiKey] = useState('');
  const [showNewApiKey, setShowNewApiKey] = useState(false);
  const [newModelId, setNewModelId] = useState('');
  const [activePresetLabel, setActivePresetLabel] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);

  // Fixed/Confirmed model state for this agent
  const [confirmedModel, setConfirmedModel] = useState<string>('gpt-6.1-sol');
  const [confirmedProvider, setConfirmedProvider] = useState<string>('custom');

  // Step 3: Agent Creation Details
  const [selectedRoleTag, setSelectedRoleTag] = useState<string | null>(null);
  const [agentIdentifier, setAgentIdentifier] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [description, setDescription] = useState('');
  const [fastMode, setFastMode] = useState(false);
  const [selectedAvatar, setSelectedAvatar] = useState<string>('');
  const [isAvatarPickerOpen, setIsAvatarPickerOpen] = useState<boolean>(false);

  // Click outside to close custom dropdown menus
  const containerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsRuntimeMenuOpen(false);
        setIsLocalProviderMenuOpen(false);
        setIsLocalModelMenuOpen(false);
        setIsExistingMenuOpen(false);
        setIsNewApiTypeMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Keyboard shortcut: Escape to close, Cmd/Ctrl+Enter in Step 3 to finish
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!isCreateAgentOpen) return;
      if (e.key === 'Escape') {
        handleClose();
      } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        if (step === 3) {
          handleFinish();
        } else if (step === 1) {
          setStep(2);
        } else if (step === 2 && confirmedModel) {
          setStep(3);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isCreateAgentOpen, step, confirmedModel, agentIdentifier, displayName, description, fastMode]);

  if (!isCreateAgentOpen) return null;

  const currentRuntime =
    RUNTIME_OPTIONS.find((r) => r.id === selectedRuntimeId) || RUNTIME_OPTIONS[2];
  const runtimeDisplayShort = currentRuntime.name
    .replace(' (内置)', '')
    .replace(' — 未安装', '');

  // Available models for currently selected provider in Tab 1
  const currentProviderObj =
    LOCAL_PROVIDERS.find((p) => p.name === localProvider) || LOCAL_PROVIDERS[0];
  const currentAvailableModels = currentProviderObj.models;

  const handleSelectRuntime = (rt: RuntimeOption) => {
    if (!rt.installed) return;
    setSelectedRuntimeId(rt.id);
    setIsRuntimeMenuOpen(false);
    if (rt.defaultModel) {
      setLocalModel(rt.defaultModel);
      setConfirmedModel(rt.defaultModel);
      setConfirmedProvider(rt.defaultProvider || 'custom');
    }
  };

  const handleRefreshLocal = () => {
    setIsRefreshingLocal(true);
    setRefreshTip(null);
    setTimeout(() => {
      setIsRefreshingLocal(false);
      setRefreshTip('已完成环境扫描，配置状态正常');
      setTimeout(() => setRefreshTip(null), 2500);
    }, 400);
  };

  const handleConfirmModel = () => {
    setValidationError(null);
    if (modelTab === 'local') {
      setConfirmedModel(localModel);
      setConfirmedProvider(currentProviderObj.id);
    } else if (modelTab === 'existing') {
      const cleanModel = existingSelectedModel.replace(' · custom', '').trim();
      setConfirmedModel(cleanModel);
      setConfirmedProvider('custom');
    } else if (modelTab === 'new') {
      const pId = newProviderId.trim();
      const mId = newModelId.trim();
      if (!pId || !mId) {
        setValidationError('请填写供应商 ID 与模型 ID');
        return;
      }
      setConfirmedModel(`${mId} (${pId})`);
      setConfirmedProvider(pId);
    }
  };

  const isModelConfirmed = () => {
    if (!confirmedModel) return false;
    if (modelTab === 'local') return confirmedModel === localModel;
    if (modelTab === 'existing')
      return confirmedModel === existingSelectedModel.replace(' · custom', '').trim();
    if (modelTab === 'new') {
      const pId = newProviderId.trim() || 'my-provider';
      const mId = newModelId.trim() || 'custom-model';
      return confirmedModel === `${mId} (${pId})`;
    }
    return true;
  };

  const handleClose = () => {
    setIsCreateAgentOpen(false);
    setStep(1);
    setRefreshTip(null);
    setValidationError(null);
    setSelectedAvatar('');
  };

  const fallbackId = `${runtimeDisplayShort.toLowerCase().replace(/[^a-z0-9]/g, '-')}-agent`;
  const finalId = agentIdentifier.trim().toLowerCase().replace(/\s+/g, '-') || fallbackId;
  const finalName = displayName.trim() || finalId;

  // Selected avatar background based on current role template
  const matchedRole = ROLE_TEMPLATES.find((t) => t.id === selectedRoleTag);
  const avatarBgClass = matchedRole ? matchedRole.avatarBg : 'bg-gradient-to-br from-neutral-800 to-neutral-900';

  const handleFinish = () => {
    createAgent({
      name: finalId,
      displayName: finalName,
      description: description.trim(),
      runtime: runtimeDisplayShort,
      model: confirmedModel || 'gpt-6.1-sol (custom)',
      fastMode,
      avatar: selectedAvatar || undefined,
    });
    handleClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-3 sm:p-5 animate-in fade-in duration-100 overflow-y-auto"
      onClick={handleClose}
    >
      {/* Fully adaptive modal container (max-h-[90vh], flex flex-col, shrinks gracefully on short screens) */}
      <div
        ref={containerRef}
        className="w-[880px] max-w-[96vw] max-h-[90vh] bg-white text-neutral-900 border border-neutral-200/90 rounded-[20px] shadow-2xl overflow-hidden flex flex-col font-sans select-none transition-all duration-200 my-auto animate-in zoom-in-98 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        {/* ================= HEADER (shrink-0) ================= */}
        <div className="px-6 sm:px-8 pt-5 sm:pt-6 pb-3.5 shrink-0 border-b border-neutral-100">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-neutral-500 uppercase tracking-wider">
              <Sparkles className="w-3.5 h-3.5 text-neutral-400 stroke-[1.8]" />
              <span>创建 AGENT</span>
            </div>
            <button
              onClick={handleClose}
              className="p-1.5 rounded-lg text-neutral-400 hover:text-neutral-700 hover:bg-neutral-100 transition-colors cursor-pointer"
              title="关闭 (Esc)"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <h2 className="text-[20px] sm:text-[22px] font-bold text-neutral-900 mt-1 tracking-tight">
            创建 Agent
          </h2>
          <p className="text-[13px] text-neutral-500 mt-0.5">选择运行时和模型，然后为它命名。</p>

          {/* Stepper Indicator */}
          <div className="flex items-center gap-4 sm:gap-6 mt-3.5 pt-3 border-t border-neutral-100 text-[13px] overflow-x-auto">
            {/* Step 1 */}
            <button
              type="button"
              onClick={() => setStep(1)}
              className="flex items-center gap-2 cursor-pointer text-left focus:outline-none shrink-0 group"
              title="步骤 1: 选择运行时"
            >
              {step > 1 ? (
                <span className="w-5 h-5 rounded-full bg-[#1b8045] text-white flex items-center justify-center text-[10px] shrink-0 shadow-xs">
                  <Check className="w-3 h-3 stroke-[3]" />
                </span>
              ) : (
                <span className="w-5 h-5 rounded-full bg-neutral-900 text-white flex items-center justify-center text-[11px] font-bold shrink-0">
                  1
                </span>
              )}
              <span className={`transition-colors ${step >= 1 ? 'font-medium text-neutral-900 group-hover:text-black' : 'text-neutral-400'}`}>
                选择运行时
              </span>
            </button>

            <span className="text-neutral-300">/</span>

            {/* Step 2 */}
            <button
              type="button"
              onClick={() => {
                if (step > 2 || selectedRuntimeId) setStep(2);
              }}
              className={`flex items-center gap-2 text-left focus:outline-none shrink-0 group ${
                step > 2 || selectedRuntimeId ? 'cursor-pointer' : 'cursor-default'
              }`}
              title="步骤 2: 配置模型"
            >
              {step > 2 ? (
                <span className="w-5 h-5 rounded-full bg-[#1b8045] text-white flex items-center justify-center text-[10px] shrink-0 shadow-xs">
                  <Check className="w-3 h-3 stroke-[3]" />
                </span>
              ) : step === 2 ? (
                <span className="w-5 h-5 rounded-full bg-neutral-900 text-white flex items-center justify-center text-[11px] font-bold shrink-0">
                  2
                </span>
              ) : (
                <span className="w-5 h-5 rounded-full bg-neutral-200 text-neutral-500 flex items-center justify-center text-[11px] font-semibold shrink-0">
                  2
                </span>
              )}
              <span className={`transition-colors ${step >= 2 ? 'font-medium text-neutral-900 group-hover:text-black' : 'text-neutral-400'}`}>
                配置模型
              </span>
            </button>

            <span className="text-neutral-300">/</span>

            {/* Step 3 */}
            <button
              type="button"
              onClick={() => {
                if (confirmedModel) setStep(3);
              }}
              className={`flex items-center gap-2 text-left focus:outline-none shrink-0 group ${
                confirmedModel ? 'cursor-pointer' : 'cursor-default'
              }`}
              title="步骤 3: 命名与完成"
            >
              {step === 3 ? (
                <span className="w-5 h-5 rounded-full bg-neutral-900 text-white flex items-center justify-center text-[11px] font-bold shrink-0">
                  3
                </span>
              ) : (
                <span className="w-5 h-5 rounded-full bg-neutral-200 text-neutral-500 flex items-center justify-center text-[11px] font-semibold shrink-0">
                  3
                </span>
              )}
              <span className={`transition-colors ${step === 3 ? 'font-medium text-neutral-900 group-hover:text-black' : 'text-neutral-400'}`}>
                创建 Agent
              </span>
            </button>
          </div>
        </div>

        {/* ================= BODY (flex-1, min-h-[360px], adaptive scroll with bottom clearance) ================= */}
        <div className="px-6 sm:px-8 py-5 flex-1 min-h-[360px] overflow-y-auto pb-16 scroll-smooth scrollbar-thin scrollbar-thumb-neutral-200">
          {/* STEP 1: 选择运行时 */}
          {step === 1 && (
            <div className={`space-y-4 transition-all duration-150 ${isRuntimeMenuOpen ? 'pb-44' : ''}`}>
              <div>
                <h3 className="text-[16px] font-semibold text-neutral-900">选择运行时</h3>
                <p className="text-[13px] text-neutral-500 mt-1 leading-relaxed">
                  运行时是 Agent 的执行引擎。系统已内置 Pi Agent 执行器，开箱即用，亦支持连接本地与外部运行环境。
                </p>
              </div>

              <div>
                <label className="block text-[13px] font-medium text-neutral-800 mb-1.5">
                  运行时
                </label>
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setIsRuntimeMenuOpen(!isRuntimeMenuOpen)}
                    className="w-full h-11 px-3.5 bg-white border border-neutral-300 rounded-[10px] flex items-center justify-between text-[13px] text-neutral-900 focus:outline-none focus:border-neutral-900 transition-colors cursor-pointer hover:border-neutral-400 shadow-xs"
                  >
                    <div className="flex items-center gap-2.5">
                      <span className="w-2 h-2 rounded-full bg-[#1b8045]" />
                      <span className="font-medium">{currentRuntime.name}</span>
                    </div>
                    <ChevronDown className="w-4 h-4 text-neutral-500 shrink-0" />
                  </button>

                  {/* Dropdown Options (max-h-60, z-50, shadow-2xl, smoothly scrollable, never blocked by footer) */}
                  {isRuntimeMenuOpen && (
                    <div className="absolute top-full left-0 right-0 mt-1.5 bg-white border border-neutral-200 rounded-[10px] shadow-2xl z-50 py-1.5 max-h-60 overflow-y-auto animate-in fade-in-50 zoom-in-95 duration-100">
                      {RUNTIME_OPTIONS.map((rt) => {
                        const isSelected = rt.id === selectedRuntimeId;
                        return (
                          <button
                            key={rt.id}
                            type="button"
                            disabled={!rt.installed}
                            onClick={() => handleSelectRuntime(rt)}
                            className={`w-full text-left px-4 py-2.5 text-[13px] flex items-center justify-between cursor-pointer transition-colors ${
                              isSelected
                                ? 'bg-[#1976d2] text-white font-medium'
                                : rt.installed
                                ? 'text-neutral-800 hover:bg-neutral-100'
                                : 'text-neutral-400 cursor-not-allowed bg-transparent'
                            }`}
                          >
                            <div className="flex items-center gap-2.5">
                              {rt.installed ? (
                                <span className={`w-1.5 h-1.5 rounded-full ${isSelected ? 'bg-white' : 'bg-[#1b8045]'}`} />
                              ) : (
                                <span className="w-1.5 h-1.5 rounded-full bg-neutral-300" />
                              )}
                              <span>{rt.name}</span>
                            </div>
                            {!rt.installed ? (
                              <span className="text-[11px] text-neutral-400">未检测到环境</span>
                            ) : rt.tag ? (
                              <span className={`text-[11px] px-1.5 py-0.5 rounded ${isSelected ? 'bg-white/20 text-white' : 'bg-neutral-100 text-neutral-600'}`}>
                                {rt.tag}
                              </span>
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Status card - dynamic detailed feedback */}
                <div className="mt-4 p-4 border border-neutral-200/90 rounded-[12px] flex items-center justify-between bg-neutral-50/60 shadow-xs">
                  <div className="flex items-center gap-3.5">
                    <div className="w-10 h-10 rounded-[10px] bg-neutral-100 border border-neutral-200/80 flex items-center justify-center text-neutral-700 shrink-0">
                      <svg
                        className="w-5 h-5 text-neutral-700"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <rect x="3" y="11" width="18" height="10" rx="2" />
                        <circle cx="8.5" cy="16" r="1.5" />
                        <circle cx="15.5" cy="16" r="1.5" />
                        <path d="M9 7l3-4 3 4" />
                        <line x1="12" y1="3" x2="12" y2="11" />
                      </svg>
                    </div>
                    <div>
                      <div className="text-[14px] font-semibold text-neutral-900 flex items-center gap-2">
                        <span>
                          {currentRuntime.name.replace(' (内置)', '').replace(' — 未安装', '')}
                          {currentRuntime.isBuiltin ? ' (内置)' : ''}
                        </span>
                      </div>
                      <div className="text-[12px] text-neutral-400 mt-0.5 flex items-center gap-2">
                        <span className="flex items-center gap-1 text-[#1e7e34]">
                          <span className="w-1.5 h-1.5 rounded-full bg-[#1b8045] animate-pulse" />
                          已就绪
                        </span>
                        <span>·</span>
                        <span className="font-mono text-neutral-500 truncate max-w-[320px]">
                          {currentRuntime.configFile ? `配置: ${currentRuntime.configFile}` : '系统默认沙箱环境'}
                        </span>
                      </div>
                    </div>
                  </div>

                  <span className="px-3 py-1 text-[12px] font-medium text-[#1e7e34] bg-[#edf7ee] border border-[#c3e6cb] rounded-full shrink-0">
                    {currentRuntime.tag || '已就绪 · 本地'}
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* STEP 2: 配置模型 */}
          {step === 2 && (
            <div className="space-y-4">
              <div>
                <h3 className="text-[16px] font-semibold text-neutral-900">配置模型</h3>
                <p className="text-[13px] text-neutral-500 mt-1">
                  为「{runtimeDisplayShort}」选择模型。
                </p>

                {/* Follow runner default box */}
                <div className="mt-3 p-3.5 rounded-[10px] border border-neutral-200/80 bg-neutral-50/50 flex items-center gap-3.5">
                  <div className="w-8 h-8 rounded-[8px] bg-neutral-100 border border-neutral-200 flex items-center justify-center text-neutral-400 shrink-0">
                    <Server className="w-4 h-4 text-neutral-400" />
                  </div>
                  <div>
                    <div className="text-[13px] font-medium text-neutral-400">跟随运行器默认</div>
                    <div className="text-[11px] text-neutral-400">尚未设置默认模型</div>
                  </div>
                </div>

                <div className="text-[13px] font-medium text-neutral-700 mt-4 mb-2">
                  或为这个 Agent 单独指定一个模型:
                </div>
              </div>

              {/* 3 Tabs - wide & clear */}
              <div>
                <div className="flex items-center gap-8 border-b border-neutral-200 text-[14px]">
                  <button
                    type="button"
                    onClick={() => {
                      setModelTab('local');
                      setValidationError(null);
                    }}
                    className={`pb-3 font-medium transition-colors cursor-pointer relative ${
                      modelTab === 'local'
                        ? 'text-neutral-900 font-semibold'
                        : 'text-neutral-500 hover:text-neutral-800'
                    }`}
                  >
                    使用本机配置
                    {modelTab === 'local' && (
                      <span className="absolute bottom-0 left-0 right-0 h-[2px] bg-neutral-900 rounded-full" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setModelTab('existing');
                      setValidationError(null);
                    }}
                    className={`pb-3 font-medium transition-colors cursor-pointer relative ${
                      modelTab === 'existing'
                        ? 'text-neutral-900 font-semibold'
                        : 'text-neutral-500 hover:text-neutral-800'
                    }`}
                  >
                    使用现有配置
                    {modelTab === 'existing' && (
                      <span className="absolute bottom-0 left-0 right-0 h-[2px] bg-neutral-900 rounded-full" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setModelTab('new');
                      setValidationError(null);
                    }}
                    className={`pb-3 font-medium transition-colors cursor-pointer relative ${
                      modelTab === 'new'
                        ? 'text-neutral-900 font-semibold'
                        : 'text-neutral-500 hover:text-neutral-800'
                    }`}
                  >
                    添加新配置
                    {modelTab === 'new' && (
                      <span className="absolute bottom-0 left-0 right-0 h-[2px] bg-neutral-900 rounded-full" />
                    )}
                  </button>
                </div>

                {/* Tab 1: 使用本机配置 */}
                {modelTab === 'local' && (
                  <div
                    className={`mt-4 space-y-4 transition-all duration-150 ${
                      isLocalProviderMenuOpen || isLocalModelMenuOpen ? 'pb-36' : ''
                    }`}
                  >
                    <div className="flex items-center justify-between text-[12px] text-neutral-600 bg-neutral-50 px-3.5 py-2 rounded-[8px] border border-neutral-100">
                      <div className="flex items-center gap-2 truncate">
                        <span className="truncate">
                          读到 1 个供应商、{currentAvailableModels.length} 个可用模型 ·{' '}
                          <span className="font-mono text-neutral-700">
                            {currentRuntime.configFile || 'C:\\Users\\35647\\.codex\\config.toml'}
                          </span>
                        </span>
                        {refreshTip && (
                          <span className="text-[11px] text-[#2e7d32] font-medium bg-[#edf7ee] px-2 py-0.5 rounded shrink-0 animate-in fade-in">
                            {refreshTip}
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={handleRefreshLocal}
                        className="p-1 rounded-md text-neutral-400 hover:text-neutral-700 hover:bg-neutral-200/50 transition-colors cursor-pointer shrink-0 ml-2"
                        title="刷新扫描"
                      >
                        <RotateCw
                          className={`w-3.5 h-3.5 ${
                            isRefreshingLocal ? 'animate-spin text-neutral-800' : ''
                          }`}
                        />
                      </button>
                    </div>

                    {/* 2-Column Grid for spacious selection */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {/* Field 供应商 */}
                      <div>
                        <label className="block text-[13px] font-medium text-neutral-800 mb-1.5">
                          供应商
                        </label>
                        <div className="relative">
                          <button
                            type="button"
                            onClick={() => setIsLocalProviderMenuOpen(!isLocalProviderMenuOpen)}
                            className="w-full h-10 px-3.5 bg-white border border-neutral-300 rounded-[8px] flex items-center justify-between text-[13px] text-neutral-900 focus:outline-none focus:border-neutral-900 transition-colors cursor-pointer hover:border-neutral-400"
                          >
                            <span>{localProvider}</span>
                            <ChevronDown className="w-4 h-4 text-neutral-500 shrink-0" />
                          </button>
                          {isLocalProviderMenuOpen && (
                            <div className="absolute top-full left-0 right-0 mt-1 bg-white border border-neutral-200 rounded-[8px] shadow-2xl z-50 py-1 max-h-52 overflow-y-auto">
                              {LOCAL_PROVIDERS.map((p) => (
                                <button
                                  key={p.id}
                                  type="button"
                                  onClick={() => {
                                    setLocalProvider(p.name);
                                    if (p.models && p.models.length > 0) {
                                      setLocalModel(p.models[0]);
                                    }
                                    setIsLocalProviderMenuOpen(false);
                                  }}
                                  className={`w-full text-left px-3.5 py-2 text-[13px] cursor-pointer ${
                                    localProvider === p.name
                                      ? 'bg-[#1976d2] text-white font-medium'
                                      : 'hover:bg-neutral-100 text-neutral-800'
                                  }`}
                                >
                                  {p.name}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Field 模型 */}
                      <div>
                        <label className="block text-[13px] font-medium text-neutral-800 mb-1.5">
                          模型
                        </label>
                        <div className="relative">
                          <button
                            type="button"
                            onClick={() => setIsLocalModelMenuOpen(!isLocalModelMenuOpen)}
                            className="w-full h-10 px-3.5 bg-white border border-neutral-300 rounded-[8px] flex items-center justify-between text-[13px] text-neutral-900 focus:outline-none focus:border-neutral-900 transition-colors cursor-pointer hover:border-neutral-400"
                          >
                            <span>{localModel}</span>
                            <ChevronDown className="w-4 h-4 text-neutral-500 shrink-0" />
                          </button>
                          {isLocalModelMenuOpen && (
                            <div className="absolute top-full left-0 right-0 mt-1 bg-white border border-neutral-200 rounded-[8px] shadow-2xl z-50 py-1 max-h-52 overflow-y-auto">
                              {currentAvailableModels.map((m) => (
                                <button
                                  key={m}
                                  type="button"
                                  onClick={() => {
                                    setLocalModel(m);
                                    setIsLocalModelMenuOpen(false);
                                  }}
                                  className={`w-full text-left px-3.5 py-2 text-[13px] cursor-pointer ${
                                    localModel === m
                                      ? 'bg-[#1976d2] text-white font-medium'
                                      : 'hover:bg-neutral-100 text-neutral-800'
                                  }`}
                                >
                                  {m}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Open Endpoint & Configuration Metadata (clean 2-column key-values) */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-2.5 p-3.5 bg-neutral-50/70 border border-neutral-200/80 rounded-[10px] text-[12px] font-mono text-neutral-700">
                      <div className="flex items-center gap-2">
                        <span className="text-neutral-400 font-sans">API 地址:</span>
                        <span className="text-neutral-900 font-medium">
                          {currentRuntime.apiUrl || 'http://127.0.0.1:15721/v1'}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-neutral-400 font-sans">接口类型:</span>
                        <span className="text-neutral-900 font-medium">
                          {currentRuntime.apiType || 'openai-responses'}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-neutral-400 font-sans">密钥状态:</span>
                        <span className="text-neutral-900 font-medium">
                          {currentRuntime.keyInfo || '已在本机配置 (auth.json)'}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 truncate">
                        <span className="text-neutral-400 font-sans shrink-0">读自配置文件:</span>
                        <span className="text-neutral-900 truncate" title={currentRuntime.configFile}>
                          {currentRuntime.configFile || 'config.toml'}
                        </span>
                      </div>
                    </div>

                    {/* Button or Confirmation Notice with re-select ability */}
                    {!isModelConfirmed() ? (
                      <div className="flex justify-end pt-1">
                        <button
                          type="button"
                          onClick={handleConfirmModel}
                          className="px-5 py-2 rounded-[8px] bg-neutral-900 text-white text-[13px] font-medium hover:bg-neutral-800 transition-colors cursor-pointer shadow-sm active:scale-[0.99]"
                        >
                          使用此模型
                        </button>
                      </div>
                    ) : (
                      <div className="p-3.5 bg-[#edf7ee] border border-[#d2edd5] rounded-[10px] flex items-center justify-between text-[13px] text-neutral-800 shadow-xs animate-in fade-in">
                        <div className="flex items-center gap-2.5">
                          <Check className="w-4 h-4 text-[#2e7d32] stroke-[2.5]" />
                          <span>
                            将为这个 Agent 固定模型:{' '}
                            <strong className="font-semibold text-neutral-900">
                              {confirmedModel} ({confirmedProvider})
                            </strong>
                            ，可以进入下一步。
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setConfirmedModel('')}
                          className="text-[12px] text-neutral-500 hover:text-neutral-900 underline font-medium cursor-pointer ml-3 shrink-0"
                        >
                          更改
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* Tab 2: 使用现有配置 */}
                {modelTab === 'existing' && (
                  <div
                    className={`mt-4 space-y-4 transition-all duration-150 ${
                      isExistingMenuOpen ? 'pb-36' : ''
                    }`}
                  >
                    <div>
                      <label className="block text-[13px] font-medium text-neutral-800 mb-1.5">
                        已有模型配置
                      </label>
                      <div className="relative">
                        <button
                          type="button"
                          onClick={() => setIsExistingMenuOpen(!isExistingMenuOpen)}
                          className="w-full h-10 px-3.5 bg-white border border-neutral-300 rounded-[8px] flex items-center justify-between text-[13px] text-neutral-900 focus:outline-none focus:border-neutral-900 transition-colors cursor-pointer hover:border-neutral-400"
                        >
                          <span className="truncate">{existingSelectedModel}</span>
                          <ChevronDown className="w-4 h-4 text-neutral-500 shrink-0" />
                        </button>

                        {isExistingMenuOpen && (
                          <div className="absolute top-full left-0 right-0 mt-1 bg-white border border-neutral-200 rounded-[8px] shadow-2xl z-50 py-1 max-h-56 overflow-y-auto">
                            {EXISTING_MODELS.map((m) => (
                              <button
                                key={m}
                                type="button"
                                onClick={() => {
                                  setExistingSelectedModel(m);
                                  setIsExistingMenuOpen(false);
                                }}
                                className={`w-full text-left px-3.5 py-2 text-[13px] cursor-pointer ${
                                  existingSelectedModel === m
                                    ? 'bg-[#1976d2] text-white font-medium'
                                    : 'hover:bg-neutral-100 text-neutral-800'
                                }`}
                              >
                                {m}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>

                    {!isModelConfirmed() ? (
                      <div className="flex justify-end pt-1">
                        <button
                          type="button"
                          onClick={handleConfirmModel}
                          className="px-5 py-2 rounded-[8px] bg-neutral-900 text-white text-[13px] font-medium hover:bg-neutral-800 transition-colors cursor-pointer shadow-sm active:scale-[0.99]"
                        >
                          使用此模型
                        </button>
                      </div>
                    ) : (
                      <div className="p-3.5 bg-[#edf7ee] border border-[#d2edd5] rounded-[10px] flex items-center justify-between text-[13px] text-neutral-800 shadow-xs animate-in fade-in">
                        <div className="flex items-center gap-2.5">
                          <Check className="w-4 h-4 text-[#2e7d32] stroke-[2.5]" />
                          <span>
                            将为这个 Agent 固定模型:{' '}
                            <strong className="font-semibold text-neutral-900">{confirmedModel}</strong>
                            ，可以进入下一步。
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setConfirmedModel('')}
                          className="text-[12px] text-neutral-500 hover:text-neutral-900 underline font-medium cursor-pointer ml-3 shrink-0"
                        >
                          更改
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* Tab 3: 添加新配置 */}
                {modelTab === 'new' && (
                  <div
                    className={`mt-4 space-y-3.5 transition-all duration-150 ${
                      isNewApiTypeMenuOpen ? 'pb-36' : ''
                    }`}
                  >
                    {/* Quick Preset Buttons */}
                    <div className="flex items-center gap-2 text-[12px] text-neutral-500 flex-wrap">
                      <span className="font-medium">常用预设:</span>
                      {QUICK_PRESETS_NEW.map((preset) => {
                        const isActive = activePresetLabel === preset.label;
                        return (
                          <button
                            key={preset.label}
                            type="button"
                            onClick={() => {
                              setActivePresetLabel(preset.label);
                              setNewProviderId(preset.provider);
                              setNewApiType(preset.type);
                              setNewApiUrl(preset.url);
                              setNewModelId(preset.model);
                              setValidationError(null);
                            }}
                            className={`px-2.5 py-1 rounded-md transition-all text-[11px] cursor-pointer border font-medium ${
                              isActive
                                ? 'bg-neutral-900 text-white border-neutral-900 shadow-xs'
                                : 'bg-neutral-100 hover:bg-neutral-200 text-neutral-700 border-neutral-200/60'
                            }`}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-[13px] font-medium text-neutral-800 mb-1.5">
                          供应商 ID <span className="text-neutral-400 font-normal">*</span>
                        </label>
                        <input
                          type="text"
                          value={newProviderId}
                          onChange={(e) => {
                            setNewProviderId(e.target.value);
                            setValidationError(null);
                          }}
                          placeholder="例如 deepseek 或 openai"
                          className="w-full h-10 px-3.5 bg-white border border-neutral-300 rounded-[8px] text-[13px] text-neutral-900 placeholder:text-neutral-400 focus:outline-none focus:border-neutral-900 transition-colors"
                        />
                      </div>

                      <div>
                        <label className="block text-[13px] font-medium text-neutral-800 mb-1.5">
                          接口类型
                        </label>
                        <div className="relative">
                          <button
                            type="button"
                            onClick={() => setIsNewApiTypeMenuOpen(!isNewApiTypeMenuOpen)}
                            className="w-full h-10 px-3.5 bg-white border border-neutral-300 rounded-[8px] flex items-center justify-between text-[13px] text-neutral-900 focus:outline-none focus:border-neutral-900 transition-colors cursor-pointer"
                          >
                            <span>{newApiType}</span>
                            <ChevronDown className="w-4 h-4 text-neutral-500 shrink-0" />
                          </button>
                          {isNewApiTypeMenuOpen && (
                            <div className="absolute top-full left-0 right-0 mt-1 bg-white border border-neutral-200 rounded-[8px] shadow-2xl z-50 py-1 max-h-52 overflow-y-auto">
                              {[
                                'OpenAI 兼容接口',
                                'Anthropic 原生接口',
                                'Google Gemini 接口',
                                'Ollama 本地接口',
                              ].map((t) => (
                                <button
                                  key={t}
                                  type="button"
                                  onClick={() => {
                                    setNewApiType(t);
                                    setIsNewApiTypeMenuOpen(false);
                                  }}
                                  className={`w-full text-left px-3.5 py-2 text-[13px] cursor-pointer ${
                                    newApiType === t
                                      ? 'bg-[#1976d2] text-white font-medium'
                                      : 'hover:bg-neutral-100 text-neutral-800'
                                  }`}
                                >
                                  {t}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-[13px] font-medium text-neutral-800 mb-1.5">
                          API 地址
                        </label>
                        <input
                          type="text"
                          value={newApiUrl}
                          onChange={(e) => setNewApiUrl(e.target.value)}
                          placeholder="https://api.example.com/v1"
                          className="w-full h-10 px-3.5 bg-white border border-neutral-300 rounded-[8px] text-[13px] text-neutral-900 placeholder:text-neutral-400 focus:outline-none focus:border-neutral-900 transition-colors"
                        />
                      </div>

                      <div>
                        <label className="block text-[13px] font-medium text-neutral-800 mb-1.5">
                          API Key <span className="font-normal text-neutral-400">(可选)</span>
                        </label>
                        <div className="relative">
                          <input
                            type={showNewApiKey ? 'text' : 'password'}
                            value={newApiKey}
                            onChange={(e) => setNewApiKey(e.target.value)}
                            placeholder="留空表示无需密钥或稍后再填"
                            className="w-full h-10 pl-3.5 pr-10 bg-white border border-neutral-300 rounded-[8px] text-[13px] text-neutral-900 placeholder:text-neutral-400 focus:outline-none focus:border-neutral-900 transition-colors"
                          />
                          <button
                            type="button"
                            onClick={() => setShowNewApiKey(!showNewApiKey)}
                            className="absolute right-3 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-700 cursor-pointer p-0.5"
                            title={showNewApiKey ? '隐藏密钥' : '显示密钥'}
                          >
                            {showNewApiKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                          </button>
                        </div>
                      </div>
                    </div>

                    <div>
                      <label className="block text-[13px] font-medium text-neutral-800 mb-1.5">
                        模型 ID <span className="text-neutral-400 font-normal">*</span>
                      </label>
                      <input
                        type="text"
                        value={newModelId}
                        onChange={(e) => {
                          setNewModelId(e.target.value);
                          setValidationError(null);
                        }}
                        placeholder="例如 deepseek-v4-pro 或 gpt-4o"
                        className="w-full h-10 px-3.5 bg-white border border-neutral-300 rounded-[8px] text-[13px] text-neutral-900 placeholder:text-neutral-400 focus:outline-none focus:border-neutral-900 transition-colors"
                      />
                    </div>

                    {validationError && (
                      <div className="flex items-center gap-1.5 text-[12px] text-red-600 animate-in fade-in">
                        <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                        <span>{validationError}</span>
                      </div>
                    )}

                    {!isModelConfirmed() ? (
                      <div className="flex justify-end pt-1">
                        <button
                          type="button"
                          onClick={handleConfirmModel}
                          className="px-5 py-2 rounded-[8px] bg-neutral-900 text-white text-[13px] font-medium hover:bg-neutral-800 transition-colors cursor-pointer shadow-sm active:scale-[0.99]"
                        >
                          使用此模型
                        </button>
                      </div>
                    ) : (
                      <div className="p-3.5 bg-[#edf7ee] border border-[#d2edd5] rounded-[10px] flex items-center justify-between text-[13px] text-neutral-800 shadow-xs animate-in fade-in">
                        <div className="flex items-center gap-2.5">
                          <Check className="w-4 h-4 text-[#2e7d32] stroke-[2.5]" />
                          <span>
                            将为这个 Agent 固定模型:{' '}
                            <strong className="font-semibold text-neutral-900">{confirmedModel}</strong>
                            ，可以进入下一步。
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setConfirmedModel('')}
                          className="text-[12px] text-neutral-500 hover:text-neutral-900 underline font-medium cursor-pointer ml-3 shrink-0"
                        >
                          更改
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* STEP 3: 创建 Agent */}
          {step === 3 && (
            <div className="space-y-4">
              <div>
                <h3 className="text-[16px] font-semibold text-neutral-900">创建 Agent</h3>
                <p className="text-[13px] text-neutral-500 mt-1 leading-relaxed">
                  Agent 将加入当前工作空间的 #all 频道，随时可以 @ 它协同推进研发任务。
                </p>
              </div>

              {/* Quick Role Templates */}
              <div className="flex items-center gap-2 text-[12px] text-neutral-600 flex-wrap pt-0.5">
                <span className="font-medium text-neutral-500">快捷预设:</span>
                {ROLE_TEMPLATES.map((tpl) => {
                  const isSelected = selectedRoleTag === tpl.id;
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => {
                        setSelectedRoleTag(tpl.id);
                        setAgentIdentifier(tpl.id);
                        setDisplayName(tpl.name);
                        setDescription(tpl.desc);
                      }}
                      className={`px-2.5 py-1 rounded-full transition-all text-[11px] font-medium cursor-pointer border ${
                        isSelected
                          ? 'bg-neutral-900 text-white border-neutral-900 shadow-xs'
                          : 'bg-neutral-100 hover:bg-neutral-200 text-neutral-700 border-neutral-200/60'
                      }`}
                    >
                      {tpl.label}
                    </button>
                  );
                })}
              </div>

              {/* 2-column layout for name and display name */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="text-[13px] font-medium text-neutral-800">
                      名称 (英文标识)
                    </label>
                    <span className="text-[11px] text-neutral-400">用于频道 @ 提及呼叫</span>
                  </div>
                  <div className="relative">
                    <input
                      type="text"
                      value={agentIdentifier}
                      onChange={(e) => {
                        setSelectedRoleTag(null);
                        setAgentIdentifier(e.target.value.toLowerCase().replace(/\s+/g, '-'));
                      }}
                      placeholder={`例如 ${runtimeDisplayShort.toLowerCase().replace(/[^a-z0-9]/g, '-')}-worker 或 doc-assistant`}
                      className="w-full h-10 pl-3.5 pr-8 bg-white border border-neutral-300 rounded-[8px] text-[13px] text-neutral-900 placeholder:text-neutral-400 focus:outline-none focus:border-neutral-900 transition-colors"
                    />
                    {agentIdentifier && (
                      <button
                        type="button"
                        onClick={() => setAgentIdentifier('')}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-700 p-0.5 cursor-pointer"
                        title="清空"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="text-[13px] font-medium text-neutral-800">
                      显示名称
                    </label>
                    <span className="text-[11px] text-neutral-400">界面与会话展示名</span>
                  </div>
                  <div className="relative">
                    <input
                      type="text"
                      value={displayName}
                      onChange={(e) => {
                        setSelectedRoleTag(null);
                        setDisplayName(e.target.value);
                      }}
                      placeholder="例如 智能研发专家"
                      className="w-full h-10 pl-3.5 pr-8 bg-white border border-neutral-300 rounded-[8px] text-[13px] text-neutral-900 placeholder:text-neutral-400 focus:outline-none focus:border-neutral-900 transition-colors"
                    />
                    {displayName && (
                      <button
                        type="button"
                        onClick={() => setDisplayName('')}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-700 p-0.5 cursor-pointer"
                        title="清空"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-[13px] font-medium text-neutral-800">
                    职责描述 <span className="font-normal text-neutral-400">(可选)</span>
                  </label>
                  <span className="text-[11px] text-neutral-400">{description.length}/200字</span>
                </div>
                <textarea
                  rows={2}
                  maxLength={200}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="例如：负责端到端需求分析、前端页面与后端服务开发及接口联调"
                  className="w-full p-3.5 bg-white border border-neutral-300 rounded-[8px] text-[13px] text-neutral-900 placeholder:text-neutral-400 focus:outline-none focus:border-neutral-900 transition-colors resize-none"
                />
              </div>

              {/* Live Preview Card & Config Summary */}
              <div className="p-4 bg-neutral-50/90 border border-neutral-200/90 rounded-[12px] flex flex-col md:flex-row items-start md:items-center justify-between gap-4 shadow-xs">
                <div className="flex items-center gap-3.5">
                  <div
                    onClick={() => setIsAvatarPickerOpen(true)}
                    className={`w-11 h-11 rounded-full flex items-center justify-center font-bold text-[15px] shrink-0 shadow-sm cursor-pointer hover:scale-105 active:scale-95 transition-all overflow-hidden relative group ${
                      selectedAvatar ? 'bg-[#ededef] border border-neutral-200' : `${avatarBgClass} text-white`
                    }`}
                    title="点击更换头像"
                  >
                    {selectedAvatar ? (
                      <img src={selectedAvatar} alt="Agent Avatar" className="w-full h-full object-cover" />
                    ) : finalName ? (
                      finalName.slice(0, 1).toUpperCase()
                    ) : (
                      <Bot className="w-5 h-5 text-white/90" />
                    )}
                    <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white rounded-full">
                      <Camera className="w-3.5 h-3.5" />
                    </div>
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-neutral-900 text-[14px]">
                        {finalName}
                      </span>
                      <span className="px-2 py-0.5 rounded text-[11px] font-mono bg-neutral-200/80 text-neutral-700">
                        @{finalId}
                      </span>
                      <span className="text-[11px] text-[#2e7d32] bg-[#edf7ee] border border-[#d2edd5] px-1.5 py-0.2 rounded">
                        就绪
                      </span>
                    </div>
                    <div className="text-[12px] text-neutral-500 mt-1 flex items-center gap-2.5 flex-wrap">
                      <span>运行时: <strong className="font-medium text-neutral-800">{runtimeDisplayShort}</strong></span>
                      <span>·</span>
                      <span>模型: <strong className="font-medium text-neutral-800">{confirmedModel || 'gpt-6.1-sol'}</strong></span>
                      <span>·</span>
                      <span>频道: <strong className="font-medium text-neutral-800">#all</strong></span>
                    </div>
                  </div>
                </div>

                {/* Fast mode checkbox */}
                <label className="flex items-center gap-2.5 text-[13px] text-neutral-800 cursor-pointer select-none shrink-0 bg-white border border-neutral-200 hover:border-neutral-300 px-3.5 py-2 rounded-[8px] transition-colors shadow-xs">
                  <input
                    type="checkbox"
                    checked={fastMode}
                    onChange={(e) => setFastMode(e.target.checked)}
                    className="w-4 h-4 rounded border-neutral-300 text-neutral-900 focus:ring-0 cursor-pointer"
                  />
                  <div>
                    <div className="font-medium">快速模式</div>
                    <div className="text-neutral-400 text-[11px]">跳过深度思考</div>
                  </div>
                </label>
              </div>
            </div>
          )}
        </div>

        {/* ================= FOOTER (shrink-0, relative, z-20, clean division) ================= */}
        <div className="px-6 sm:px-8 py-4 border-t border-neutral-200/90 flex items-center justify-between bg-white shrink-0 relative z-20 shadow-[0_-2px_10px_rgba(0,0,0,0.03)]">
          <button
            type="button"
            onClick={handleClose}
            className="px-4.5 py-2 border border-neutral-200 rounded-[8px] text-[13px] font-medium text-neutral-700 bg-white hover:bg-neutral-50 transition-colors cursor-pointer"
          >
            取消
          </button>

          <div className="flex items-center gap-3">
            {step > 1 && (
              <button
                type="button"
                onClick={() => setStep((s) => (s - 1) as 1 | 2 | 3)}
                className="px-4.5 py-2 border border-neutral-200 rounded-[8px] text-[13px] font-medium text-neutral-700 bg-white hover:bg-neutral-50 flex items-center gap-1 transition-colors cursor-pointer"
              >
                <span>&lt; 上一步</span>
              </button>
            )}

            {step === 1 && (
              <button
                type="button"
                onClick={() => setStep(2)}
                className="px-5 py-2 bg-neutral-900 text-white rounded-[8px] text-[13px] font-medium hover:bg-neutral-800 flex items-center gap-1 transition-colors cursor-pointer shadow-sm active:scale-[0.99]"
              >
                <span>下一步 &gt;</span>
              </button>
            )}

            {step === 2 && (
              <button
                type="button"
                disabled={!confirmedModel}
                onClick={() => {
                  if (confirmedModel) setStep(3);
                }}
                className={`px-5 py-2 rounded-[8px] text-[13px] font-medium flex items-center gap-1 transition-colors shadow-sm active:scale-[0.99] ${
                  confirmedModel
                    ? 'bg-neutral-900 text-white hover:bg-neutral-800 cursor-pointer'
                    : 'bg-neutral-200 text-neutral-400 cursor-not-allowed'
                }`}
              >
                <span>下一步 &gt;</span>
              </button>
            )}

            {step === 3 && (
              <button
                type="button"
                onClick={handleFinish}
                className="px-6 py-2 bg-[#1b8045] hover:bg-[#166938] text-white rounded-[8px] text-[13px] font-medium transition-colors cursor-pointer shadow-sm flex items-center gap-1.5 active:scale-[0.99]"
              >
                <Check className="w-4 h-4 stroke-[2.5]" />
                <span>创建 Agent</span>
              </button>
            )}
          </div>
        </div>
      </div>

      <AvatarPickerModal
        isOpen={isAvatarPickerOpen}
        onClose={() => setIsAvatarPickerOpen(false)}
        onSelect={(avatarUrl) => setSelectedAvatar(avatarUrl)}
        currentAvatar={selectedAvatar}
      />
    </div>
  );
};
