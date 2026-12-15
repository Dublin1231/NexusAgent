import type { EvidenceFile, ExecutorConfig, ProjectItem, ToastItem } from '../types/platform';
import { INITIAL_EVIDENCE_FILES } from '../data/initialData';
import {
  evidenceApi,
  evidenceArchivedAt,
  formatEvidenceApiError,
  toEvidenceApiError,
  type EvidenceApiError,
  type EvidenceArchiveBatchResponse,
  type EvidenceContentResponse,
  type EvidenceFileRecord,
  type EvidenceListQuery,
  type EvidencePage,
  type EvidenceVerifyTarget,
  type GoalEvidenceChainResponse,
  type MissingEvidenceResponse,
} from '../services/api/evidenceApi';
import { runsApi } from '../services/api/runsApi';
import { searchEvidenceItems } from '../utils/evidencePanelHelpers';
import { createStore, type Store } from './createStore';

export interface EvidenceStoreDeps {
  isRealMode: boolean;
  getExecutors: () => ExecutorConfig[];
  getCurrentProject: () => ProjectItem;
  getActiveTaskId: () => string;
  addToast: (title: string, description?: string, type?: ToastItem['type']) => void;
  realAction: (fn: () => Promise<unknown>, okTitle: string, okDesc?: string) => Promise<boolean>;
}

export type EvidenceStoreResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: EvidenceApiError };

export interface EvidenceStoreState {
  evidenceFiles: EvidenceFile[];
  activeEvidenceId: string;
  archivedEvidenceFiles: EvidenceFileRecord[];
  evidenceListLoading: boolean;
  evidenceListError: EvidenceApiError | null;
  archivedEvidenceLoading: boolean;
  archivedEvidenceError: EvidenceApiError | null;
  evidenceContentById: Record<string, EvidenceContentResponse>;
  evidenceContentLoadingById: Record<string, boolean>;
  evidenceContentErrorById: Record<string, EvidenceApiError>;
  goalEvidenceChain: GoalEvidenceChainResponse | null;
  goalEvidenceChainLoading: boolean;
  goalEvidenceChainError: EvidenceApiError | null;
  missingEvidence: MissingEvidenceResponse | null;
  missingEvidenceLoading: boolean;
  missingEvidenceError: EvidenceApiError | null;
  lastEvidenceError: EvidenceApiError | null;
  setActiveEvidenceId: (id: string) => void;
  refreshEvidenceList: (query?: EvidenceListQuery) => Promise<EvidenceStoreResult<EvidencePage>>;
  searchEvidence: (
    query: string,
    filters?: Pick<EvidenceListQuery, 'status' | 'type' | 'taskId' | 'runId'>
  ) => Promise<EvidenceStoreResult<EvidenceFileRecord[]>>;
  refreshArchivedEvidence: (
    query?: EvidenceListQuery
  ) => Promise<EvidenceStoreResult<EvidencePage>>;
  loadEvidenceContent: (
    fileId: string,
    force?: boolean
  ) => Promise<EvidenceStoreResult<EvidenceContentResponse>>;
  loadGoalEvidenceChain: (
    goalId: string
  ) => Promise<EvidenceStoreResult<GoalEvidenceChainResponse>>;
  loadMissingEvidence: (
    goalId: string
  ) => Promise<EvidenceStoreResult<MissingEvidenceResponse>>;
  submitVerification: (
    fileId: string,
    status: EvidenceVerifyTarget,
    note: string,
    expectedVersion: number
  ) => Promise<EvidenceStoreResult<EvidenceFileRecord>>;
  archiveEvidenceFile: (
    fileId: string,
    note?: string
  ) => Promise<EvidenceStoreResult<EvidenceFileRecord>>;
  archiveEvidenceBatch: (
    fileIds: string[],
    note?: string
  ) => Promise<EvidenceStoreResult<EvidenceArchiveBatchResponse>>;
  clearEvidenceError: () => void;
  verifyEvidence: (
    fileId: string,
    status: '已核验' | '待归档' | '驳回',
    note?: string,
    silentToast?: boolean
  ) => void;
  addEvidenceFile: (name: string, type: EvidenceFile['type'], taskTitle: string) => string;
  deleteEvidenceFile: (fileId: string) => void;
  registerOutputEvidence: (input: {
    name: string;
    type: EvidenceFile['type'];
    taskTitle: string;
    content?: string;
    existingEvidenceId?: string;
    runId?: string;
  }) => { added: boolean; evidenceId: string };
  prependEvidence: (file: EvidenceFile) => void;
  applyEvidenceSnapshot: (files: EvidenceFile[]) => void;
}

export function createEvidenceStore(
  isRealMode: boolean,
  getDeps: () => EvidenceStoreDeps,
  apiBacked = isRealMode
): Store<EvidenceStoreState> {
  const store: Store<EvidenceStoreState> = createStore<EvidenceStoreState>({
    evidenceFiles: apiBacked ? [] : INITIAL_EVIDENCE_FILES,
    activeEvidenceId: apiBacked ? '' : 'ev-5',
    archivedEvidenceFiles: [],
    evidenceListLoading: false,
    evidenceListError: null,
    archivedEvidenceLoading: false,
    archivedEvidenceError: null,
    evidenceContentById: {},
    evidenceContentLoadingById: {},
    evidenceContentErrorById: {},
    goalEvidenceChain: null,
    goalEvidenceChainLoading: false,
    goalEvidenceChainError: null,
    missingEvidence: null,
    missingEvidenceLoading: false,
    missingEvidenceError: null,
    lastEvidenceError: null,

    setActiveEvidenceId: (id) => store.setState({ activeEvidenceId: id }),

    refreshEvidenceList: async (query = {}) => {
      const deps = getDeps();
      if (!apiBacked) {
        const page: EvidencePage = {
          items: store.getState().evidenceFiles as EvidenceFileRecord[],
          total: store.getState().evidenceFiles.length,
          page: 1,
          pageSize: store.getState().evidenceFiles.length,
          hasMore: false,
        };
        return { ok: true, data: page };
      }
      store.setState({ evidenceListLoading: true, evidenceListError: null });
      try {
        const page = await evidenceApi.listEvidence({ pageSize: 100, ...query });
        const active = page.items.filter((file) => !file.archivedAt);
        store.setState((prev) => ({
          ...prev,
          evidenceFiles: active as unknown as EvidenceFile[],
          activeEvidenceId:
            active.some((file) => file.id === prev.activeEvidenceId)
              ? prev.activeEvidenceId
              : active[0]?.id ?? '',
          evidenceListLoading: false,
          evidenceListError: null,
          lastEvidenceError: null,
        }));
        return { ok: true, data: page };
      } catch (err) {
        const error = toEvidenceApiError(err);
        store.setState({
          evidenceListLoading: false,
          evidenceListError: error,
          lastEvidenceError: error,
        });
        deps.addToast('读取存证列表失败', formatEvidenceApiError(error), 'danger');
        return { ok: false, error };
      }
    },

    searchEvidence: async (query, filters = {}) => {
      const deps = getDeps();
      if (!apiBacked) {
        return {
          ok: true,
          data: searchEvidenceItems(store.getState().evidenceFiles, query) as EvidenceFileRecord[],
        };
      }
      try {
        const page = await evidenceApi.listEvidence({ ...filters, pageSize: 100 });
        const matches = searchEvidenceItems(
          page.items.filter((file) => !file.archivedAt) as unknown as EvidenceFile[],
          query
        ) as EvidenceFileRecord[];
        return { ok: true, data: matches };
      } catch (err) {
        const error = toEvidenceApiError(err);
        store.setState({ lastEvidenceError: error });
        return { ok: false, error };
      }
    },

    refreshArchivedEvidence: async (query = {}) => {
      if (!apiBacked) {
        const page: EvidencePage = {
          items: [],
          total: 0,
          page: 1,
          pageSize: 0,
          hasMore: false,
        };
        return { ok: true, data: page };
      }
      store.setState({ archivedEvidenceLoading: true, archivedEvidenceError: null });
      try {
        const page = await evidenceApi.listArchivedEvidence({ pageSize: 100, ...query });
        store.setState({
          archivedEvidenceFiles: page.items,
          archivedEvidenceLoading: false,
          archivedEvidenceError: null,
        });
        return { ok: true, data: page };
      } catch (err) {
        const error = toEvidenceApiError(err);
        store.setState({
          archivedEvidenceLoading: false,
          archivedEvidenceError: error,
          lastEvidenceError: error,
        });
        return { ok: false, error };
      }
    },

    loadEvidenceContent: async (fileId, force = false) => {
      const cached = store.getState().evidenceContentById[fileId];
      if (!force && cached) return { ok: true, data: cached };
      if (!apiBacked) {
        const file = store.getState().evidenceFiles.find((item) => item.id === fileId);
        if (!file) {
          const error: EvidenceApiError = { message: `存证不存在：${fileId}` };
          return { ok: false, error };
        }
        return {
          ok: true,
          data: {
            evidence: file as EvidenceFileRecord,
            content: file.previewContent ?? '',
            hashMatches: true,
          },
        };
      }
      store.setState((prev) => ({
        ...prev,
        evidenceContentLoadingById: { ...prev.evidenceContentLoadingById, [fileId]: true },
        evidenceContentErrorById: omitError(prev.evidenceContentErrorById, fileId),
      }));
      try {
        const content = await evidenceApi.getEvidenceContent(fileId);
        store.setState((prev) => ({
          ...prev,
          evidenceContentById: { ...prev.evidenceContentById, [fileId]: content },
          evidenceContentLoadingById: { ...prev.evidenceContentLoadingById, [fileId]: false },
          evidenceContentErrorById: omitError(prev.evidenceContentErrorById, fileId),
        }));
        return { ok: true, data: content };
      } catch (err) {
        const error = toEvidenceApiError(err);
        store.setState((prev) => ({
          ...prev,
          evidenceContentLoadingById: { ...prev.evidenceContentLoadingById, [fileId]: false },
          evidenceContentErrorById: { ...prev.evidenceContentErrorById, [fileId]: error },
          lastEvidenceError: error,
        }));
        return { ok: false, error };
      }
    },

    loadGoalEvidenceChain: async (goalId) => {
      store.setState({ goalEvidenceChainLoading: true, goalEvidenceChainError: null });
      if (!apiBacked) {
        const error: EvidenceApiError = { message: '演示模式不读取目标证据链接口' };
        store.setState({ goalEvidenceChainLoading: false });
        return { ok: false, error };
      }
      try {
        const chain = await evidenceApi.getGoalEvidenceChain(goalId);
        store.setState({
          goalEvidenceChain: chain,
          goalEvidenceChainLoading: false,
          goalEvidenceChainError: null,
        });
        return { ok: true, data: chain };
      } catch (err) {
        const error = toEvidenceApiError(err);
        store.setState({
          goalEvidenceChainLoading: false,
          goalEvidenceChainError: error,
          lastEvidenceError: error,
        });
        return { ok: false, error };
      }
    },

    loadMissingEvidence: async (goalId) => {
      store.setState({ missingEvidenceLoading: true, missingEvidenceError: null });
      if (!apiBacked) {
        const error: EvidenceApiError = { message: '演示模式不读取存证缺失接口' };
        store.setState({ missingEvidenceLoading: false });
        return { ok: false, error };
      }
      try {
        const missing = await evidenceApi.getGoalEvidenceMissing(goalId);
        store.setState({
          missingEvidence: missing,
          missingEvidenceLoading: false,
          missingEvidenceError: null,
        });
        return { ok: true, data: missing };
      } catch (err) {
        const error = toEvidenceApiError(err);
        store.setState({
          missingEvidenceLoading: false,
          missingEvidenceError: error,
          lastEvidenceError: error,
        });
        return { ok: false, error };
      }
    },

    submitVerification: async (fileId, status, note, expectedVersion) => {
      const deps = getDeps();
      if (!apiBacked) {
        const file = store.getState().evidenceFiles.find((item) => item.id === fileId);
        if (!file) {
          const error: EvidenceApiError = { message: `存证不存在：${fileId}` };
          return { ok: false, error };
        }
        store.getState().verifyEvidence(fileId, status, note, true);
        return { ok: true, data: file as EvidenceFileRecord };
      }
      try {
        const updated = await evidenceApi.verifyEvidence(fileId, {
          status,
          note,
          expectedVersion,
        });
        store.setState((prev) => ({
          ...prev,
          evidenceFiles: prev.evidenceFiles.map((file) =>
            file.id === fileId ? ({ ...file, ...updated } as EvidenceFile) : file
          ),
          lastEvidenceError: null,
        }));
        deps.addToast(
          status === '已核验' ? '存证已核验固化' : status === '驳回' ? '存证已驳回' : '存证状态已更新',
          updated.name
        );
        await store.getState().refreshEvidenceList(undefined);
        return { ok: true, data: updated };
      } catch (err) {
        const error = toEvidenceApiError(err);
        store.setState({ lastEvidenceError: error });
        deps.addToast('操作未成功', formatEvidenceApiError(error), 'danger');
        return { ok: false, error };
      }
    },

    archiveEvidenceFile: async (fileId, note) => {
      const deps = getDeps();
      if (!apiBacked) {
        const error: EvidenceApiError = { message: '当前数据模式不支持归档接口' };
        return { ok: false, error };
      }
      try {
        const archived = await evidenceApi.archiveEvidence(fileId, note);
        deps.addToast('存证已归档', archived.name);
        await store.getState().refreshEvidenceList();
        await store.getState().refreshArchivedEvidence();
        return { ok: true, data: archived };
      } catch (err) {
        const error = toEvidenceApiError(err);
        store.setState({ lastEvidenceError: error });
        deps.addToast('归档未成功', formatEvidenceApiError(error), 'danger');
        return { ok: false, error };
      }
    },

    archiveEvidenceBatch: async (fileIds, note) => {
      const deps = getDeps();
      if (!apiBacked) {
        const error: EvidenceApiError = { message: '当前数据模式不支持批量归档接口' };
        return { ok: false, error };
      }
      try {
        const result = await evidenceApi.archiveEvidenceBatch(fileIds, note);
        deps.addToast('批量归档完成', `${result.archivedIds.length} 项已归档，${result.replayedIds.length} 项原已归档`);
        await store.getState().refreshEvidenceList();
        await store.getState().refreshArchivedEvidence();
        return { ok: true, data: result };
      } catch (err) {
        const error = toEvidenceApiError(err);
        store.setState({ lastEvidenceError: error });
        deps.addToast('批量归档未成功', formatEvidenceApiError(error), 'danger');
        return { ok: false, error };
      }
    },

    clearEvidenceError: () => store.setState({ lastEvidenceError: null }),

    verifyEvidence: (fileId, status, note, silentToast) => {
      const deps = getDeps();
      if (apiBacked) {
        const f = store.getState().evidenceFiles.find((x) => x.id === fileId);
        if (!f) return;
        if (
          deps.isRealMode &&
          typeof window !== 'undefined' &&
          !window.confirm(`二次确认：将存证「${f.name}」标记为「${status}」？`)
        ) {
          return;
        }
        void deps.realAction(
          () =>
            evidenceApi.verifyEvidence(fileId, {
              status,
              note: note || `${status}（工作台操作）`,
              expectedVersion: f.version ?? 1,
            }),
          '存证状态已更新',
          `${f.name} → ${status}`
        );
        return;
      }

      store.setState((prev) => ({
        ...prev,
        evidenceFiles: prev.evidenceFiles.map((f) => {
          if (f.id !== fileId) return f;
          const updatedChain = [...f.chain];
          const lastIdx = updatedChain.length - 1;
          if (lastIdx >= 0) {
            updatedChain[lastIdx] = {
              ...updatedChain[lastIdx],
              title:
                status === '已核验'
                  ? '人工双签核验通过'
                  : status === '待归档'
                  ? '转入待归档队列'
                  : '存证复核驳回',
              description:
                note ||
                (status === '已核验'
                  ? '技术负责人校验 SHA-256 签名一致'
                  : status === '待归档'
                  ? '等待归档确认'
                  : '存证链条信息不全'),
              timestamp: '10-10 14:32',
              status: status === '已核验' ? 'completed' : 'warning',
            };
          }
          return {
            ...f,
            status,
            updatedAt: '刚刚',
            chain: updatedChain,
          };
        }),
      }));

      if (!silentToast) {
        deps.addToast(
          status === '已核验' ? '存证已核验固化' : status === '待归档' ? '已标记待归档' : '存证已驳回',
          status === '已核验'
            ? 'SHA-256 签名校验一致，已锁定防篡改'
            : status === '待归档'
            ? '存证已移入待归档列表'
            : '已通知提交人补齐存证材料',
          status === '已核验' ? 'success' : 'warning'
        );
      }
    },

    addEvidenceFile: (name, type, taskTitle) => {
      const deps = getDeps();
      if (apiBacked) {
        registerViaApi({
          name,
          type,
          taskTitle,
          content: `# ${name}\n\n该存证文件已通过自动化流水线校验，关联任务：${taskTitle}`,
          successTitle: '交付物已录入存证',
        });
        return '';
      }
      const executors = deps.getExecutors();
      const id = `ev-${Date.now()}`;
      const newFile: EvidenceFile = {
        id,
        name,
        size: '14 KB',
        type,
        taskGroup: '前端流式组件开发',
        taskGroupCompleteness: '9/10',
        taskId: 'task-3a',
        taskTitle,
        submitter: executors[0]?.name || 'Codex',
        updatedAt: '刚刚',
        status: '待归档',
        branch: 'work/integration',
        commit: 'f6e7d8c',
        hash: 'a9b8c7d6e5f40123456789abcdef0123456789abcdef0123456789abcdef0123',
        previewContent: `# ${name}\n\n该存证文件已通过自动化流水线校验，关联任务：${taskTitle}`,
        chain: [
          { id: 'c1', title: '任务触发', description: `关联任务：${taskTitle}`, timestamp: '刚刚', status: 'completed' },
          { id: 'c2', title: '计算指纹', description: `计算 ${name} 的 SHA-256 哈希值`, timestamp: '刚刚', status: 'completed' },
          { id: 'c3', title: '复核校验', description: '等待人工终审', timestamp: '-', status: 'pending' },
        ],
      };
      store.setState((prev) => ({
        ...prev,
        evidenceFiles: [newFile, ...prev.evidenceFiles],
        activeEvidenceId: id,
      }));
      deps.addToast('交付物已录入存证', `${name} 已生成防篡改指纹`);
      return id;
    },

    deleteEvidenceFile: (fileId) => {
      const deps = getDeps();
      if (apiBacked) {
        void store.getState().archiveEvidenceFile(fileId);
        return;
      }
      const target = store.getState().evidenceFiles.find((f) => f.id === fileId);
      store.setState((prev) => ({
        ...prev,
        evidenceFiles: prev.evidenceFiles.filter((f) => f.id !== fileId),
      }));
      if (target) {
        deps.addToast('已删除存证（演示数据）', target.name);
      }
    },

    registerOutputEvidence: (input) => {
      const deps = getDeps();
      const evidenceFiles = store.getState().evidenceFiles;
      const matched = evidenceFiles.find(
        (ef) =>
          (input.existingEvidenceId && ef.id === input.existingEvidenceId) ||
          (ef.name.trim() === input.name.trim() && ef.type === input.type)
      );
      if (matched) {
        deps.addToast('已在项目中', `${matched.name} 已登记在存证库中`);
        return { added: false, evidenceId: matched.id };
      }

      const currentProject = deps.getCurrentProject();
      if (apiBacked) {
        registerViaApi({
          name: input.name,
          type: input.type,
          taskTitle: input.taskTitle,
          content: input.content || `# ${input.name}`,
          runId: input.runId,
          successTitle: '已添加到项目',
        });
        return { added: true, evidenceId: '' };
      }

      const executors = deps.getExecutors();
      const id = `ev-${Date.now()}`;
      const sizeKb = Math.max(1, Math.ceil((input.content || input.name).length / 1024));
      const newFile: EvidenceFile = {
        id,
        name: input.name,
        size: `${sizeKb} KB`,
        type: input.type,
        taskGroup: input.taskTitle || currentProject.name,
        taskGroupCompleteness: '1/1',
        taskId: deps.getActiveTaskId() || 'task-1',
        taskTitle: input.taskTitle || currentProject.name,
        submitter: executors[0]?.name || 'Codex',
        updatedAt: '刚刚',
        status: '待归档',
        branch: currentProject.branch || 'main',
        commit: currentProject.commit || 'HEAD',
        hash: 'c7d8e9f0a1b2c3d4e5f60718293a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a',
        previewContent: input.content || `# ${input.name}`,
        chain: [
          {
            id: 'c1',
            title: '添加到项目',
            description: `从右侧输出面板登记至 ${currentProject.name} 存证库`,
            timestamp: '刚刚',
            status: 'completed',
          },
        ],
      };
      store.setState((prev) => ({
        ...prev,
        evidenceFiles: [newFile, ...prev.evidenceFiles],
        activeEvidenceId: id,
      }));
      deps.addToast('已添加到项目', `${input.name} 已写入存证列表`);
      return { added: true, evidenceId: id };
    },

    prependEvidence: (file) => {
      store.setState((prev) => ({
        ...prev,
        evidenceFiles: [file, ...prev.evidenceFiles],
        activeEvidenceId: file.id,
      }));
    },

    applyEvidenceSnapshot: (files) => {
      store.setState({
        evidenceFiles: files.filter((file) => !evidenceArchivedAt(file)),
        activeEvidenceId:
          files.some((file) => file.id === store.getState().activeEvidenceId && !evidenceArchivedAt(file))
            ? store.getState().activeEvidenceId
            : files.find((file) => !evidenceArchivedAt(file))?.id ?? '',
      });
    },
  });

  function registerViaApi(input: {
    name: string;
    type: EvidenceFile['type'];
    taskTitle: string;
    content: string;
    runId?: string;
    successTitle: string;
  }): void {
    const deps = getDeps();
    const taskId = deps.getActiveTaskId();
    const currentProject = deps.getCurrentProject();
    void (async () => {
      try {
        const runId =
          input.runId ??
          (
            await runsApi.listRuns({
              taskId,
              page: 1,
              pageSize: 1,
              order: 'desc',
              sort: 'queuedAt',
            })
          ).items[0]?.id;
        if (!runId) {
          throw { message: '没有可关联的运行，无法登记存证' } as EvidenceApiError;
        }
        const created = await evidenceApi.registerEvidence({
          taskId,
          runId,
          name: input.name,
          type: input.type,
          content: input.content,
          branch: currentProject.branch || 'main',
        });
        store.getState().prependEvidence(created as unknown as EvidenceFile);
        deps.addToast(input.successTitle, `${created.name} 已写入存证列表`);
      } catch (err) {
        const error = toEvidenceApiError(err);
        store.setState({ lastEvidenceError: error });
        deps.addToast('登记存证失败', formatEvidenceApiError(error), 'danger');
      }
    })();
  }

  return store;
}

function omitError(
  errors: Record<string, EvidenceApiError>,
  key: string
): Record<string, EvidenceApiError> {
  const next = { ...errors };
  delete next[key];
  return next;
}
