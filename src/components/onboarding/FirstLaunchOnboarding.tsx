import React, { useEffect, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderPlus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Wallet,
} from 'lucide-react';
import { useBudgetStore, useGoalsStore, useSettingsStore, useUiStore } from '../../stores';
import { describeAgentDetection } from '../../stores/settingsStore';
import { LocalFolderModal } from '../modals/LocalFolderModal';
import { AgentIcon } from '../common/AgentIcon';
import { middleTruncatePath } from '../../utils/workbenchHelpers';
import { onboardingAppStateApi } from '../../services/api/appStateApi';
import type { RealApiError } from '../../services/api/http';
import type { OnboardingAppState } from '../../types/platform';

const PRIMARY_ONBOARDING_IDS = new Set(['codex', 'claude-code', 'custom-api']);
const DETECTABLE_ONBOARDING_IDS = ['codex', 'claude-code'];

export const FirstLaunchOnboarding: React.FC = () => {
  const {
    showOnboarding,
    completeOnboarding,
    addToast,
  } = useUiStore((s) => ({
    showOnboarding: s.showOnboarding,
    completeOnboarding: s.completeOnboarding,
    addToast: s.addToast,
  }));
  const {
    modelProviders,
    updateModelProvider,
    addModelProvider,
    isRealDataMode,
    detectExecutors,
    agentDetections,
  } = useSettingsStore((s) => ({
    modelProviders: s.modelProviders,
    updateModelProvider: s.updateModelProvider,
    addModelProvider: s.addModelProvider,
    isRealDataMode: s.isRealDataMode,
    detectExecutors: s.detectExecutors,
    agentDetections: s.agentDetections,
  }));
  const projects = useGoalsStore((s) => s.projects);
  const {
    dailyBudgetRmb,
    setDailyBudgetRmb,
  } = useBudgetStore((s) => ({
    dailyBudgetRmb: s.dailyBudgetRmb,
    setDailyBudgetRmb: s.setDailyBudgetRmb,
  }));

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [showMoreAgents, setShowMoreAgents] = useState(false);
  const [folderModalOpen, setFolderModalOpen] = useState(false);
  const [budgetDraft, setBudgetDraft] = useState<string>(
    dailyBudgetRmb != null ? String(dailyBudgetRmb) : '20'
  );
  const [unlimitedBudget, setUnlimitedBudget] = useState(false);
  const [budgetError, setBudgetError] = useState('');
  const [finishing, setFinishing] = useState(false);
  const [detectHint, setDetectHint] = useState<string>('');

  useEffect(() => {
    if (!showOnboarding) return;
    setBudgetDraft(dailyBudgetRmb != null ? String(dailyBudgetRmb) : '20');
    setUnlimitedBudget(false);
    setBudgetError('');
  }, [showOnboarding]);

  if (!showOnboarding) return null;

  const primaryProviders = modelProviders.filter((p) => PRIMARY_ONBOARDING_IDS.has(p.id));
  const moreProviders = modelProviders.filter((p) => !PRIMARY_ONBOARDING_IDS.has(p.id));

  const readyCount = modelProviders.filter((p) =>
    p.kind === 'subscription' ? p.enabled && p.loggedIn : p.enabled && p.configured
  ).length;

  const isDetectingOnboarding = DETECTABLE_ONBOARDING_IDS.some(
    (id) => agentDetections[id]?.status === 'detecting'
  );

  const handleDetectAll = async () => {
    if (!isRealDataMode) {
      setDetectHint(
        '演示检测完成：已识别本机 Codex 与 Claude Code 登录态（未真实读取本机凭证）。其余主流 Agent 待接入适配器验证。'
      );
      addToast('登录态检测完成（演示）', `当前可用来源 ${readyCount} 个`);
      return;
    }
    setDetectHint('正在检测本机登录态…');
    const detections = await detectExecutors(DETECTABLE_ONBOARDING_IDS);
    const summaries = DETECTABLE_ONBOARDING_IDS.map((id) => {
      const provider = modelProviders.find((item) => item.id === id);
      const view = describeAgentDetection(detections[id]);
      const detail =
        view.tone === 'danger' || view.tone === 'warning'
          ? view.detail
            ? `（${view.detail}）`
            : ''
          : '';
      return `${provider?.name ?? id}：${view.label}${detail}`;
    });
    setDetectHint(`检测完成：${summaries.join('；')}`);
  };

  const persistOnboardingState = async (
    state: Omit<OnboardingAppState, 'updatedAt'>
  ): Promise<boolean> => {
    if (!isRealDataMode) return true;
    try {
      await onboardingAppStateApi.put({
        ...state,
        updatedAt: new Date().toISOString(),
      });
      return true;
    } catch (err) {
      const e = err as RealApiError;
      addToast('保存引导状态未成功', `${e.message}${e.code ? `（${e.code}）` : ''}`, 'danger');
      return false;
    }
  };

  const handleFinish = async () => {
    const trimmed = budgetDraft.trim();
    const parsed = Number(trimmed);
    if (!unlimitedBudget && (!trimmed || !Number.isFinite(parsed) || parsed <= 0)) {
      setBudgetError('请输入大于 0 的每日预算，或显式选择「不设上限」');
      return;
    }
    setBudgetError('');
    setFinishing(true);
    try {
      const saved = await setDailyBudgetRmb(unlimitedBudget ? null : parsed);
      if (!saved) return;
      const persisted = await persistOnboardingState({
        completed: true,
        skipped: false,
        step: 3,
        unlimitedBudget,
        budgetRmb: unlimitedBudget ? null : parsed,
      });
      if (!persisted) return;
      completeOnboarding();
      addToast('欢迎使用 NexusAgent', '已进入工作台，可随时在设置中调整来源、项目与预算');
    } finally {
      setFinishing(false);
    }
  };

  const handleSkip = async () => {
    setFinishing(true);
    try {
      const persisted = await persistOnboardingState({
        completed: true,
        skipped: true,
        step,
        unlimitedBudget: dailyBudgetRmb == null,
        budgetRmb: dailyBudgetRmb,
      });
      if (!persisted) return;
      completeOnboarding();
    } finally {
      setFinishing(false);
    }
  };

  const steps = [
    { num: 1 as const, label: '接入 Agent' },
    { num: 2 as const, label: '添加项目' },
    { num: 3 as const, label: '每日预算' },
  ];

  return (
    <>
      <div
        data-testid="first-launch-onboarding"
        className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-center justify-center p-4"
      >
        <div className="w-full max-w-[580px] rounded-[16px] border border-[var(--color-border)] bg-[var(--color-surface)] shadow-2xl overflow-hidden flex flex-col">
          {/* Header & Stepper */}
          <div className="px-6 pt-5 pb-4 border-b border-[var(--color-border)] bg-[var(--color-panel)]">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span className="w-7 h-7 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] flex items-center justify-center">
                  <Sparkles className="w-3.5 h-3.5" />
                </span>
                <div>
                  <h2 className="text-[16px] font-semibold text-[var(--color-text)]">
                    初始化你的本地工作台
                  </h2>
                  <p className="text-[12px] text-[var(--color-text-secondary)]">
                    3 步完成准备，后续可随时在「设置 → 关于与更新」中重新打开
                  </p>
                </div>
              </div>
              <button
                type="button"
                data-testid="onboarding-skip-btn"
                disabled={finishing}
                onClick={() => void handleSkip()}
                className="text-[12px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                稍后再说
              </button>
            </div>

            <div className="mt-4 grid grid-cols-3 gap-2">
              {steps.map((s) => {
                const active = step === s.num;
                const done = step > s.num;
                return (
                  <button
                    key={s.num}
                    type="button"
                    onClick={() => setStep(s.num)}
                    className={`px-3 py-1.5 rounded-[8px] border text-left flex items-center gap-2 transition-colors cursor-pointer ${
                      active
                        ? 'border-[var(--color-text)] bg-[var(--color-surface)] text-[var(--color-text)]'
                        : 'border-[var(--color-border)] bg-[var(--color-bg)] text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
                    }`}
                  >
                    <span
                      className={`w-5 h-5 rounded-full text-[11px] font-mono font-semibold flex items-center justify-center shrink-0 ${
                        done
                          ? 'bg-[var(--color-success)] text-white'
                          : active
                          ? 'bg-[var(--color-text)] text-[var(--color-surface)]'
                          : 'bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)]'
                      }`}
                    >
                      {done ? <Check className="w-3 h-3" /> : s.num}
                    </span>
                    <span className="text-[12.5px] font-medium truncate">{s.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Step Body */}
          <div className="p-6 max-h-[60vh] overflow-y-auto space-y-4">
            {step === 1 && (
              <div className="space-y-4" data-testid="onboarding-step-1">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-[14px] font-semibold text-[var(--color-text)]">
                      ① 接入已有 Agent
                    </div>
                    <p className="text-[12.5px] text-[var(--color-text-secondary)] mt-0.5">
                      复用你本机已登录的编码 Agent 订阅或本地模型网关，平台本身不代管模型密钥。
                    </p>
                  </div>
                  <button
                    type="button"
                    data-testid="onboarding-detect-btn"
                    disabled={isDetectingOnboarding}
                    aria-label="检测本机登录态"
                    onClick={handleDetectAll}
                    className="h-8 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12px] font-medium text-[var(--color-text)] inline-flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>
                      {isDetectingOnboarding ? '检测中…' : '检测本机登录态'}
                    </span>
                  </button>
                </div>

                {detectHint && (
                  <div className="px-3.5 py-2 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-panel)] text-[12px] text-[var(--color-text-secondary)]">
                    {detectHint}
                  </div>
                )}

                <div className="rounded-[12px] border border-[var(--color-border)] divide-y divide-[var(--color-border)] overflow-hidden">
                  {primaryProviders.map((prov) => {
                    const ready =
                      prov.kind === 'subscription'
                        ? prov.enabled && Boolean(prov.loggedIn)
                        : prov.enabled && prov.configured;
                    const detectionView =
                      prov.kind === 'subscription'
                        ? describeAgentDetection(agentDetections[prov.id])
                        : null;
                    const realDetectionLabel =
                      isRealDataMode && detectionView
                        ? detectionView.label
                        : null;
                    const badgeTone =
                      realDetectionLabel && detectionView
                        ? detectionView.tone === 'success'
                          ? 'bg-[var(--color-success-bg)] text-[var(--color-success)]'
                          : detectionView.tone === 'danger'
                            ? 'bg-[var(--color-danger-bg)] text-[var(--color-danger)]'
                            : detectionView.tone === 'warning'
                              ? 'bg-[var(--color-warning-bg)] text-[var(--color-warning)]'
                              : 'bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)]'
                        : ready
                          ? 'bg-[var(--color-success-bg)] text-[var(--color-success)]'
                          : 'bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)]';
                    return (
                      <div
                        key={prov.id}
                        className="px-4 py-3 flex items-center justify-between gap-3 bg-[var(--color-surface)]"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <AgentIcon id={prov.id} name={prov.name} size={24} />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="text-[13px] font-medium text-[var(--color-text)]">
                                {prov.name}
                              </span>
                              <span
                                className={`px-1.5 py-0.5 rounded-[5px] text-[10.5px] font-medium ${badgeTone}`}
                              >
                                {ready
                                  ? prov.kind === 'subscription'
                                    ? isRealDataMode
                                      ? realDetectionLabel ?? '未检测'
                                      : '已登录（演示）'
                                    : '已启用'
                                  : '未启用'}
                              </span>
                              {prov.integrationStatus === 'unverified' && (
                                <span className="px-1.5 py-0.5 rounded-[5px] bg-[var(--color-surface-muted)] text-[10.5px] text-[var(--color-text-muted)]">
                                  接入方式待验证
                                </span>
                              )}
                            </div>
                            <div className="text-[11.5px] text-[var(--color-text-muted)] truncate flex items-center gap-1.5 mt-0.5">
                              <span className="truncate">{prov.models.slice(0, 2).join(' / ')}</span>
                              <span className="px-1 py-0.2 rounded bg-[var(--color-surface-muted)] text-[10px] shrink-0">
                                {isRealDataMode ? '未验证模型名' : '演示模型名'}
                              </span>
                            </div>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => {
                            if (ready) {
                              updateModelProvider(prov.id, (prev) => ({
                                ...prev,
                                enabled: false,
                                loggedIn: prev.kind === 'subscription' ? false : prev.loggedIn,
                                configured: false,
                              }));
                            } else {
                              addModelProvider(prov.id);
                            }
                          }}
                          className={`h-7 px-2.5 rounded-[7px] text-[12px] font-medium shrink-0 cursor-pointer ${
                            ready
                              ? 'border border-[var(--color-border)] text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
                              : 'bg-[var(--color-text)] text-[var(--color-surface)] hover:opacity-90'
                          }`}
                        >
                          {ready ? '停用' : '启用'}
                        </button>
                      </div>
                    );
                  })}
                </div>

                {/* Folded Unverified Mainstream Agents */}
                <div className="rounded-[12px] border border-[var(--color-border)] overflow-hidden">
                  <button
                    type="button"
                    data-testid="onboarding-more-agents-toggle"
                    onClick={() => setShowMoreAgents((v) => !v)}
                    className="w-full px-4 py-2.5 bg-[var(--color-panel)] hover:bg-[var(--color-surface-hover)] flex items-center justify-between text-[12.5px] font-medium text-[var(--color-text-secondary)] cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      {showMoreAgents ? (
                        <ChevronDown className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5" />
                      )}
                      <span>更多主流 Agent（{moreProviders.length} 项）</span>
                    </span>
                    <span className="text-[11px] text-[var(--color-text-muted)]">
                      接入方式待验证
                    </span>
                  </button>

                  {showMoreAgents && (
                    <div className="divide-y divide-[var(--color-border)] bg-[var(--color-surface)]">
                      {moreProviders.map((prov) => {
                        const ready = prov.enabled && prov.configured;
                        return (
                          <div
                            key={prov.id}
                            className="px-4 py-2.5 flex items-center justify-between gap-3"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <AgentIcon id={prov.id} name={prov.name} size={20} />
                              <span className="text-[12.5px] font-medium text-[var(--color-text)]">
                                {prov.name}
                              </span>
                              <span className="px-1.5 py-0.5 rounded-[5px] bg-[var(--color-surface-muted)] text-[10.5px] text-[var(--color-text-muted)]">
                                接入方式待验证
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                if (ready) {
                                  updateModelProvider(prov.id, (prev) => ({
                                    ...prev,
                                    enabled: false,
                                    configured: false,
                                    loggedIn: false,
                                  }));
                                } else {
                                  addModelProvider(prov.id);
                                }
                              }}
                              className="h-7 px-2.5 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[11.5px] text-[var(--color-text)] cursor-pointer shrink-0"
                            >
                              {ready ? '已添加' : '加入列表'}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            )}

            {step === 2 && (
              <div className="space-y-4" data-testid="onboarding-step-2">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-[14px] font-semibold text-[var(--color-text)]">
                      ② 添加本地项目目录
                    </div>
                    <p className="text-[12.5px] text-[var(--color-text-secondary)] mt-0.5">
                      选择要工作的文件夹（支持 Git 仓库或普通文档目录），不会修改未授权目录。
                    </p>
                  </div>
                  <button
                    type="button"
                    data-testid="onboarding-add-folder-btn"
                    onClick={() => setFolderModalOpen(true)}
                    className="h-8 px-3 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] text-[12px] font-medium inline-flex items-center gap-1.5 shrink-0 cursor-pointer hover:opacity-90"
                  >
                    <FolderPlus className="w-3.5 h-3.5" />
                    <span>选择文件夹…</span>
                  </button>
                </div>

                <div className="rounded-[12px] border border-[var(--color-border)] divide-y divide-[var(--color-border)] max-h-[210px] overflow-y-auto">
                  {projects.slice(0, 5).map((p) => (
                    <div
                      key={p.id}
                      className="px-4 py-2.5 flex items-center justify-between gap-3 bg-[var(--color-surface)]"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <Folder className="w-4 h-4 text-[var(--color-text-secondary)] shrink-0" />
                        <div className="min-w-0">
                          <div className="text-[13px] font-medium text-[var(--color-text)] truncate">
                            {p.name}
                          </div>
                          <div className="text-[11.5px] font-mono text-[var(--color-text-muted)] truncate">
                            {middleTruncatePath(p.directory, 48)}
                          </div>
                        </div>
                      </div>
                      <span className="text-[11px] font-mono text-[var(--color-text-secondary)] shrink-0">
                        {p.isGit === false ? '无 Git' : p.branch}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {step === 3 && (
              <div className="space-y-4" data-testid="onboarding-step-3">
                <div>
                  <div className="text-[14px] font-semibold text-[var(--color-text)]">
                    ③ 设置每日预算
                  </div>
                  <p className="text-[12.5px] text-[var(--color-text-secondary)] mt-0.5">
                    默认预填 ¥20，可自行修改。消耗达到 80% 时提示，达到 100%
                    自动暂停新运行；只有显式选择「不设上限」才会关闭拦截。
                  </p>
                </div>

                <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-panel)] p-4 space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <label className="flex items-center gap-2 text-[13px] font-medium text-[var(--color-text)]">
                      <Wallet className="w-4 h-4 text-[var(--color-text-secondary)]" />
                      <span>每日预算上限（元 / RMB）</span>
                    </label>
                    <button
                      type="button"
                      data-testid="onboarding-budget-unlimited-btn"
                      aria-pressed={unlimitedBudget}
                      onClick={() => {
                        setUnlimitedBudget((value) => !value);
                        setBudgetError('');
                      }}
                      className={`h-7 px-2.5 rounded-[7px] border text-[11.5px] font-medium cursor-pointer ${
                        unlimitedBudget
                          ? 'border-[var(--color-text)] bg-[var(--color-text)] text-[var(--color-surface)]'
                          : 'border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
                      }`}
                    >
                      不设上限
                    </button>
                  </div>
                  <input
                    type="number"
                    min={0.01}
                    step={1}
                    data-testid="onboarding-budget-input"
                    value={budgetDraft}
                    onChange={(e) => {
                      setBudgetDraft(e.target.value);
                      setUnlimitedBudget(false);
                      setBudgetError('');
                    }}
                    placeholder="例如 20"
                    className="w-full h-9 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] font-mono text-[13px] text-[var(--color-text)] placeholder:text-[var(--color-text-muted)] focus:outline-none focus:border-[var(--color-text)]"
                  />
                  {budgetError && (
                    <p className="text-[11.5px] text-[var(--color-danger)] leading-snug">
                      {budgetError}
                    </p>
                  )}
                  <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--color-text-muted)]">
                    <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      {unlimitedBudget
                        ? '已显式选择不设上限，保存后不触发 80% 预警或 100% 暂停。'
                        : '可随时在「设置 → 偏好设置」中修改或改为不设上限。'}
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Footer Controls */}
          <div className="px-6 py-3.5 border-t border-[var(--color-border)] bg-[var(--color-panel)] flex items-center justify-between gap-3">
            <div className="text-[12px] text-[var(--color-text-muted)]">
              {step === 1
                ? `已就绪 ${readyCount} 个来源`
                : step === 2
                ? `当前已挂载 ${projects.length} 个项目`
                : unlimitedBudget
                ? '不设每日预算上限'
                : budgetDraft.trim()
                ? `预算上限：¥${budgetDraft.trim()} / 天`
                : '请填写预算或选择不设上限'}
            </div>

            <div className="flex items-center gap-2">
              {step > 1 && (
                <button
                  type="button"
                  onClick={() => setStep((s) => (s === 3 ? 2 : 1))}
                  className="h-8 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12.5px] font-medium text-[var(--color-text)] cursor-pointer"
                >
                  上一步
                </button>
              )}
              {step < 3 ? (
                <button
                  type="button"
                  data-testid="onboarding-next-btn"
                  onClick={() => setStep((s) => (s === 1 ? 2 : 3))}
                  className="h-8 px-4 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] text-[12.5px] font-medium hover:opacity-90 cursor-pointer"
                >
                  下一步
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="onboarding-finish-btn"
                  disabled={finishing}
                  onClick={() => void handleFinish()}
                  className="h-8 px-4 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] text-[12.5px] font-medium hover:opacity-90 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {finishing ? '正在保存…' : '进入工作台'}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      <LocalFolderModal isOpen={folderModalOpen} onClose={() => setFolderModalOpen(false)} />
    </>
  );
};
