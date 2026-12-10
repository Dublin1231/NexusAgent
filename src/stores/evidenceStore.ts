import type { EvidenceFile, ExecutorConfig, ProjectItem, ToastItem } from '../types/platform';
import { INITIAL_EVIDENCE_FILES } from '../data/initialData';
import { evidenceApi } from '../services/api/evidenceApi';
import { createStore, type Store } from './createStore';

export interface EvidenceStoreDeps {
  isRealMode: boolean;
  getExecutors: () => ExecutorConfig[];
  getCurrentProject: () => ProjectItem;
  getActiveTaskId: () => string;
  addToast: (title: string, description?: string, type?: ToastItem['type']) => void;
  realAction: (fn: () => Promise<unknown>, okTitle: string, okDesc?: string) => Promise<boolean>;
}

export interface EvidenceStoreState {
  evidenceFiles: EvidenceFile[];
  activeEvidenceId: string;
  setActiveEvidenceId: (id: string) => void;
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
  }) => { added: boolean; evidenceId: string };
  prependEvidence: (file: EvidenceFile) => void;
  applyEvidenceSnapshot: (files: EvidenceFile[]) => void;
}

export function createEvidenceStore(
  isRealMode: boolean,
  getDeps: () => EvidenceStoreDeps
): Store<EvidenceStoreState> {
  const store: Store<EvidenceStoreState> = createStore<EvidenceStoreState>({
    evidenceFiles: isRealMode ? [] : INITIAL_EVIDENCE_FILES,
    activeEvidenceId: 'ev-5',

    setActiveEvidenceId: (id) => store.setState({ activeEvidenceId: id }),

    verifyEvidence: (fileId, status, note, silentToast) => {
      const deps = getDeps();
      if (deps.isRealMode) {
        const f = store.getState().evidenceFiles.find((x) => x.id === fileId);
        if (!f) return;
        if (typeof window !== 'undefined' && !window.confirm(`二次确认：将存证「${f.name}」标记为「${status}」？`)) return;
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
      if (deps.isRealMode) return;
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
      store.setState({ evidenceFiles: files });
    },
  });

  return store;
}
