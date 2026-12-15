import React, { useState, useRef, useEffect } from 'react';
import {
  ChevronDown,
  Folder,
  FolderPlus,
  Search,
  Check,
  GitBranch,
  Terminal,
  ChevronRight,
  Loader2,
  RefreshCw,
  Archive,
} from 'lucide-react';
import { useGoalsStore, usePlatformStores, useSettingsStore, useUiStore } from '../../stores';
import { middleTruncatePath } from '../../utils/workbenchHelpers';
import { localProjectApi } from '../../services/apiClient';
import { projectsApi } from '../../services/api/projectsApi';
import type { RealApiError } from '../../services/api/http';
import type { ProjectItem } from '../../types/platform';
import { LocalFolderModal } from './LocalFolderModal';

interface ProjectPickerPopoverProps {
  variant?: 'pill' | 'header' | 'tray';
  className?: string;
}

export const ProjectPickerPopover: React.FC<ProjectPickerPopoverProps> = ({
  variant = 'pill',
  className = '',
}) => {
  const { projects, currentProject, setActiveProjectId, openLocalProject } = useGoalsStore((s) => ({
    projects: s.projects,
    currentProject: s.currentProject,
    setActiveProjectId: s.setActiveProjectId,
    openLocalProject: s.openLocalProject,
  }));
  const stores = usePlatformStores();
  const goalsApiBacked = stores.apiBackedStores.goalsStore;
  const isRealDataMode = useSettingsStore((s) => s.isRealDataMode);
  const addToast = useUiStore((s) => s.addToast);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [pasteMode, setPasteMode] = useState(false);
  const [pastePath, setPastePath] = useState('');
  const [pasteError, setPasteError] = useState<string | null>(null);
  const [pasting, setPasting] = useState(false);
  const [folderModalOpen, setFolderModalOpen] = useState(false);
  const [loadingProjects, setLoadingProjects] = useState(false);
  const [busyProjectId, setBusyProjectId] = useState<string | null>(null);

  const rootRef = useRef<HTMLDivElement>(null);

  const applyProjectList = (nextProjects: ProjectItem[]) => {
    const goals = stores.goalsStore.getState();
    goals.applyGoalsSnapshot({
      projects: nextProjects,
      conversations: goals.conversations,
      tasks: goals.tasks,
    });
  };

  const loadRealProjects = async () => {
    setLoadingProjects(true);
    try {
      applyProjectList(await projectsApi.listProjects());
    } catch (err) {
      const e = err as RealApiError;
      addToast('读取最近项目失败', `${e.message}${e.code ? `（${e.code}）` : ''}`, 'danger');
    } finally {
      setLoadingProjects(false);
    }
  };

  useEffect(() => {
    if (!open || !goalsApiBacked) return;
    void loadRealProjects();
  }, [open, goalsApiBacked]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
        setAddMenuOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        setAddMenuOpen(false);
        setPasteMode(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onEsc);
    };
  }, []);

  const filteredProjects = projects.filter((p) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      p.name.toLowerCase().includes(q) ||
      p.directory.toLowerCase().includes(q) ||
      p.branch.toLowerCase().includes(q)
    );
  });

  const selectProject = async (project: ProjectItem) => {
    if (!goalsApiBacked) {
      setActiveProjectId(project.id);
      setOpen(false);
      return;
    }
    setBusyProjectId(project.id);
    try {
      const res = await projectsApi.openProject(project.directory_path || project.directory);
      openLocalProject(res.project, res.warning);
      await loadRealProjects();
      setOpen(false);
    } catch (err) {
      const e = err as RealApiError;
      addToast('切换项目失败', `${e.message}${e.code ? `（${e.code}）` : ''}`, 'danger');
    } finally {
      setBusyProjectId(null);
    }
  };

  const refreshProject = async (project: ProjectItem) => {
    setBusyProjectId(project.id);
    try {
      const refreshed = await projectsApi.refreshProject(project.id);
      const goals = stores.goalsStore.getState();
      applyProjectList(
        goals.projects.map((item) => (item.id === refreshed.id ? refreshed : item))
      );
      addToast('项目状态已刷新', `${refreshed.name} · ${refreshed.branch || '无 Git'}`);
    } catch (err) {
      const e = err as RealApiError;
      addToast('刷新项目失败', `${e.message}${e.code ? `（${e.code}）` : ''}`, 'danger');
    } finally {
      setBusyProjectId(null);
    }
  };

  const archiveProject = async (project: ProjectItem) => {
    if (
      !window.confirm(
        `归档项目「${project.name}」？\n仅从最近项目列表隐藏，不会删除磁盘文件夹或其中的任何文件。`
      )
    ) {
      return;
    }
    setBusyProjectId(project.id);
    try {
      await projectsApi.archiveProject(project.id);
      applyProjectList(
        stores.goalsStore.getState().projects.filter((item) => item.id !== project.id)
      );
      await loadRealProjects();
      addToast('项目已归档', '磁盘文件未受影响，可在后端保留归档记录');
    } catch (err) {
      const e = err as RealApiError;
      addToast('归档项目失败', `${e.message}${e.code ? `（${e.code}）` : ''}`, 'danger');
    } finally {
      setBusyProjectId(null);
    }
  };

  const handlePasteSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const cleaned = pastePath.trim();
    if (!cleaned) {
      setPasteError('请输入本地文件夹路径');
      return;
    }
    setPasting(true);
    setPasteError(null);
    try {
      const res = goalsApiBacked
        ? await projectsApi.openProject(cleaned)
        : await localProjectApi.openProject(cleaned);
      openLocalProject(res.project, res.warning);
      setPastePath('');
      setPasteMode(false);
      setOpen(false);
      if (goalsApiBacked) void loadRealProjects();
    } catch (err: any) {
      setPasteError(err?.message || '无法打开该路径');
    } finally {
      setPasting(false);
    }
  };

  return (
    <>
      <div className={`relative inline-block ${className}`} ref={rootRef}>
        <button
          type="button"
          onClick={() => {
            setOpen((o) => !o);
            setAddMenuOpen(false);
          }}
          data-testid="project-picker-trigger"
          className={
            variant === 'tray'
              ? 'h-7 px-2 rounded-[7px] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--color-text-secondary)] hover:text-[var(--color-text)] cursor-pointer transition-colors'
              : variant === 'header'
              ? 'h-8 px-2 rounded-[7px] hover:bg-[var(--color-surface-hover)] flex items-center gap-1.5 text-[13px] font-medium text-[var(--color-text)] cursor-pointer transition-colors'
              : 'h-7 px-2.5 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--color-text)] cursor-pointer transition-colors'
          }
        >
          <Folder className="w-3.5 h-3.5 text-[var(--color-text-secondary)] shrink-0" />
          <span className="truncate max-w-[180px]">{currentProject.name}</span>
          <ChevronDown className="w-3.5 h-3.5 text-[var(--color-text-muted)] shrink-0" />
        </button>

        {open && (
          <div
            data-testid="project-picker-popover"
            className="absolute left-0 top-full mt-1.5 w-[310px] max-w-[90vw] rounded-[12px] bg-[var(--color-surface-elevated)] border border-[var(--color-border)] shadow-xl z-50 overflow-hidden"
          >
            {/* Search Input */}
            <div className="p-2 border-b border-[var(--color-border)]">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-[var(--color-text-muted)] absolute left-2.5 top-2 pointer-events-none" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="搜索最近项目或目录路径..."
                  autoFocus
                  className="w-full h-7.5 pl-8 pr-2.5 rounded-[7px] bg-[var(--color-panel)] border border-[var(--color-border)] text-[12px] text-[var(--color-text)] placeholder:text-[var(--color-text-muted)]"
                />
              </div>
            </div>

            {/* Recent Projects List */}
            <div className="px-3 pt-2 pb-1 text-[11px] font-medium text-[var(--color-text-muted)] flex items-center justify-between">
              <span>最近项目</span>
              <span className="font-mono flex items-center gap-1.5">
                {loadingProjects && <Loader2 className="w-3 h-3 animate-spin" />}
                {filteredProjects.length}
              </span>
            </div>

            <div className="max-h-[230px] overflow-y-auto px-1.5 pb-1.5 space-y-0.5">
              {filteredProjects.length === 0 ? (
                <div className="py-6 text-center text-[12px] text-[var(--color-text-secondary)]">
                  {loadingProjects
                    ? '正在同步最近项目…'
                    : projects.length === 0
                    ? '暂无最近项目'
                    : '未找到匹配项目'}
                </div>
              ) : (
                filteredProjects.map((p) => {
                  const active = p.id === currentProject.id;
                  const busy = busyProjectId === p.id;
                  return (
                    <div
                      key={p.id}
                      data-project-id={p.id}
                      className={`group w-full px-2.5 py-2 rounded-[8px] text-left flex items-center justify-between gap-2 transition-colors ${
                        active
                          ? 'bg-[var(--color-surface-muted)] text-[var(--color-text)]'
                          : 'hover:bg-[var(--color-surface-hover)] text-[var(--color-text)]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => void selectProject(p)}
                        disabled={busy}
                        className="flex items-start gap-2 min-w-0 flex-1 text-left cursor-pointer disabled:opacity-50 disabled:cursor-wait"
                      >
                        <Folder className="w-3.5 h-3.5 text-[var(--color-text-secondary)] mt-0.5 shrink-0" />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="text-[12.5px] font-medium truncate">{p.name}</span>
                            {p.dirty && (
                              <span
                                title="工作区有未提交变更"
                                className="px-1 py-0.5 rounded-[4px] bg-[var(--color-warning-bg)] text-[9.5px] text-[var(--color-warning)] shrink-0"
                              >
                                未提交
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] font-mono text-[var(--color-text-muted)] truncate">
                            {middleTruncatePath(p.directory_path || p.directory, 32)}
                          </div>
                        </div>
                      </button>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {p.branch && (
                          <span className="text-[10.5px] font-mono text-[var(--color-text-secondary)] flex items-center gap-0.5">
                            <GitBranch className="w-2.5 h-2.5" />
                            <span>{p.branch}</span>
                          </span>
                        )}
                        {isRealDataMode && (
                          <div className="flex items-center gap-0.5">
                            <button
                              type="button"
                              onClick={() => void refreshProject(p)}
                              disabled={busy}
                              title="刷新 Git 状态"
                              aria-label={`刷新项目 ${p.name}`}
                              data-testid={`project-refresh-${p.id}`}
                              className="w-6 h-6 rounded-[5px] hover:bg-[var(--color-surface-hover)] flex items-center justify-center text-[var(--color-text-muted)] hover:text-[var(--color-text)] cursor-pointer disabled:opacity-50 disabled:cursor-wait"
                            >
                              {busy ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <RefreshCw className="w-3 h-3" />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => void archiveProject(p)}
                              disabled={busy}
                              title="归档项目（不删除磁盘文件）"
                              aria-label={`归档项目 ${p.name}`}
                              data-testid={`project-archive-${p.id}`}
                              className="w-6 h-6 rounded-[5px] hover:bg-[var(--color-surface-hover)] flex items-center justify-center text-[var(--color-text-muted)] hover:text-[var(--color-danger)] cursor-pointer disabled:opacity-50 disabled:cursor-wait"
                            >
                              <Archive className="w-3 h-3" />
                            </button>
                          </div>
                        )}
                        {active && <Check className="w-3.5 h-3.5 text-[var(--color-text)]" />}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Paste Path Inline Input */}
            {pasteMode && (
              <form
                onSubmit={handlePasteSubmit}
                className="p-2.5 border-t border-[var(--color-border)] bg-[var(--color-panel)] space-y-2"
              >
                <input
                  type="text"
                  value={pastePath}
                  onChange={(e) => {
                    setPastePath(e.target.value);
                    setPasteError(null);
                  }}
                  placeholder="粘贴完整路径，如 /Users/alex/Projects 或 H:\项目\NexusAgent"
                  data-testid="paste-project-path-input"
                  className="w-full h-8 px-2.5 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-surface)] font-mono text-[12px] text-[var(--color-text)]"
                />
                {pasteError && (
                  <p className="text-[11px] text-[var(--color-danger)] leading-snug">{pasteError}</p>
                )}
                <div className="flex items-center justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setPasteMode(false);
                      setPasteError(null);
                    }}
                    className="h-7 px-2.5 rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] text-[11.5px] text-[var(--color-text-secondary)] cursor-pointer"
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    disabled={pasting}
                    data-testid="paste-project-submit-btn"
                    className="h-7 px-3 rounded-[6px] bg-[var(--color-text)] text-[var(--color-surface)] text-[11.5px] font-medium flex items-center gap-1 cursor-pointer disabled:opacity-50"
                  >
                    {pasting && <Loader2 className="w-3 h-3 animate-spin" />}
                    <span>打开</span>
                  </button>
                </div>
              </form>
            )}

            {/* Bottom Add New Project Actions */}
            <div className="p-1.5 border-t border-[var(--color-border)] bg-[var(--color-panel)] space-y-0.5">
              <div className="px-2.5 py-1 text-[11px] font-medium text-[var(--color-text-muted)] flex items-center gap-1.5">
                <FolderPlus className="w-3 h-3" />
                <span>＋ 添加新项目</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  setAddMenuOpen(false);
                  setFolderModalOpen(true);
                }}
                data-testid="open-local-folder-btn"
                className="w-full px-2.5 py-1.5 rounded-[7px] hover:bg-[var(--color-surface-hover)] text-left text-[12.5px] font-medium text-[var(--color-text)] flex items-center justify-between gap-2 cursor-pointer"
              >
                <span className="flex items-center gap-2">
                  <Folder className="w-3.5 h-3.5 text-[var(--color-text-secondary)]" />
                  <span>选择本地文件夹…</span>
                </span>
                <ChevronRight className="w-3.5 h-3.5 text-[var(--color-text-muted)]" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setPasteMode((v) => !v);
                  setAddMenuOpen(false);
                }}
                data-testid="open-paste-path-btn"
                className="w-full px-2.5 py-1.5 rounded-[7px] hover:bg-[var(--color-surface-hover)] text-left text-[12px] text-[var(--color-text)] flex items-center gap-2 cursor-pointer"
              >
                <Terminal className="w-3.5 h-3.5 text-[var(--color-text-secondary)]" />
                <span>粘贴路径…</span>
              </button>
            </div>
          </div>
        )}
      </div>

      <LocalFolderModal
        isOpen={folderModalOpen}
        onClose={() => setFolderModalOpen(false)}
      />
    </>
  );
};
