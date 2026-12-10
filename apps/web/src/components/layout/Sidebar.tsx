'use client';

import Link from 'next/link';
import Image from 'next/image';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAuthStore } from '@/store/auth.store';
import { useProjectStore } from '@/store/project.store';
import { usePermissions } from '@/hooks/usePermissions';
import { SprintCreateModal } from '@/components/scrum/SprintCreateModal';
import { confirmDeleteProject, confirmDeleteSprint } from '@/lib/deleteActions';
import type { WorkspaceInfo, TeamSummary } from '@/lib/api/workspaces';

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
}

const PRIORITY_COLORS: Record<string, string> = {
  P0: 'bg-red-100 text-red-700',
  P1: 'bg-amber-100 text-amber-700',
  P2: 'bg-slate-100 text-slate-600',
};
export { PRIORITY_COLORS };

const SPRINT_DOT: Record<string, { cls: string; label: string }> = {
  ACTIVE: { cls: 'bg-emerald-500', label: 'Active' },
  COMPLETED: { cls: 'bg-slate-300', label: 'Completed' },
};
const PLANNING_DOT = { cls: 'bg-amber-400', label: 'Planning' };

// Outline icon paths (24px grid, stroke 1.8), one per nav destination.
const ICON = {
  overview:
    'M4 5a1 1 0 011-1h4a1 1 0 011 1v5a1 1 0 01-1 1H5a1 1 0 01-1-1V5zm10 0a1 1 0 011-1h4a1 1 0 011 1v3a1 1 0 01-1 1h-4a1 1 0 01-1-1V5zM4 15a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1H5a1 1 0 01-1-1v-4zm10 1a1 1 0 011-1h4a1 1 0 011 1v3a1 1 0 01-1 1h-4a1 1 0 01-1-1v-3z',
  dashboard:
    'M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 002 2h2a2 2 0 002-2z',
  sprints:
    'M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2',
  backlog: 'M4 6h16M4 10h16M4 14h16M4 18h16',
  epics:
    'M7 7h.01M7 3h5c.512 0 1.024.195 1.414.586l7 7a2 2 0 010 2.828l-7 7a2 2 0 01-2.828 0l-7-7A2 2 0 013 12V7a4 4 0 014-4z',
  board:
    'M9 17V7m0 10a2 2 0 01-2 2H5a2 2 0 01-2-2V7a2 2 0 012-2h2a2 2 0 012 2m0 10a2 2 0 002 2h2a2 2 0 002-2M9 7a2 2 0 012-2h2a2 2 0 012 2m0 10V7m0 10a2 2 0 002 2h2a2 2 0 002-2V7a2 2 0 00-2-2h-2a2 2 0 00-2 2',
  myWork: 'M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z',
  team:
    'M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z',
  activity: 'M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z',
  import:
    'M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z',
  settings:
    'M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065zM15 12a3 3 0 11-6 0 3 3 0 016 0z',
  plus: 'M12 4v16m8-8H4',
  trash:
    'M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16',
  chevron: 'M19 9l-7 7-7-7',
  check: 'M5 13l4 4L19 7',
  signOut:
    'M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1',
  close: 'M6 18L18 6M6 6l12 12',
} as const;

function Icon({ d, className = 'h-4 w-4' }: { d: string; className?: string }) {
  return (
    <svg className={`flex-shrink-0 ${className}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d={d} />
    </svg>
  );
}

/** Close a popover on outside pointer-down or Escape. */
function useDismiss(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onPointer = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, close]);
  return ref;
}

const menuItemCls =
  'flex w-full items-center gap-2 px-3 py-2 text-left text-sm transition-colors hover:bg-slate-50 focus-visible:bg-slate-50';

function SwitcherButton({
  label,
  name,
  tone,
  open,
  controls,
  onClick,
}: {
  label: string;
  name: string;
  tone: 'violet' | 'indigo';
  open: boolean;
  controls: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={open}
      aria-controls={controls}
      className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-slate-100"
    >
      <span
        className={`flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md text-[11px] font-semibold ${
          tone === 'violet' ? 'bg-violet-100 text-violet-800' : 'bg-indigo-100 text-indigo-800'
        }`}
        aria-hidden
      >
        {initials(name)}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[11px] leading-tight text-slate-500">{label}</span>
        <span className="block truncate text-sm font-medium leading-tight text-slate-900">{name}</span>
      </span>
      <Icon d={ICON.chevron} className={`h-3.5 w-3.5 text-slate-500 transition-transform ${open ? 'rotate-180' : ''}`} />
    </button>
  );
}

function NavGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-0.5">
      <p className="px-3 pb-1 pt-3 text-xs font-medium text-slate-500">{label}</p>
      {children}
    </div>
  );
}

interface Props {
  workspace: WorkspaceInfo | null;
  teams: TeamSummary[];
  /** Mobile drawer state; ignored at lg+ where the sidebar is always shown. */
  open: boolean;
  onClose: () => void;
}

export function Sidebar({ workspace, teams, open, onClose }: Props) {
  const pathname = usePathname();
  const router = useRouter();
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const clearAuth = useAuthStore((s) => s.clearAuth);
  const setActiveWorkspace = useAuthStore((s) => s.setActiveWorkspace);
  const activeWorkspaceId = useAuthStore((s) => s.activeWorkspaceId);
  const { activeProject, setActiveProject, clearProject } = useProjectStore();
  const { isSuperAdmin, isTeamLead, isLead } = usePermissions();
  const isLeadOrAdmin = isSuperAdmin || isTeamLead || (activeProject ? isLead(activeProject.id) : false);
  const [sprintsOpen, setSprintsOpen] = useState(true);
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [teamMenuOpen, setTeamMenuOpen] = useState(false);
  const [createSprintOpen, setCreateSprintOpen] = useState(false);
  const closeTeamMenu = () => setTeamMenuOpen(false);
  const closeProjectMenu = () => setProjectMenuOpen(false);
  const teamMenuRef = useDismiss(teamMenuOpen, closeTeamMenu);
  const projectMenuRef = useDismiss(projectMenuOpen, closeProjectMenu);

  const handleSignOut = () => {
    clearAuth();
    router.push('/login');
  };

  const projects = workspace?.projects ?? [];
  const currentProjectSprints = activeProject?.sprints ?? [];
  const showTeamSwitcher = teams.length > 1 || isSuperAdmin;
  const activeTeam = teams.find((t) => t.id === activeWorkspaceId) ?? teams[0];

  const isActive = (href: string) => pathname === href;

  const navLink = (href: string, icon: string, label: string) => (
    <Link
      href={href}
      aria-current={isActive(href) ? 'page' : undefined}
      className={`flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm transition-colors ${
        isActive(href)
          ? 'bg-indigo-50 font-medium text-indigo-700'
          : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
      }`}
    >
      <Icon d={icon} />
      {label}
    </Link>
  );

  const handleSwitchTeam = (team: TeamSummary) => {
    setActiveWorkspace(team.id, team.role);
    clearProject();
    queryClient.invalidateQueries({ queryKey: ['workspace'] });
    setTeamMenuOpen(false);
    router.push('/overview');
  };

  return (
    <>
      {/* Mobile backdrop */}
      <div
        className={`fixed inset-0 z-40 bg-slate-900/40 transition-opacity lg:hidden ${
          open ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
        onClick={onClose}
        aria-hidden
      />
      <aside
        id="app-sidebar"
        aria-label="Main navigation"
        className={`fixed inset-y-0 left-0 z-50 flex w-64 flex-shrink-0 flex-col border-r border-slate-200 bg-white transition-transform duration-200 ease-out lg:static lg:z-auto lg:w-60 lg:translate-x-0 lg:shadow-none ${
          open ? 'translate-x-0 shadow-xl' : '-translate-x-full'
        }`}
      >
        {/* Logo */}
        <div className="flex h-14 flex-shrink-0 items-center gap-2 border-b border-slate-200 px-4">
          <Image src="/logo.png" alt="" width={28} height={28} className="h-7 w-7 flex-shrink-0" priority />
          <span className="flex-1 font-semibold tracking-tight text-slate-900">SprintFlow</span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close navigation"
            className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900 lg:hidden"
          >
            <Icon d={ICON.close} className="h-5 w-5" />
          </button>
        </div>

        {/* Context: team, then the project inside it */}
        {(showTeamSwitcher || projects.length > 0) && (
          <div className="space-y-0.5 border-b border-slate-200 p-2">
            {showTeamSwitcher && (
              <div ref={teamMenuRef} className="relative">
                <SwitcherButton
                  label="Team"
                  name={activeTeam?.name ?? 'Select team'}
                  tone="violet"
                  open={teamMenuOpen}
                  controls="team-menu"
                  onClick={() => setTeamMenuOpen((o) => !o)}
                />
                {teamMenuOpen && (
                  <div
                    id="team-menu"
                    className="absolute left-0 right-0 top-full z-50 mt-1 rounded-xl border border-slate-200 bg-white py-1 shadow-lg"
                  >
                    <p className="px-3 pb-1 pt-1.5 text-xs font-medium text-slate-500">Switch team</p>
                    {teams.map((t) => {
                      const current = t.id === activeWorkspaceId;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => handleSwitchTeam(t)}
                          aria-current={current ? 'true' : undefined}
                          className={`${menuItemCls} ${current ? 'font-medium text-violet-800' : 'text-slate-700'}`}
                        >
                          <span
                            className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded bg-violet-100 text-[11px] font-semibold text-violet-800"
                            aria-hidden
                          >
                            {initials(t.name)}
                          </span>
                          <span className="min-w-0 flex-1 truncate">{t.name}</span>
                          {current && <Icon d={ICON.check} className="h-4 w-4 text-violet-700" />}
                        </button>
                      );
                    })}
                    {isSuperAdmin && (
                      <>
                        <div className="mx-2 my-1 border-t border-slate-100" />
                        <Link href="/settings/admin" onClick={closeTeamMenu} className={`${menuItemCls} text-violet-800`}>
                          <Icon d={ICON.settings} />
                          Manage teams
                        </Link>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}

            {projects.length > 0 && (
              <div ref={projectMenuRef} className="relative">
                <SwitcherButton
                  label="Project"
                  name={activeProject?.name ?? 'Select project'}
                  tone="indigo"
                  open={projectMenuOpen}
                  controls="project-menu"
                  onClick={() => setProjectMenuOpen((o) => !o)}
                />
                {projectMenuOpen && (
                  <div
                    id="project-menu"
                    className="absolute left-0 right-0 top-full z-50 mt-1 rounded-xl border border-slate-200 bg-white py-1 shadow-lg"
                  >
                    {projects.map((p) => {
                      const current = p.id === activeProject?.id;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => {
                            setActiveProject(p);
                            setProjectMenuOpen(false);
                            router.push('/overview');
                          }}
                          aria-current={current ? 'true' : undefined}
                          className={`${menuItemCls} ${current ? 'font-medium text-indigo-700' : 'text-slate-700'}`}
                        >
                          <span
                            className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded bg-indigo-100 text-[11px] font-semibold text-indigo-800"
                            aria-hidden
                          >
                            {initials(p.name)}
                          </span>
                          <span className="min-w-0 flex-1 truncate">{p.name}</span>
                          {current && <Icon d={ICON.check} className="h-4 w-4 text-indigo-600" />}
                        </button>
                      );
                    })}
                    {isLeadOrAdmin && (
                      <>
                        <div className="mx-2 my-1 border-t border-slate-100" />
                        <Link href="/onboarding" onClick={closeProjectMenu} className={`${menuItemCls} text-slate-700`}>
                          <Icon d={ICON.plus} />
                          New project
                        </Link>
                        <Link href="/import" onClick={closeProjectMenu} className={`${menuItemCls} text-slate-700`}>
                          <Icon d={ICON.import} />
                          Import from sheet
                        </Link>
                      </>
                    )}
                    {activeProject && isLeadOrAdmin && (
                      <button
                        type="button"
                        onClick={async () => {
                          setProjectMenuOpen(false);
                          const remaining = projects.filter((p) => p.id !== activeProject.id);
                          const deleted = await confirmDeleteProject({
                            projectId: activeProject.id,
                            projectName: activeProject.name,
                            queryClient,
                            sprintCount: activeProject.sprints?.length ?? 0,
                            epicCount: activeProject.epics?.length ?? 0,
                          });
                          if (!deleted) return;
                          if (remaining[0]) {
                            setActiveProject(remaining[0]);
                            router.push('/overview');
                          } else {
                            clearProject();
                            router.push('/onboarding');
                          }
                        }}
                        className={`${menuItemCls} text-red-700 hover:bg-red-50 focus-visible:bg-red-50`}
                      >
                        <Icon d={ICON.trash} />
                        Delete project…
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Nav */}
        <nav className="flex-1 overflow-y-auto px-2 pb-4">
          <NavGroup label="Plan">
            {navLink('/overview', ICON.overview, 'Overview')}
            {navLink('/dashboard', ICON.dashboard, 'Dashboard')}

            <div>
              <button
                type="button"
                onClick={() => setSprintsOpen((o) => !o)}
                aria-expanded={sprintsOpen}
                aria-controls="sprint-list"
                className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900"
              >
                <Icon d={ICON.sprints} />
                <span className="flex-1 text-left">Sprints</span>
                <Icon
                  d={ICON.chevron}
                  className={`h-3.5 w-3.5 text-slate-500 transition-transform ${sprintsOpen ? '' : '-rotate-90'}`}
                />
              </button>

              {sprintsOpen && (
                <div id="sprint-list">
                  {currentProjectSprints.length > 0 ? (
                    <ul className="ml-5 mt-0.5 space-y-0.5 border-l border-slate-200 pl-2">
                      {currentProjectSprints.map((s) => {
                        const href = `/sprints/${s.id}`;
                        const dot = SPRINT_DOT[s.status] ?? PLANNING_DOT;
                        return (
                          <li
                            key={s.id}
                            className={`group/sprint flex items-center gap-0.5 rounded-md pr-1 ${
                              isActive(href) ? 'bg-indigo-50' : 'hover:bg-slate-50'
                            }`}
                          >
                            <Link
                              href={href}
                              aria-current={isActive(href) ? 'page' : undefined}
                              className={`flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-[13px] transition-colors ${
                                isActive(href) ? 'font-medium text-indigo-700' : 'text-slate-600 hover:text-slate-900'
                              }`}
                            >
                              <span className={`h-1.5 w-1.5 flex-shrink-0 rounded-full ${dot.cls}`} title={dot.label} />
                              <span className="sr-only">{dot.label}:</span>
                              <span className="truncate">{s.name}</span>
                              {s.releaseMilestone && (
                                <span className="ml-auto flex-shrink-0 rounded bg-indigo-100 px-1.5 text-[11px] font-medium text-indigo-700">
                                  Release
                                </span>
                              )}
                            </Link>
                            {isLeadOrAdmin && (
                              <button
                                type="button"
                                aria-label={`Delete ${s.name}`}
                                title={`Delete ${s.name}`}
                                onClick={async (e) => {
                                  e.preventDefault();
                                  const deleted = await confirmDeleteSprint({
                                    sprintId: s.id,
                                    sprintName: s.name,
                                    workspaceId: workspace?.id ?? '',
                                    projectId: activeProject?.id,
                                    queryClient,
                                    onDeleted: () => {
                                      if (isActive(href)) router.push('/overview');
                                    },
                                  });
                                  if (deleted && isActive(href)) router.push('/overview');
                                }}
                                className="rounded p-1 text-slate-500 opacity-0 transition-all hover:bg-red-50 hover:text-red-700 focus-visible:opacity-100 group-hover/sprint:opacity-100"
                              >
                                <Icon d={ICON.trash} className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <p className="ml-10 mt-1 text-xs text-slate-500">No sprints yet</p>
                  )}

                  {activeProject && isLeadOrAdmin && (
                    <button
                      type="button"
                      onClick={() => setCreateSprintOpen(true)}
                      className="ml-5 mt-1 flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium text-indigo-700 transition-colors hover:bg-indigo-50"
                    >
                      <Icon d={ICON.plus} className="h-3.5 w-3.5" />
                      New sprint
                    </button>
                  )}
                </div>
              )}
            </div>

            {navLink('/backlog', ICON.backlog, 'Backlog')}
            {navLink('/epics', ICON.epics, 'Epics')}
          </NavGroup>

          <NavGroup label="Work">
            {navLink('/board', ICON.board, 'Flow view')}
            {navLink('/my-work', ICON.myWork, 'My Work')}
          </NavGroup>

          <NavGroup label="Team">
            {navLink('/team', ICON.team, 'Capacity')}
            {navLink('/activity', ICON.activity, 'Activity')}
            {isTeamLead && !isSuperAdmin && navLink('/settings/team', ICON.settings, 'Team settings')}
            {isSuperAdmin && navLink('/settings/admin', ICON.settings, 'Admin console')}
          </NavGroup>
        </nav>

        {/* User footer */}
        <div className="flex flex-shrink-0 items-center gap-2.5 border-t border-slate-200 px-3 py-3">
          <div
            className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-slate-800 text-[11px] font-semibold text-white"
            aria-hidden
          >
            {initials(user?.name ?? 'U')}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-slate-900">{user?.name}</p>
            {user?.email && <p className="truncate text-xs text-slate-500">{user.email}</p>}
          </div>
          <button
            type="button"
            onClick={handleSignOut}
            aria-label="Sign out"
            title="Sign out"
            className="rounded-md p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900"
          >
            <Icon d={ICON.signOut} />
          </button>
        </div>
        <SprintCreateModal
          isOpen={createSprintOpen}
          onClose={() => setCreateSprintOpen(false)}
          workspaceId={workspace?.id ?? ''}
          projectId={activeProject?.id ?? ''}
          onSuccess={() => {
            queryClient.invalidateQueries({ queryKey: ['workspace'] });
          }}
        />
      </aside>
    </>
  );
}
