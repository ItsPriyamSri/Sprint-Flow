'use client';

import { useQuery } from '@tanstack/react-query';
import { useAuthStore } from '@/store/auth.store';
import { hydrateTeam } from '@/lib/api/workspaces';

/** The team picked in the sidebar switcher; the login default only until one is picked. */
export const useActiveWorkspaceId = () =>
  useAuthStore((s) => s.activeWorkspaceId ?? s.defaultWorkspaceId);

/** Non-hook read for event handlers. */
export const getActiveWorkspaceId = () => {
  const s = useAuthStore.getState();
  return s.activeWorkspaceId ?? s.defaultWorkspaceId;
};

/** The active team's projects/sprints/epics. Shares the cache entry the app layout fills. */
export function useActiveWorkspace() {
  const id = useActiveWorkspaceId();
  return useQuery({
    queryKey: ['workspace', id],
    queryFn: () => hydrateTeam(id!),
    enabled: !!id,
    staleTime: 60_000,
  });
}
