import React, { useState } from 'react';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Bell, CheckCheck } from 'lucide-react';
import { assistantApi } from '../../api/assistantApi';
import type { PatientNotificationItem } from '../../types/assistant';
import {
  Button,
  Card,
  DateTimeText,
  EmptyState,
  ErrorState,
  Skeleton,
  StatusPill,
  Tabs,
} from '../../shared/ui';
import { extractPatientError } from '../../shared/lib/errors';

const PAGE_SIZE = 30;

function mergePages(pages?: { items: PatientNotificationItem[] }[]): PatientNotificationItem[] {
  if (!pages?.length) return [];
  const seen = new Set<string>();
  const merged: PatientNotificationItem[] = [];
  for (const page of pages) {
    for (const item of page.items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      merged.push(item);
    }
  }
  return merged;
}

export const NotificationsPage: React.FC = () => {
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<'all' | 'unread'>('all');

  const createListQuery = (unreadOnly: boolean) => ({
    queryKey: ['patient', 'notifications', unreadOnly ? 'unread' : 'all'] as const,
    initialPageParam: 1,
    queryFn: ({ pageParam }: { pageParam: number }) =>
      assistantApi.listNotifications({ unreadOnly, page: pageParam, pageSize: PAGE_SIZE }),
    getNextPageParam: (lastPage: { hasMore: boolean }, allPages: { hasMore: boolean }[]) =>
      lastPage.hasMore ? allPages.length + 1 : undefined,
  });

  // Tải tách 2 tab để 'Chưa đọc' lấy đủ từ server khi thông báo chưa đọc nằm ngoài 30 mới nhất,
  // đồng thời giữ số badge ổn định và không gọi thêm API khi chuyển tab.
  const allQuery = useInfiniteQuery(createListQuery(false));
  const unreadQuery = useInfiniteQuery(createListQuery(true));

  const markReadMutation = useMutation({
    mutationFn: (id: string) => assistantApi.markNotificationRead(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['patient', 'notifications'] });
    },
  });

  const allItems = mergePages(allQuery.data?.pages);
  const unreadItems = mergePages(unreadQuery.data?.pages);
  const latestAllPage = allQuery.data?.pages[allQuery.data.pages.length - 1];
  const latestUnreadPage = unreadQuery.data?.pages[unreadQuery.data.pages.length - 1];
  const unreadCount =
    latestUnreadPage?.unreadCount ??
    latestAllPage?.unreadCount ??
    unreadItems.length;

  const activeQuery = filter === 'unread' ? unreadQuery : allQuery;
  const items = filter === 'unread' ? unreadItems : allItems;

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-surface-container-low text-primary" aria-hidden="true">
          <Bell className="h-5 w-5" />
        </div>
        <div>
          <h1 className="font-headline-md text-2xl font-extrabold tracking-tight text-on-surface">Thông báo của tôi</h1>
          <p className="text-sm text-on-surface-variant">Nhắc lịch khám, mời vào phòng, thanh toán CLS và cập nhật hoàn tiền.</p>
        </div>
      </div>

      <Tabs
        activeId={filter}
        onChange={(id) => setFilter(id as 'all' | 'unread')}
        tabs={[
          { id: 'all', label: 'Tất cả', count: allItems.length },
          { id: 'unread', label: 'Chưa đọc', count: unreadCount },
        ]}
      />

      {activeQuery.isLoading ? (
        <Card><Skeleton rows={4} /></Card>
      ) : activeQuery.isError ? (
        <ErrorState message={extractPatientError(activeQuery.error).message} onRetry={() => activeQuery.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState title="Không có thông báo mới" />
      ) : (
        <div className="space-y-3">
          {items.map((item) => (
            <Card
              key={item.id}
              className={
                item.status === 'Sent'
                  ? 'border-l-4 border-l-primary bg-surface-container-low/75'
                  : 'bg-surface-container-lowest'
              }
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusPill status={item.status} />
                    <span className="text-xs text-[#3e4941]">
                      <DateTimeText value={item.createdAt} />
                    </span>
                  </div>
                  <h3 className="font-semibold text-[#0f1f18]">{item.title}</h3>
                  <p className="text-sm text-[#3e4941]">{item.body}</p>
                </div>

                <div className="flex items-center gap-2">
                  {item.targetPath ? (
                    <Link to={item.targetPath}>
                      <Button size="sm" variant="secondary">
                        Mở ngay
                      </Button>
                    </Link>
                  ) : null}
                  {item.status === 'Sent' ? (
                    <Button
                      size="sm"
                      variant="outline"
                      leftIcon={<CheckCheck className="h-4 w-4" />}
                      loading={markReadMutation.isPending && markReadMutation.variables === item.id}
                      onClick={() => markReadMutation.mutate(item.id)}
                    >
                      Đánh dấu đã đọc
                    </Button>
                  ) : null}
                </div>
              </div>
            </Card>
          ))}
          {activeQuery.hasNextPage ? (
            <div className="flex justify-center pt-2">
              <Button
                variant="outline"
                loading={activeQuery.isFetchingNextPage}
                onClick={() => activeQuery.fetchNextPage()}
              >
                Xem thêm
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
};
