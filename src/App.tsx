import React, { Suspense, lazy, useEffect } from 'react';
import { motion, AnimatePresence, useReducedMotion } from 'motion/react';
import { PlatformProvider } from './context/PlatformContext';
import { useSettingsStore, useUiStore } from './stores';
import { GlobalNavRail } from './components/layout/GlobalNavRail';
import { ChatModule } from './components/modules/ChatModule';
import {
  GlobalSearchModal,
  CreateAgentModal,
  CreateWorkflowModal,
  ConfirmationDialogModal,
  ToastContainer,
} from './components/modals/GlobalModals';
import { UserProfileModal } from './components/modals/UserProfileModal';
import { AuthModal } from './components/modals/AuthModal';
import { FirstLaunchOnboarding } from './components/onboarding/FirstLaunchOnboarding';
import { preloadAllAgentIcons } from './utils/agentIconCache';

// Route/module code-splitting so no single built JS chunk exceeds 500KB
const InboxModule = lazy(() =>
  import('./components/modules/InboxModule').then((m) => ({ default: m.InboxModule }))
);
const TasksModule = lazy(() =>
  import('./components/modules/TasksModule').then((m) => ({ default: m.TasksModule }))
);
const FilesModule = lazy(() =>
  import('./components/modules/FilesModule').then((m) => ({ default: m.FilesModule }))
);
const RunsModule = lazy(() =>
  import('./components/modules/RunsModule').then((m) => ({ default: m.RunsModule }))
);
const WorkflowsModule = lazy(() =>
  import('./components/modules/WorkflowsModule').then((m) => ({ default: m.WorkflowsModule }))
);
const SettingsModule = lazy(() =>
  import('./components/modules/SettingsModule').then((m) => ({ default: m.SettingsModule }))
);

const MODULE_ENTER_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];
const MODULE_EXIT_EASE: [number, number, number, number] = [0.4, 0, 1, 1];

const ModuleSuspenseFallback: React.FC = () => (
  <div className="flex-1 flex items-center justify-center bg-[var(--color-surface)] text-[13px] text-[var(--color-text-muted)]">
    正在加载视图…
  </div>
);

const WorkbenchShell: React.FC = () => {
  const { activeModule, density, currentUser, theme } = useUiStore((s) => ({
    activeModule: s.activeModule,
    density: s.density,
    currentUser: s.currentUser,
    theme: s.theme,
  }));
  const devSpecsVisible = useSettingsStore((s) => s.devSpecsVisible);
  const prefersReducedMotion = useReducedMotion();

  useEffect(() => {
    preloadAllAgentIcons(theme);
  }, [theme]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void import('./components/modules/SettingsModule');
    }, 300);
    return () => window.clearTimeout(timer);
  }, []);

  // Complete Privacy Protection: When not logged in, NEVER render workbench or private chats in the background!
  if (!currentUser.isLoggedIn) {
    return (
      <div className="h-full w-full min-h-screen overflow-hidden bg-[var(--color-bg)] text-[var(--color-text)]">
        <AuthModal isStandalone />
        <ToastContainer />
      </div>
    );
  }

  const isFullscreenSettings = activeModule === 'settings' || activeModule === 'agents';
  const moduleKey = isFullscreenSettings ? 'settings' : activeModule;

  return (
    <div
      className={`h-full w-full min-h-screen min-w-0 overflow-hidden flex bg-[var(--color-bg)] text-[var(--color-text)] ${
        density === '紧凑' ? 'text-[12px]' : 'text-[13px]'
      }`}
    >
      {/* Left Fixed Global Navigation Rail (hidden in full-screen Settings) */}
      {!isFullscreenSettings && <GlobalNavRail />}

      {/* Active Module Area with lightweight cross-fade transition (no blank-frame gap) */}
      <div
        data-testid="workbench-module-stage"
        data-active-module={moduleKey}
        className="flex-1 relative min-w-0 h-full overflow-hidden bg-[var(--color-surface)]"
      >
        <AnimatePresence mode="sync" initial={false}>
          <motion.div
            key={moduleKey}
            data-module-view={moduleKey}
            initial={
              prefersReducedMotion
                ? { opacity: 0, zIndex: 1 }
                : { opacity: 0, y: 4, zIndex: 1 }
            }
            animate={
              prefersReducedMotion
                ? { opacity: 1, zIndex: 1, transition: { duration: 0.01 } }
                : {
                    opacity: 1,
                    y: 0,
                    zIndex: 1,
                    transition: { duration: 0.2, ease: MODULE_ENTER_EASE },
                  }
            }
            exit={
              prefersReducedMotion
                ? { opacity: 0, zIndex: 0, pointerEvents: 'none', transition: { duration: 0.01 } }
                : {
                    opacity: 0,
                    zIndex: 0,
                    pointerEvents: 'none',
                    transition: { duration: 0.14, ease: MODULE_EXIT_EASE },
                  }
            }
            className="absolute inset-0 w-full h-full flex min-w-0 overflow-hidden bg-[var(--color-surface)] will-change-[opacity,transform]"
          >
            <Suspense fallback={<ModuleSuspenseFallback />}>
              {activeModule === 'inbox' && <InboxModule />}
              {activeModule === 'chat' && <ChatModule />}
              {activeModule === 'tasks' && <TasksModule />}
              {activeModule === 'files' && <FilesModule />}
              {activeModule === 'runs' && <RunsModule />}
              {activeModule === 'workflows' && <WorkflowsModule />}
              {isFullscreenSettings && <SettingsModule />}
            </Suspense>
          </motion.div>
        </AnimatePresence>
      </div>

      {/* First-Launch 3-Step Onboarding */}
      <FirstLaunchOnboarding />

      {/* Global Overlays & Modals */}
      <GlobalSearchModal />
      {devSpecsVisible && <CreateAgentModal />}
      <CreateWorkflowModal />
      <ConfirmationDialogModal />
      <ToastContainer />
      <UserProfileModal />
      <AuthModal />
    </div>
  );
};

export function App() {
  return (
    <PlatformProvider>
      <WorkbenchShell />
    </PlatformProvider>
  );
}

export default App;
