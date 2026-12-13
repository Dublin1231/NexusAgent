import type { ApprovalItem, ModuleId, NotificationItem, ToastItem } from '../types/platform';
import { INITIAL_APPROVALS, INITIAL_NOTIFICATIONS } from '../data/initialData';
import { approvalsApi, type ApprovalDetail } from '../services/api/approvalsApi';
import { inboxApi, type InboxItem, type InboxSnapshot } from '../services/api/inboxApi';
import { runResumeApi } from '../services/api/runResumeApi';
import {
  notificationsApi,
  type NotificationCategory,
} from '../services/api/notificationsApi';
import type { RealApiError } from '../services/api/http';
import { createStore, type Store } from './createStore';

export interface InboxStoreDeps {
  isRealMode: boolean;
  addToast: (title: string, description?: string, type?: ToastItem['type']) => void;
  realAction: (fn: () => Promise<unknown>, okTitle: string, okDesc?: string) => Promise<boolean>;
  navigateToEntity: (module: ModuleId, entityId?: string, subTab?: string) => void;
}

export interface InboxStoreState {
  approvals: ApprovalItem[];
  activeApprovalId: string;
  setActiveApprovalId: (id: string) => void;
  handleApprovalAction: (approvalId: string, decision: '已批准' | '已拒绝' | '驳回') => void;
  resubmitApproval: (approvalId: string) => void;

  inboxItems: InboxItem[];
  inboxCounts: InboxSnapshot['counts'];
  inboxGeneratedAt: string | null;
  refreshInbox: () => Promise<void>;
  unblockTask: (taskId: string, note?: string) => Promise<boolean>;
  resumePendingRunId: string | null;
  resumeRun: (runId: string, title?: string) => Promise<boolean>;

  notifications: NotificationItem[];
  refreshNotifications: () => Promise<void>;
  applyNotificationsSnapshot: (notifications: NotificationItem[]) => void;
  markAllNotificationsRead: (category?: NotificationCategory) => void;
  handleNotificationClick: (notif: NotificationItem) => void;

  applyInboxSnapshot: (approvals: ApprovalItem[]) => void;
}

const EMPTY_INBOX_COUNTS: InboxSnapshot['counts'] = {
  approvals: 0,
  runs: 0,
  blockedTasks: 0,
  evidence: 0,
  resumableRuns: 0,
};

export function createInboxStore(
  isRealMode: boolean,
  getDeps: () => InboxStoreDeps,
  apiBacked = isRealMode
): Store<InboxStoreState> {
  const resumeInFlight = new Set<string>();
  const store = createStore<InboxStoreState>({
    approvals: apiBacked ? [] : INITIAL_APPROVALS,
    activeApprovalId: apiBacked ? '' : 'app-1',
    notifications: apiBacked ? [] : INITIAL_NOTIFICATIONS,
    inboxItems: [],
    inboxCounts: EMPTY_INBOX_COUNTS,
    inboxGeneratedAt: null,
    resumePendingRunId: null,

    setActiveApprovalId: (id) => store.setState({ activeApprovalId: id }),

    handleApprovalAction: (approvalId, decision) => {
      const deps = getDeps();
      const target = store.getState().approvals.find((a) => a.id === approvalId);
      let comment: string | undefined;
      if (decision === '驳回') {
        const input =
          typeof window !== 'undefined'
            ? window.prompt('请填写退回修改意见（发起人修改后可重新提交）')
            : '';
        comment = (input || '').trim();
        if (!comment) {
          deps.addToast('未退回', '退回修改必须填写意见', 'warning');
          return;
        }
      }
      if (apiBacked) {
        if (isRealMode && decision === '已拒绝' && !confirmReject(target)) {
          return;
        }
        void decideApprovalInApi(approvalId, decision, comment, target);
        return;
      }
      if (decision === '驳回') {
        store.setState((prev) => ({
          ...prev,
          approvals: prev.approvals.map((a) =>
            a.id === approvalId
              ? { ...a, status: '已驳回', decisionComment: comment, timestamp: '刚刚' }
              : a
          ),
        }));
        deps.addToast('审批已退回修改', '发起人修改后可重新提交', 'warning');
        return;
      }
      store.setState((prev) => ({
        ...prev,
        approvals: prev.approvals.map((a) =>
          a.id === approvalId ? { ...a, status: decision, timestamp: '刚刚' } : a
        ),
      }));
      deps.addToast(
        decision === '已批准' ? '审批通过' : '审批已拒绝',
        target ? `针对 ${target.title} 的申请已标记为 ${decision}` : undefined,
        decision === '已批准' ? 'success' : 'danger'
      );
    },

    resubmitApproval: (approvalId) => {
      const deps = getDeps();
      const target = store.getState().approvals.find((a) => a.id === approvalId);
      if (!target || target.status !== '已驳回') return;
      if (apiBacked) {
        void resubmitApprovalInApi(approvalId, target);
        return;
      }
      store.setState((prev) => ({
        ...prev,
        approvals: prev.approvals.map((a) =>
          a.id === approvalId
            ? {
                ...a,
                status: '待审批',
                revision: (a.revision ?? 1) + 1,
                decisionComment: null,
                timestamp: '刚刚',
              }
            : a
        ),
      }));
      deps.addToast('已重新提交审批', target.title);
    },

    refreshInbox: async () => {
      if (!apiBacked) return;
      try {
        const snapshot = await inboxApi.getInbox();
        store.setState({
          inboxItems: snapshot.items,
          inboxCounts: snapshot.counts,
          inboxGeneratedAt: snapshot.generatedAt,
        });
      } catch (err) {
        addApiErrorToast(getDeps(), '读取待我决策失败', err);
      }
    },

    unblockTask: async (taskId, note) => {
      if (!apiBacked) return false;
      const deps = getDeps();
      try {
        await inboxApi.unblockTask(taskId, note);
        deps.addToast('卡点已解除', '依赖阻塞已解除，任务继续执行');
        await store.getState().refreshInbox();
        return true;
      } catch (err) {
        addApiErrorToast(deps, '操作未成功', err);
        await store.getState().refreshInbox();
        return false;
      }
    },

    resumeRun: async (runId, title) => {
      if (!apiBacked) return false;
      if (resumeInFlight.has(runId)) return false;
      resumeInFlight.add(runId);
      store.setState({ resumePendingRunId: runId });
      const deps = getDeps();
      try {
        await runResumeApi.resumeRun(runId);
        deps.addToast(
          '已继续运行',
          title ? `${title} 已按原会话续接` : '运行已按原会话续接'
        );
        await store.getState().refreshInbox();
        return true;
      } catch (err) {
        addResumeErrorToast(deps, err);
        await store.getState().refreshInbox();
        return false;
      } finally {
        resumeInFlight.delete(runId);
        store.setState({ resumePendingRunId: null });
      }
    },

    refreshNotifications: async () => {
      if (!apiBacked) return;
      try {
        const result = await notificationsApi.list({ limit: 100 });
        store.setState({ notifications: result.items });
      } catch (err) {
        addApiErrorToast(getDeps(), '读取通知失败', err);
      }
    },

    applyNotificationsSnapshot: (notifications) => {
      store.setState({ notifications });
    },

    markAllNotificationsRead: (category) => {
      const deps = getDeps();
      if (!apiBacked) {
        store.setState((prev) => ({
          ...prev,
          notifications: prev.notifications.map((n) => ({ ...n, unread: false })),
        }));
        deps.addToast('已全部标记为已读', '通知面板已清空未读标记');
        return;
      }
      void (async () => {
        try {
          await notificationsApi.markAllRead(category);
          store.setState((prev) => ({
            ...prev,
            notifications: prev.notifications.map((n) => ({ ...n, unread: false })),
          }));
          deps.addToast('已全部标记为已读', '通知面板已清空未读标记');
          await store.getState().refreshNotifications();
        } catch (err) {
          addApiErrorToast(deps, '操作未成功', err);
        }
      })();
    },

    handleNotificationClick: (notif) => {
      store.setState((prev) => ({
        ...prev,
        notifications: prev.notifications.map((n) =>
          n.id === notif.id ? { ...n, unread: false } : n
        ),
      }));
      if (apiBacked && notif.targetModule === 'inbox' && notif.targetSubId) {
        store.getState().setActiveApprovalId(notif.targetSubId);
      }
      getDeps().navigateToEntity(notif.targetModule, notif.targetSubId);
    },

    applyInboxSnapshot: (approvals) => {
      store.setState({ approvals });
    },
  });

  function confirmReject(target?: ApprovalItem): boolean {
    if (typeof window === 'undefined' || typeof window.confirm !== 'function') return false;
    const title = target?.title ? `「${target.title}」` : '该审批';
    return window.confirm(`确认拒绝${title}？拒绝后不可恢复。`);
  }

  function applyApprovalDto(approval: ApprovalDetail): void {
    store.setState((prev) => {
      const exists = prev.approvals.some((a) => a.id === approval.id);
      return {
        ...prev,
        approvals: exists
          ? prev.approvals.map((a) => (a.id === approval.id ? { ...a, ...approval } : a))
          : [approval, ...prev.approvals],
      };
    });
  }

  async function decideApprovalInApi(
    approvalId: string,
    decision: '已批准' | '已拒绝' | '驳回',
    comment: string | undefined,
    target: ApprovalItem | undefined
  ): Promise<void> {
    const deps = getDeps();
    try {
      const updated = await approvalsApi.decideApproval(approvalId, {
        decision,
        comment,
        expectedVersion: target?.version ?? 1,
      });
      applyApprovalDto(updated);
      deps.addToast(
        decision === '已批准' ? '审批通过' : decision === '已拒绝' ? '审批已拒绝' : '审批已退回修改',
        target?.title
      );
    } catch (err) {
      addApiErrorToast(deps, '操作未成功', err);
    }
    await store.getState().refreshInbox();
  }

  async function resubmitApprovalInApi(
    approvalId: string,
    target: ApprovalItem
  ): Promise<void> {
    const deps = getDeps();
    try {
      const updated = await approvalsApi.resubmitApproval(approvalId, target.version ?? 1);
      applyApprovalDto(updated);
      deps.addToast('已重新提交审批', target.title);
    } catch (err) {
      addApiErrorToast(deps, '操作未成功', err);
    }
    await store.getState().refreshInbox();
  }

  return store;
}

function addApiErrorToast(deps: InboxStoreDeps, title: string, err: unknown): void {
  const apiError = err as RealApiError;
  deps.addToast(title, apiError.message || '请求失败', 'danger');
}

function addResumeErrorToast(deps: InboxStoreDeps, err: unknown): void {
  const apiError = err as RealApiError;
  const message = apiError.message || '请求失败';
  const description =
    apiError.code && apiError.code !== 42230
      ? `${message}（${apiError.code}）`
      : message;
  deps.addToast('继续运行未成功', description, 'danger');
}
