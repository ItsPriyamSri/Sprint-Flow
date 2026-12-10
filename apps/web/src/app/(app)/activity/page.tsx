'use client';

import { useActiveWorkspaceId } from '@/hooks/useActiveWorkspace';
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getActivity, describeActivity, timeAgo, type ActivityEntry } from '@/lib/api/activity';
import Link from 'next/link';
import { Button } from '@sprintflow/ui';
import { PageHeader, PageMessage } from '@/components/ui/PageHeader';

// Dot colour per action: green = progress, red = blockers/removals, indigo = structure.
const ACTION_TONE: Record<string, string> = {
  TASK_DONE: 'bg-emerald-500',
  TASK_UNBLOCKED: 'bg-emerald-500',
  TASK_BLOCKED: 'bg-red-500',
  TASK_DELETED: 'bg-red-500',
  IMPORT_ROLLED_BACK: 'bg-red-500',
  TASK_CREATED: 'bg-indigo-500',
  IMPORT_COMMITTED: 'bg-indigo-500',
  SPRINT_CREATED: 'bg-indigo-500',
  PROJECT_CREATED: 'bg-indigo-500',
};

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0])
    .join('')
    .toUpperCase() || '?';
}

const AVATAR_BG_COLORS = [
  'bg-indigo-100 text-indigo-800',
  'bg-emerald-100 text-emerald-800',
  'bg-amber-100 text-amber-800',
  'bg-rose-100 text-rose-800',
  'bg-sky-100 text-sky-800',
  'bg-violet-100 text-violet-800',
];

function getAvatarBgColor(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = id.charCodeAt(i) + ((hash << 5) - hash);
  }
  const index = Math.abs(hash) % AVATAR_BG_COLORS.length;
  return AVATAR_BG_COLORS[index]!;
}

export default function ActivityPage() {
  const workspaceId = useActiveWorkspaceId() ?? '';

  // First page: always fetched fresh, auto-refreshes, data comes directly from RQ (no local state).
  const { data: firstPageData, isLoading, isError } = useQuery({
    queryKey: ['activity', workspaceId],
    queryFn: () => getActivity(workspaceId, { limit: 50 }),
    enabled: !!workspaceId,
    staleTime: 0,
    refetchInterval: 30_000,
  });

  // Older pages: only fetched on demand, accumulated in local state.
  const [olderCursor, setOlderCursor] = useState<string | null>(null);
  const [olderEntries, setOlderEntries] = useState<ActivityEntry[]>([]);

  const { data: olderPageData, isFetching: isLoadingMore } = useQuery({
    queryKey: ['activity', workspaceId, 'older', olderCursor],
    queryFn: () => getActivity(workspaceId, { cursor: olderCursor!, limit: 50 }),
    enabled: !!workspaceId && !!olderCursor,
    staleTime: Infinity,
  });

  useEffect(() => {
    if (!olderPageData?.data) return;
    setOlderEntries((prev) => {
      const ids = new Set(prev.map((e) => e.id));
      return [...prev, ...olderPageData.data.filter((e) => !ids.has(e.id))];
    });
  }, [olderPageData]);

  // Reset older pages when workspace changes.
  useEffect(() => {
    setOlderEntries([]);
    setOlderCursor(null);
  }, [workspaceId]);

  // First-page entries come directly from React Query — no local state, no empty flash on remount.
  const recentEntries = firstPageData?.data ?? [];
  const allEntries = [
    ...recentEntries,
    ...olderEntries.filter((e) => !recentEntries.some((f) => f.id === e.id)),
  ];

  const handleLoadMore = () => {
    const cursor = olderPageData?.nextCursor ?? firstPageData?.nextCursor;
    if (cursor) setOlderCursor(cursor);
  };

  const hasMore = olderEntries.length > 0 ? !!olderPageData?.nextCursor : !!firstPageData?.nextCursor;

  if (!workspaceId) {
    return <PageMessage title="No team selected">Pick a team in the sidebar to see its activity.</PageMessage>;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <PageHeader
        title="Activity"
        description="Everything that changed in this team: tasks, sprints, imports and blockers. Refreshes every 30 seconds."
      />

      <div className="mx-auto w-full max-w-3xl flex-1 px-4 py-6 sm:px-6">
        {isLoading ? (
          <div className="space-y-3" aria-busy="true" aria-label="Loading activity">
            {[...Array(8)].map((_, i) => (
              <div key={i} className="flex gap-3 animate-pulse">
                <div className="h-7 w-7 flex-shrink-0 rounded-full bg-slate-200" />
                <div className="flex-1 space-y-2 py-1">
                  <div className="h-3 w-2/3 rounded bg-slate-200" />
                  <div className="h-3 w-1/4 rounded bg-slate-200" />
                </div>
              </div>
            ))}
          </div>
        ) : isError ? (
          <PageMessage tone="error" title="Couldn't load activity">
            Check your connection and refresh the page.
          </PageMessage>
        ) : allEntries.length === 0 ? (
          <PageMessage title="No activity yet">
            Task moves, sprint changes, blockers and imports will show up here as your team works.
          </PageMessage>
        ) : (
          <>
            <ol className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
              {allEntries.map((entry) => {
                const type = entry.entityType.toLowerCase();
                const href = type === 'task' ? '/board' : type === 'sprint' ? `/sprints/${entry.entityId}` : null;
                return (
                  <li key={entry.id} className="flex items-start gap-3 px-4 py-3">
                    <div className="relative flex-shrink-0">
                      <div
                        className={`flex h-7 w-7 items-center justify-center rounded-full text-[11px] font-semibold ${getAvatarBgColor(entry.actor.id)}`}
                        aria-hidden
                      >
                        {initials(entry.actor.name)}
                      </div>
                      <span
                        className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-white ${
                          ACTION_TONE[entry.action] ?? 'bg-slate-300'
                        }`}
                        aria-hidden
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm text-slate-700">
                        <span className="font-medium text-slate-900">{entry.actor.name}</span> {describeActivity(entry)}
                      </p>
                      <p className="mt-0.5 text-xs text-slate-500">
                        <time dateTime={entry.createdAt} title={new Date(entry.createdAt).toLocaleString()}>
                          {timeAgo(entry.createdAt)}
                        </time>
                        {href && (
                          <>
                            <span className="mx-1.5" aria-hidden>·</span>
                            <Link href={href} className="font-medium text-indigo-700 hover:underline">
                              {type === 'task' ? 'Open board' : 'Open sprint'}
                            </Link>
                          </>
                        )}
                      </p>
                    </div>
                  </li>
                );
              })}
            </ol>

            {hasMore && (
              <div className="flex justify-center pt-4">
                <Button variant="secondary" size="sm" onClick={handleLoadMore} loading={isLoadingMore}>
                  {isLoadingMore ? 'Loading…' : 'Load older activity'}
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
