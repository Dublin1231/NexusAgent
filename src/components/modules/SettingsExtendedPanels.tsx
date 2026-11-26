import React, { useState, useEffect } from 'react';
import {
  ArchiveRestore,
  Check,
  Copy,
  Download,
  Globe,
  Mic,
  Monitor,
  Plus,
  RefreshCw,
  RotateCcw,
  Smartphone,
  Sparkles,
  Trash2,
  Upload,
  UserPlus,
  Webhook,
} from 'lucide-react';
import { ModelProviderConfig, SettingsTabId } from '../../types/platform';
import { CustomSelect } from '../common/CustomSelect';

const EXT_SETTINGS_STORAGE_KEY = 'nexus_extended_settings_v1';

export interface ExtendedSettingsState {
  // 偏好设置 - 编辑器 / 会话 / 应用 / 通知 / 配置
  showPrediction: boolean;
  messageSuggestionModel: string;
  followupBehavior: 'queue' | 'steer';
  replyStyle: 'normal' | 'learning' | 'explanatory';
  titleGenerationModel: string;
  autoLaunch: boolean;
  devDebugLogs: boolean;
  desktopNotify: boolean;
  soundNotify: boolean;
  friendInAppToast: boolean;
  defaultApprovalMode: 'confirm' | 'full';

  // 语音
  voiceEnabled: boolean;
  voiceLanguage: string;
  voicePushToTalk: string;
  voiceAutoSend: boolean;
  voiceTtsEnabled: boolean;

  // 工作树
  worktreeBaseDir: string;
  worktreeBranchPrefix: string;
  worktreeAutoCleanup: boolean;
  worktreeMaxParallel: number;

  // 桌宠
  petEnabled: boolean;
  petStyle: 'minimal' | 'pixel' | 'orb';
  petShowTaskBubble: boolean;
  petClickAction: 'open-start' | 'open-inbox' | 'toggle-window';

  // 多模态模型
  visionModel: string;
  docParseModel: string;
  asrModel: string;
  imageGenModel: string;

  // 联网
  webSearchEnabled: boolean;
  webSearchProvider: 'auto' | 'bing' | 'duckduckgo' | 'searxng';
  webSearchEndpoint: string;
  webSearchMaxResults: number;

  // 梦（后台记忆整理）
  dreamEnabled: boolean;
  dreamSchedule: 'idle-30m' | 'nightly-02' | 'manual';
  dreamConsolidateMemory: boolean;
  dreamPruneStaleContext: boolean;

  // 扩展与集成：浏览器 / 电脑操控 / 远程控制
  browserEnabled: boolean;
  browserMode: 'headless' | 'visible';
  browserIsolateProfile: boolean;
  computerUseMode: 'off' | 'confirm' | 'allowlist';
  computerUseRedactSensitive: boolean;
  remoteControlEnabled: boolean;
  remoteControlPermission: 'readonly' | 'approve-only' | 'full';
}

const DEFAULT_EXT_SETTINGS: ExtendedSettingsState = {
  showPrediction: true,
  messageSuggestionModel: '跟随会话主模型',
  followupBehavior: 'queue',
  replyStyle: 'normal',
  titleGenerationModel: '跟随会话主模型',
  autoLaunch: false,
  devDebugLogs: false,
  desktopNotify: true,
  soundNotify: true,
  friendInAppToast: true,
  defaultApprovalMode: 'confirm',

  voiceEnabled: true,
  voiceLanguage: '中文（普通话）',
  voicePushToTalk: '长按空格',
  voiceAutoSend: false,
  voiceTtsEnabled: false,

  worktreeBaseDir: '.nexus/worktrees',
  worktreeBranchPrefix: 'work/',
  worktreeAutoCleanup: true,
  worktreeMaxParallel: 4,

  petEnabled: false,
  petStyle: 'minimal',
  petShowTaskBubble: true,
  petClickAction: 'open-start',

  visionModel: '跟随会话主模型',
  docParseModel: '跟随会话主模型',
  asrModel: 'whisper-large-v3-turbo',
  imageGenModel: '未配置',

  webSearchEnabled: true,
  webSearchProvider: 'auto',
  webSearchEndpoint: 'http://127.0.0.1:8888',
  webSearchMaxResults: 6,

  dreamEnabled: false,
  dreamSchedule: 'nightly-02',
  dreamConsolidateMemory: true,
  dreamPruneStaleContext: true,

  browserEnabled: true,
  browserMode: 'headless',
  browserIsolateProfile: true,
  computerUseMode: 'confirm',
  computerUseRedactSensitive: true,
  remoteControlEnabled: false,
  remoteControlPermission: 'approve-only',
};

export function useExtendedSettings() {
  const [state, setState] = useState<ExtendedSettingsState>(() => {
    try {
      const raw = localStorage.getItem(EXT_SETTINGS_STORAGE_KEY);
      if (raw) {
        return { ...DEFAULT_EXT_SETTINGS, ...JSON.parse(raw) };
      }
    } catch {
      // ignore storage failure
    }
    return DEFAULT_EXT_SETTINGS;
  });

  useEffect(() => {
    try {
      localStorage.setItem(EXT_SETTINGS_STORAGE_KEY, JSON.stringify(state));
    } catch {
      // ignore storage failure
    }
  }, [state]);

  const update = <K extends keyof ExtendedSettingsState>(
    key: K,
    value: ExtendedSettingsState[K]
  ) => {
    setState((prev) => ({ ...prev, [key]: value }));
  };

  const resetAll = () => {
    setState(DEFAULT_EXT_SETTINGS);
  };

  return { state, update, resetAll };
}

/** Crisp Klaus-style toggle switch */
export const KlausSwitch: React.FC<{
  checked: boolean;
  onChange: (next: boolean) => void;
  ariaLabel: string;
  testId?: string;
}> = ({ checked, onChange, ariaLabel, testId }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={ariaLabel}
    data-testid={testId}
    onClick={() => onChange(!checked)}
    className={`relative inline-flex h-[22px] w-[38px] shrink-0 items-center rounded-full transition-colors cursor-pointer ${
      checked
        ? 'bg-[var(--color-text)]'
        : 'bg-black/[0.14] dark:bg-white/[0.16]'
    }`}
  >
    <span
      className={`inline-block h-[16px] w-[16px] transform rounded-full bg-[var(--color-surface)] shadow-xs transition-transform ${
        checked ? 'translate-x-[19px]' : 'translate-x-[3px]'
      }`}
    />
  </button>
);

/** Crisp Klaus-style inline segmented buttons (matches 排队/引导 & 常规/学习/解释) */
export function KlausSegmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { id: T; label: string }[];
  onChange: (next: T) => void;
}) {
  return (
    <div className="inline-flex items-center gap-1 shrink-0">
      {options.map((opt) => {
        const active = value === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            onClick={() => onChange(opt.id)}
            className={`h-7 px-2.5 rounded-[7px] text-[12.5px] transition-colors cursor-pointer ${
              active
                ? 'bg-[var(--color-surface-muted)] text-[var(--color-text)] font-medium'
                : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

/** Crisp Klaus-style compact select (backed by CustomSelect, no native select) */
export const KlausSelect: React.FC<{
  value: string;
  options: string[];
  onChange: (next: string) => void;
  ariaLabel: string;
}> = ({ value, options, onChange, ariaLabel }) => (
  <CustomSelect
    ariaLabel={ariaLabel}
    value={value}
    options={options.map((opt) => ({ value: opt, label: opt }))}
    onChange={onChange}
    size="sm"
    align="right"
    className="min-w-[168px] shrink-0"
  />
);

/** Row inside a Klaus Settings Group Card */
const SettingRow: React.FC<{
  title: string;
  desc?: string;
  control: React.ReactNode;
}> = ({ title, desc, control }) => (
  <div className="px-5 py-3.5 flex items-center justify-between gap-6">
    <div className="min-w-0">
      <div className="text-[13.5px] font-medium text-[var(--color-text)]">{title}</div>
      {desc && (
        <div className="text-[12px] text-[var(--color-text-secondary)] mt-0.5 leading-relaxed">
          {desc}
        </div>
      )}
    </div>
    <div className="shrink-0">{control}</div>
  </div>
);

interface PreferencesKlausBlocksProps {
  ext: ExtendedSettingsState;
  updateExt: <K extends keyof ExtendedSettingsState>(
    key: K,
    value: ExtendedSettingsState[K]
  ) => void;
  resetExt: () => void;
  allModelOptions: string[];
  addToast: (title: string, desc?: string, variant?: 'success' | 'warning' | 'danger') => void;
}

export const PreferencesKlausBlocks: React.FC<PreferencesKlausBlocksProps> = ({
  ext,
  updateExt,
  resetExt,
  allModelOptions,
  addToast,
}) => {
  const modelChoices = ['跟随会话主模型', ...allModelOptions];

  const handleExportConfig = () => {
    try {
      const json = JSON.stringify(ext, null, 2);
      navigator.clipboard?.writeText(json).catch(() => {});
      addToast('配置已复制到剪贴板', '已导出当前本地偏好配置 JSON');
    } catch {
      addToast('导出完成', '已生成当前偏好配置快照');
    }
  };

  return (
    <div className="space-y-6">
      {/* 编辑器 */}
      <section className="space-y-2.5">
        <h2 className="text-[13px] font-semibold text-[var(--color-text)] px-0.5">编辑器</h2>
        <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] divide-y divide-[var(--color-border)]">
          <SettingRow
            title="显示预测内容"
            desc="根据对话内容预测你的下一条消息"
            control={
              <KlausSwitch
                checked={ext.showPrediction}
                onChange={(v) => updateExt('showPrediction', v)}
                ariaLabel="显示预测内容"
                testId="pref-show-prediction"
              />
            }
          />
          <SettingRow
            title="消息推荐"
            control={
              <KlausSelect
                value={ext.messageSuggestionModel}
                options={[...modelChoices, '关闭']}
                onChange={(v) => updateExt('messageSuggestionModel', v)}
                ariaLabel="消息推荐模型"
              />
            }
          />
        </div>
      </section>

      {/* 会话 */}
      <section className="space-y-2.5">
        <h2 className="text-[13px] font-semibold text-[var(--color-text)] px-0.5">会话</h2>
        <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] divide-y divide-[var(--color-border)]">
          <SettingRow
            title="后续消息行为"
            desc="任务运行中发送新消息时的默认方式：“排队”会等当前回合结束后再处理，“引导”会立即注入当前运行。"
            control={
              <KlausSegmented
                value={ext.followupBehavior}
                options={[
                  { id: 'queue', label: '排队' },
                  { id: 'steer', label: '引导' },
                ]}
                onChange={(v) => {
                  updateExt('followupBehavior', v);
                  addToast('后续消息行为已更新', v === 'queue' ? '默认排队等待' : '默认立即引导');
                }}
              />
            }
          />
          <SettingRow
            title="回复风格"
            desc="兼顾效率与可读性的默认回复方式"
            control={
              <KlausSegmented
                value={ext.replyStyle}
                options={[
                  { id: 'normal', label: '常规' },
                  { id: 'learning', label: '学习' },
                  { id: 'explanatory', label: '解释' },
                ]}
                onChange={(v) => updateExt('replyStyle', v)}
              />
            }
          />
          <SettingRow
            title="标题生成"
            control={
              <KlausSelect
                value={ext.titleGenerationModel}
                options={[...modelChoices, '关闭']}
                onChange={(v) => updateExt('titleGenerationModel', v)}
                ariaLabel="标题生成模型"
              />
            }
          />
        </div>
      </section>

      {/* 应用 */}
      <section className="space-y-2.5">
        <h2 className="text-[13px] font-semibold text-[var(--color-text)] px-0.5">应用</h2>
        <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] divide-y divide-[var(--color-border)]">
          <SettingRow
            title="开机自动启动"
            desc="登录电脑时自动启动 NexusAgent（桌面端接入后生效）"
            control={
              <KlausSwitch
                checked={ext.autoLaunch}
                onChange={(v) => updateExt('autoLaunch', v)}
                ariaLabel="开机自动启动"
              />
            }
          />
          <SettingRow
            title="开发调试日志"
            desc="在本地记录模型请求与响应的详细诊断日志，仅用于排查异常问题。"
            control={
              <KlausSwitch
                checked={ext.devDebugLogs}
                onChange={(v) => updateExt('devDebugLogs', v)}
                ariaLabel="开发调试日志"
              />
            }
          />
        </div>
      </section>

      {/* 通知 */}
      <section className="space-y-2.5">
        <h2 className="text-[13px] font-semibold text-[var(--color-text)] px-0.5">通知</h2>
        <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] divide-y divide-[var(--color-border)]">
          <SettingRow
            title="桌面通知"
            desc="当任务完成、失败、需要输入或渠道断线时显示系统通知"
            control={
              <KlausSwitch
                checked={ext.desktopNotify}
                onChange={(v) => updateExt('desktopNotify', v)}
                ariaLabel="桌面通知"
              />
            }
          />
          <SettingRow
            title="声音通知"
            desc="NexusAgent 处于后台时，在任务完成或等待你处理时播放提示音"
            control={
              <KlausSwitch
                checked={ext.soundNotify}
                onChange={(v) => updateExt('soundNotify', v)}
                ariaLabel="声音通知"
              />
            }
          />
          <SettingRow
            title="好友消息应用内提示"
            desc="当前正在使用 NexusAgent 窗口时，收到好友消息或自动启动的好友任务会在界面内弹出轻提示"
            control={
              <KlausSwitch
                checked={ext.friendInAppToast}
                onChange={(v) => updateExt('friendInAppToast', v)}
                ariaLabel="好友消息应用内提示"
              />
            }
          />
        </div>
      </section>

      {/* 配置 */}
      <section className="space-y-2.5">
        <h2 className="text-[13px] font-semibold text-[var(--color-text)] px-0.5">配置</h2>
        <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] divide-y divide-[var(--color-border)]">
          <SettingRow
            title="新建任务默认权限"
            desc="控制新建目标时的默认执行审批策略"
            control={
              <KlausSegmented
                value={ext.defaultApprovalMode}
                options={[
                  { id: 'confirm', label: '按需确认' },
                  { id: 'full', label: '完全访问' },
                ]}
                onChange={(v) => updateExt('defaultApprovalMode', v)}
              />
            }
          />
          <SettingRow
            title="配置文件管理"
            desc="导出当前偏好配置 JSON 或恢复默认设置"
            control={
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleExportConfig}
                  className="h-8 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12.5px] text-[var(--color-text)] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5 text-[var(--color-text-secondary)]" />
                  <span>导出配置</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    resetExt();
                    addToast('已恢复默认偏好设置');
                  }}
                  className="h-8 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12.5px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>重置</span>
                </button>
              </div>
            }
          />
        </div>
      </section>
    </div>
  );
};

interface ExtendedSettingsTabViewProps {
  tab: SettingsTabId;
  ext: ExtendedSettingsState;
  updateExt: <K extends keyof ExtendedSettingsState>(
    key: K,
    value: ExtendedSettingsState[K]
  ) => void;
  modelProviders: ModelProviderConfig[];
  addToast: (title: string, desc?: string, variant?: 'success' | 'warning' | 'danger') => void;
}

export const ExtendedSettingsTabView: React.FC<ExtendedSettingsTabViewProps> = ({
  tab,
  ext,
  updateExt,
  modelProviders,
  addToast,
}) => {
  // Local interactive states for list-based tabs (friends, archived-chats, hooks)
  const [friends, setFriends] = useState([
    { id: 'f-1', name: '林晨', handle: '@linchen', status: '在线', note: '共享前端架构与评测工作流' },
    { id: 'f-2', name: '苏晴', handle: '@suqing', status: '离线', note: '产品与增长文案协作' },
  ]);
  const [friendDraft, setFriendDraft] = useState('');

  const [archivedItems, setArchivedItems] = useState([
    { id: 'arch-1', title: 'v1.2 支付回调幂等性排查', project: '客服智能平台', date: '2026-10-28', count: 14 },
    { id: 'arch-2', title: '官网首屏文案与落地页梳理', project: 'Q4 品牌增长与内容营销', date: '2026-10-19', count: 9 },
    { id: 'arch-3', title: 'CI 构建缓存命中率优化', project: 'apk_analysis', date: '2026-10-06', count: 18 },
  ]);

  const [hooks, setHooks] = useState([
    {
      id: 'hk-1',
      event: '代码修改后',
      command: 'pnpm typecheck',
      enabled: true,
    },
    {
      id: 'hk-2',
      event: '任务完成时',
      command: 'notify-send "NexusAgent 任务已完成"',
      enabled: false,
    },
  ]);
  const [hookEvent, setHookEvent] = useState('代码修改后');
  const [hookCmd, setHookCmd] = useState('');

  const allModels = Array.from(
    new Set(modelProviders.flatMap((p) => p.models))
  );

  // 1. 好友
  if (tab === 'friends') {
    return (
      <div className="max-w-[780px] mx-auto pt-2 space-y-6" data-testid="settings-section-friends">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-[20px] font-semibold text-[var(--color-text)]">好友</h1>
            <p className="text-[13px] text-[var(--color-text-secondary)] mt-1">
              管理跨工作区协作联系人与任务共享权限（演示数据）
            </p>
          </div>
          <span className="px-2.5 py-1 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-panel)] text-[11.5px] text-[var(--color-text-secondary)]">
            演示数据
          </span>
        </div>

        <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] p-4 flex items-center gap-2">
          <input
            type="text"
            value={friendDraft}
            onChange={(e) => setFriendDraft(e.target.value)}
            placeholder="输入好友昵称或 @句柄添加联系人…"
            className="flex-1 h-9 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-bg)] text-[13px] text-[var(--color-text)] focus:outline-none focus:border-[var(--color-text-secondary)]"
          />
          <button
            type="button"
            onClick={() => {
              const name = friendDraft.trim();
              if (!name) return;
              setFriends((prev) => [
                {
                  id: `f-${Date.now()}`,
                  name: name.replace(/^@/, ''),
                  handle: name.startsWith('@') ? name : `@${name.toLowerCase()}`,
                  status: '已邀请',
                  note: '等待对方确认',
                },
                ...prev,
              ]);
              setFriendDraft('');
              addToast('已发送好友邀请（演示）', name);
            }}
            className="h-9 px-3.5 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] text-[12.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
          >
            <UserPlus className="w-3.5 h-3.5" />
            <span>添加好友</span>
          </button>
        </div>

        <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] divide-y divide-[var(--color-border)]">
          {friends.map((f) => (
            <div key={f.id} className="px-5 py-3.5 flex items-center justify-between gap-4">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-9 h-9 rounded-full bg-[var(--color-surface-muted)] text-[var(--color-text)] text-[13px] font-medium flex items-center justify-center shrink-0">
                  {f.name.slice(0, 1)}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-[13.5px] font-medium text-[var(--color-text)]">{f.name}</span>
                    <span className="text-[12px] font-mono text-[var(--color-text-muted)]">{f.handle}</span>
                    <span className="px-1.5 py-0.5 rounded-[5px] bg-[var(--color-surface-muted)] text-[11px] text-[var(--color-text-secondary)]">
                      {f.status}
                    </span>
                  </div>
                  <div className="text-[12px] text-[var(--color-text-secondary)] mt-0.5 truncate">
                    {f.note}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setFriends((prev) => prev.filter((item) => item.id !== f.id));
                  addToast('已移除联系人', f.name);
                }}
                className="h-7 px-2.5 rounded-[7px] text-[12px] text-[var(--color-text-secondary)] hover:text-[var(--color-danger)] hover:bg-[var(--color-danger-bg)] cursor-pointer"
              >
                移除
              </button>
            </div>
          ))}
        </div>
      </div>
    );
  }

  // 2. 语音
  if (tab === 'voice') {
    return (
      <div className="max-w-[780px] mx-auto pt-2 space-y-6" data-testid="settings-section-voice">
        <div>
          <h1 className="text-[20px] font-semibold text-[var(--color-text)]">语音</h1>
          <p className="text-[13px] text-[var(--color-text-secondary)] mt-1">
            配置语音输入识别语言、快捷键触发与语音播报选项
          </p>
        </div>
        <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] divide-y divide-[var(--color-border)]">
          <SettingRow
            title="启用语音输入"
            desc="允许通过麦克风口述目标并转为文字（当前仅保存偏好，需桌面端授权麦克风）"
            control={
              <KlausSwitch
                checked={ext.voiceEnabled}
                onChange={(v) => updateExt('voiceEnabled', v)}
                ariaLabel="启用语音输入"
              />
            }
          />
          <SettingRow
            title="识别语言"
            control={
              <KlausSelect
                value={ext.voiceLanguage}
                options={['中文（普通话）', '中英混合', 'English (US)', '日本語']}
                onChange={(v) => updateExt('voiceLanguage', v)}
                ariaLabel="语音识别语言"
              />
            }
          />
          <SettingRow
            title="按键说话方式"
            control={
              <KlausSelect
                value={ext.voicePushToTalk}
                options={['长按空格', '双击 Option / Alt', '手动点击录音']}
                onChange={(v) => updateExt('voicePushToTalk', v)}
                ariaLabel="按键说话方式"
              />
            }
          />
          <SettingRow
            title="转写完成后自动发送"
            desc="关闭时仅填入输入框，方便发送前二次校对"
            control={
              <KlausSwitch
                checked={ext.voiceAutoSend}
                onChange={(v) => updateExt('voiceAutoSend', v)}
                ariaLabel="转写完成后自动发送"
              />
            }
          />
          <SettingRow
            title="语音播报回复"
            desc="任务完成或等待审批时以语音摘要播报"
            control={
              <KlausSwitch
                checked={ext.voiceTtsEnabled}
                onChange={(v) => updateExt('voiceTtsEnabled', v)}
                ariaLabel="语音播报回复"
              />
            }
          />
        </div>
        <div className="flex items-center gap-2 text-[12px] text-[var(--color-text-muted)]">
          <Mic className="w-3.5 h-3.5" />
          <span>当前仅保存配置，语音采集与本机 ASR 模型将在桌面端版本接入。</span>
        </div>
      </div>
    );
  }

  // 3. 工作树
  if (tab === 'worktree') {
    return (
      <div className="max-w-[780px] mx-auto pt-2 space-y-6" data-testid="settings-section-worktree">
        <div>
          <h1 className="text-[20px] font-semibold text-[var(--color-text)]">工作树</h1>
          <p className="text-[13px] text-[var(--color-text-secondary)] mt-1">
            管理 Git 隔离工作树（git worktree）的存放路径、分支前缀与清理策略
          </p>
        </div>
        <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] divide-y divide-[var(--color-border)]">
          <SettingRow
            title="工作树根目录"
            desc="相对项目根目录或绝对路径"
            control={
              <input
                type="text"
                value={ext.worktreeBaseDir}
                onChange={(e) => updateExt('worktreeBaseDir', e.target.value)}
                aria-label="工作树根目录"
                className="w-56 h-8 px-2.5 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-bg)] font-mono text-[12.5px] text-[var(--color-text)]"
              />
            }
          />
          <SettingRow
            title="自动分支前缀"
            desc="并行执行任务新建隔离分支时的命名前缀"
            control={
              <input
                type="text"
                value={ext.worktreeBranchPrefix}
                onChange={(e) => updateExt('worktreeBranchPrefix', e.target.value)}
                aria-label="自动分支前缀"
                className="w-40 h-8 px-2.5 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-bg)] font-mono text-[12.5px] text-[var(--color-text)]"
              />
            }
          />
          <SettingRow
            title="最大并行工作树数量"
            desc="防止同时创建过多工作树占用磁盘空间"
            control={
              <KlausSegmented
                value={String(ext.worktreeMaxParallel)}
                options={[
                  { id: '2', label: '2' },
                  { id: '4', label: '4' },
                  { id: '8', label: '8' },
                ]}
                onChange={(v) => updateExt('worktreeMaxParallel', Number(v))}
              />
            }
          />
          <SettingRow
            title="合并后自动清理工作树"
            desc="任务分支已合入主分支且无未提交更改时自动移除临时目录"
            control={
              <KlausSwitch
                checked={ext.worktreeAutoCleanup}
                onChange={(v) => updateExt('worktreeAutoCleanup', v)}
                ariaLabel="合并后自动清理工作树"
              />
            }
          />
        </div>
      </div>
    );
  }

  // 4. 桌宠
  if (tab === 'desktop-pet') {
    return (
      <div className="max-w-[780px] mx-auto pt-2 space-y-6" data-testid="settings-section-desktop-pet">
        <div>
          <h1 className="text-[20px] font-semibold text-[var(--color-text)]">桌宠</h1>
          <p className="text-[13px] text-[var(--color-text-secondary)] mt-1">
            在桌面角落显示轻量悬浮伴侣，直观反映后台任务运行与待审批提醒
          </p>
        </div>
        <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] divide-y divide-[var(--color-border)]">
          <SettingRow
            title="启用桌面悬浮伴侣"
            desc="仅在桌面客户端环境中置顶显示，浏览器预览中仅保存偏好"
            control={
              <KlausSwitch
                checked={ext.petEnabled}
                onChange={(v) => updateExt('petEnabled', v)}
                ariaLabel="启用桌面悬浮伴侣"
              />
            }
          />
          <SettingRow
            title="外观形象"
            control={
              <KlausSegmented
                value={ext.petStyle}
                options={[
                  { id: 'minimal', label: '极简徽标' },
                  { id: 'pixel', label: '像素助手' },
                  { id: 'orb', label: '光晕球体' },
                ]}
                onChange={(v) => updateExt('petStyle', v)}
              />
            }
          />
          <SettingRow
            title="显示任务进度气泡"
            desc="有执行中任务或待我决策事项时弹出轻量状态提示"
            control={
              <KlausSwitch
                checked={ext.petShowTaskBubble}
                onChange={(v) => updateExt('petShowTaskBubble', v)}
                ariaLabel="显示任务进度气泡"
              />
            }
          />
          <SettingRow
            title="单击桌宠动作"
            control={
              <KlausSelect
                value={
                  ext.petClickAction === 'open-start'
                    ? '唤起起始页输入'
                    : ext.petClickAction === 'open-inbox'
                    ? '打开待我决策'
                    : '显示 / 隐藏主窗口'
                }
                options={['唤起起始页输入', '打开待我决策', '显示 / 隐藏主窗口']}
                onChange={(label) =>
                  updateExt(
                    'petClickAction',
                    label === '唤起起始页输入'
                      ? 'open-start'
                      : label === '打开待我决策'
                      ? 'open-inbox'
                      : 'toggle-window'
                  )
                }
                ariaLabel="单击桌宠动作"
              />
            }
          />
        </div>
      </div>
    );
  }

  // 5. 导入
  if (tab === 'import-data') {
    const sources = [
      { name: 'Codex 本地会话', desc: '从 ~/.codex 读取历史线程与项目偏好', badge: '本地 CLI' },
      { name: 'Claude Code 历史记录', desc: '导入 ~/.claude 项目上下文与记忆片段', badge: '本地 CLI' },
      { name: 'JSON 备份文件', desc: '从之前导出的 NexusAgent 配置文件恢复', badge: '配置文件' },
    ];
    return (
      <div className="max-w-[780px] mx-auto pt-2 space-y-6" data-testid="settings-section-import-data">
        <div>
          <h1 className="text-[20px] font-semibold text-[var(--color-text)]">导入</h1>
          <p className="text-[13px] text-[var(--color-text-secondary)] mt-1">
            从本机已安装的编码 Agent 或备份文件迁移项目配置与历史会话
          </p>
        </div>
        <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] divide-y divide-[var(--color-border)]">
          {sources.map((src) => (
            <div key={src.name} className="px-5 py-4 flex items-center justify-between gap-4">
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-[13.5px] font-medium text-[var(--color-text)]">{src.name}</span>
                  <span className="px-1.5 py-0.5 rounded-[5px] bg-[var(--color-surface-muted)] text-[11px] text-[var(--color-text-secondary)]">
                    {src.badge}
                  </span>
                </div>
                <div className="text-[12px] text-[var(--color-text-secondary)] mt-0.5">{src.desc}</div>
              </div>
              <button
                type="button"
                onClick={() =>
                  addToast(`已触发「${src.name}」扫描（演示）`, '当前浏览器预览未读取真实本机目录')
                }
                className="h-8 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12.5px] font-medium text-[var(--color-text)] inline-flex items-center gap-1.5 cursor-pointer shrink-0"
              >
                <Upload className="w-3.5 h-3.5 text-[var(--color-text-secondary)]" />
                <span>导入</span>
              </button>
            </div>
          ))}
        </div>
      </div>
    );
  }

  // 6. 已归档会话
  if (tab === 'archived-chats') {
    return (
      <div className="max-w-[780px] mx-auto pt-2 space-y-6" data-testid="settings-section-archived-chats">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-[20px] font-semibold text-[var(--color-text)]">已归档会话</h1>
            <p className="text-[13px] text-[var(--color-text-secondary)] mt-1">
              查看已从左侧目标列表隐藏的历史会话，可随时恢复或永久删除
            </p>
          </div>
          {archivedItems.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setArchivedItems([]);
                addToast('已清空全部归档会话');
              }}
              className="h-8 px-3 rounded-[8px] border border-[var(--color-border)] text-[12.5px] text-[var(--color-text-secondary)] hover:text-[var(--color-danger)] cursor-pointer"
            >
              全部清空
            </button>
          )}
        </div>

        <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] divide-y divide-[var(--color-border)]">
          {archivedItems.length === 0 ? (
            <div className="py-12 text-center text-[13px] text-[var(--color-text-muted)]">
              暂无已归档会话
            </div>
          ) : (
            archivedItems.map((item) => (
              <div key={item.id} className="px-5 py-3.5 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-[13.5px] font-medium text-[var(--color-text)] truncate">
                    {item.title}
                  </div>
                  <div className="text-[12px] text-[var(--color-text-muted)] mt-0.5 flex items-center gap-2">
                    <span>{item.project}</span>
                    <span>·</span>
                    <span>{item.count} 条消息</span>
                    <span>·</span>
                    <span className="font-mono">{item.date}</span>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setArchivedItems((prev) => prev.filter((x) => x.id !== item.id));
                      addToast('已恢复会话', `「${item.title}」已回到目标列表`);
                    }}
                    className="h-7 px-2.5 rounded-[7px] border border-[var(--color-border)] hover:bg-[var(--color-surface-hover)] text-[12px] text-[var(--color-text)] inline-flex items-center gap-1 cursor-pointer"
                  >
                    <ArchiveRestore className="w-3.5 h-3.5" />
                    <span>恢复</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setArchivedItems((prev) => prev.filter((x) => x.id !== item.id));
                      addToast('已永久删除', item.title);
                    }}
                    className="h-7 w-7 rounded-[7px] flex items-center justify-center text-[var(--color-text-muted)] hover:text-[var(--color-danger)] hover:bg-[var(--color-danger-bg)] cursor-pointer"
                    aria-label="删除归档"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    );
  }

  // 7. 多模态模型
  if (tab === 'multimodal') {
    const choices = ['跟随会话主模型', ...allModels, '未配置'];
    return (
      <div className="max-w-[780px] mx-auto pt-2 space-y-6" data-testid="settings-section-multimodal">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-[20px] font-semibold text-[var(--color-text)]">多模态模型</h1>
            <p className="text-[13px] text-[var(--color-text-secondary)] mt-1">
              为图像理解、文档解析、语音转写与图像生成分别指定默认模型
            </p>
          </div>
          <span className="px-2.5 py-1 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-panel)] text-[11.5px] text-[var(--color-text-secondary)]">
            当前仅保存配置
          </span>
        </div>
        <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] divide-y divide-[var(--color-border)]">
          <SettingRow
            title="图像与截图理解"
            desc="处理粘贴的界面截图、报错图片与设计稿"
            control={
              <KlausSelect
                value={ext.visionModel}
                options={choices}
                onChange={(v) => updateExt('visionModel', v)}
                ariaLabel="图像理解模型"
              />
            }
          />
          <SettingRow
            title="文档与 PDF 解析"
            desc="提取长文档、表格与架构图纸中的结构化信息"
            control={
              <KlausSelect
                value={ext.docParseModel}
                options={choices}
                onChange={(v) => updateExt('docParseModel', v)}
                ariaLabel="文档解析模型"
              />
            }
          />
          <SettingRow
            title="语音转文字 (ASR)"
            desc="用于语音输入的实时转写模型"
            control={
              <KlausSelect
                value={ext.asrModel}
                options={['whisper-large-v3-turbo', 'gpt-4o-mini-transcribe', '本机模型']}
                onChange={(v) => updateExt('asrModel', v)}
                ariaLabel="语音转文字模型"
              />
            }
          />
          <SettingRow
            title="图像生成"
            desc="生成配图、原型草图与图标资源"
            control={
              <KlausSelect
                value={ext.imageGenModel}
                options={['未配置', 'gpt-image-1', 'gemini-3-pro-image']}
                onChange={(v) => updateExt('imageGenModel', v)}
                ariaLabel="图像生成模型"
              />
            }
          />
        </div>
      </div>
    );
  }

  // 8. 联网
  if (tab === 'web-search') {
    return (
      <div className="max-w-[780px] mx-auto pt-2 space-y-6" data-testid="settings-section-web-search">
        <div>
          <h1 className="text-[20px] font-semibold text-[var(--color-text)]">联网</h1>
          <p className="text-[13px] text-[var(--color-text-secondary)] mt-1">
            配置执行者在排查最新文档、依赖版本与外部信息时的联网检索能力
          </p>
        </div>
        <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] divide-y divide-[var(--color-border)]">
          <SettingRow
            title="允许执行者联网搜索"
            desc="关闭后所有任务仅在本地工作区离线运行"
            control={
              <KlausSwitch
                checked={ext.webSearchEnabled}
                onChange={(v) => updateExt('webSearchEnabled', v)}
                ariaLabel="允许执行者联网搜索"
              />
            }
          />
          <SettingRow
            title="默认搜索引擎"
            control={
              <KlausSegmented
                value={ext.webSearchProvider}
                options={[
                  { id: 'auto', label: '自动聚合' },
                  { id: 'bing', label: 'Bing' },
                  { id: 'duckduckgo', label: 'DuckDuckGo' },
                  { id: 'searxng', label: '自建 SearXNG' },
                ]}
                onChange={(v) => updateExt('webSearchProvider', v)}
              />
            }
          />
          {ext.webSearchProvider === 'searxng' && (
            <SettingRow
              title="SearXNG 接口地址"
              control={
                <input
                  type="text"
                  value={ext.webSearchEndpoint}
                  onChange={(e) => updateExt('webSearchEndpoint', e.target.value)}
                  className="w-60 h-8 px-2.5 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-bg)] font-mono text-[12.5px] text-[var(--color-text)]"
                />
              }
            />
          )}
          <SettingRow
            title="单次检索返回条数"
            control={
              <KlausSegmented
                value={String(ext.webSearchMaxResults)}
                options={[
                  { id: '3', label: '3 条' },
                  { id: '6', label: '6 条' },
                  { id: '10', label: '10 条' },
                ]}
                onChange={(v) => updateExt('webSearchMaxResults', Number(v))}
              />
            }
          />
        </div>
        <div className="flex items-center gap-2 text-[12px] text-[var(--color-text-muted)]">
          <Globe className="w-3.5 h-3.5" />
          <span>可识别的外网写操作命令仍受「预授权规则」高危审批约束（不作 OS 层断网隔离）。</span>
        </div>
      </div>
    );
  }

  // 9. 钩子
  if (tab === 'hooks') {
    return (
      <div className="max-w-[780px] mx-auto pt-2 space-y-6" data-testid="settings-section-hooks">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-[20px] font-semibold text-[var(--color-text)]">钩子</h1>
            <p className="text-[13px] text-[var(--color-text-secondary)] mt-1">
              在任务生命周期的关键节点自动执行本地脚本或校验命令
            </p>
          </div>
          <span className="px-2.5 py-1 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-panel)] text-[11.5px] text-[var(--color-text-secondary)]">
            当前仅保存配置
          </span>
        </div>

        <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] p-4 flex items-center gap-2 flex-wrap">
          <KlausSelect
            value={hookEvent}
            options={['会话开始前', '工具调用前', '代码修改后', '任务完成时']}
            onChange={setHookEvent}
            ariaLabel="钩子触发时机"
          />
          <input
            type="text"
            value={hookCmd}
            onChange={(e) => setHookCmd(e.target.value)}
            placeholder="输入命令，例如 pnpm lint 或 ./scripts/check.sh"
            className="flex-1 min-w-[220px] h-8 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-bg)] font-mono text-[12.5px] text-[var(--color-text)]"
          />
          <button
            type="button"
            onClick={() => {
              const cmd = hookCmd.trim();
              if (!cmd) return;
              setHooks((prev) => [
                ...prev,
                { id: `hk-${Date.now()}`, event: hookEvent, command: cmd, enabled: true },
              ]);
              setHookCmd('');
              addToast('已添加钩子', `${hookEvent} → ${cmd}`);
            }}
            className="h-8 px-3 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] text-[12.5px] font-medium inline-flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>添加</span>
          </button>
        </div>

        <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] divide-y divide-[var(--color-border)]">
          {hooks.map((hk) => (
            <div key={hk.id} className="px-5 py-3.5 flex items-center justify-between gap-4">
              <div className="min-w-0 flex items-center gap-3">
                <Webhook className="w-4 h-4 text-[var(--color-text-muted)] shrink-0" />
                <div className="min-w-0">
                  <div className="text-[12.5px] font-medium text-[var(--color-text)]">{hk.event}</div>
                  <div className="text-[12px] font-mono text-[var(--color-text-secondary)] truncate mt-0.5">
                    {hk.command}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <KlausSwitch
                  checked={hk.enabled}
                  onChange={(next) =>
                    setHooks((prev) =>
                      prev.map((x) => (x.id === hk.id ? { ...x, enabled: next } : x))
                    )
                  }
                  ariaLabel={`开关钩子 ${hk.command}`}
                />
                <button
                  type="button"
                  onClick={() => setHooks((prev) => prev.filter((x) => x.id !== hk.id))}
                  className="text-[var(--color-text-muted)] hover:text-[var(--color-danger)] cursor-pointer"
                  aria-label="删除钩子"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  // 10. 梦（后台记忆与上下文整理）
  if (tab === 'dream') {
    return (
      <div className="max-w-[780px] mx-auto pt-2 space-y-6" data-testid="settings-section-dream">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-[20px] font-semibold text-[var(--color-text)]">梦</h1>
            <p className="text-[13px] text-[var(--color-text-secondary)] mt-1">
              在空闲时段于后台整理长期记忆、提炼项目约定并清理过期上下文
            </p>
          </div>
          <button
            type="button"
            onClick={() =>
              addToast('已排队后台记忆整理（演示）', '将在空闲时汇总近期项目经验')
            }
            className="h-8 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12.5px] text-[var(--color-text)] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5 text-[var(--color-text-secondary)]" />
            <span>立即整理一次</span>
          </button>
        </div>

        <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] divide-y divide-[var(--color-border)]">
          <SettingRow
            title="启用后台记忆整理"
            desc="自动从已完成目标与存证中沉淀项目知识库（仅保存本地偏好）"
            control={
              <KlausSwitch
                checked={ext.dreamEnabled}
                onChange={(v) => updateExt('dreamEnabled', v)}
                ariaLabel="启用后台记忆整理"
              />
            }
          />
          <SettingRow
            title="触发周期"
            control={
              <KlausSegmented
                value={ext.dreamSchedule}
                options={[
                  { id: 'idle-30m', label: '空闲 30 分钟' },
                  { id: 'nightly-02', label: '每日凌晨' },
                  { id: 'manual', label: '仅手动' },
                ]}
                onChange={(v) => updateExt('dreamSchedule', v)}
              />
            }
          />
          <SettingRow
            title="提炼代码库约定与踩坑记录"
            desc="将频繁出现的报错修复与架构决策整理为轻量摘要"
            control={
              <KlausSwitch
                checked={ext.dreamConsolidateMemory}
                onChange={(v) => updateExt('dreamConsolidateMemory', v)}
                ariaLabel="提炼代码库约定"
              />
            }
          />
          <SettingRow
            title="自动压缩过期上下文"
            desc="清理超过 30 天未被引用的临时推理碎片，降低 Token 消耗"
            control={
              <KlausSwitch
                checked={ext.dreamPruneStaleContext}
                onChange={(v) => updateExt('dreamPruneStaleContext', v)}
                ariaLabel="自动压缩过期上下文"
              />
            }
          />
        </div>
      </div>
    );
  }

  // 11. 浏览器
  if (tab === 'browser-ext') {
    return (
      <div className="max-w-[780px] mx-auto pt-2 space-y-6" data-testid="settings-section-browser-ext">
        <div>
          <h1 className="text-[20px] font-semibold text-[var(--color-text)]">浏览器</h1>
          <p className="text-[13px] text-[var(--color-text-secondary)] mt-1">
            配置内置浏览器自动化能力，用于网页验收、截图存证与前端调试
          </p>
        </div>
        <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] divide-y divide-[var(--color-border)]">
          <SettingRow
            title="启用浏览器工具"
            desc="允许执行者打开页面、检查控制台并截取验证画面"
            control={
              <KlausSwitch
                checked={ext.browserEnabled}
                onChange={(v) => updateExt('browserEnabled', v)}
                ariaLabel="启用浏览器工具"
              />
            }
          />
          <SettingRow
            title="运行模式"
            control={
              <KlausSegmented
                value={ext.browserMode}
                options={[
                  { id: 'headless', label: '无头后台' },
                  { id: 'visible', label: '可见窗口' },
                ]}
                onChange={(v) => updateExt('browserMode', v)}
              />
            }
          />
          <SettingRow
            title="独立隔离配置文件"
            desc="不读取你的日常浏览器 Cookie 与已保存密码"
            control={
              <KlausSwitch
                checked={ext.browserIsolateProfile}
                onChange={(v) => updateExt('browserIsolateProfile', v)}
                ariaLabel="独立隔离配置文件"
              />
            }
          />
        </div>
      </div>
    );
  }

  // 12. 电脑操控
  if (tab === 'computer-use') {
    return (
      <div className="max-w-[780px] mx-auto pt-2 space-y-6" data-testid="settings-section-computer-use">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-[20px] font-semibold text-[var(--color-text)]">电脑操控</h1>
            <p className="text-[13px] text-[var(--color-text-secondary)] mt-1">
              控制执行者对本机桌面窗口、鼠标键盘与屏幕截图的访问权限
            </p>
          </div>
          <span className="px-2.5 py-1 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-panel)] text-[11.5px] text-[var(--color-text-secondary)] inline-flex items-center gap-1">
            <Monitor className="w-3 h-3" />
            <span>桌面端能力</span>
          </span>
        </div>
        <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] divide-y divide-[var(--color-border)]">
          <SettingRow
            title="桌面操作授权策略"
            desc="默认每次触发桌面点击或输入前均要求人工确认"
            control={
              <KlausSegmented
                value={ext.computerUseMode}
                options={[
                  { id: 'off', label: '关闭' },
                  { id: 'confirm', label: '每次确认' },
                  { id: 'allowlist', label: '仅白名单应用' },
                ]}
                onChange={(v) => updateExt('computerUseMode', v)}
              />
            }
          />
          <SettingRow
            title="截图敏感区域自动遮罩"
            desc="识别密码框、密钥终端与隐私弹窗并自动打码后再上传上下文"
            control={
              <KlausSwitch
                checked={ext.computerUseRedactSensitive}
                onChange={(v) => updateExt('computerUseRedactSensitive', v)}
                ariaLabel="截图敏感区域自动遮罩"
              />
            }
          />
        </div>
      </div>
    );
  }

  // 13. 远程控制
  if (tab === 'remote-control') {
    return (
      <div className="max-w-[780px] mx-auto pt-2 space-y-6" data-testid="settings-section-remote-control">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-[20px] font-semibold text-[var(--color-text)]">远程控制</h1>
            <p className="text-[13px] text-[var(--color-text-secondary)] mt-1">
              离开电脑时通过手机或安全配对端查看任务进度与处理待我决策审批
            </p>
          </div>
          <span className="px-2.5 py-1 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-panel)] text-[11.5px] text-[var(--color-text-secondary)] inline-flex items-center gap-1">
            <Smartphone className="w-3 h-3" />
            <span>演示配置</span>
          </span>
        </div>

        <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] divide-y divide-[var(--color-border)]">
          <SettingRow
            title="启用远程控制通道"
            desc="开启后可通过端到端加密通道从移动端远程审批（当前仅保存配置）"
            control={
              <KlausSwitch
                checked={ext.remoteControlEnabled}
                onChange={(v) => updateExt('remoteControlEnabled', v)}
                ariaLabel="启用远程控制通道"
              />
            }
          />
          <SettingRow
            title="远程端操作权限"
            control={
              <KlausSegmented
                value={ext.remoteControlPermission}
                options={[
                  { id: 'readonly', label: '仅查看' },
                  { id: 'approve-only', label: '查看与审批' },
                  { id: 'full', label: '完整控制' },
                ]}
                onChange={(v) => updateExt('remoteControlPermission', v)}
              />
            }
          />
          <SettingRow
            title="设备配对码"
            desc="一次性演示配对码，不会建立真实公网连接"
            control={
              <div className="flex items-center gap-2">
                <span className="px-2.5 py-1 rounded-[7px] bg-[var(--color-panel)] border border-[var(--color-border)] font-mono text-[12.5px] text-[var(--color-text)]">
                  NX-8492-DEMO
                </span>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard?.writeText('NX-8492-DEMO').catch(() => {});
                    addToast('已复制配对码（演示）');
                  }}
                  className="h-8 px-2.5 rounded-[7px] border border-[var(--color-border)] hover:bg-[var(--color-surface-hover)] text-[12px] text-[var(--color-text)] inline-flex items-center gap-1 cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>复制</span>
                </button>
              </div>
            }
          />
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-[780px] mx-auto pt-8 text-center text-[13px] text-[var(--color-text-muted)]">
      <RefreshCw className="w-4 h-4 inline-block mr-1.5 opacity-60" />
      <span>请选择左侧设置项</span>
    </div>
  );
};
