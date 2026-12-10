import React, { useState } from 'react';
import {
  X,
  Camera,
  LogOut,
  Settings,
  KeyRound,
  Copy,
  Check,
  Smartphone,
  Users,
  Sun,
  Moon,
  AlertTriangle,
  ChevronDown,
  ShieldCheck,
  Building2,
  Mail,
  Terminal,
  Pencil,
  User,
} from 'lucide-react';
import {
  useEvidenceStore,
  useGoalsStore,
  useInboxStore,
  useSettingsStore,
  useUiStore,
} from '../../stores';
import { AvatarPickerModal } from './AvatarPickerModal';
import { generateNotionistAvatar } from '../../utils/avatarGenerator';

export const UserProfileModal: React.FC = () => {
  const {
    isUserProfileOpen,
    setIsUserProfileOpen,
    currentUser,
    userAvatar,
    setUserAvatar,
    updateUserProfile,
    setActiveModule,
    logout,
    setIsAuthModalOpen,
    setAuthModalMode,
    theme,
    setTheme,
    addToast,
  } = useUiStore((s) => ({
    isUserProfileOpen: s.isUserProfileOpen,
    setIsUserProfileOpen: s.setIsUserProfileOpen,
    currentUser: s.currentUser,
    userAvatar: s.userAvatar,
    setUserAvatar: s.setUserAvatar,
    updateUserProfile: s.updateUserProfile,
    setActiveModule: s.setActiveModule,
    logout: s.logout,
    setIsAuthModalOpen: s.setIsAuthModalOpen,
    setAuthModalMode: s.setAuthModalMode,
    theme: s.theme,
    setTheme: s.setTheme,
    addToast: s.addToast,
  }));
  const { notifications, approvals, markAllNotificationsRead } = useInboxStore((s) => ({
    notifications: s.notifications,
    approvals: s.approvals,
    markAllNotificationsRead: s.markAllNotificationsRead,
  }));
  const { conversations, tasks } = useGoalsStore((s) => ({
    conversations: s.conversations,
    tasks: s.tasks,
  }));
  const evidenceFiles = useEvidenceStore((s) => s.evidenceFiles);
  const setActiveSettingsTab = useSettingsStore((s) => s.setActiveSettingsTab);
  const isRealDataMode = useSettingsStore((s) => s.isRealDataMode);

  const [activeTab, setActiveTab] = useState<'profile' | 'credentials' | 'notifications'>('profile');
  const [isAvatarPickerOpen, setIsAvatarPickerOpen] = useState(false);
  const [isEditingName, setIsEditingName] = useState(false);
  const [nameInput, setNameInput] = useState(currentUser.name);
  const [roleInput, setRoleInput] = useState(currentUser.role || '系统架构师');
  const [deptInput, setDeptInput] = useState(currentUser.department || '核心平台研发部');
  const [bioInput, setBioInput] = useState(
    currentUser.bio || '专注于复杂软件工程与多智能体协同架构设计。'
  );
  const [copiedKey, setCopiedKey] = useState(false);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const [isStatusMenuOpen, setIsStatusMenuOpen] = useState(false);

  // 5 Quick-select Notionist avatars
  const [quickAvatars] = useState([
    generateNotionistAvatar('turban-scholar-1'),
    generateNotionistAvatar('scientist-chic-5'),
    generateNotionistAvatar('hoodie-coder-7'),
    generateNotionistAvatar('bearded-architect-20'),
    generateNotionistAvatar('aviator-analyst-10'),
  ]);

  if (!isUserProfileOpen) return null;

  const unreadCount = notifications.filter((n) => n.unread).length;
  const demoApiKeyMasked = 'sk-nexus-demo-••••••99e2';

  const handleSaveProfile = () => {
    if (nameInput.trim()) {
      updateUserProfile({
        name: nameInput.trim(),
        role: roleInput.trim() || currentUser.role,
        department: deptInput.trim() || currentUser.department,
        bio: bioInput.trim(),
      });
      setIsEditingName(false);
      addToast('个人资料已保存', `已同步更新「${nameInput.trim()}」的个人主页资料`);
    }
  };

  const handleCopyKey = () => {
    if (isRealDataMode) return;
    navigator.clipboard?.writeText(demoApiKeyMasked);
    setCopiedKey(true);
    addToast('已复制脱敏演示标识', `${demoApiKeyMasked}（仅演示占位，非真实密钥）`);
    setTimeout(() => setCopiedKey(false), 2000);
  };

  const handleGoToNotifications = () => {
    setIsUserProfileOpen(false);
    setActiveModule('settings');
    setActiveSettingsTab('notifications');
  };

  const handleGoToSettings = () => {
    setIsUserProfileOpen(false);
    setActiveModule('settings');
    setActiveSettingsTab('preferences');
  };

  const handleViewFullProfile = () => {
    setIsUserProfileOpen(false);
    setActiveModule('settings');
    setActiveSettingsTab('profile');
  };

  const handleSwitchAccount = () => {
    setIsUserProfileOpen(false);
    setIsAuthModalOpen(true);
    setAuthModalMode('login');
  };

  const handleStatusChange = (status: '在线' | '忙碌' | '勿扰' | '离开') => {
    updateUserProfile({ status });
    setIsStatusMenuOpen(false);
    addToast('状态已更新', `工作状态已设置为「${status}」`);
  };

  const getStatusBadgeClasses = (st?: string) => {
    switch (st) {
      case '忙碌':
        return 'bg-[var(--color-warning-bg)] text-[var(--color-warning)]';
      case '勿扰':
        return 'bg-[var(--color-danger-bg)] text-[var(--color-danger)]';
      case '离开':
        return 'bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)]';
      default:
        return 'bg-[var(--color-success-bg)] text-[var(--color-success)]';
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-[2px] p-4 animate-in fade-in duration-150 select-none text-[var(--color-text)]"
      onClick={() => setIsUserProfileOpen(false)}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="个人主页"
        className="w-[540px] max-w-[95vw] max-h-[88vh] bg-[var(--color-surface-elevated)] rounded-[18px] shadow-[inset_0_0_0_1px_var(--color-border),0_20px_50px_rgba(0,0,0,0.16)] flex flex-col overflow-hidden animate-in zoom-in-95 duration-150 relative"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Refined Profile Header */}
        <div className="px-6 pt-5 pb-4 bg-[var(--color-panel)] shadow-[inset_0_-1px_0_0_var(--color-border)] shrink-0">
          <div className="flex items-start justify-between gap-4">
            {/* Left: Avatar + Identity */}
            <div className="flex items-center gap-4 min-w-0">
              <div
                onClick={() => setIsAvatarPickerOpen(true)}
                className="relative w-16 h-16 rounded-full bg-[#EDEDEF] dark:bg-neutral-800 overflow-hidden shrink-0 cursor-pointer group"
                title="点击更换头像"
              >
                <img
                  src={userAvatar}
                  alt={currentUser.name}
                  className="w-full h-full object-cover rounded-full"
                />
                <div className="absolute inset-0 bg-black/45 opacity-0 group-hover:opacity-100 transition-opacity flex flex-col items-center justify-center text-white rounded-full">
                  <Camera className="w-4 h-4" />
                  <span className="text-[10px] font-medium mt-0.5">更换</span>
                </div>
              </div>

              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-[18px] font-semibold text-[var(--color-text)] tracking-tight truncate">
                    {currentUser.name}
                  </h2>

                  {/* Status Switcher (No outer shadow or border ring) */}
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setIsStatusMenuOpen(!isStatusMenuOpen)}
                      className={`h-6 px-2.5 rounded-full text-[11.5px] font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer ${getStatusBadgeClasses(
                        currentUser.status
                      )}`}
                      title="切换工作状态"
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-current" />
                      <span>{currentUser.status || '在线'}</span>
                      <ChevronDown className="w-3 h-3 opacity-75" />
                    </button>

                    {isStatusMenuOpen && (
                      <div className="absolute left-0 top-full mt-1.5 w-28 bg-[var(--color-surface-elevated)] rounded-[10px] shadow-[inset_0_0_0_1px_var(--color-border),0_10px_24px_rgba(0,0,0,0.12)] p-1 z-30 animate-in fade-in zoom-in-95 duration-100">
                        {(['在线', '忙碌', '勿扰', '离开'] as const).map((st) => (
                          <button
                            key={st}
                            type="button"
                            onClick={() => handleStatusChange(st)}
                            className="w-full px-2.5 py-1.5 rounded-[6px] text-left text-[12px] font-medium hover:bg-[var(--color-surface-hover)] flex items-center gap-2 cursor-pointer transition-colors text-[var(--color-text)]"
                          >
                            <span
                              className={`w-2 h-2 rounded-full ${
                                st === '在线'
                                  ? 'bg-[var(--color-success)]'
                                  : st === '忙碌'
                                  ? 'bg-[var(--color-warning)]'
                                  : st === '勿扰'
                                  ? 'bg-[var(--color-danger)]'
                                  : 'bg-[var(--color-text-muted)]'
                              }`}
                            />
                            <span>{st}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {/* Role, Dept, Email */}
                <div className="flex items-center gap-2 text-[12.5px] text-[var(--color-text-secondary)] mt-1 flex-wrap">
                  <span className="font-medium text-[var(--color-text)]">{currentUser.role}</span>
                  <span className="text-[var(--color-text-muted)]">·</span>
                  <span>{currentUser.department}</span>
                  <span className="text-[var(--color-text-muted)]">·</span>
                  <span className="font-mono text-[12px]">{currentUser.email}</span>
                </div>
              </div>
            </div>

            {/* Right: Flat Action Buttons (Zero outer shadows) */}
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => setIsAvatarPickerOpen(true)}
                className="h-8 px-2.5 rounded-[8px] bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-hover)] text-[var(--color-text)] text-[12px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
                title="更换头像"
              >
                <Camera className="w-3.5 h-3.5 text-[var(--color-text-secondary)]" />
                <span>更换头像</span>
              </button>

              <button
                type="button"
                onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}
                className="w-8 h-8 rounded-[8px] hover:bg-[var(--color-surface-hover)] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] flex items-center justify-center transition-colors cursor-pointer"
                title={theme === 'light' ? '切换为深色模式' : '切换为浅色模式'}
                aria-label="切换主题"
              >
                {theme === 'light' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
              </button>

              <button
                type="button"
                onClick={() => setIsUserProfileOpen(false)}
                className="w-8 h-8 rounded-[8px] hover:bg-[var(--color-surface-hover)] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] flex items-center justify-center transition-colors cursor-pointer"
                title="关闭个人主页"
                aria-label="关闭个人主页"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Segmented Navigation Bar (Flat, zero button shadows) */}
          <div className="grid grid-cols-3 gap-1 p-1 mt-4 rounded-[10px] bg-[var(--color-surface-muted)]">
            <button
              type="button"
              onClick={() => setActiveTab('profile')}
              className={`h-7 rounded-[7px] text-[12.5px] font-medium transition-colors cursor-pointer ${
                activeTab === 'profile'
                  ? 'bg-[var(--color-surface)] text-[var(--color-text)]'
                  : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
              }`}
            >
              个人资料
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('credentials')}
              className={`h-7 rounded-[7px] text-[12.5px] font-medium transition-colors cursor-pointer ${
                activeTab === 'credentials'
                  ? 'bg-[var(--color-surface)] text-[var(--color-text)]'
                  : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
              }`}
            >
              安全与凭据
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('notifications')}
              className={`h-7 rounded-[7px] text-[12.5px] font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                activeTab === 'notifications'
                  ? 'bg-[var(--color-surface)] text-[var(--color-text)]'
                  : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
              }`}
            >
              <span>消息提醒</span>
              {unreadCount > 0 && (
                <span className="px-1.5 py-0.2 rounded-full text-[10.5px] bg-[var(--color-danger)] text-white font-mono tabular-nums">
                  {unreadCount}
                </span>
              )}
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="px-6 py-4 overflow-y-auto flex-1 min-h-0 space-y-4 text-[13px]">
          {activeTab === 'profile' && (
            <div className="space-y-4">
              {/* 1. Engineering Metrics (4 clean blocks, tabular-nums, zero shadows) */}
              <div className="grid grid-cols-4 gap-2.5">
                {[
                  { label: '智能体对话', value: String(conversations.length) },
                  { label: '任务流转', value: String(tasks.length) },
                  { label: '审批记录', value: String(approvals.length) },
                  { label: '存证凭据', value: String(evidenceFiles.length) },
                ].map((stat) => (
                  <div
                    key={stat.label}
                    className="p-3 rounded-[10px] bg-[var(--color-panel)] text-center"
                  >
                    <div className="text-[17px] font-semibold text-[var(--color-text)] font-mono tabular-nums">
                      {stat.value}
                    </div>
                    <div className="text-[11.5px] text-[var(--color-text-secondary)] mt-0.5">
                      {stat.label}
                    </div>
                  </div>
                ))}
              </div>

              {/* 2. Quick Avatar Presets (No outer ring or drop-shadow around avatar buttons) */}
              <div className="p-3.5 rounded-[12px] bg-[var(--color-panel)]">
                <div className="flex items-center justify-between mb-2.5">
                  <span className="text-[12.5px] font-semibold text-[var(--color-text)]">
                    精选头像预设
                  </span>
                  <button
                    type="button"
                    onClick={() => setIsAvatarPickerOpen(true)}
                    className="text-[12px] font-medium text-[var(--color-text-secondary)] hover:text-[var(--color-text)] transition-colors cursor-pointer"
                  >
                    打开完整头像库 (18款) →
                  </button>
                </div>
                <div className="flex items-center gap-2.5">
                  {quickAvatars.map((av, idx) => {
                    const isSelected = userAvatar === av;
                    return (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => {
                          setUserAvatar(av);
                          addToast('头像已更新', '已快速更换为精选预设头像');
                        }}
                        className={`relative w-11 h-11 rounded-full bg-[#EDEDEF] dark:bg-neutral-800 flex items-center justify-center p-0.5 transition-transform cursor-pointer hover:scale-105 ${
                          isSelected ? 'bg-[var(--color-surface-muted)]' : 'opacity-85 hover:opacity-100'
                        }`}
                        title="点击应用此头像"
                      >
                        <img
                          src={av}
                          alt="预设头像"
                          className="w-full h-full object-cover rounded-full"
                        />
                        {isSelected && (
                          <span className="absolute -bottom-0.5 -right-0.5 w-4 h-4 rounded-full bg-[var(--color-text)] text-[var(--color-surface)] flex items-center justify-center">
                            <Check className="w-2.5 h-2.5 stroke-[3]" />
                          </span>
                        )}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => setIsAvatarPickerOpen(true)}
                    className="h-11 px-3 rounded-full bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-hover)] flex items-center justify-center text-[var(--color-text-secondary)] hover:text-[var(--color-text)] cursor-pointer transition-colors text-[12px] font-medium"
                    title="打开完整头像选择器"
                  >
                    + 更多
                  </button>
                </div>
              </div>

              {/* 3. Profile Form Fields */}
              <div className="p-4 rounded-[12px] bg-[var(--color-panel)] space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-[12.5px] font-semibold text-[var(--color-text)]">
                    个人资料与研发签名
                  </span>
                  {!isEditingName && (
                    <button
                      type="button"
                      onClick={() => {
                        setNameInput(currentUser.name);
                        setRoleInput(currentUser.role || '系统架构师');
                        setDeptInput(currentUser.department || '核心平台研发部');
                        setIsEditingName(true);
                      }}
                      className="h-6 px-2 rounded-[6px] hover:bg-[var(--color-surface-hover)] text-[12px] font-medium text-[var(--color-text-secondary)] hover:text-[var(--color-text)] flex items-center gap-1 transition-colors cursor-pointer"
                    >
                      <Pencil className="w-3 h-3" />
                      <span>编辑姓名与部门</span>
                    </button>
                  )}
                </div>

                {isEditingName && (
                  <div className="grid grid-cols-3 gap-2.5">
                    <div>
                      <label className="block text-[11.5px] text-[var(--color-text-secondary)] mb-1">
                        显示名称
                      </label>
                      <input
                        type="text"
                        value={nameInput}
                        onChange={(e) => setNameInput(e.target.value)}
                        className="w-full h-8 px-2.5 text-[12.5px] rounded-[8px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text)]"
                      />
                    </div>
                    <div>
                      <label className="block text-[11.5px] text-[var(--color-text-secondary)] mb-1">
                        工程角色
                      </label>
                      <input
                        type="text"
                        value={roleInput}
                        onChange={(e) => setRoleInput(e.target.value)}
                        className="w-full h-8 px-2.5 text-[12.5px] rounded-[8px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text)]"
                      />
                    </div>
                    <div>
                      <label className="block text-[11.5px] text-[var(--color-text-secondary)] mb-1">
                        所属部门
                      </label>
                      <input
                        type="text"
                        value={deptInput}
                        onChange={(e) => setDeptInput(e.target.value)}
                        className="w-full h-8 px-2.5 text-[12.5px] rounded-[8px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text)]"
                      />
                    </div>
                  </div>
                )}

                <div>
                  <label className="block text-[11.5px] text-[var(--color-text-secondary)] mb-1">
                    研发个性签名 / 简介
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={bioInput}
                      onChange={(e) => setBioInput(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && handleSaveProfile()}
                      className="flex-1 h-9 px-3 text-[12.5px] rounded-[8px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text)]"
                    />
                    <button
                      type="button"
                      onClick={handleSaveProfile}
                      className="h-9 px-4 text-[12.5px] font-medium bg-[var(--color-text)] text-[var(--color-surface)] rounded-[8px] hover:opacity-90 transition-opacity cursor-pointer shrink-0"
                    >
                      保存
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'credentials' && (
            <div className="space-y-3">
              {/* API Token Box */}
              <div className="p-4 rounded-[12px] bg-[var(--color-panel)]">
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--color-text)]">
                    <KeyRound className="w-3.5 h-3.5 text-[var(--color-text-secondary)]" />
                    <span>开发者 API 访问令牌</span>
                  </div>
                  {!isRealDataMode && (
                    <span className="text-[11px] text-[var(--color-success)] font-medium px-2 py-0.5 bg-[var(--color-success-bg)] rounded-full">
                      有效
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <code className="flex-1 px-3 py-1.5 rounded-[8px] bg-[var(--color-surface)] shadow-[inset_0_0_0_1px_var(--color-border)] font-mono text-[12.5px] text-[var(--color-text)] truncate">
                    {isRealDataMode ? '未接入' : demoApiKeyMasked}
                  </code>
                  {!isRealDataMode && (
                    <button
                      type="button"
                      onClick={handleCopyKey}
                      className="h-8 px-3 rounded-[8px] bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-hover)] text-[12px] font-medium text-[var(--color-text)] flex items-center gap-1.5 transition-colors cursor-pointer shrink-0"
                    >
                      {copiedKey ? (
                        <Check className="w-3.5 h-3.5 text-[var(--color-success)]" />
                      ) : (
                        <Copy className="w-3.5 h-3.5 text-[var(--color-text-secondary)]" />
                      )}
                      <span>{copiedKey ? '已复制' : '复制'}</span>
                    </button>
                  )}
                </div>
              </div>

              {/* 2FA */}
              <div className="p-4 rounded-[12px] bg-[var(--color-panel)] flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="w-8 h-8 rounded-[8px] bg-[var(--color-surface-muted)] flex items-center justify-center text-[var(--color-text-secondary)]">
                    <Smartphone className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="font-semibold text-[var(--color-text)] text-[13px]">
                      双因子身份验证 (2FA)
                    </div>
                    <div className="text-[12px] text-[var(--color-text-secondary)] mt-0.5">
                      {isRealDataMode
                        ? '未接入'
                        : 'TOTP 验证器已绑定，保障智能体调度与高危命令审批安全'}
                    </div>
                  </div>
                </div>
                <span
                  data-testid="profile-2fa-status"
                  className={`px-2.5 py-0.5 rounded-full text-[11.5px] font-medium ${
                    isRealDataMode
                      ? 'bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)]'
                      : 'bg-[var(--color-success-bg)] text-[var(--color-success)]'
                  }`}
                >
                  {isRealDataMode ? '未接入' : '已开启'}
                </span>
              </div>

              {/* Active Sandbox Session */}
              <div className="p-4 rounded-[12px] bg-[var(--color-panel)] flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="w-8 h-8 rounded-[8px] bg-[var(--color-surface-muted)] flex items-center justify-center text-[var(--color-text-secondary)]">
                    <Terminal className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="font-semibold text-[var(--color-text)] text-[13px]">
                      Codex 沙箱授权工作站
                    </div>
                    <div className="text-[12px] text-[var(--color-text-secondary)] mt-0.5">
                      {isRealDataMode
                        ? '未接入'
                        : '本地演示工作站 · 仅前端会话（无真实证书指纹）'}
                    </div>
                  </div>
                </div>
                <span className="px-2.5 py-0.5 rounded-full text-[11.5px] font-medium bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)]">
                  当前设备
                </span>
              </div>
            </div>
          )}

          {activeTab === 'notifications' && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between text-[12.5px] pb-0.5">
                <span className="font-semibold text-[var(--color-text)]">
                  {unreadCount > 0 ? `${unreadCount} 条未读通知` : '暂无未读通知'}
                </span>
                {unreadCount > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      markAllNotificationsRead();
                      addToast('已全部标记为已读', '通知红点已清除');
                    }}
                    className="h-6 px-2 rounded-[6px] hover:bg-[var(--color-surface-hover)] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] font-medium transition-colors cursor-pointer"
                  >
                    全部标为已读
                  </button>
                )}
              </div>

              {notifications.slice(0, 3).map((n) => (
                <div
                  key={n.id}
                  className={`p-3 rounded-[10px] text-[12.5px] transition-colors ${
                    n.unread
                      ? 'bg-[var(--color-panel)] shadow-[inset_0_0_0_1px_var(--color-border)]'
                      : 'bg-[var(--color-panel)] opacity-80'
                  }`}
                >
                  <div className="flex items-center justify-between mb-1">
                    <span className="font-semibold text-[var(--color-text)]">{n.title}</span>
                    <span className="text-[11px] text-[var(--color-text-muted)] font-mono tabular-nums">
                      {n.timestamp}
                    </span>
                  </div>
                  <p className="text-[12px] text-[var(--color-text-secondary)] line-clamp-1">
                    {n.description}
                  </p>
                </div>
              ))}

              <button
                type="button"
                onClick={handleGoToNotifications}
                className="w-full h-8 rounded-[8px] hover:bg-[var(--color-surface-hover)] text-center text-[12.5px] font-medium text-[var(--color-text-secondary)] hover:text-[var(--color-text)] transition-colors cursor-pointer"
              >
                进入通知中心查看全部 →
              </button>
            </div>
          )}
        </div>

        {/* Footer Actions: Flat, clean buttons without outer shadows */}
        <div className="px-6 py-3.5 bg-[var(--color-panel)] shadow-[inset_0_1px_0_0_var(--color-border)] shrink-0">
          {showLogoutConfirm ? (
            <div className="flex items-center justify-between animate-in fade-in duration-100">
              <div className="flex items-center gap-2 text-[12.5px] font-medium text-[var(--color-text)]">
                <AlertTriangle className="w-4 h-4 text-[var(--color-warning)] shrink-0" />
                <span>确认退出当前账号「{currentUser.name}」吗？</span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowLogoutConfirm(false)}
                  className="h-8 px-3 rounded-[8px] bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-hover)] text-[12px] font-medium text-[var(--color-text-secondary)] hover:text-[var(--color-text)] transition-colors cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowLogoutConfirm(false);
                    logout();
                  }}
                  className="h-8 px-3.5 rounded-[8px] bg-[var(--color-danger)] hover:opacity-90 text-white text-[12px] font-medium transition-opacity cursor-pointer"
                >
                  确认退出
                </button>
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleSwitchAccount}
                  className="h-8 px-3 rounded-[8px] bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-hover)] text-[12.5px] font-medium text-[var(--color-text)] flex items-center gap-1.5 transition-colors cursor-pointer"
                  title="切换为其他团队账号"
                >
                  <Users className="w-3.5 h-3.5 text-[var(--color-text-secondary)]" />
                  <span>切换账号</span>
                </button>

                <button
                  type="button"
                  data-testid="profile-modal-view-full-btn"
                  onClick={handleViewFullProfile}
                  className="h-8 px-3 rounded-[8px] bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-hover)] text-[12.5px] font-medium text-[var(--color-text)] flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <User className="w-3.5 h-3.5 text-[var(--color-text-secondary)]" />
                  <span>查看完整资料</span>
                </button>

                <button
                  type="button"
                  onClick={handleGoToSettings}
                  className="h-8 px-3 rounded-[8px] bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-hover)] text-[12.5px] font-medium text-[var(--color-text)] flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Settings className="w-3.5 h-3.5 text-[var(--color-text-secondary)]" />
                  <span>偏好设置</span>
                </button>
              </div>

              <button
                type="button"
                onClick={() => setShowLogoutConfirm(true)}
                className="h-8 px-3 rounded-[8px] bg-[var(--color-danger-bg)] hover:opacity-90 text-[var(--color-danger)] text-[12.5px] font-medium flex items-center gap-1.5 transition-opacity cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>退出登录</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Full Avatar Picker Modal */}
      <AvatarPickerModal
        isOpen={isAvatarPickerOpen}
        onClose={() => setIsAvatarPickerOpen(false)}
        onSelect={(newAvatar) => {
          setUserAvatar(newAvatar);
          addToast('个人头像已更新', '已为您更换新的个人头像');
        }}
        currentAvatar={userAvatar}
      />
    </div>
  );
};
