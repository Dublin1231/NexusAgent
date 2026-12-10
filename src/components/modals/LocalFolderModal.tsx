import React, { useState, useEffect, useCallback } from 'react';
import {
  Folder,
  FolderOpen,
  ChevronRight,
  ArrowUp,
  GitBranch,
  Lock,
  Loader2,
  HardDrive,
  X,
} from 'lucide-react';
import { localProjectApi, FsDirectoryEntry } from '../../services/apiClient';
import { useGoalsStore, useSettingsStore } from '../../stores';
import { ErrorCard } from '../common/StateViews';
import { isWindowsPlatform } from '../../utils/workbenchHelpers';

interface LocalFolderModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialPath?: string;
}

export const LocalFolderModal: React.FC<LocalFolderModalProps> = ({
  isOpen,
  onClose,
  initialPath,
}) => {
  const isWin = isWindowsPlatform();
  const resolvedInitialPath = initialPath ?? (isWin ? 'H:\\项目' : '/Users/alex/Projects');
  const openLocalProject = useGoalsStore((s) => s.openLocalProject);
  const isRealDataMode = useSettingsStore((s) => s.isRealDataMode);
  const [currentPath, setCurrentPath] = useState(resolvedInitialPath);
  const [pathInput, setPathInput] = useState(resolvedInitialPath);
  const [parentPath, setParentPath] = useState<string | null>(null);
  const [entries, setEntries] = useState<FsDirectoryEntry[]>([]);
  const [isDemoData, setIsDemoData] = useState(!isRealDataMode);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [opening, setOpening] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadDirectory = useCallback(
    async (targetPath: string) => {
      setLoading(true);
      setErrorMsg(null);
      try {
        const data = await localProjectApi.listDirectory(
          targetPath,
          isWin ? 'win32' : 'posix'
        );
        const resolvedPath = data.path || data.currentPath;
        setCurrentPath(resolvedPath);
        setPathInput(resolvedPath === 'DRIVES://' ? '' : resolvedPath);
        setParentPath(data.parent ?? data.parentPath);
        setEntries(data.entries);
        setIsDemoData(Boolean(data.isDemoData));
        setTruncated(Boolean(data.truncated));
      } catch (err: any) {
        setErrorMsg(err?.message || '无法读取目录');
      } finally {
        setLoading(false);
      }
    },
    [isWin]
  );

  useEffect(() => {
    if (isOpen) {
      loadDirectory(resolvedInitialPath);
    }
  }, [isOpen, resolvedInitialPath, loadDirectory]);

  useEffect(() => {
    if (!isOpen) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleOpenSelected = async (targetPath: string) => {
    const cleaned = targetPath.trim();
    if (!cleaned || cleaned === 'DRIVES://') {
      setErrorMsg('请先进入或选择一个具体文件夹路径');
      return;
    }
    setOpening(true);
    setErrorMsg(null);
    try {
      const res = await localProjectApi.openProject(cleaned);
      openLocalProject(res.project, res.warning);
      onClose();
    } catch (err: any) {
      setErrorMsg(err?.message || '打开项目目录失败');
    } finally {
      setOpening(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[1px] p-4"
      onClick={onClose}
    >
      <div
        data-testid="local-folder-modal"
        onClick={(e) => e.stopPropagation()}
        className="w-[580px] max-w-[95vw] rounded-[12px] bg-[var(--color-surface)] border border-[var(--color-border)] shadow-2xl overflow-hidden flex flex-col max-h-[82vh]"
      >
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-[var(--color-border)] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <FolderOpen className="w-4 h-4 text-[var(--color-text)]" />
            <h2 className="text-[15px] font-semibold text-[var(--color-text)]">
              选择本地文件夹
            </h2>
            {isDemoData && !isRealDataMode && (
              <span
                data-testid="local-folder-demo-badge"
                className="px-1.5 py-0.5 rounded-[4px] bg-[var(--color-surface-muted)] text-[10.5px] font-medium text-[var(--color-text-secondary)]"
              >
                演示数据
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="w-7 h-7 rounded-[6px] hover:bg-[var(--color-surface-hover)] flex items-center justify-center text-[var(--color-text-secondary)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Editable Path Bar (supports Windows drives & POSIX paths) */}
        <div className="px-5 py-3 border-b border-[var(--color-border)] bg-[var(--color-panel)] flex items-center gap-2">
          <button
            type="button"
            disabled={!parentPath || loading}
            onClick={() => parentPath && loadDirectory(parentPath)}
            title="返回上级目录"
            aria-label="返回上级目录"
            className="h-8 w-8 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] flex items-center justify-center text-[var(--color-text-secondary)] disabled:opacity-40 cursor-pointer shrink-0"
          >
            <ArrowUp className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            disabled={loading}
            onClick={() => loadDirectory('DRIVES://')}
            title="查看盘符与根目录（支持 Windows 盘符）"
            aria-label="查看盘符与根目录"
            data-testid="fs-drives-root-btn"
            className="h-8 px-2.5 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] flex items-center gap-1.5 text-[12px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] cursor-pointer shrink-0"
          >
            <HardDrive className="w-3.5 h-3.5" />
            <span>盘符</span>
          </button>

          <input
            type="text"
            value={pathInput}
            onChange={(e) => setPathInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                loadDirectory(pathInput || 'DRIVES://');
              }
            }}
            data-testid="local-folder-path-input"
            placeholder="输入路径，如 /Users/alex/Projects 或 H:\项目\NexusAgent"
            className="flex-1 h-8 px-3 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-surface)] font-mono text-[12px] text-[var(--color-text)]"
          />

          <button
            type="button"
            onClick={() => loadDirectory(pathInput || 'DRIVES://')}
            className="h-8 px-3 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12px] font-medium text-[var(--color-text)] cursor-pointer shrink-0"
          >
            跳转
          </button>
        </div>

        {/* Directory Entries */}
        <div className="flex-1 overflow-y-auto p-3 space-y-2 min-h-[250px]">
          {errorMsg && (
            <ErrorCard
              title="目录读取或打开失败"
              message={errorMsg}
              onRetry={() => loadDirectory(currentPath)}
            />
          )}

          {loading ? (
            <div className="h-44 flex items-center justify-center text-[12.5px] text-[var(--color-text-secondary)] gap-2">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>读取目录结构中...</span>
            </div>
          ) : entries.length === 0 ? (
            <div className="h-44 flex flex-col items-center justify-center text-[12.5px] text-[var(--color-text-secondary)]">
              <span>当前目录没有子文件夹，可直接点击右下角「选择此文件夹」</span>
            </div>
          ) : (
            <div className="divide-y divide-[var(--color-border)] rounded-[10px] border border-[var(--color-border)] overflow-hidden bg-[var(--color-surface)]">
              {entries.map((entry) => {
                const isDrive = /^[A-Za-z]:\\$/.test(entry.path);
                return (
                  <div
                    key={entry.path}
                    data-testid={`fs-entry-${entry.name}`}
                    className="px-3.5 py-2.5 flex items-center justify-between gap-3 hover:bg-[var(--color-surface-hover)] transition-colors"
                  >
                    <button
                      type="button"
                      onClick={() => loadDirectory(entry.path)}
                      className="flex items-center gap-2.5 min-w-0 flex-1 text-left cursor-pointer"
                    >
                      {entry.restricted ? (
                        <Lock className="w-4 h-4 text-[var(--color-text-muted)] shrink-0" />
                      ) : isDrive ? (
                        <HardDrive className="w-4 h-4 text-[var(--color-text-secondary)] shrink-0" />
                      ) : (
                        <Folder className="w-4 h-4 text-[var(--color-text-secondary)] shrink-0" />
                      )}
                      <span className="text-[13px] font-medium text-[var(--color-text)] truncate">
                        {entry.name}
                      </span>
                      {entry.isGit && entry.branch && (
                        <span className="px-1.5 py-0.5 rounded bg-[var(--color-surface-muted)] text-[11px] font-mono text-[var(--color-text-secondary)] flex items-center gap-1 shrink-0">
                          <GitBranch className="w-3 h-3" />
                          {entry.branch}
                        </span>
                      )}
                      {!isDrive && !entry.restricted && entry.isGit === false && (
                        <span className="text-[11px] text-[var(--color-text-muted)] shrink-0">
                          非 Git 目录
                        </span>
                      )}
                    </button>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {!entry.restricted && !isDrive && (
                        <button
                          type="button"
                          data-testid={`fs-select-${entry.name}`}
                          onClick={() => handleOpenSelected(entry.path)}
                          className="h-7 px-2.5 rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-muted)] text-[11.5px] font-medium text-[var(--color-text)] cursor-pointer"
                        >
                          选择
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => loadDirectory(entry.path)}
                        title="进入子目录"
                        aria-label={`进入 ${entry.name}`}
                        className="w-7 h-7 rounded-[6px] hover:bg-[var(--color-surface-muted)] flex items-center justify-center text-[var(--color-text-secondary)] cursor-pointer"
                      >
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {truncated && (
            <div className="text-[11.5px] text-[var(--color-text-muted)] px-1">
              目录项超过 500 个，已截断显示前 500 项，可直接输入完整路径跳转。
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-[var(--color-border)] bg-[var(--color-panel)] flex items-center justify-between gap-3">
          <span className="text-[11.5px] text-[var(--color-text-muted)] font-mono truncate">
            {currentPath === 'DRIVES://' ? '请选择盘符或输入路径' : `当前路径：${pathInput || currentPath}`}
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="h-8 px-3.5 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] text-[12.5px] font-medium text-[var(--color-text-secondary)] hover:text-[var(--color-text)] cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              disabled={opening || currentPath === 'DRIVES://'}
              onClick={() => handleOpenSelected(pathInput || currentPath)}
              data-testid="confirm-local-folder-btn"
              className="h-8 px-4 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] text-[12.5px] font-medium hover:opacity-90 disabled:opacity-50 flex items-center gap-1.5 cursor-pointer"
            >
              {opening && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>选择此文件夹</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
