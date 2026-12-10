'use client';

import { useQuery } from '@tanstack/react-query';
import { useProjectStore } from '@/store/project.store';
import { getProjectDashboard } from '@/lib/api/projects';
import Link from 'next/link';
import { MetricCard } from '@/components/ui/MetricCard';
import { ProgressBar } from '@/components/ui/ProgressBar';
import { SectionHeader } from '@/components/ui/SectionHeader';
import { PageHeader, PageMessage } from '@/components/ui/PageHeader';
import { StatusBadge } from '@/components/ui/StatusBadge';
import {
  ListIcon,
  CheckCircleIcon,
  ActivityIcon,
  AlertTriangleIcon,
  LayersIcon,
  ArchiveIcon,
  CalendarIcon,
  UsersIcon,
  RocketIcon,
  FolderIcon,
  InboxIcon,
} from '@/components/ui/icons';

function initials(name: string): string {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0])
      .join('')
      .toUpperCase() || '?'
  );
}

const AVATAR_BG_COLORS = [
  'bg-indigo-100 text-indigo-700 border-indigo-200',
  'bg-emerald-100 text-emerald-700 border-emerald-200',
  'bg-amber-100 text-amber-700 border-amber-200',
  'bg-rose-100 text-rose-700 border-rose-200',
  'bg-pink-100 text-pink-700 border-pink-200',
  'bg-teal-100 text-teal-700 border-teal-200',
];

function getAvatarBgColor(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = id.charCodeAt(i) + ((hash << 5) - hash);
  }
  const index = Math.abs(hash) % AVATAR_BG_COLORS.length;
  return AVATAR_BG_COLORS[index]!;
}

export default function ProjectDashboardPage() {
  const activeProjectId = useProjectStore((s) => s.activeProjectId);

  const { data, isLoading, isError } = useQuery({
    queryKey: ['project-dashboard', activeProjectId],
    queryFn: () => getProjectDashboard(activeProjectId!),
    enabled: !!activeProjectId,
    staleTime: 30_000,
  });

  if (!activeProjectId) {
    return <PageMessage title="No project selected">Pick a project in the sidebar to see its dashboard.</PageMessage>;
  }

  if (isLoading) {
    return (
      <div className="flex-1 animate-pulse space-y-8 overflow-y-auto bg-slate-50/50 px-6 py-6">
        <div className="space-y-2">
          <div className="h-6 w-1/4 rounded-md bg-slate-200" />
          <div className="h-4 w-1/3 rounded-md bg-slate-200" />
        </div>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
          {[...Array(6)].map((_, i) => (
            <div key={i} className="h-28 rounded-xl bg-slate-200/80" />
          ))}
        </div>
        <div className="h-64 rounded-xl bg-slate-200/80" />
        <div className="grid gap-6 lg:grid-cols-2">
          <div className="h-72 rounded-xl bg-slate-200/80" />
          <div className="h-72 rounded-xl bg-slate-200/80" />
        </div>
      </div>
    );
  }

  if (isError || !data) {
    return (
      <PageMessage tone="error" title="Couldn't load the dashboard">
        Refresh the page, or pick a different project in the sidebar.
      </PageMessage>
    );
  }

  const { summary, ownerStats, epicProgress, project } = data;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <PageHeader
        title="Dashboard"
        description={`Task counts, workload balance and epic progress for ${project.name}. Sprint-by-sprint health lives on Overview.`}
      />

      <div className="mx-auto w-full max-w-[1400px] flex-1 space-y-6 px-4 py-6 sm:px-6">
        {/* Summary Metric Cards */}
        <section className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
          <MetricCard
            label="Total Tasks"
            value={summary.totalTasks}
            sub="Active inside project"
            tone="neutral"
            icon={<ListIcon className="h-3.5 w-3.5" />}
          />
          <MetricCard
            label="Completed"
            value={summary.completedTasks}
            sub={
              summary.totalTasks > 0
                ? `${Math.round((summary.completedTasks / summary.totalTasks) * 100)}% of total`
                : 'Marked as done'
            }
            tone="emerald"
            icon={<CheckCircleIcon className="h-3.5 w-3.5" />}
          />
          <MetricCard
            label="In Progress"
            value={summary.inProgressTasks}
            sub="Currently active"
            tone="indigo"
            icon={<ActivityIcon className="h-3.5 w-3.5" />}
          />
          <MetricCard
            label="Blocked"
            value={summary.blockedTasks}
            sub={summary.blockedTasks > 0 ? 'Requires attention' : 'No blockers'}
            tone={summary.blockedTasks > 0 ? 'rose' : 'neutral'}
            icon={<AlertTriangleIcon className="h-3.5 w-3.5" />}
            badge={
              summary.blockedTasks > 0 ? (
                <span className="relative flex h-2.5 w-2.5">
                  <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-rose-500" />
                </span>
              ) : undefined
            }
          />
          <MetricCard
            label="Backlog"
            value={summary.backlogTasks}
            sub="Awaiting scheduling"
            tone="neutral"
            icon={<LayersIcon className="h-3.5 w-3.5" />}
          />
          <MetricCard
            label="Deferred"
            value={summary.deferredTasks}
            sub="Parked / postponed"
            tone="amber"
            icon={<ArchiveIcon className="h-3.5 w-3.5" />}
          />
        </section>

        <div className="grid gap-6 lg:grid-cols-2">
          {/* Workload Balance */}
          <section className="flex flex-col rounded-xl border border-slate-200 bg-white p-5">
            <SectionHeader
              icon={<UsersIcon className="h-4 w-4" />}
              title="Workload Balance & Allocation"
              meta="Team Capacity"
            />

            <div className="flex-1 overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-100 bg-slate-50/60 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    <th className="px-4 py-3">Owner</th>
                    <th className="px-4 py-3 text-center">Tasks</th>
                    <th className="px-4 py-3 text-center">Done / Active / Blocked</th>
                    <th className="px-4 py-3 text-right">Committed Hours</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {ownerStats.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-4 py-6 text-center font-medium italic text-slate-500/90">
                        No members assigned to this project yet.
                      </td>
                    </tr>
                  ) : (
                    ownerStats.map((o) => {
                      const isOverloaded = o.committedHours > o.capacityHours;
                      const capPct =
                        o.capacityHours > 0
                          ? Math.min((o.committedHours / o.capacityHours) * 100, 100)
                          : 0;
                      return (
                        <tr key={o.member.id} className="transition-colors duration-150 hover:bg-slate-50/40">
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-3">
                              <div
                                className={`flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full border text-xs font-bold shadow-sm ${getAvatarBgColor(o.member.id)}`}
                              >
                                {initials(o.member.name)}
                              </div>
                              <div className="min-w-0">
                                <div className="truncate text-sm font-bold text-slate-800">{o.member.name}</div>
                                <div className="text-xs font-medium capitalize text-slate-500">
                                  {o.member.role.toLowerCase()}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="px-4 py-3 text-center font-mono font-bold text-slate-700">
                            {o.assignedTasks}
                          </td>
                          <td className="px-4 py-3 text-center">
                            <div className="inline-flex items-center gap-1 rounded-md border border-slate-100 bg-slate-50 px-2 py-0.5 text-xs font-mono font-semibold text-slate-500">
                              <span>{o.completedTasks}</span>
                              <span className="text-slate-400">/</span>
                              <span className="text-indigo-600">{o.inProgressTasks}</span>
                              <span className="text-slate-400">/</span>
                              <span
                                className={
                                  o.blockedTasks > 0
                                    ? 'font-bold text-red-500'
                                    : 'text-slate-500'
                                }
                              >
                                {o.blockedTasks}
                              </span>
                            </div>
                          </td>
                          <td className="px-4 py-3 text-right">
                            <div className="flex flex-col items-end gap-1.5">
                              <span
                                className={`text-xs font-mono font-bold ${
                                  isOverloaded
                                    ? 'text-rose-600'
                                    : 'text-slate-800'
                                }`}
                              >
                                {o.committedHours}h / {o.capacityHours}h
                              </span>
                              <div className="w-24">
                                <ProgressBar
                                  value={capPct}
                                  fillClassName={
                                    isOverloaded
                                      ? 'bg-red-500'
                                      : 'bg-indigo-500'
                                  }
                                />
                              </div>
                              {isOverloaded && (
                                <span className="rounded border border-rose-100 bg-rose-50 px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-rose-600">
                                  Overloaded
                                </span>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* Epic Completion */}
          <section className="flex flex-col rounded-xl border border-slate-200 bg-white p-5">
            <SectionHeader
              icon={<RocketIcon className="h-4 w-4" />}
              title="Epic Completion Analytics"
              action={
                <Link
                  href="/epics"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm shadow-indigo-100
                    hover:bg-indigo-700
                    motion-safe:hover:-translate-y-0.5 hover:shadow-md hover:shadow-indigo-100
                    active:translate-y-0
                    transition-all duration-200
                    focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 focus-visible:ring-offset-1"
                >
                  Manage epics
                </Link>
              }
            />

            <div className="flex-1 space-y-4 overflow-y-auto pr-1">
              {epicProgress.length === 0 ? (
                <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/40 py-8 text-center">
                  <RocketIcon className="h-6 w-6 text-slate-400" />
                  <p className="mt-2 text-xs font-medium text-slate-500">No epics created in this project yet.</p>
                  <Link
                    href="/epics?create=1"
                    className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-white px-4 py-2 text-xs font-semibold text-indigo-700
                      hover:bg-indigo-50
                      transition-colors
                      focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 focus-visible:ring-offset-1"
                  >
                    Create your first epic
                  </Link>
                </div>
              ) : (
                epicProgress.map((ep) => {
                  const epicColor = ep.epic.color || '#6366f1';
                  return (
                    <div key={ep.epic.id} className="group space-y-1.5">
                      <div className="flex items-center justify-between text-xs font-bold text-slate-700">
                        <div className="flex min-w-0 flex-1 items-center gap-2.5">
                          <span
                            className="h-3 w-3 flex-shrink-0 rounded-md border border-black/5 shadow-sm transition-transform duration-200 group-hover:scale-110"
                            style={{ backgroundColor: epicColor }}
                          />
                          <Link href="/epics" className="truncate text-slate-800 hover:text-indigo-600">
                            {ep.epic.name}
                          </Link>
                        </div>
                        <span className="ml-2 flex-shrink-0 font-mono font-bold text-slate-500">
                          {ep.completionPct}%
                        </span>
                      </div>

                      <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100 shadow-inner">
                        <div
                          className="h-full rounded-full motion-safe:transition-all motion-safe:duration-700 motion-safe:ease-out"
                          style={{
                            width: `${ep.completionPct}%`,
                            backgroundColor: epicColor,
                            backgroundImage:
                              'linear-gradient(90deg, rgba(255,255,255,0.15) 25%, transparent 25%, transparent 50%, rgba(255,255,255,0.15) 50%, rgba(255,255,255,0.15) 75%, transparent 75%, transparent)',
                            backgroundSize: '1rem 1rem',
                          }}
                        />
                      </div>
                      <div className="flex items-center justify-between text-xs font-medium text-slate-500">
                        <span>{ep.completedTasks} of {ep.totalTasks} tasks completed</span>
                        <span className="font-semibold">{ep.totalTasks - ep.completedTasks} remaining</span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
