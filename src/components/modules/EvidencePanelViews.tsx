import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Archive,
  Check,
  CheckCircle2,
  ChevronRight,
  ClipboardCheck,
  Clock,
  Code2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileText,
  FolderOpen,
  GitBranch,
  GitCompare,
  Hash,
  Image as ImageIcon,
  Link2,
  Loader2,
  Maximize2,
  MoreHorizontal,
  PlayCircle,
  Search,
  Shield,
  ShieldCheck,
  Trash2,
  Upload,
  User,
  WrapText,
  X,
} from 'lucide-react';
import { Conversation, EvidenceFile } from '../../types/platform';
import {
  useEvidenceStore,
  useGoalsStore,
  usePlatformStores,
  useSettingsStore,
  useUiStore,
} from '../../stores';
import {
  EVIDENCE_STATUSES,
  EVIDENCE_TYPES,
  evidenceArchivedAt,
  formatEvidenceApiError,
  type EvidenceApiError,
  type EvidenceChainEvent,
  type EvidenceFileRecord,
  type EvidenceType,
} from '../../services/api/evidenceApi';
import {
  EvidenceDetailSegment,
  EvidencePanelTabKind,
  buildAllEvidenceChainEvents,
  formatSha256Short,
  getEvidenceScreenshotUrl,
  isMarkdownEvidence,
  resolveEvidencePreviousDiff,
  searchEvidenceItems,
} from '../../utils/evidencePanelHelpers';
import { sanitizeDownloadFilename } from '../../utils/sidebarHelpers';
import { safeCopyText } from '../../utils/clipboard';
import { MarkdownView } from '../common/MarkdownView';
import { MiddleEllipsisText } from '../common/MiddleEllipsisText';
import { DirectFileDiffGroup } from './DirectThreadComponents';

export function renderEvidenceTypeIcon(
  type: EvidenceType | EvidenceFile['type'],
  className = 'w-4 h-4'
): React.ReactNode {
  switch (type) {
    case '代码Diff':
      return <Code2 className={`${className} text-[var(--color-text-secondary)] shrink-0`} />;
    case '测试日志':
      return <PlayCircle className={`${className} text-[var(--color-text-secondary)] shrink-0`} />;
    case '截屏存证':
      return <ImageIcon className={`${className} text-[var(--color-text-secondary)] shrink-0`} />;
    case '运行报告':
      return (
        <ClipboardCheck className={`${className} text-[var(--color-text-secondary)] shrink-0`} />
      );
    case '审批记录':
      return (
        <ClipboardCheck className={`${className} text-[var(--color-text-secondary)] shrink-0`} />
      );
    default:
      return <FileText className={`${className} text-[var(--color-text-secondary)] shrink-0`} />;
  }
}

export function renderEvidenceStatusBadge(status: EvidenceFile['status']): React.ReactNode {
  if (status === '已核验') {
    return (
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[5px] bg-[var(--color-success-bg)] text-[var(--color-success)] text-[11px] font-medium whitespace-nowrap shrink-0">
        <CheckCircle2 className="w-3 h-3 shrink-0" />
        <span>已核验</span>
      </span>
    );
  }
  if (status === '待归档' || status === '存证中') {
    return (
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[5px] bg-[var(--color-warning-bg)] text-[var(--color-warning)] text-[11px] font-medium whitespace-nowrap shrink-0">
        <Clock className="w-3 h-3 shrink-0" />
        <span>{status}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[5px] bg-[var(--color-danger-bg)] text-[var(--color-danger)] text-[11px] font-medium whitespace-nowrap shrink-0">
      <AlertCircle className="w-3 h-3 shrink-0" />
      <span>{status}</span>
    </span>
  );
}

function triggerBlobDownload(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ============================================================================
// 1. 单个存证详情标签视图（内容 / 元数据 / 证据链 + 底部固定操作栏）
// ============================================================================

export interface EvidenceDetailTabViewProps {
  file: EvidenceFile;
  conversations: Conversation[];
  onVerifyLock: (file: EvidenceFile) => void;
  onSupplementEvidence: (file: EvidenceFile) => void;
  onArchiveEvidence: (file: EvidenceFile) => void;
  onRequestDelete: (file: EvidenceFile) => void;
  onOpenFullscreen: (file: EvidenceFile) => void;
  onNavigateTask: (taskId: string) => void;
  /** 可选：在对话页内嵌查看存证时，于底部 ⋯ 菜单展示「在存证页查看」跳转项 */
  onViewInEvidencePage?: (file: EvidenceFile) => void;
  onToast: (title: string, desc?: string) => void;
}

export const EvidenceDetailTabView: React.FC<EvidenceDetailTabViewProps> = ({
  file,
  conversations,
  onVerifyLock,
  onSupplementEvidence,
  onArchiveEvidence,
  onRequestDelete,
  onOpenFullscreen,
  onNavigateTask,
  onViewInEvidencePage,
  onToast,
}) => {
  const isRealDataMode = useSettingsStore((s) => s.isRealDataMode);
  const evidenceApiBacked = usePlatformStores().apiBackedStores.evidenceStore;
  const {
    evidenceContentById,
    evidenceContentLoadingById,
    evidenceContentErrorById,
    loadEvidenceContent,
    submitVerification,
    archiveEvidenceFile,
  } = useEvidenceStore((s) => ({
    evidenceContentById: s.evidenceContentById,
    evidenceContentLoadingById: s.evidenceContentLoadingById,
    evidenceContentErrorById: s.evidenceContentErrorById,
    loadEvidenceContent: s.loadEvidenceContent,
    submitVerification: s.submitVerification,
    archiveEvidenceFile: s.archiveEvidenceFile,
  }));
  const [segment, setSegment] = useState<EvidenceDetailSegment>('content');
  const [viewMode, setViewMode] = useState<'preview' | 'source'>('preview');
  const [sourceWrap, setSourceWrap] = useState<boolean>(false);
  const [compareMode, setCompareMode] = useState<boolean>(false);
  const [copiedContent, setCopiedContent] = useState<boolean>(false);
  const [copiedHash, setCopiedHash] = useState<boolean>(false);
  const [hashExpanded, setHashExpanded] = useState<boolean>(false);
  const [contentMenuOpen, setContentMenuOpen] = useState<boolean>(false);
  const [footerMenuOpen, setFooterMenuOpen] = useState<boolean>(false);
  const [isVerifying, setIsVerifying] = useState<boolean>(false);
  const [verifyDialogOpen, setVerifyDialogOpen] = useState<boolean>(false);
  const [verifyNote, setVerifyNote] = useState<string>('人工核验通过');
  const [verificationProbe, setVerificationProbe] = useState<
    'idle' | 'loading' | 'match' | 'mismatch' | 'unavailable'
  >('idle');
  const [verificationError, setVerificationError] = useState<EvidenceApiError | null>(null);
  const [isArchiving, setIsArchiving] = useState<boolean>(false);

  const contentMenuRef = useRef<HTMLDivElement>(null);
  const footerMenuRef = useRef<HTMLDivElement>(null);

  const isMarkdown = useMemo(() => isMarkdownEvidence(file), [file]);
  const contentRecord = evidenceContentById[file.id] ?? null;
  const contentLoading = evidenceContentLoadingById[file.id] ?? false;
  const contentError = evidenceContentErrorById[file.id] ?? null;
  const screenshotUrl = useMemo(
    () =>
      getEvidenceScreenshotUrl({
        ...file,
        previewContent: evidenceApiBacked
          ? contentRecord?.content
          : file.previewContent,
      }),
    [file, evidenceApiBacked, contentRecord]
  );
  const previousDiff = useMemo(
    () => (evidenceApiBacked ? null : resolveEvidencePreviousDiff(file, conversations)),
    [file, conversations, evidenceApiBacked]
  );

  const rawContent = useMemo(() => {
    if (evidenceApiBacked) return contentRecord?.content ?? '';
    if (file.previewContent && file.previewContent !== 'SCREENSHOT_PREVIEW') {
      return file.previewContent;
    }
    return `// ${file.name}\n// 类型: ${file.type}\n// 归属任务: ${file.taskTitle}\n// 分支: ${file.branch} (${file.commit})\n// SHA-256: ${file.hash}`;
  }, [file, evidenceApiBacked, contentRecord]);
  const isArchived = Boolean(evidenceArchivedAt(file));

  useEffect(() => {
    if (!evidenceApiBacked) return;
    void loadEvidenceContent(file.id);
  }, [file.id, evidenceApiBacked, loadEvidenceContent]);

  // Reset transient per-file UI states when switching tabs
  useEffect(() => {
    setCompareMode(false);
    setViewMode('preview');
    setCopiedContent(false);
    setCopiedHash(false);
    setHashExpanded(false);
    setContentMenuOpen(false);
    setFooterMenuOpen(false);
    setIsVerifying(false);
    setVerifyDialogOpen(false);
    setVerifyNote('人工核验通过');
    setVerificationProbe('idle');
    setVerificationError(null);
    setIsArchiving(false);
  }, [file.id]);

  // Close menus on outside click / Escape
  useEffect(() => {
    if (!contentMenuOpen && !footerMenuOpen) return;
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (contentMenuOpen && contentMenuRef.current && !contentMenuRef.current.contains(target)) {
        setContentMenuOpen(false);
      }
      if (footerMenuOpen && footerMenuRef.current && !footerMenuRef.current.contains(target)) {
        setFooterMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setContentMenuOpen(false);
        setFooterMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [contentMenuOpen, footerMenuOpen]);

  const handleCopyContent = async () => {
    const ok = await safeCopyText(rawContent);
    if (ok) {
      setCopiedContent(true);
      onToast('已复制内容', file.name);
      window.setTimeout(() => setCopiedContent(false), 1800);
    }
  };

  const handleCopyHash = async () => {
    const ok = await safeCopyText(file.hash);
    if (ok) {
      setCopiedHash(true);
      onToast('已复制哈希指纹', formatSha256Short(file.hash));
      window.setTimeout(() => setCopiedHash(false), 1800);
    }
  };

  const handleDownloadMd = () => {
    if (!isMarkdown) return;
    setContentMenuOpen(false);
    const filename = sanitizeDownloadFilename(file.name, '.md');
    triggerBlobDownload(filename, rawContent, 'text/markdown;charset=utf-8');
    onToast('已开始下载', filename);
  };

  const openVerification = async () => {
    setVerifyDialogOpen(true);
    setVerificationProbe('loading');
    setVerificationError(null);
    setVerifyNote('人工核验通过');
    const result = await loadEvidenceContent(file.id, true);
    if (!result.ok) {
      setVerificationProbe('unavailable');
      setVerificationError(result.error);
      return;
    }
    const matches = result.data.hashMatches;
    setVerificationProbe(matches ? 'match' : 'mismatch');
    setVerifyNote(matches ? '人工核验通过' : '文件已被修改，与登记时不一致');
  };

  const handlePrimaryAction = async () => {
    if (file.status === '已核验' || isVerifying || isArchived) return;
    if (file.status === '存证缺失') {
      if (evidenceApiBacked) {
        onNavigateTask(file.taskId);
        onToast('前往关联任务补齐存证', file.taskTitle);
        return;
      }
      onSupplementEvidence(file);
      return;
    }
    if (evidenceApiBacked) {
      await openVerification();
      return;
    }
    setIsVerifying(true);
    window.setTimeout(() => {
      onVerifyLock(file);
      setIsVerifying(false);
    }, 260);
  };

  const handleVerificationSubmit = async (status: '已核验' | '驳回') => {
    if (verificationProbe === 'loading' || isVerifying) return;
    setIsVerifying(true);
    setVerificationError(null);
    const result = await submitVerification(
      file.id,
      status,
      verifyNote.trim() || (status === '已核验' ? '人工核验通过' : '文件已被修改，与登记时不一致'),
      file.version ?? 1
    );
    setIsVerifying(false);
    if (!result.ok) {
      setVerificationError(result.error);
      return;
    }
    setVerifyDialogOpen(false);
    onToast(
      status === '已核验' ? '存证已核验锁定' : '存证已驳回',
      status === '已核验' ? `${file.name} 的 SHA-256 校验一致` : `${file.name} 已记录不一致原因`
    );
  };

  const handleArchiveAction = async () => {
    setFooterMenuOpen(false);
    if (!evidenceApiBacked) {
      onArchiveEvidence(file);
      return;
    }
    if (isArchiving || isArchived) return;
    setIsArchiving(true);
    const result = await archiveEvidenceFile(file.id, '已归档至工作区存证库');
    setIsArchiving(false);
    if (result.ok) onToast('存证已归档', result.data.name);
  };

  return (
    <>
    <div
      data-testid="files-panel-detail"
      data-evidence-id={file.id}
      className="flex-1 flex flex-col min-h-0 min-w-0 bg-[var(--color-surface)]"
    >
      {/* File Header */}
      <div className="px-4 pt-3 pb-2.5 border-b border-[var(--color-border)] bg-[var(--color-surface)] shrink-0 space-y-2.5">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            {renderEvidenceTypeIcon(file.type, 'w-4 h-4')}
            <span
              title={file.name}
              data-testid="files-panel-active-title"
              className="text-[13.5px] font-semibold text-[var(--color-text)] min-w-0 flex-1"
            >
              <MiddleEllipsisText text={file.name} maxChars={28} />
            </span>
            <span className="px-1.5 py-0.5 rounded-[5px] bg-[var(--color-surface-muted)] text-[11px] text-[var(--color-text-secondary)] whitespace-nowrap shrink-0">
              {file.type}
            </span>
            {renderEvidenceStatusBadge(file.status)}
          </div>
          <div className="text-[11.5px] text-[var(--color-text-secondary)] flex items-center gap-1.5 flex-wrap font-mono tabular-nums">
            <span>{file.size}</span>
            {file.dimensions && (
              <>
                <span aria-hidden="true">·</span>
                <span>{file.dimensions}</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span className="font-sans">{file.submitter}</span>
            <span aria-hidden="true">·</span>
            <span>{file.updatedAt}</span>
          </div>
        </div>

        {/* Segmented Switch: 内容 | 元数据 | 证据链 */}
        <div className="flex items-center justify-between gap-2">
          <div
            role="tablist"
            aria-label="存证详情分段"
            className="inline-flex items-center p-0.5 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-panel)]"
          >
            {(
              [
                { id: 'content', label: '内容' },
                { id: 'metadata', label: '元数据' },
                { id: 'chain', label: '证据链' },
              ] as const
            ).map((seg) => {
              const active = segment === seg.id;
              return (
                <button
                  key={seg.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`files-panel-segment-${seg.id}`}
                  onClick={() => setSegment(seg.id)}
                  className={`h-6 px-2.5 rounded-[6px] text-[12px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    active
                      ? 'bg-[var(--color-surface)] text-[var(--color-text)] shadow-2xs'
                      : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
                  }`}
                >
                  {seg.label}
                </button>
              );
            })}
          </div>

          {/* Single-row Content Toolbar (only in 内容 segment, zero duplicate MarkdownView toolbar) */}
          {segment === 'content' && (
            <div
              data-testid="files-panel-content-toolbar"
              className="flex items-center gap-1 shrink-0"
            >
              {file.type !== '截屏存证' && !compareMode && (
                <div
                  role="group"
                  aria-label="切换预览与源码"
                  className="inline-flex items-center p-0.5 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-panel)] shrink-0"
                >
                  <button
                    type="button"
                    onClick={() => setViewMode('preview')}
                    title="预览"
                    aria-label="预览模式"
                    aria-pressed={viewMode === 'preview'}
                    data-testid="files-panel-mode-preview"
                    className={`h-6 w-6 rounded-[5px] flex items-center justify-center transition-colors cursor-pointer ${
                      viewMode === 'preview'
                        ? 'bg-[var(--color-surface)] text-[var(--color-text)] shadow-2xs'
                        : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
                    }`}
                  >
                    <Eye className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('source')}
                    title="源码"
                    aria-label="源码模式"
                    aria-pressed={viewMode === 'source'}
                    data-testid="files-panel-mode-source"
                    className={`h-6 w-6 rounded-[5px] flex items-center justify-center transition-colors cursor-pointer ${
                      viewMode === 'source'
                        ? 'bg-[var(--color-surface)] text-[var(--color-text)] shadow-2xs'
                        : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
                    }`}
                  >
                    <Code2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {compareMode && (
                <button
                  type="button"
                  onClick={() => setCompareMode(false)}
                  data-testid="files-panel-exit-compare-btn"
                  className="h-7 px-2 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-panel)] hover:bg-[var(--color-surface-hover)] text-[11.5px] font-medium text-[var(--color-text)] whitespace-nowrap shrink-0 cursor-pointer"
                >
                  返回内容
                </button>
              )}

              <button
                type="button"
                onClick={handleCopyContent}
                data-testid="files-panel-copy-btn"
                className={`h-7 px-2 rounded-[7px] text-[12px] font-medium flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  copiedContent
                    ? 'bg-[var(--color-success-bg)] text-[var(--color-success)]'
                    : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
                }`}
              >
                {copiedContent ? (
                  <>
                    <Check className="w-3.5 h-3.5 shrink-0" />
                    <span>已复制</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5 shrink-0" />
                    <span>复制</span>
                  </>
                )}
              </button>

              <div className="relative shrink-0" ref={contentMenuRef}>
                <button
                  type="button"
                  onClick={() => setContentMenuOpen((v) => !v)}
                  title="更多内容操作"
                  aria-label="更多内容操作"
                  aria-expanded={contentMenuOpen}
                  data-testid="files-panel-content-more-btn"
                  className={`w-7 h-7 rounded-[7px] flex items-center justify-center transition-colors cursor-pointer ${
                    contentMenuOpen
                      ? 'bg-[var(--color-surface-muted)] text-[var(--color-text)]'
                      : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
                  }`}
                >
                  <MoreHorizontal className="w-4 h-4" />
                </button>

                {contentMenuOpen && (
                  <div
                    role="menu"
                    aria-label="存证内容操作"
                    data-testid="files-panel-content-more-menu"
                    className="absolute right-0 top-full mt-1.5 w-[176px] rounded-[12px] bg-[var(--color-surface-elevated)] border border-[var(--color-border)] shadow-[var(--shadow-elevated)] py-1.5 z-40"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      disabled={!isMarkdown}
                      onClick={handleDownloadMd}
                      data-testid="files-panel-action-download-md"
                      className={`w-full px-3 py-1.5 text-left text-[12.5px] flex items-center gap-2 transition-colors ${
                        isMarkdown
                          ? 'text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] cursor-pointer'
                          : 'text-[var(--color-text-muted)] opacity-50 cursor-not-allowed'
                      }`}
                    >
                      <Download className="w-3.5 h-3.5 shrink-0" />
                      <span>下载为 MD</span>
                    </button>

                    {!isRealDataMode && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setContentMenuOpen(false);
                          setCompareMode((v) => !v);
                        }}
                        data-testid="files-panel-action-compare"
                        className="w-full px-3 py-1.5 text-left text-[12.5px] text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] flex items-center gap-2 transition-colors cursor-pointer"
                      >
                        <GitCompare className="w-3.5 h-3.5 shrink-0" />
                        <span>{compareMode ? '退出版本对比' : '对比上一版本'}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setContentMenuOpen(false);
                        onOpenFullscreen({ ...file, previewContent: rawContent });
                      }}
                      data-testid="files-panel-action-fullscreen"
                      className="w-full px-3 py-1.5 text-left text-[12.5px] text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] flex items-center gap-2 transition-colors cursor-pointer"
                    >
                      <Maximize2 className="w-3.5 h-3.5 shrink-0" />
                      <span>全屏阅读</span>
                    </button>

                    <div className="my-1 border-t border-[var(--color-border)]" />

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setContentMenuOpen(false);
                        onNavigateTask(file.taskId);
                      }}
                      data-testid="files-panel-action-view-task"
                      className="w-full px-3 py-1.5 text-left text-[12.5px] text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] flex items-center gap-2 transition-colors cursor-pointer"
                    >
                      <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                      <span>在任务页查看关联任务</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Scrollable Segment Body */}
      <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 select-text">
        {segment === 'content' && (
          <div data-testid="files-panel-content-body" className="min-w-0">
            {evidenceApiBacked && contentLoading ? (
              <div
                data-testid="files-panel-content-loading"
                className="py-12 px-4 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-panel)]/50 flex items-center justify-center gap-2 text-[12.5px] text-[var(--color-text-secondary)]"
              >
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>正在读取存证正文…</span>
              </div>
            ) : evidenceApiBacked && !contentRecord ? (
              <div
                data-testid="files-panel-no-preview"
                className="py-12 px-4 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-panel)]/50 text-center space-y-2"
              >
                <div className="w-10 h-10 mx-auto rounded-[10px] bg-[var(--color-surface)] border border-[var(--color-border)] flex items-center justify-center">
                  <ImageIcon className="w-5 h-5 text-[var(--color-text-muted)]" />
                </div>
                <div className="text-[13px] font-medium text-[var(--color-text)]">无预览</div>
                <div className="text-[11.5px] text-[var(--color-text-secondary)] font-mono break-words">
                  {contentError ? formatEvidenceApiError(contentError) : '该存证没有可读取的正文'}
                </div>
              </div>
            ) : compareMode ? (
              previousDiff ? (
                <div data-testid="files-panel-diff-view" className="space-y-2.5">
                  <div className="flex items-center justify-between text-[11.5px] text-[var(--color-text-secondary)]">
                    <span className="font-mono truncate">
                      对比上一版本 · {previousDiff.branch} ({file.commit})
                    </span>
                    <span className="font-mono tabular-nums shrink-0">
                      <span className="text-[var(--color-success)]">
                        +{previousDiff.additions}
                      </span>{' '}
                      <span className="text-[var(--color-danger)]">
                        -{previousDiff.deletions}
                      </span>
                    </span>
                  </div>
                  <DirectFileDiffGroup
                    fileDiffs={[previousDiff]}
                    defaultExpanded
                    hideHeaderSummary
                  />
                </div>
              ) : (
                <div
                  data-testid="files-panel-no-diff"
                  className="py-12 px-4 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-panel)]/50 text-center space-y-2.5"
                >
                  <GitCompare className="w-6 h-6 mx-auto text-[var(--color-text-muted)]" />
                  <div className="text-[13px] font-medium text-[var(--color-text)]">
                    该存证没有可对比的上一版本
                  </div>
                  <p className="text-[12px] text-[var(--color-text-secondary)]">
                    当前文件为首次采集记录或二进制产物，尚无历史基线版本差异。
                  </p>
                  <button
                    type="button"
                    onClick={() => setCompareMode(false)}
                    className="mt-1 h-7 px-3 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12px] text-[var(--color-text)] cursor-pointer"
                  >
                    返回内容阅读
                  </button>
                </div>
              )
            ) : file.type === '截屏存证' ? (
              screenshotUrl ? (
                <div
                  data-testid="files-panel-screenshot-image"
                  className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-panel)] overflow-hidden"
                >
                  <img
                    src={screenshotUrl}
                    alt={file.name}
                    className="w-full h-auto max-h-[420px] object-contain block"
                  />
                  {file.dimensions && (
                    <div className="px-3 py-2 border-t border-[var(--color-border)] text-[11.5px] text-[var(--color-text-secondary)] font-mono flex items-center justify-between">
                      <span>{file.name}</span>
                      <span>{file.dimensions}</span>
                    </div>
                  )}
                </div>
              ) : (
                <div
                  data-testid="files-panel-screenshot-empty"
                  className="py-12 px-4 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-panel)]/50 text-center space-y-2"
                >
                  <div className="w-10 h-10 mx-auto rounded-[10px] bg-[var(--color-surface)] border border-[var(--color-border)] flex items-center justify-center">
                    <ImageIcon className="w-5 h-5 text-[var(--color-text-muted)]" />
                  </div>
                  <div className="text-[13px] font-medium text-[var(--color-text)]">无预览</div>
                  <div className="text-[11.5px] text-[var(--color-text-secondary)] font-mono">
                    {file.dimensions ? `${file.dimensions} · ` : ''}
                    {file.size}
                  </div>
                </div>
              )
            ) : viewMode === 'source' ? (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between text-[11.5px] text-[var(--color-text-muted)]">
                  <span className="font-mono">
                    {rawContent.split('\n').length} 行 · {rawContent.length} 字符
                  </span>
                  <button
                    type="button"
                    onClick={() => setSourceWrap((w) => !w)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[6px] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text)] transition-colors cursor-pointer"
                  >
                    <WrapText className="w-3.5 h-3.5" />
                    <span>{sourceWrap ? '自动换行：开' : '自动换行：关'}</span>
                  </button>
                </div>
                <pre
                  data-testid="files-panel-source-pre"
                  className={`p-3.5 rounded-[10px] bg-[var(--color-panel)] border border-[var(--color-border)] font-mono text-[12.5px] leading-[1.65] text-[var(--color-text)] overflow-x-auto ${
                    sourceWrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'
                  }`}
                >
                  {rawContent}
                </pre>
              </div>
            ) : file.type === '代码Diff' && previousDiff ? (
              <div data-testid="files-panel-code-diff-view" className="space-y-2.5">
                <div className="flex items-center justify-between text-[11.5px] text-[var(--color-text-secondary)]">
                  <span className="font-mono truncate">
                    代码变更视图 · {previousDiff.branch} ({file.commit})
                  </span>
                  <span className="font-mono tabular-nums shrink-0">
                    <span className="text-[var(--color-success)]">
                      +{previousDiff.additions}
                    </span>{' '}
                    <span className="text-[var(--color-danger)]">
                      -{previousDiff.deletions}
                    </span>
                  </span>
                </div>
                <DirectFileDiffGroup
                  fileDiffs={[previousDiff]}
                  defaultExpanded
                  hideHeaderSummary
                />
              </div>
            ) : isMarkdown ? (
              <div data-testid="files-panel-markdown-view" className="max-w-[720px]">
                <MarkdownView
                  content={rawContent}
                  hideToolbar
                  plain
                  className="[&>div]:p-0"
                />
              </div>
            ) : (
              <pre
                data-testid="files-panel-plain-view"
                className="p-3.5 rounded-[10px] bg-[var(--color-panel)] border border-[var(--color-border)] font-mono text-[12.5px] leading-[1.65] text-[var(--color-text)] whitespace-pre-wrap break-words overflow-x-auto"
              >
                {rawContent}
              </pre>
            )}
          </div>
        )}

        {segment === 'metadata' && (
          <div data-testid="files-panel-metadata-body" className="space-y-3.5">
            <div className="p-4 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-panel)]/50">
              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-3 text-[12.5px]">
                <div className="sm:col-span-2 min-w-0">
                  <dt className="text-[11.5px] text-[var(--color-text-secondary)] flex items-center gap-1.5 mb-1">
                    <Link2 className="w-3.5 h-3.5 shrink-0" />
                    <span>关联任务</span>
                  </dt>
                  <dd className="min-w-0">
                    <button
                      type="button"
                      onClick={() => onNavigateTask(file.taskId)}
                      data-testid="files-panel-meta-task-link"
                      className="inline-flex items-center gap-1 font-medium text-[var(--color-text)] hover:underline cursor-pointer max-w-full text-left"
                    >
                      <span className="truncate">{file.taskTitle}</span>
                      <ChevronRight className="w-3.5 h-3.5 text-[var(--color-text-muted)] shrink-0" />
                    </button>
                  </dd>
                </div>

                <div className="min-w-0">
                  <dt className="text-[11.5px] text-[var(--color-text-secondary)] flex items-center gap-1.5 mb-1">
                    <FileText className="w-3.5 h-3.5 shrink-0" />
                    <span>类型</span>
                  </dt>
                  <dd className="text-[var(--color-text)] font-medium">{file.type}</dd>
                </div>

                <div className="min-w-0">
                  <dt className="text-[11.5px] text-[var(--color-text-secondary)] flex items-center gap-1.5 mb-1">
                    <User className="w-3.5 h-3.5 shrink-0" />
                    <span>提交者</span>
                  </dt>
                  <dd className="text-[var(--color-text)] font-medium truncate">
                    {file.submitter}
                  </dd>
                </div>

                <div className="min-w-0">
                  <dt className="text-[11.5px] text-[var(--color-text-secondary)] flex items-center gap-1.5 mb-1">
                    <GitBranch className="w-3.5 h-3.5 shrink-0" />
                    <span>分支</span>
                  </dt>
                  <dd className="font-mono text-[12px] text-[var(--color-text)] truncate">
                    {file.branch}
                  </dd>
                </div>

                <div className="min-w-0">
                  <dt className="text-[11.5px] text-[var(--color-text-secondary)] flex items-center gap-1.5 mb-1">
                    <Hash className="w-3.5 h-3.5 shrink-0" />
                    <span>提交版本</span>
                  </dt>
                  <dd className="font-mono text-[12px] text-[var(--color-text)] truncate">
                    {file.commit}
                  </dd>
                </div>
              </dl>
            </div>

            {/* SHA-256 Digest Card */}
            <div className="p-4 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-panel)]/50 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-semibold text-[var(--color-text)] flex items-center gap-1.5">
                  <Hash className="w-3.5 h-3.5 text-[var(--color-text-secondary)]" />
                  <span>SHA-256 指纹</span>
                </span>
                <button
                  type="button"
                  onClick={handleCopyHash}
                  data-testid="files-panel-meta-copy-hash"
                  className={`h-6 px-2 rounded-[6px] text-[11.5px] flex items-center gap-1 transition-colors cursor-pointer ${
                    copiedHash
                      ? 'bg-[var(--color-success-bg)] text-[var(--color-success)]'
                      : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
                  }`}
                >
                  {copiedHash ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  <span>{copiedHash ? '已复制' : '复制'}</span>
                </button>
              </div>
              <button
                type="button"
                onClick={() => setHashExpanded((v) => !v)}
                aria-expanded={hashExpanded}
                data-testid="files-panel-sha256-toggle"
                title={hashExpanded ? '点击收起完整哈希' : '点击展开完整 64 位哈希'}
                className="w-full p-2.5 rounded-[8px] bg-[var(--color-surface)] border border-[var(--color-border)] hover:border-[var(--color-focus-border)] text-left font-mono text-[12px] text-[var(--color-text)] transition-colors cursor-pointer"
              >
                <span className={hashExpanded ? 'break-all' : 'block truncate'}>
                  {hashExpanded ? file.hash : formatSha256Short(file.hash)}
                </span>
                <span className="block text-[10.5px] font-sans text-[var(--color-text-muted)] mt-1">
                  {hashExpanded ? '点击收起' : '点击展开完整 64 位 SHA-256'}
                </span>
              </button>
            </div>

            <div
              data-testid="files-panel-verification-record"
              className="p-4 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-panel)]/50 space-y-2"
            >
              <div className="text-[12px] font-semibold text-[var(--color-text)] flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-[var(--color-text-secondary)]" />
                <span>核验记录</span>
              </div>
              {file.verifiedBy || file.verifiedAt || file.verificationNote ? (
                <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2 text-[12px]">
                  <div>
                    <dt className="text-[11px] text-[var(--color-text-secondary)]">核验人</dt>
                    <dd className="text-[var(--color-text)] mt-0.5">{file.verifiedBy || '—'}</dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-[var(--color-text-secondary)]">核验时间</dt>
                    <dd className="text-[var(--color-text)] mt-0.5 font-mono tabular-nums">
                      {file.verifiedAt || '—'}
                    </dd>
                  </div>
                  <div className="sm:col-span-2">
                    <dt className="text-[11px] text-[var(--color-text-secondary)]">核验备注</dt>
                    <dd className="text-[var(--color-text)] mt-0.5 break-words">
                      {file.verificationNote || '—'}
                    </dd>
                  </div>
                </dl>
              ) : (
                <div className="text-[12px] text-[var(--color-text-muted)]">尚未核验</div>
              )}
            </div>
          </div>
        )}

        {segment === 'chain' && (
          <div data-testid="files-panel-chain-body" className="py-1">
            {file.chain.length === 0 ? (
              <div className="py-10 text-center text-[12.5px] text-[var(--color-text-muted)]">
                暂无证据链流转节点
              </div>
            ) : (
              <ol className="relative pl-5 space-y-4">
                <span
                  aria-hidden="true"
                  className="absolute left-[7px] top-2 bottom-2 w-px bg-[var(--color-border)]"
                />
                {file.chain.map((step, idx) => {
                  const isMissingStep = step.timestamp === '-';
                  return (
                    <li key={step.id || idx} className="relative">
                      <span
                        aria-hidden="true"
                        className={`absolute -left-5 top-1 w-3.5 h-3.5 rounded-full border-2 flex items-center justify-center ${
                          isMissingStep
                            ? 'bg-[var(--color-surface)] border-[var(--color-warning)]'
                            : idx === file.chain.length - 1
                            ? 'bg-[var(--color-text)] border-[var(--color-text)]'
                            : 'bg-[var(--color-surface)] border-[var(--color-text-secondary)]'
                        }`}
                      />
                      <div className="rounded-[10px] border border-[var(--color-border)] bg-[var(--color-panel)]/45 px-3.5 py-2.5 space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[12.5px] font-semibold text-[var(--color-text)]">
                            {step.title}
                          </span>
                          <span className="text-[11px] font-mono text-[var(--color-text-muted)] tabular-nums shrink-0">
                            {step.timestamp}
                          </span>
                        </div>
                        <p className="text-[12px] text-[var(--color-text-secondary)] leading-relaxed">
                          {step.description}
                        </p>
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
        )}
      </div>

      {/* Fixed Bottom Action Bar */}
      <div className="px-4 py-3 border-t border-[var(--color-border)] bg-[var(--color-panel)]/85 flex items-center gap-2 shrink-0 relative">
        <button
          type="button"
          data-testid="files-panel-verify-btn"
          disabled={file.status === '已核验' || isVerifying || isArchived}
          onClick={handlePrimaryAction}
          className={`flex-1 h-8 px-3 rounded-[8px] text-[12.5px] font-medium flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
            file.status === '已核验' || isArchived
              ? 'bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] border border-[var(--color-border)] cursor-not-allowed'
              : 'bg-[var(--color-text)] text-[var(--color-surface)] hover:opacity-90 cursor-pointer disabled:opacity-50'
          }`}
        >
          {isVerifying ? (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              <span>核验中...</span>
            </>
          ) : isArchived ? (
            <>
              <Archive className="w-3.5 h-3.5 text-[var(--color-text-secondary)] shrink-0" />
              <span>已归档</span>
            </>
          ) : file.status === '已核验' ? (
            <>
              <ShieldCheck className="w-3.5 h-3.5 text-[var(--color-success)] shrink-0" />
              <span className="truncate">已锁定 · {file.updatedAt}</span>
            </>
          ) : file.status === '存证缺失' ? (
            <>
              <Upload className="w-3.5 h-3.5 shrink-0" />
              <span>补登存证</span>
            </>
          ) : (
            <>
              <Shield className="w-3.5 h-3.5 shrink-0" />
              <span>核验锁定</span>
              {!isRealDataMode && (
                <span className="px-1.5 py-0.2 rounded-[4px] bg-[var(--color-surface)]/15 text-[10px] font-normal">
                  演示
                </span>
              )}
            </>
          )}
        </button>

        <div className="relative shrink-0" ref={footerMenuRef}>
          <button
            type="button"
            data-testid="files-panel-more"
            aria-label="更多存证操作"
            aria-expanded={footerMenuOpen}
            onClick={() => setFooterMenuOpen((v) => !v)}
            className="h-8 w-8 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] flex items-center justify-center cursor-pointer transition-colors"
          >
            <MoreHorizontal className="w-4 h-4" />
          </button>

          {footerMenuOpen && (
            <div
              role="menu"
              aria-label="存证底部操作菜单"
              data-testid="files-panel-more-menu"
              className="absolute right-0 bottom-full mb-1.5 w-[156px] rounded-[11px] bg-[var(--color-surface-elevated)] border border-[var(--color-border)] shadow-[var(--shadow-elevated)] py-1.5 z-40"
            >
              {onViewInEvidencePage && (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="files-panel-footer-view-in-files"
                    onClick={() => {
                      setFooterMenuOpen(false);
                      onViewInEvidencePage(file);
                    }}
                    className="w-full px-3 py-1.5 text-left text-[12.5px] text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] flex items-center gap-2 cursor-pointer"
                  >
                    <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                    <span>在存证页查看</span>
                  </button>
                  <div className="my-1 border-t border-[var(--color-border)]" />
                </>
              )}

              <button
                type="button"
                role="menuitem"
                data-testid="files-panel-footer-copy-hash"
                onClick={() => {
                  setFooterMenuOpen(false);
                  void handleCopyHash();
                }}
                className="w-full px-3 py-1.5 text-left text-[12.5px] text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] flex items-center gap-2 cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5 shrink-0" />
                <span>复制哈希</span>
              </button>

              <button
                type="button"
                role="menuitem"
                data-testid="files-panel-footer-archive"
                disabled={isArchiving || isArchived}
                onClick={() => void handleArchiveAction()}
                className={`w-full px-3 py-1.5 text-left text-[12.5px] flex items-center gap-2 transition-colors ${
                  isArchiving || isArchived
                    ? 'text-[var(--color-text-muted)] opacity-50 cursor-not-allowed'
                    : 'text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] cursor-pointer'
                }`}
              >
                {isArchiving ? (
                  <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" />
                ) : (
                  <Archive className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>{isArchived ? '已归档' : isArchiving ? '归档中…' : '归档'}</span>
              </button>

              {!isRealDataMode && (
                <>
                  <div className="my-1 border-t border-[var(--color-border)]" />

                  <button
                    type="button"
                    role="menuitem"
                    data-testid="files-panel-footer-delete"
                    onClick={() => {
                      setFooterMenuOpen(false);
                      onRequestDelete(file);
                    }}
                    className="w-full px-3 py-1.5 text-left text-[12.5px] text-[var(--color-danger)] hover:bg-[var(--color-surface-hover)] flex items-center gap-2 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5 shrink-0" />
                    <span>删除存证</span>
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>

    {verifyDialogOpen && (
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="evidence-verify-title"
        data-testid="evidence-verify-dialog"
        className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4"
        onClick={() => {
          if (!isVerifying) setVerifyDialogOpen(false);
        }}
      >
        <div
          onClick={(event) => event.stopPropagation()}
          className="w-full max-w-[440px] rounded-[14px] border border-[var(--color-border)] bg-[var(--color-surface-elevated)] p-5 shadow-xl space-y-4"
        >
          <div className="space-y-1">
            <h3
              id="evidence-verify-title"
              className="text-[15px] font-semibold text-[var(--color-text)]"
            >
              核验存证
            </h3>
            <p className="text-[12.5px] text-[var(--color-text-secondary)] break-words">
              {file.name}
            </p>
          </div>

          <div
            data-testid="evidence-verify-integrity"
            className={`rounded-[10px] border px-3.5 py-3 text-[12.5px] ${
              verificationProbe === 'match'
                ? 'border-[var(--color-success)]/30 bg-[var(--color-success-bg)] text-[var(--color-success)]'
                : verificationProbe === 'mismatch' || verificationProbe === 'unavailable'
                  ? 'border-[var(--color-danger)]/30 bg-[var(--color-danger-bg)] text-[var(--color-danger)]'
                  : 'border-[var(--color-border)] bg-[var(--color-panel)]/50 text-[var(--color-text-secondary)]'
            }`}
          >
            {verificationProbe === 'loading' ? (
              <span className="inline-flex items-center gap-2">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                正在重新计算 SHA-256…
              </span>
            ) : verificationProbe === 'match' ? (
              <span className="inline-flex items-center gap-2">
                <CheckCircle2 className="w-3.5 h-3.5" />
                重新计算结果：哈希一致
              </span>
            ) : verificationProbe === 'mismatch' ? (
              <div className="space-y-1">
                <span className="inline-flex items-center gap-2 font-medium">
                  <AlertCircle className="w-3.5 h-3.5" />
                  重新计算结果：哈希不一致
                </span>
                <p>文件已被修改，与登记时不一致</p>
              </div>
            ) : verificationProbe === 'unavailable' ? (
              <div className="space-y-1">
                <span className="inline-flex items-center gap-2 font-medium">
                  <AlertCircle className="w-3.5 h-3.5" />
                  无法完成哈希校验
                </span>
                <p>{verificationError ? formatEvidenceApiError(verificationError) : '存证正文不可读取'}</p>
              </div>
            ) : null}
          </div>

          <label className="block space-y-1.5">
            <span className="text-[12px] font-medium text-[var(--color-text)]">核验备注</span>
            <textarea
              value={verifyNote}
              onChange={(event) => setVerifyNote(event.target.value)}
              maxLength={500}
              disabled={verificationProbe === 'loading' || isVerifying}
              data-testid="evidence-verify-note"
              className="w-full min-h-[78px] resize-y rounded-[9px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-[12.5px] text-[var(--color-text)] focus:outline-none focus:border-[var(--color-focus-border)] disabled:opacity-60"
            />
          </label>

          {verificationError && verificationProbe !== 'unavailable' && (
            <div
              data-testid="evidence-verify-error"
              className="rounded-[8px] bg-[var(--color-danger-bg)] px-3 py-2 text-[12px] text-[var(--color-danger)] break-words"
            >
              {formatEvidenceApiError(verificationError)}
            </div>
          )}

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={isVerifying}
              onClick={() => setVerifyDialogOpen(false)}
              data-testid="evidence-verify-cancel-btn"
              className="h-8 px-3.5 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12.5px] font-medium text-[var(--color-text)] disabled:opacity-50 cursor-pointer"
            >
              取消
            </button>
            {verificationProbe === 'mismatch' ? (
              <button
                type="button"
                disabled={isVerifying || !verifyNote.trim()}
                onClick={() => void handleVerificationSubmit('驳回')}
                data-testid="evidence-verify-reject-btn"
                className="h-8 px-3.5 rounded-[8px] bg-[var(--color-danger)] text-white hover:opacity-90 text-[12.5px] font-medium disabled:opacity-50 cursor-pointer"
              >
                {isVerifying ? '提交中…' : '驳回存证'}
              </button>
            ) : (
              <button
                type="button"
                disabled={
                  verificationProbe !== 'match' || isVerifying || !verifyNote.trim()
                }
                onClick={() => void handleVerificationSubmit('已核验')}
                data-testid="evidence-verify-confirm-btn"
                className="h-8 px-3.5 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] hover:opacity-90 text-[12.5px] font-medium disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
              >
                {isVerifying ? '提交中…' : '确认核验'}
              </button>
            )}
          </div>
        </div>
      </div>
    )}
    </>
  );
};

// ============================================================================
// 2. 存证页「新标签页」（搜索框 + 打开 4 张存证专属卡片）
// ============================================================================

export interface EvidenceNewTabViewProps {
  evidenceFiles: EvidenceFile[];
  openKinds: Set<EvidencePanelTabKind>;
  onOpenEvidence: (file: EvidenceFile) => void;
  onOpenCard: (card: 'filter_pending' | 'filter_missing' | 'chain_overview') => void;
}

export const EvidenceNewTabView: React.FC<EvidenceNewTabViewProps> = ({
  evidenceFiles,
  openKinds,
  onOpenEvidence,
  onOpenCard,
}) => {
  const evidenceApiBacked = usePlatformStores().apiBackedStores.evidenceStore;
  const searchEvidence = useEvidenceStore((s) => s.searchEvidence);
  const [query, setQuery] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [remoteResults, setRemoteResults] = useState<EvidenceFile[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<EvidenceApiError | null>(null);

  const searchResults = useMemo(
    () =>
      evidenceApiBacked
        ? remoteResults ?? []
        : searchEvidenceItems(evidenceFiles, query),
    [evidenceFiles, query, evidenceApiBacked, remoteResults]
  );

  useEffect(() => {
    if (!evidenceApiBacked || !query.trim()) {
      setRemoteResults(null);
      setSearchError(null);
      setSearching(false);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setSearching(true);
      const result = await searchEvidence(query.trim());
      if (cancelled) return;
      setSearching(false);
      if (result.ok) {
        setRemoteResults(result.data as unknown as EvidenceFile[]);
        setSearchError(null);
      } else {
        setRemoteResults([]);
        setSearchError(result.error);
      }
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, evidenceApiBacked, searchEvidence]);

  const pendingCount = useMemo(
    () => evidenceFiles.filter((f) => f.status === '待归档').length,
    [evidenceFiles]
  );
  const missingCount = useMemo(
    () => evidenceFiles.filter((f) => f.status === '存证缺失' || f.status === '驳回').length,
    [evidenceFiles]
  );

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && searchResults.length > 0) {
      e.preventDefault();
      onOpenEvidence(searchResults[0]);
    }
  };

  return (
    <div
      data-testid="files-panel-newtab"
      className="flex-1 min-h-0 overflow-y-auto px-5 py-6 bg-[var(--color-surface)] flex flex-col"
    >
      <div className="w-full max-w-[460px] mx-auto pt-6 pb-6 space-y-6">
        {/* Search Input */}
        <div className="relative">
          <Search className="w-4 h-4 text-[var(--color-text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="搜索存证文件、哈希或关联任务"
            aria-label="搜索存证文件、哈希或关联任务"
            data-testid="files-panel-newtab-search"
            className="w-full h-10 pl-10 pr-9 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-panel)] text-[13px] text-[var(--color-text)] placeholder:text-[var(--color-text-muted)] focus:outline-none focus:border-[var(--color-focus-border)] focus:bg-[var(--color-surface)] transition-colors"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="清空搜索"
              className="w-6 h-6 rounded-full hover:bg-[var(--color-surface-hover)] flex items-center justify-center text-[var(--color-text-muted)] absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}

          {query.trim().length > 0 && (
            <div
              data-testid="files-panel-newtab-search-results"
              className="mt-2 rounded-[14px] bg-[var(--color-surface-elevated)] border border-[var(--color-border)] shadow-[var(--shadow-elevated)] py-1.5 max-h-[240px] overflow-y-auto"
            >
              {searching ? (
                <div className="px-4 py-4 text-center text-[12.5px] text-[var(--color-text-muted)] inline-flex w-full items-center justify-center gap-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  正在搜索存证…
                </div>
              ) : searchError ? (
                <div
                  data-testid="files-panel-newtab-search-error"
                  className="px-4 py-4 text-center text-[12.5px] text-[var(--color-danger)] break-words"
                >
                  {formatEvidenceApiError(searchError)}
                </div>
              ) : searchResults.length === 0 ? (
                <div className="px-4 py-4 text-center text-[12.5px] text-[var(--color-text-muted)]">
                  未找到与「{query.trim()}」匹配的存证文件
                </div>
              ) : (
                searchResults.map((ef) => (
                  <button
                    key={ef.id}
                    type="button"
                    data-testid="files-panel-newtab-search-item"
                    onClick={() => onOpenEvidence(ef)}
                    className="w-full px-3.5 py-2 text-left flex items-center justify-between gap-2.5 hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {renderEvidenceTypeIcon(ef.type, 'w-3.5 h-3.5')}
                      <div className="min-w-0">
                        <div className="text-[13px] font-medium text-[var(--color-text)] truncate">
                          {ef.name}
                        </div>
                        <div className="text-[11.5px] text-[var(--color-text-muted)] truncate">
                          {ef.taskTitle} · {formatSha256Short(ef.hash)}
                        </div>
                      </div>
                    </div>
                    {renderEvidenceStatusBadge(ef.status)}
                  </button>
                ))
              )}
            </div>
          )}
        </div>

        {/* Open Cards (4 Evidence-Specific Cards) */}
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-medium text-[var(--color-text-secondary)]">
              打开
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              data-testid="files-panel-newtab-card-files"
              onClick={() => setPickerOpen((v) => !v)}
              className={`relative p-3.5 rounded-[14px] text-left flex flex-col justify-between gap-2.5 min-h-[84px] transition-colors cursor-pointer border ${
                pickerOpen
                  ? 'bg-[var(--color-surface-muted)] border-[var(--color-focus-border)]'
                  : 'bg-[var(--color-panel)] hover:bg-[var(--color-surface-hover)] border-transparent'
              }`}
            >
              <div className="flex items-center justify-between">
                <FolderOpen className="w-4 h-4 text-[var(--color-text-secondary)]" />
                <span className="text-[11px] font-mono text-[var(--color-text-muted)] tabular-nums">
                  {evidenceFiles.length}
                </span>
              </div>
              <span className="text-[13px] font-medium text-[var(--color-text)]">存证文件</span>
            </button>

            <button
              type="button"
              data-testid="files-panel-newtab-card-pending"
              onClick={() => onOpenCard('filter_pending')}
              className="relative p-3.5 rounded-[14px] text-left flex flex-col justify-between gap-2.5 min-h-[84px] transition-colors cursor-pointer border border-transparent bg-[var(--color-panel)] hover:bg-[var(--color-surface-hover)]"
            >
              {openKinds.has('filter_pending') && (
                <span
                  aria-label="已打开"
                  className="absolute top-2.5 right-2.5 w-2 h-2 rounded-full bg-[var(--color-success)]"
                />
              )}
              <div className="flex items-center justify-between">
                <Clock className="w-4 h-4 text-[var(--color-warning)]" />
                <span className="text-[11px] font-mono text-[var(--color-text-muted)] tabular-nums">
                  {pendingCount}
                </span>
              </div>
              <span className="text-[13px] font-medium text-[var(--color-text)]">待归档</span>
            </button>

            <button
              type="button"
              data-testid="files-panel-newtab-card-missing"
              onClick={() => onOpenCard('filter_missing')}
              className="relative p-3.5 rounded-[14px] text-left flex flex-col justify-between gap-2.5 min-h-[84px] transition-colors cursor-pointer border border-transparent bg-[var(--color-panel)] hover:bg-[var(--color-surface-hover)]"
            >
              {openKinds.has('filter_missing') && (
                <span
                  aria-label="已打开"
                  className="absolute top-2.5 right-2.5 w-2 h-2 rounded-full bg-[var(--color-success)]"
                />
              )}
              <div className="flex items-center justify-between">
                <AlertCircle className="w-4 h-4 text-[var(--color-danger)]" />
                <span className="text-[11px] font-mono text-[var(--color-text-muted)] tabular-nums">
                  {missingCount}
                </span>
              </div>
              <span className="text-[13px] font-medium text-[var(--color-text)]">存证缺失</span>
            </button>

            <button
              type="button"
              data-testid="files-panel-newtab-card-chain"
              onClick={() => onOpenCard('chain_overview')}
              className="relative p-3.5 rounded-[14px] text-left flex flex-col justify-between gap-2.5 min-h-[84px] transition-colors cursor-pointer border border-transparent bg-[var(--color-panel)] hover:bg-[var(--color-surface-hover)]"
            >
              {openKinds.has('chain_overview') && (
                <span
                  aria-label="已打开"
                  className="absolute top-2.5 right-2.5 w-2 h-2 rounded-full bg-[var(--color-success)]"
                />
              )}
              <div className="flex items-center justify-between">
                <Shield className="w-4 h-4 text-[var(--color-text-secondary)]" />
              </div>
              <span className="text-[13px] font-medium text-[var(--color-text)]">证据链总览</span>
            </button>
          </div>

          {pickerOpen && (
            <div
              data-testid="files-panel-newtab-file-picker"
              className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-panel)]/60 p-2.5 space-y-1.5"
            >
              <div className="px-2 py-0.5 flex items-center justify-between text-[11.5px] font-medium text-[var(--color-text-secondary)]">
                <span>选择要打开的存证文件</span>
                <button
                  type="button"
                  onClick={() => setPickerOpen(false)}
                  className="text-[var(--color-text-muted)] hover:text-[var(--color-text)] cursor-pointer"
                >
                  收起
                </button>
              </div>
              {evidenceFiles.length === 0 ? (
                <div className="px-2 py-3 text-center text-[12px] text-[var(--color-text-muted)]">
                  暂无可打开的存证文件
                </div>
              ) : (
                <div className="space-y-0.5 max-h-[220px] overflow-y-auto">
                  {evidenceFiles.map((ef) => (
                    <button
                      key={ef.id}
                      type="button"
                      data-testid="files-panel-newtab-file-option"
                      onClick={() => onOpenEvidence(ef)}
                      className="w-full px-2.5 py-1.5 rounded-[8px] flex items-center justify-between gap-2 text-left hover:bg-[var(--color-surface)] transition-colors cursor-pointer"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        {renderEvidenceTypeIcon(ef.type, 'w-3.5 h-3.5')}
                        <span className="text-[12.5px] text-[var(--color-text)] truncate">
                          {ef.name}
                        </span>
                      </span>
                      <span className="text-[11px] text-[var(--color-text-muted)] whitespace-nowrap shrink-0">
                        {ef.status}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

// ============================================================================
// 3. 过滤列表视图（「待归档」/「存证缺失」卡片打开）
// ============================================================================

export const EvidenceFilteredListTabView: React.FC<{
  title: string;
  emptyText: string;
  items: EvidenceFile[];
  onOpenEvidence: (file: EvidenceFile) => void;
}> = ({ title, emptyText, items, onOpenEvidence }) => {
  const evidenceApiBacked = usePlatformStores().apiBackedStores.evidenceStore;
  const navigateToEntity = useUiStore((s) => s.navigateToEntity);
  const { activeConversationId, conversations } = useGoalsStore((s) => ({
    activeConversationId: s.activeConversationId,
    conversations: s.conversations,
  }));
  const {
    archivedEvidenceFiles,
    archivedEvidenceLoading,
    archivedEvidenceError,
    missingEvidence,
    missingEvidenceLoading,
    missingEvidenceError,
    refreshArchivedEvidence,
    loadMissingEvidence,
    archiveEvidenceBatch,
  } = useEvidenceStore((s) => ({
    archivedEvidenceFiles: s.archivedEvidenceFiles,
    archivedEvidenceLoading: s.archivedEvidenceLoading,
    archivedEvidenceError: s.archivedEvidenceError,
    missingEvidence: s.missingEvidence,
    missingEvidenceLoading: s.missingEvidenceLoading,
    missingEvidenceError: s.missingEvidenceError,
    refreshArchivedEvidence: s.refreshArchivedEvidence,
    loadMissingEvidence: s.loadMissingEvidence,
    archiveEvidenceBatch: s.archiveEvidenceBatch,
  }));
  const [view, setView] = useState<'files' | 'archived' | 'missing'>(
    evidenceApiBacked && title.includes('缺失') ? 'missing' : 'files'
  );
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchConfirmOpen, setBatchConfirmOpen] = useState(false);
  const [batchError, setBatchError] = useState<EvidenceApiError | null>(null);
  const [archivedTypeFilter, setArchivedTypeFilter] = useState<string>('all');
  const [archivedStatusFilter, setArchivedStatusFilter] = useState<string>('all');

  const currentGoalId =
    conversations.find((conversation) => conversation.id === activeConversationId)?.id ||
    conversations[0]?.id ||
    '';
  const canBatchArchive = evidenceApiBacked && title.includes('待归档');

  useEffect(() => {
    if (!evidenceApiBacked) return;
    if (view === 'archived') {
      void refreshArchivedEvidence({
        pageSize: 100,
        ...(archivedTypeFilter === 'all' ? {} : { type: archivedTypeFilter as EvidenceType }),
        ...(archivedStatusFilter === 'all'
          ? {}
          : { status: archivedStatusFilter as (typeof EVIDENCE_STATUSES)[number] }),
      });
    } else if (view === 'missing' && currentGoalId) {
      void loadMissingEvidence(currentGoalId);
    }
  }, [
    view,
    evidenceApiBacked,
    currentGoalId,
    archivedTypeFilter,
    archivedStatusFilter,
    refreshArchivedEvidence,
    loadMissingEvidence,
  ]);

  const toggleSelected = (fileId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(fileId)) next.delete(fileId);
      else next.add(fileId);
      return next;
    });
  };

  const handleBatchArchive = async () => {
    const ids = [...selectedIds];
    const result = await archiveEvidenceBatch(ids, '批量归档至工作区存证库');
    if (result.ok) {
      setSelectedIds(new Set());
      setBatchConfirmOpen(false);
      setBatchError(null);
    } else {
      setBatchError(result.error);
    }
  };

  return (
    <div
      data-testid="files-panel-filtered-list"
      className="flex-1 flex flex-col min-h-0 bg-[var(--color-surface)]"
    >
      <div className="h-11 px-4 border-b border-[var(--color-border)] flex items-center justify-between shrink-0">
        <span className="text-[13px] font-semibold text-[var(--color-text)]">{title}</span>
        <span className="text-[11.5px] font-mono text-[var(--color-text-muted)] tabular-nums">
          {view === 'files'
            ? `${items.length} 项`
            : view === 'archived'
              ? `${archivedEvidenceFiles.length} 项`
              : `${missingEvidence?.total ?? 0} 项`}
        </span>
      </div>
      {evidenceApiBacked && (
        <div className="px-3 py-2 border-b border-[var(--color-border)] flex items-center gap-1.5 shrink-0">
          {[
            { id: 'files' as const, label: title.includes('缺失') ? '缺失存证' : '待归档文件' },
            { id: 'archived' as const, label: '已归档' },
            { id: 'missing' as const, label: '缺失检测' },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              data-testid={`files-panel-filter-view-${item.id}`}
              onClick={() => setView(item.id)}
              className={`h-7 px-2.5 rounded-[7px] text-[11.5px] font-medium transition-colors cursor-pointer ${
                view === item.id
                  ? 'bg-[var(--color-surface-muted)] text-[var(--color-text)]'
                  : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text)]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
      <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-2">
        {view === 'files' && (
          <>
            {canBatchArchive && items.length > 0 && (
              <div className="flex items-center justify-between gap-2 pb-1">
                <label className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--color-text-secondary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={items.every((item) => selectedIds.has(item.id))}
                    onChange={() =>
                      setSelectedIds((prev) => {
                        if (items.every((item) => prev.has(item.id))) return new Set();
                        return new Set(items.map((item) => item.id));
                      })
                    }
                    className="w-3.5 h-3.5 accent-[var(--color-text)]"
                  />
                  <span>全选</span>
                </label>
                <button
                  type="button"
                  disabled={selectedIds.size === 0}
                  onClick={() => {
                    setBatchError(null);
                    setBatchConfirmOpen(true);
                  }}
                  data-testid="files-panel-batch-archive-btn"
                  className="h-7 px-2.5 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[11.5px] font-medium text-[var(--color-text)] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                >
                  批量归档{selectedIds.size > 0 ? `（${selectedIds.size}）` : ''}
                </button>
              </div>
            )}

            {batchConfirmOpen && (
              <div
                data-testid="files-panel-batch-archive-confirm"
                className="rounded-[10px] border border-[var(--color-border)] bg-[var(--color-panel)]/60 px-3 py-2.5 flex items-center justify-between gap-2 text-[12px]"
              >
                <span className="text-[var(--color-text)]">确认归档选中的 {selectedIds.size} 项存证？</span>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setBatchConfirmOpen(false)}
                    className="h-6 px-2 rounded-[6px] text-[11.5px] text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)] cursor-pointer"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleBatchArchive()}
                    data-testid="files-panel-batch-archive-confirm-btn"
                    className="h-6 px-2 rounded-[6px] bg-[var(--color-text)] text-[var(--color-surface)] text-[11.5px] font-medium cursor-pointer"
                  >
                    确认归档
                  </button>
                </div>
              </div>
            )}
            {batchError && (
              <div className="rounded-[8px] bg-[var(--color-danger-bg)] px-3 py-2 text-[11.5px] text-[var(--color-danger)] break-words">
                {formatEvidenceApiError(batchError)}
              </div>
            )}

            {items.length === 0 ? (
              <div className="py-12 text-center text-[12.5px] text-[var(--color-text-muted)]">
                {emptyText}
              </div>
            ) : (
              items.map((ef) => (
                <div key={ef.id} className="flex items-start gap-2">
                  {canBatchArchive && (
                    <input
                      type="checkbox"
                      checked={selectedIds.has(ef.id)}
                      onChange={() => toggleSelected(ef.id)}
                      aria-label={`选择 ${ef.name}`}
                      className="mt-3.5 w-3.5 h-3.5 accent-[var(--color-text)] shrink-0 cursor-pointer"
                    />
                  )}
                  <button
                    type="button"
                    onClick={() => onOpenEvidence(ef)}
                    className="flex-1 p-3 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-panel)]/45 hover:bg-[var(--color-surface-hover)] text-left transition-colors cursor-pointer space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2 min-w-0">
                      <div className="flex items-center gap-2 min-w-0">
                        {renderEvidenceTypeIcon(ef.type, 'w-3.5 h-3.5')}
                        <span className="text-[13px] font-medium text-[var(--color-text)] truncate">
                          {ef.name}
                        </span>
                      </div>
                      {renderEvidenceStatusBadge(ef.status)}
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[11.5px] text-[var(--color-text-secondary)]">
                      <span className="truncate">{ef.taskTitle}</span>
                      <span className="font-mono tabular-nums shrink-0">{ef.updatedAt}</span>
                    </div>
                  </button>
                </div>
              ))
            )}
          </>
        )}

        {view === 'archived' && (
          <>
            <div className="flex items-center gap-2 pb-1">
              <select
                aria-label="归档存证类型筛选"
                value={archivedTypeFilter}
                onChange={(event) => setArchivedTypeFilter(event.target.value)}
                data-testid="files-panel-archived-type-filter"
                className="h-7 min-w-0 flex-1 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 text-[11.5px] text-[var(--color-text)]"
              >
                <option value="all">全部类型</option>
                {EVIDENCE_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {type}
                  </option>
                ))}
              </select>
              <select
                aria-label="归档存证状态筛选"
                value={archivedStatusFilter}
                onChange={(event) => setArchivedStatusFilter(event.target.value)}
                data-testid="files-panel-archived-status-filter"
                className="h-7 min-w-0 flex-1 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 text-[11.5px] text-[var(--color-text)]"
              >
                <option value="all">全部状态</option>
                {EVIDENCE_STATUSES.map((status) => (
                  <option key={status} value={status}>
                    {status}
                  </option>
                ))}
              </select>
            </div>

            {archivedEvidenceLoading ? (
              <div className="py-12 text-center text-[12.5px] text-[var(--color-text-muted)] inline-flex w-full items-center justify-center gap-2">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                正在读取已归档存证…
              </div>
            ) : archivedEvidenceError ? (
              <div className="rounded-[8px] bg-[var(--color-danger-bg)] px-3 py-2.5 text-[12px] text-[var(--color-danger)] break-words">
                {formatEvidenceApiError(archivedEvidenceError)}
              </div>
            ) : archivedEvidenceFiles.length === 0 ? (
              <div className="py-12 text-center text-[12.5px] text-[var(--color-text-muted)]">
                当前筛选下没有已归档存证
              </div>
            ) : (
              archivedEvidenceFiles.map((ef) => (
                <div
                  key={ef.id}
                  data-testid={`files-panel-archived-${ef.id}`}
                  className="p-3 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-panel)]/45 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2 min-w-0">
                    <div className="flex items-center gap-2 min-w-0">
                      {renderEvidenceTypeIcon(ef.type, 'w-3.5 h-3.5')}
                      <span className="text-[13px] font-medium text-[var(--color-text)] truncate">
                        {ef.name}
                      </span>
                    </div>
                    {renderEvidenceStatusBadge(ef.status)}
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[11.5px] text-[var(--color-text-secondary)]">
                    <span className="truncate">{ef.taskTitle}</span>
                    <span className="font-mono tabular-nums shrink-0">
                      {evidenceArchivedAt(ef as unknown as EvidenceFile) || '—'}
                    </span>
                  </div>
                </div>
              ))
            )}
          </>
        )}

        {view === 'missing' && (
          <>
            {!currentGoalId ? (
              <div className="py-12 text-center text-[12.5px] text-[var(--color-text-muted)]">
                请先打开一个目标后再检测存证缺失
              </div>
            ) : missingEvidenceLoading ? (
              <div className="py-12 text-center text-[12.5px] text-[var(--color-text-muted)] inline-flex w-full items-center justify-center gap-2">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                正在检测存证缺失…
              </div>
            ) : missingEvidenceError ? (
              <div className="rounded-[8px] bg-[var(--color-danger-bg)] px-3 py-2.5 text-[12px] text-[var(--color-danger)] break-words">
                {formatEvidenceApiError(missingEvidenceError)}
              </div>
            ) : !missingEvidence || missingEvidence.items.length === 0 ? (
              <div className="py-12 text-center text-[12.5px] text-[var(--color-text-muted)]">
                当前目标没有检测到存证缺失
              </div>
            ) : (
              missingEvidence.items.map((item) => (
                <div
                  key={item.taskId}
                  data-testid={`files-panel-missing-${item.taskId}`}
                  className="p-3 rounded-[10px] border border-[var(--color-warning)]/30 bg-[var(--color-warning-bg)]/35 space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-semibold text-[var(--color-text)] truncate">
                        {item.taskNumber} · {item.taskTitle}
                      </div>
                      <div className="text-[11.5px] text-[var(--color-text-secondary)] mt-0.5">
                        负责人：{item.ownerName || '—'} · 分支：{item.branch || '—'}
                      </div>
                    </div>
                    <span className="text-[11px] font-medium text-[var(--color-warning)] whitespace-nowrap">
                      缺 {item.missingTypes.length} 项
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {item.missingTypes.map((type) => (
                      <span
                        key={type}
                        className="px-1.5 py-0.5 rounded-[5px] bg-[var(--color-surface)] border border-[var(--color-border)] text-[11px] text-[var(--color-text-secondary)]"
                      >
                        {type}
                      </span>
                    ))}
                  </div>
                  <button
                    type="button"
                    data-testid={`files-panel-missing-supplement-${item.taskId}`}
                    onClick={() => navigateToEntity('tasks', item.taskId)}
                    className="h-7 px-2.5 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[11.5px] font-medium text-[var(--color-text)] inline-flex items-center gap-1 cursor-pointer"
                  >
                    <span>立即补齐存证</span>
                    <ChevronRight className="w-3 h-3" />
                  </button>
                </div>
              ))
            )}
          </>
        )}
      </div>
    </div>
  );
};

// ============================================================================
// 4. 证据链总览标签视图
// ============================================================================

export const EvidenceChainOverviewTabView: React.FC<{
  evidenceFiles: EvidenceFile[];
  onOpenEvidenceById: (evidenceId: string) => void;
}> = ({ evidenceFiles, onOpenEvidenceById }) => {
  const evidenceApiBacked = usePlatformStores().apiBackedStores.evidenceStore;
  const { activeConversationId, conversations } = useGoalsStore((s) => ({
    activeConversationId: s.activeConversationId,
    conversations: s.conversations,
  }));
  const {
    goalEvidenceChain,
    goalEvidenceChainLoading,
    goalEvidenceChainError,
    loadGoalEvidenceChain,
  } = useEvidenceStore((s) => ({
    goalEvidenceChain: s.goalEvidenceChain,
    goalEvidenceChainLoading: s.goalEvidenceChainLoading,
    goalEvidenceChainError: s.goalEvidenceChainError,
    loadGoalEvidenceChain: s.loadGoalEvidenceChain,
  }));
  const goalId =
    conversations.find((conversation) => conversation.id === activeConversationId)?.id ||
    conversations[0]?.id ||
    '';
  const events = useMemo(() => {
    if (!evidenceApiBacked) return buildAllEvidenceChainEvents(evidenceFiles);
    if (!goalEvidenceChain || goalEvidenceChain.goalId !== goalId) return [];
    return goalEvidenceChain.events.map((event: EvidenceChainEvent) => ({
      key: event.id,
      evidenceId: event.evidenceId,
      evidenceName: event.evidenceName,
      evidenceStatus: '存证中' as EvidenceFile['status'],
      kind: event.kind,
      step: {
        id: event.id,
        title: event.title,
        description: event.description,
        timestamp: event.timestamp,
        status: event.status,
      },
    }));
  }, [evidenceFiles, goalEvidenceChain, goalId, evidenceApiBacked]);

  useEffect(() => {
    if (!evidenceApiBacked || !goalId) return;
    void loadGoalEvidenceChain(goalId);
  }, [goalId, evidenceApiBacked, loadGoalEvidenceChain]);

  return (
    <div
      data-testid="files-panel-chain-overview"
      className="flex-1 flex flex-col min-h-0 bg-[var(--color-surface)]"
    >
      <div className="h-11 px-4 border-b border-[var(--color-border)] flex items-center justify-between shrink-0">
        <span className="text-[13px] font-semibold text-[var(--color-text)]">证据链总览</span>
        <span className="text-[11.5px] font-mono text-[var(--color-text-muted)] tabular-nums">
          {events.length} 条记录
        </span>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4">
        {evidenceApiBacked && !goalId ? (
          <div className="py-12 text-center text-[12.5px] text-[var(--color-text-muted)]">
            请先打开一个目标后查看证据链
          </div>
        ) : evidenceApiBacked && goalEvidenceChainLoading ? (
          <div className="py-12 text-center text-[12.5px] text-[var(--color-text-muted)] inline-flex w-full items-center justify-center gap-2">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            正在读取目标证据链…
          </div>
        ) : evidenceApiBacked && goalEvidenceChainError ? (
          <div className="rounded-[8px] bg-[var(--color-danger-bg)] px-3 py-2.5 text-[12px] text-[var(--color-danger)] break-words">
            {formatEvidenceApiError(goalEvidenceChainError)}
          </div>
        ) : events.length === 0 ? (
          <div className="py-12 text-center text-[12.5px] text-[var(--color-text-muted)]">
            暂无存证流转记录
          </div>
        ) : (
          <ol className="relative pl-5 space-y-3.5">
            <span
              aria-hidden="true"
              className="absolute left-[7px] top-2 bottom-2 w-px bg-[var(--color-border)]"
            />
            {events.map((evt) => (
              <li key={evt.key} className="relative">
                <span
                  aria-hidden="true"
                  className="absolute -left-5 top-1.5 w-3 h-3 rounded-full border-2 border-[var(--color-text-secondary)] bg-[var(--color-surface)]"
                />
                <button
                  type="button"
                  onClick={() => onOpenEvidenceById(evt.evidenceId)}
                  className="w-full text-left rounded-[10px] border border-[var(--color-border)] bg-[var(--color-panel)]/45 hover:bg-[var(--color-surface-hover)] px-3.5 py-2.5 transition-colors cursor-pointer space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-[12.5px] font-semibold text-[var(--color-text)] truncate">
                        {evt.step.title}
                      </span>
                      {'kind' in evt && (
                        <span className="px-1.5 py-0 rounded-[4px] bg-[var(--color-surface-muted)] text-[10.5px] text-[var(--color-text-secondary)] whitespace-nowrap">
                          {evt.kind === 'run'
                            ? '运行'
                            : evt.kind === 'merge'
                              ? '合并'
                              : evt.kind === 'approval'
                                ? '审批'
                                : '存证'}
                        </span>
                      )}
                    </div>
                    <span className="text-[11px] font-mono text-[var(--color-text-muted)] tabular-nums shrink-0">
                      {evt.step.timestamp}
                    </span>
                  </div>
                  <div className="text-[11.5px] text-[var(--color-text-secondary)] truncate">
                    {evt.evidenceName}
                  </div>
                  <p className="text-[12px] text-[var(--color-text-muted)] leading-relaxed">
                    {evt.step.description}
                  </p>
                </button>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
};

// ============================================================================
// 5. 应用内删除确认弹窗（禁止 window.confirm）
// ============================================================================

export const DeleteEvidenceConfirmDialog: React.FC<{
  file: EvidenceFile | null;
  onCancel: () => void;
  onConfirm: (file: EvidenceFile) => void;
}> = ({ file, onCancel, onConfirm }) => {
  if (!file) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-evidence-title"
      data-testid="files-delete-confirm-dialog"
      className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4"
      onClick={onCancel}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[400px] rounded-[14px] border border-[var(--color-border)] bg-[var(--color-surface-elevated)] p-5 shadow-xl space-y-4"
      >
        <div className="space-y-1.5">
          <h3
            id="delete-evidence-title"
            className="text-[15px] font-semibold text-[var(--color-text)]"
          >
            确认删除存证
          </h3>
          <p className="text-[13px] text-[var(--color-text-secondary)] leading-relaxed">
            将从当前工作区列表中移除「
            <span className="font-medium text-[var(--color-text)]">{file.name}</span>
            」（演示数据，刷新页面后恢复）。确认继续吗？
          </p>
        </div>

        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            data-testid="files-delete-cancel-btn"
            className="h-8 px-3.5 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12.5px] font-medium text-[var(--color-text)] cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => onConfirm(file)}
            data-testid="files-delete-confirm-btn"
            className="h-8 px-3.5 rounded-[8px] bg-[var(--color-danger)] text-white hover:opacity-90 text-[12.5px] font-medium cursor-pointer"
          >
            确认删除
          </button>
        </div>
      </div>
    </div>
  );
};
