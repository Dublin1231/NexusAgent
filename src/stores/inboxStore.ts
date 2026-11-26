import type { ApprovalItem, ModuleId, NotificationItem, ToastItem } from '../types/platform';
import { INITIAL_APPROVALS, INITIAL_NOTIFICATIONS } from '../data/initialData';
import { approvalsApi } from '../services/api/approvalsApi';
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

  notifications: NotificationItem[];
  markAllNotificationsRead: () => void;
  handleNotificationClick: (notif: NotificationItem) => void;

  applyInboxSnapshot: (approvals: ApprovalItem[]) => void;
}

export function createInboxStore(
  isRealMode: boolean,
  getDeps: () => InboxStoreDeps
): Store<InboxStoreState> {
  const store = createStore<InboxStoreState>({
    approvals: isRealMode ? [] : INITIAL_APPROVALS,
    activeApprovalId: 'app-1',
    notifications: INITIAL_NOTIFICATIONS,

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
      if (deps.isRealMode) {
        void deps.realAction(
          () =>
            approvalsApi.decideApproval(approvalId, {
              decision,
              comment,
              expectedVersion: target?.version ?? 1,
            }),
          decision === '已批准' ? '审批通过' : decision === '已拒绝' ? '审批已拒绝' : '审批已退回修改',
          target?.title
        );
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
      if (deps.isRealMode) {
        void deps.realAction(
          () => approvalsApi.resubmitApproval(approvalId, target.version ?? 1),
          '已重新提交审批',
          target.title
        );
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

    markAllNotificationsRead: () => {
      store.setState((prev) => ({
        ...prev,
        notifications: prev.notifications.map((n) => ({ ...n, unread: false })),
      }));
      getDeps().addToast('已全部标记为已读', '通知面板已清空未读标记');
    },

    handleNotificationClick: (notif) => {
      store.setState((prev) => ({
        ...prev,
        notifications: prev.notifications.map((n) =>
          n.id === notif.id ? { ...n, unread: false } : n
        ),
      }));
      getDeps().navigateToEntity(notif.targetModule, notif.targetSubId);
    },

    applyInboxSnapshot: (approvals) => {
      store.setState({ approvals });
    },
  });

  return store;
}
