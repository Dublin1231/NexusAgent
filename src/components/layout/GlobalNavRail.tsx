import React from 'react';
import { motion } from 'motion/react';
import {
  MessageCircle,
  ClipboardList,
  PlayCircle,
  Folder,
  GitFork,
  Settings,
  Sun,
  Moon,
} from 'lucide-react';
import { useUiStore } from '../../stores';
import { ModuleId } from '../../types/platform';
import { formatShortcut } from '../../utils/workbenchHelpers';
import { BrandLogo } from '../common/BrandLogo';

const TOP_NAV_ITEMS: { id: ModuleId; label: string; icon: React.FC<{ className?: string }> }[] = [
  { id: 'chat', label: '对话', icon: MessageCircle },
  { id: 'tasks', label: '任务', icon: ClipboardList },
  { id: 'files', label: '存证', icon: Folder },
  { id: 'runs', label: '运行', icon: PlayCircle },
  { id: 'workflows', label: '编排', icon: GitFork },
];

export const GlobalNavRail: React.FC = () => {
  const {
    activeModule,
    setActiveModule,
    startNewChat,
    theme,
    setTheme,
    userAvatar,
    currentUser,
    setIsUserProfileOpen,
    setIsAuthModalOpen,
  } = useUiStore((s) => ({
    activeModule: s.activeModule,
    setActiveModule: s.setActiveModule,
    startNewChat: s.startNewChat,
    theme: s.theme,
    setTheme: s.setTheme,
    userAvatar: s.userAvatar,
    currentUser: s.currentUser,
    setIsUserProfileOpen: s.setIsUserProfileOpen,
    setIsAuthModalOpen: s.setIsAuthModalOpen,
  }));

  const newGoalShortcut = formatShortcut('N');

  return (
    <aside
      aria-label="全局导航栏"
      className="w-[64px] shrink-0 h-screen flex flex-col items-center justify-between py-3 border-r border-[var(--color-border)] bg-[var(--color-nav-rail)] select-none z-20"
    >
      {/* Top: Brand Logo + 5 core modules */}
      <div className="flex flex-col items-center w-full">
        <div className="flex flex-col items-center justify-center mb-3 px-1.5">
          <button
            type="button"
            onClick={startNewChat}
            title={`NexusAgent · 新建目标 (${newGoalShortcut})`}
            className="hover:scale-105 transition-transform cursor-pointer p-0.5 rounded-[10px]"
          >
            <BrandLogo
              theme={theme}
              size={32}
              className="w-8 h-8 rounded-[8px]"
            />
          </button>
        </div>

        <nav className="flex flex-col items-center gap-1 w-full px-1.5">
          {TOP_NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeModule === item.id;

            return (
              <motion.button
                key={item.id}
                type="button"
                onClick={() => setActiveModule(item.id)}
                whileTap={{ scale: 0.94 }}
                title={item.label}
                aria-label={item.label}
                data-testid={`nav-${item.id}`}
                className={`relative w-full py-1.5 rounded-[10px] flex flex-col items-center justify-center gap-1 transition-colors cursor-pointer ${
                  isActive
                    ? 'text-[var(--color-text)] font-medium'
                    : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
                }`}
              >
                {isActive && (
                  <motion.div
                    layoutId="activeNavBackground"
                    transition={{ type: 'spring', stiffness: 380, damping: 30 }}
                    className="absolute inset-0 bg-[var(--color-nav-rail-active)] rounded-[10px] -z-10"
                  />
                )}
                <Icon className="w-[18px] h-[18px] stroke-[1.75]" />
                <span className="text-[11px] leading-[14px] tracking-tight whitespace-nowrap">
                  {item.label}
                </span>
              </motion.button>
            );
          })}
        </nav>
      </div>

      {/* Bottom: Settings, Theme Toggle, User Avatar */}
      <div className="flex flex-col items-center gap-2 w-full px-1.5">
        <button
          type="button"
          onClick={() => setActiveModule('settings')}
          title="设置"
          aria-label="设置"
          data-testid="nav-settings"
          className={`relative w-full py-1.5 rounded-[10px] flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer ${
            activeModule === 'settings'
              ? 'bg-[var(--color-surface-muted)] text-[var(--color-text)] font-medium'
              : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
          }`}
        >
          <Settings className="w-[18px] h-[18px] stroke-[1.75]" />
          <span className="text-[10.5px] leading-[13px] whitespace-nowrap">设置</span>
        </button>

        <button
          type="button"
          onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}
          title={theme === 'light' ? '切换深色模式' : '切换浅色模式'}
          aria-label="切换主题"
          className="w-9 h-9 rounded-[8px] flex items-center justify-center text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
        >
          {theme === 'light' ? (
            <Moon className="w-[17px] h-[17px]" />
          ) : (
            <Sun className="w-[17px] h-[17px]" />
          )}
        </button>

        <button
          type="button"
          onClick={() => {
            if (currentUser.isLoggedIn) {
              setIsUserProfileOpen(true);
            } else {
              setIsAuthModalOpen(true);
            }
          }}
          title={
            currentUser.isLoggedIn
              ? `${currentUser.name}`
              : '点击登录 / 注册账号'
          }
          aria-label="用户中心与个人设置"
          className="relative w-8 h-8 rounded-full bg-[#EDEDEF] dark:bg-neutral-800 text-neutral-800 dark:text-neutral-200 text-[11px] font-semibold flex items-center justify-center hover:scale-105 active:scale-95 transition-all cursor-pointer"
        >
          <div className="w-full h-full rounded-full overflow-hidden flex items-center justify-center">
            {currentUser.isLoggedIn && userAvatar ? (
              <img src={userAvatar} alt="用户头像" className="w-full h-full object-cover" />
            ) : (
              <span className="font-semibold text-[11px]">
                {currentUser.isLoggedIn ? currentUser.name.slice(0, 2) : '登录'}
              </span>
            )}
          </div>

          {currentUser.isLoggedIn && (
            <span
              className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full ring-2 ring-[var(--color-bg)] pointer-events-none z-10 ${
                currentUser.status === '忙碌'
                  ? 'bg-amber-500'
                  : currentUser.status === '勿扰'
                  ? 'bg-rose-500'
                  : currentUser.status === '离开'
                  ? 'bg-neutral-400'
                  : 'bg-emerald-500'
              }`}
            />
          )}
        </button>
      </div>
    </aside>
  );
};
