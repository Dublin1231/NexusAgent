import type { NotificationItem } from '../../types/platform';
import { apiCall } from './http';

export type NotificationCategory = NotificationItem['category'];

export interface NotificationListResult {
  items: NotificationItem[];
  total: number;
  unreadCount: number;
}

export interface MarkAllReadResult {
  updated: number;
  unreadCount: number;
}

export interface NotificationQuery {
  category?: NotificationCategory;
  unread?: boolean;
  limit?: number;
}

export const notificationsApi = {
  list(query: NotificationQuery = {}) {
    const params = new URLSearchParams();
    if (query.category) params.set('category', query.category);
    if (query.unread !== undefined) params.set('unread', String(query.unread));
    if (query.limit !== undefined) params.set('limit', String(query.limit));
    const suffix = params.toString();
    return apiCall<NotificationListResult>(
      'GET',
      `/api/v1/notifications${suffix ? `?${suffix}` : ''}`
    );
  },
  markAllRead(category?: NotificationCategory) {
    return apiCall<MarkAllReadResult>('PATCH', '/api/v1/notifications/read-all', {
      ...(category ? { category } : {}),
    });
  },
};
