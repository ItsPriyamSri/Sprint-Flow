import { Prisma } from '@sprintflow/db';
import { prisma } from '../../lib/prisma';
import { storage } from '../../lib/storage';
import { assertWorkspaceMember } from '../../lib/rbac';
import { assertCan } from '../../lib/permissions';
import { parseWorkbook, reparse, type ParseResult, type SprintMeta } from './parser';
import { NotFoundError, ForbiddenError, AppError, ConflictError } from '../../lib/errors';
import type { NormalizedRow } from './parser/normalize';

// ─── Upload + Parse ──────────────────────────────────────────────────────────

export async function uploadAndParse(
  workspaceId: string,
  uploadedById: string,
  filename: string,
  buffer: Buffer,
) {
  await assertWorkspaceMember(uploadedById, workspaceId, 'MEMBER');
  // Parse workbook (throws AppError on bad file)
  const result = parseWorkbook(buffer, filename);

  // Persist file
  const storageKey = await storage.store(filename, buffer);

  const statsJson = serializeStats(result);

  // Create Import record + all ImportRows in one transaction
  const importRecord = await prisma.$transaction(async (tx) => {
    const imp = await tx.import.create({
      data: {
        workspaceId,
        uploadedById,
        filename,
        storageKey,
        status: 'PARSED',
        detectedSheet: result.detectedSheet,
        headerRowIndex: result.headerRowIndex,
        columnMap: result.columnMap,
        stats: statsJson,
      },
    });

    if (result.rows.length > 0) {
      await tx.importRow.createMany({
        data: result.rows.map((row, i) => ({
          importId: imp.id,
          rowIndex: result.headerRowIndex + 1 + i,
          raw: row.raw as Prisma.InputJsonValue,
          normalized: row.normalized as unknown as Prisma.InputJsonValue,
          status: row.status,
          messages: row.messages as unknown as Prisma.InputJsonValue,
        })),
      });
    }

    return imp;
  });

  return {
    importId: importRecord.id,
    detectedSheet: result.detectedSheet,
    headerRowIndex: result.headerRowIndex,
    columnMap: result.columnMap,
    stats: statsJson,
  };
}

// ─── Preview ─────────────────────────────────────────────────────────────────

export async function getPreview(importId: string, workspaceId: string, userId: string, statusFilter?: string) {
  const imp = await getImportOrThrow(importId, workspaceId, userId);

  const where = statusFilter ? { importId, status: statusFilter as 'VALID' | 'WARNING' | 'ERROR' | 'SKIPPED' | 'COMMITTED' } : { importId };

  const rows = await prisma.importRow.findMany({
    where,
    orderBy: { rowIndex: 'asc' },
  });

  return { import: imp, rows };
}

// ─── Update mapping (re-parse + re-validate) ─────────────────────────────────

export async function updateMapping(
  importId: string,
  workspaceId: string,
  userId: string,
  columnMap: Record<string, string>,
) {
  const imp = await getImportOrThrow(importId, workspaceId, userId);
  if (imp.status === 'COMMITTED' || imp.status === 'ROLLED_BACK') {
    throw new ForbiddenError('Cannot modify a committed or rolled-back import');
  }
  if (importStats(imp).source === 'ai') {
    throw new AppError('BAD_REQUEST', 'AI-generated imports have no column mapping', 400);
  }

  let buffer: Buffer;
  try {
    buffer = await storage.read(imp.storageKey);
  } catch {
    throw new AppError(
      'NOT_FOUND',
      'Import file is no longer on the server — upload the workbook again',
      404,
    );
  }
  const result = reparse(buffer, imp.filename, columnMap);

  const statsJson = serializeStats(result);

  await prisma.$transaction(async (tx) => {
    await tx.importRow.deleteMany({ where: { importId } });

    if (result.rows.length > 0) {
      await tx.importRow.createMany({
        data: result.rows.map((row, i) => ({
          importId,
          rowIndex: result.headerRowIndex + 1 + i,
          raw: row.raw as Prisma.InputJsonValue,
          normalized: row.normalized as unknown as Prisma.InputJsonValue,
          status: row.status,
          messages: row.messages as unknown as Prisma.InputJsonValue,
        })),
      });
    }

    await tx.import.update({
      where: { id: importId },
      data: { columnMap, stats: statsJson, status: 'PREVIEWED' },
    });
  });

  return { columnMap, stats: statsJson };
}

// ─── Commit ──────────────────────────────────────────────────────────────────

async function resolveImportProjectId(
  workspaceId: string,
  actorId: string,
  optsProjectId?: string,
  newProjectName?: string,
): Promise<string> {
  if (optsProjectId) {
    const project = await prisma.project.findFirst({
      where: { id: optsProjectId, workspaceId },
    });
    if (!project) {
      throw new AppError('BAD_REQUEST', 'Project not found in this workspace', 400);
    }
    return project.id;
  }

  if (newProjectName) {
    const project = await prisma.project.create({
      data: {
        workspaceId,
        name: newProjectName.trim(),
        daysPerSprint: 6,
        daysPerWeek: 6,
        members: {
          create: { userId: actorId, role: 'LEAD', hoursPerDay: 6 },
        },
      },
    });
    return project.id;
  }

  const defaultProject = await prisma.project.findFirst({
    where: { workspaceId },
    orderBy: { createdAt: 'asc' },
  });
  if (!defaultProject) {
    throw new AppError('BAD_REQUEST', 'Create a project before importing', 400);
  }
  return defaultProject.id;
}

type ImportTx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/** Entities a commit created (not adopted). Rollback deletes the ones still unused. */
export interface ImportCreated {
  sprintIds: string[];
  epicIds: string[];
  userIds: string[];
}

type ImportStatsJson = Record<string, unknown> & {
  source?: string;
  projectId?: string;
  sprintMeta?: Record<string, SprintMeta>;
  created?: ImportCreated;
};

export function importStats(imp: { stats: Prisma.JsonValue }): ImportStatsJson {
  const s = imp.stats;
  return (s && typeof s === 'object' && !Array.isArray(s) ? s : {}) as ImportStatsJson;
}

interface SprintCtx {
  aiImportId: string | null; // AI imports never adopt existing sprints
  daysPerSprint: number;
  basePosition: number;
  created: string[];
}

async function resolveOrCreateSprintForImport(
  tx: ImportTx,
  workspaceId: string,
  projectId: string,
  sprintName: string,
  sprintCache: Map<string, string>,
  sprintMetaMap: Record<string, SprintMeta>,
  ctx: SprintCtx,
): Promise<string> {
  // Normalize key so "Sprint 1" and "sprint 1" map to the same entry
  const cacheKey = sprintName.toLowerCase().trim();
  const cached = sprintCache.get(cacheKey);
  if (cached) return cached;

  if (!ctx.aiImportId) {
    const existing = await tx.sprint.findFirst({
      where: {
        workspaceId,
        projectId,
        name: { equals: sprintName.trim(), mode: 'insensitive' },
      },
      orderBy: { createdAt: 'asc' },
    });
    if (existing) {
      sprintCache.set(cacheKey, existing.id);
      return existing.id;
    }
  }

  // Deterministic id prevents duplicate creation on re-imports. A sprint with this id
  // may exist under a different name (renamed since an earlier import): adopt it.
  const sprintKey = ctx.aiImportId
    ? `sprint-${ctx.aiImportId}-${sprintCache.size + 1}`
    : `sprint-${projectId}-${cacheKey}`;
  const byId = await tx.sprint.findUnique({ where: { id: sprintKey }, select: { id: true } });
  if (byId) {
    sprintCache.set(cacheKey, byId.id);
    return byId.id;
  }

  const meta = sprintMetaMap[sprintName] ?? sprintMetaMap[cacheKey];
  const sprint = await tx.sprint.create({
    data: {
      id: sprintKey,
      workspaceId,
      projectId,
      name: sprintName.trim(),
      status: 'PLANNING',
      // AI sprints follow the project's sprint length and sort after existing ones;
      // sheet imports keep their original defaults.
      days: ctx.aiImportId ? ctx.daysPerSprint : 6,
      position: (ctx.aiImportId ? ctx.basePosition : 0) + sprintCache.size * 1000,
      ...(meta?.goal ? { goal: meta.goal } : {}),
      ...(meta?.startDate ? { startDate: new Date(meta.startDate) } : {}),
      ...(meta?.endDate ? { endDate: new Date(meta.endDate) } : {}),
    },
  });
  ctx.created.push(sprint.id);
  sprintCache.set(cacheKey, sprint.id);
  return sprint.id;
}

async function addProjectMember(tx: ImportTx, projectId: string, userId: string): Promise<string> {
  const pm = await tx.projectMember.upsert({
    where: { projectId_userId: { projectId, userId } },
    update: {},
    create: { projectId, userId, role: 'MEMBER', hoursPerDay: 6 },
  });
  return pm.id;
}

async function createNameStub(
  tx: ImportTx,
  workspaceId: string,
  name: string,
  createdUserIds: string[],
): Promise<string> {
  const stub = await tx.user.create({ data: { name, status: 'UNCLAIMED' } });
  await tx.workspaceMember.create({ data: { userId: stub.id, workspaceId, role: 'VIEWER' } });
  createdUserIds.push(stub.id);
  return stub.id;
}

/**
 * Returns the ProjectMember id that should own a task, creating membership (and a
 * name stub) when needed. Never matches users outside this workspace.
 */
async function resolveOwnerMember(
  tx: ImportTx,
  norm: NormalizedRow,
  ownerName: string,
  workspaceId: string,
  projectId: string,
  createdUserIds: string[],
  isAi: boolean,
): Promise<string | null> {
  // AI imports: owner was resolved at generate time; re-verify scope here.
  if (norm.projectMemberId) {
    const pm = await tx.projectMember.findFirst({
      where: { id: norm.projectMemberId, projectId },
      select: { id: true },
    });
    return pm?.id ?? null;
  }
  if (norm.userId) {
    // Re-check at commit: account state may have changed since generate.
    const wm = await tx.workspaceMember.findUnique({
      where: { userId_workspaceId: { userId: norm.userId, workspaceId } },
      select: { role: true, user: { select: { role: true, status: true, email: true, linkedToId: true } } },
    });
    const u = wm?.user;
    const eligible =
      !!u &&
      u.role !== 'SUPER_ADMIN' &&
      u.linkedToId === null &&
      ((wm.role !== 'VIEWER' && (u.status === 'ACTIVE' || u.status === 'INVITED')) ||
        (u.status === 'UNCLAIMED' && u.email === null));
    return eligible ? addProjectMember(tx, projectId, norm.userId) : null;
  }
  if (norm.newMember) {
    const userId = await createNameStub(tx, workspaceId, ownerName, createdUserIds);
    return addProjectMember(tx, projectId, userId);
  }
  if (isAi) return null; // unresolved AI owner: never fall back to name matching

  // Sheet imports: match by name within this workspace, else create a stub.
  const existingUser = await tx.user.findFirst({
    where: {
      name: { equals: ownerName, mode: 'insensitive' },
      status: { in: ['UNCLAIMED', 'ACTIVE', 'INVITED'] },
      memberships: { some: { workspaceId } },
    },
    select: { id: true, role: true },
  });
  const userId = existingUser?.id ?? (await createNameStub(tx, workspaceId, ownerName, createdUserIds));
  // Super admins are kept off project rosters
  if (existingUser?.role === 'SUPER_ADMIN') return null;
  return addProjectMember(tx, projectId, userId);
}

export async function commitImport(
  importId: string,
  workspaceId: string,
  actorId: string,
  opts: { createSprints: boolean; createEpics: boolean; projectId?: string; newProjectName?: string },
) {
  const imp = await getImportOrThrow(importId, workspaceId, actorId);
  if (imp.status === 'COMMITTED') {
    return { message: 'Already committed', committed: 0, skipped: 0, errors: 0 };
  }
  if (imp.status === 'ROLLED_BACK') {
    throw new ForbiddenError('Import has been rolled back — upload again to re-import');
  }

  const stats = importStats(imp);
  const isAi = stats.source === 'ai';
  if (isAi) {
    // The plan (owners, sprint numbering, capacity) was built for one project only
    if (opts.newProjectName || (opts.projectId && opts.projectId !== stats.projectId)) {
      throw new AppError(
        'BAD_REQUEST',
        'An AI-generated plan can only be committed to the project it was generated for',
        400,
      );
    }
    opts = { ...opts, projectId: stats.projectId, newProjectName: undefined };
  }

  await assertWorkspaceMember(actorId, workspaceId, 'MEMBER');
  const projectId = await resolveImportProjectId(workspaceId, actorId, opts.projectId, opts.newProjectName);
  await assertCan(actorId, 'import:write', { workspaceId, projectId });

  const rows = await prisma.importRow.findMany({
    where: { importId, status: { in: ['VALID', 'WARNING'] } },
    orderBy: { rowIndex: 'asc' },
  });

  // Get the default board + columns for this workspace
  const board = await prisma.board.findFirst({
    where: { workspaceId },
    include: { columns: { orderBy: { position: 'asc' } } },
  });
  if (!board) throw new AppError('NOT_FOUND', 'No board found for this workspace', 404);

  const colByKey = new Map(board.columns.map((c) => [c.key, c.id]));
  const fallbackColId = board.columns[0]?.id ?? '';

  // Sprint metadata (goals + dates) extracted during parse and stored in imp.stats
  const sprintMeta = stats.sprintMeta ?? {};

  const project = await prisma.project.findUniqueOrThrow({
    where: { id: projectId },
    select: { daysPerSprint: true, name: true },
  });
  const lastSprint = await prisma.sprint.findFirst({
    where: { projectId },
    orderBy: { position: 'desc' },
    select: { position: true },
  });

  const created: ImportCreated = { sprintIds: [], epicIds: [], userIds: [] };
  const sprintCtx: SprintCtx = {
    aiImportId: isAi ? importId : null,
    daysPerSprint: project.daysPerSprint,
    basePosition: lastSprint ? lastSprint.position + 1000 : 0,
    created: created.sprintIds,
  };

  // Caches to avoid repeated lookups within a single commit
  const sprintCache = new Map<string, string>(); // name → id
  const epicCache = new Map<string, string>();
  const ownerCache = new Map<string, string | null>(); // owner name → projectMember id
  const colPositions = new Map<string, number>(); // columnId → next position

  let committed = 0;
  let skipped = 0;
  const createdTaskIds: string[] = [];

  // Use a serialised loop (not Promise.all) to keep ordering stable and avoid race conditions
  await prisma.$transaction(
    async (tx) => {
      // Claim the import first: a concurrent commit blocks on this row, then matches 0 rows.
      const claimed = await tx.import.updateMany({
        where: { id: importId, status: { notIn: ['COMMITTED', 'ROLLED_BACK'] } },
        data: { status: 'COMMITTED' },
      });
      if (claimed.count === 0) throw new ConflictError('Import is already committed');

      for (const row of rows) {
        const norm = row.normalized as unknown as NormalizedRow;

        if (!norm.title) { skipped++; continue; }

        // Sprint — adopt workspace-scoped sprints by name, then attach to project
        let sprintId: string | null = null;
        if (opts.createSprints && norm.sprintName) {
          sprintId = await resolveOrCreateSprintForImport(
            tx,
            workspaceId,
            projectId,
            norm.sprintName,
            sprintCache,
            sprintMeta,
            sprintCtx,
          );
        }

        // Epic — adopt by name; claim legacy workspace-scoped epics, never move one
        // that belongs to another project.
        let epicId: string | null = null;
        if (opts.createEpics && norm.epicName) {
          if (!epicCache.has(norm.epicName)) {
            // Name taken by another project's epic: use "<name> (<project>)" instead
            let name = norm.epicName;
            let existing = await tx.epic.findUnique({
              where: { workspaceId_name: { workspaceId, name } },
              select: { id: true, projectId: true },
            });
            if (existing?.projectId && existing.projectId !== projectId) {
              name = `${norm.epicName} (${project.name})`.slice(0, 200);
              existing = await tx.epic.findUnique({
                where: { workspaceId_name: { workspaceId, name } },
                select: { id: true, projectId: true },
              });
            }
            if (existing && (!existing.projectId || existing.projectId === projectId)) {
              if (!existing.projectId) {
                await tx.epic.update({ where: { id: existing.id }, data: { projectId } });
              }
              epicCache.set(norm.epicName, existing.id);
            } else if (existing) {
              epicCache.set(norm.epicName, ''); // both names taken elsewhere: no epic
            } else {
              const epic = await tx.epic.create({ data: { workspaceId, projectId, name } });
              created.epicIds.push(epic.id);
              epicCache.set(norm.epicName, epic.id);
            }
          }
          epicId = epicCache.get(norm.epicName) || null;
        }

        // Owner → ProjectMember, so TaskAssignment (and the name on cards) works
        const ownerKey = norm.ownerName?.toLowerCase().trim() ?? '';
        const isShared = !isAi && ownerKey === 'shared';
        if (norm.ownerName && !isShared && !ownerCache.has(ownerKey)) {
          ownerCache.set(
            ownerKey,
            await resolveOwnerMember(tx, norm, norm.ownerName, workspaceId, projectId, created.userIds, isAi),
          );
        }

        // Determine target column
        const colKey = norm.columnKey ?? 'backlog';
        const columnId = colByKey.get(colKey) ?? colByKey.get('backlog') ?? fallbackColId;

        // Fractional position within column
        const pos = (colPositions.get(columnId) ?? 0) + 1000;
        colPositions.set(columnId, pos);

        // Check for deferred status from norm (STATUS_MAP maps "deferred" to "backlog")
        const isDeferred = norm.rawStatus?.toLowerCase().trim() === 'deferred';
        const deferredReason = isDeferred
          ? (norm.notes?.trim() || norm.rawStatus?.trim() || 'Deferred')
          : undefined;

        const taskFields = {
          boardId: board.id,
          columnId,
          title: norm.title,
          notes: norm.notes ?? undefined,
          priority: (norm.priority as 'P0' | 'P1' | 'P2' | null) ?? undefined,
          sprintId: sprintId ?? undefined,
          epicId: epicId ?? undefined,
          projectId,
          deferred: isDeferred,
          deferredReason,
          position: pos,
        };

        // Upsert when externalId is set — re-importing the same workbook updates existing tasks
        const task = norm.externalId
          ? await tx.task.upsert({
              where: {
                workspaceId_externalId: { workspaceId, externalId: norm.externalId },
              },
              update: taskFields,
              create: { workspaceId, externalId: norm.externalId, ...taskFields },
            })
          : await tx.task.create({
              data: { workspaceId, ...taskFields },
            });

        // ── TaskAssignment creation ─────────────────────────────────────────────
        // Create assignment for every task that has an owner — even with 0 hours —
        // so the assignee name is visible on cards.
        if (norm.ownerName) {
          if (isShared) {
            // "Shared" → split hoursN and hoursI among the first two project members
            const projectMembers = await tx.projectMember.findMany({
              where: { projectId },
              include: { user: { select: { name: true } } },
              orderBy: { id: 'asc' },
              take: 2,
            });
            const hoursValues = [norm.hoursN ?? 0, norm.hoursI ?? 0];
            for (let mi = 0; mi < Math.min(projectMembers.length, 2); mi++) {
              const member = projectMembers[mi];
              const hrs = hoursValues[mi] ?? 0;
              if (member) {
                await tx.taskAssignment.upsert({
                  where: { taskId_projectMemberId: { taskId: task.id, projectMemberId: member.id } },
                  update: { hours: hrs },
                  create: { taskId: task.id, projectMemberId: member.id, hours: hrs },
                });
              }
            }
          } else {
            const projectMemberId = ownerCache.get(ownerKey);
            if (projectMemberId) {
              const totalHours = norm.hoursTotal ?? ((norm.hoursN ?? 0) + (norm.hoursI ?? 0));
              await tx.taskAssignment.upsert({
                where: { taskId_projectMemberId: { taskId: task.id, projectMemberId } },
                update: { hours: totalHours },
                create: { taskId: task.id, projectMemberId, hours: totalHours },
              });
            }
          }
        }

        createdTaskIds.push(task.id);

        // Link ImportRow → Task
        await tx.importRow.update({
          where: { id: row.id },
          data: { status: 'COMMITTED', createdTaskId: task.id },
        });

        committed++;
      }

      // Reconcile project linkage for this import batch
      if (createdTaskIds.length > 0) {
        await tx.task.updateMany({
          where: { id: { in: createdTaskIds }, projectId: null },
          data: { projectId },
        });

        const sprintLinks = await tx.task.findMany({
          where: { id: { in: createdTaskIds }, sprintId: { not: null } },
          select: { sprintId: true },
          distinct: ['sprintId'],
        });
        const sprintIds = sprintLinks
          .map((t) => t.sprintId)
          .filter((id): id is string => id !== null);
        if (sprintIds.length > 0) {
          await tx.sprint.updateMany({
            where: { id: { in: sprintIds }, projectId: null },
            data: { projectId },
          });
        }
      }

      // Record what this commit created so rollback can remove it
      await tx.import.update({
        where: { id: importId },
        data: { stats: { ...stats, created } as unknown as Prisma.InputJsonValue },
      });

      // Audit log
      await tx.activityLog.create({
        data: {
          workspaceId,
          actorId,
          action: 'IMPORT_COMMITTED',
          entityType: 'import',
          entityId: importId,
          diff: {
            committed,
            skipped,
            createdSprints: created.sprintIds.length,
            createdEpics: created.epicIds.length,
            createdMembers: created.userIds.length,
          } as Prisma.InputJsonValue,
        },
      });
    },
    { timeout: 30000 },
  );

  return {
    committed,
    skipped,
    errors: rows.length - committed - skipped,
    boardId: board.id,
    projectId,
    createdMembers: created.userIds.length,
  };
}

// ─── Rollback ────────────────────────────────────────────────────────────────

export async function rollbackImport(importId: string, workspaceId: string, actorId: string) {
  const imp = await getImportOrThrow(importId, workspaceId, actorId);
  if (imp.status !== 'COMMITTED') {
    throw new ForbiddenError('Only committed imports can be rolled back');
  }

  // Resolve the target projectId from a created task so we can check lead access
  const rowWithTask = await prisma.importRow.findFirst({
    where: { importId, createdTaskId: { not: null } },
    select: { createdTask: { select: { projectId: true } } },
  });
  await assertCan(actorId, 'import:write', {
    workspaceId,
    projectId: rowWithTask?.createdTask?.projectId ?? importStats(imp).projectId ?? null,
  });

  const linkedRows = await prisma.importRow.findMany({
    where: { importId, createdTaskId: { not: null } },
    select: { createdTaskId: true },
  });
  const taskIds = linkedRows.map((r) => r.createdTaskId!);
  // Imports committed before created-tracking existed have none: tasks only.
  const created = importStats(imp).created;
  const removed = { sprints: 0, epics: 0, members: 0 };

  await prisma.$transaction(async (tx) => {
    const claimed = await tx.import.updateMany({
      where: { id: importId, status: 'COMMITTED' },
      data: { status: 'ROLLED_BACK' },
    });
    if (claimed.count === 0) throw new ConflictError('Import is already rolled back');

    if (taskIds.length) {
      // Unlink first to avoid FK issues
      await tx.importRow.updateMany({
        where: { importId },
        data: { createdTaskId: null, status: 'VALID' },
      });
      await tx.task.deleteMany({ where: { id: { in: taskIds } } });
    }

    if (created) {
      // Only what is still unused: users may have added tasks or logged actuals since.
      removed.sprints = (
        await tx.sprint.deleteMany({
          where: { id: { in: created.sprintIds }, tasks: { none: {} }, memberActuals: { none: {} } },
        })
      ).count;
      removed.epics = (
        await tx.epic.deleteMany({ where: { id: { in: created.epicIds }, tasks: { none: {} } } })
      ).count;
      // Stubs the admin linked or that became real accounts are kept.
      removed.members = (
        await tx.user.deleteMany({
          where: {
            id: { in: created.userIds },
            email: null,
            status: 'UNCLAIMED',
            linkedToId: null,
            // Anything that restricts a user delete would abort the whole rollback
            comments: { none: {} },
            attachments: { none: {} },
            activityLogs: { none: {} },
            uploads: { none: {} },
            memberships: { every: { workspaceId } },
            projectMemberships: {
              every: { assignments: { none: {} }, sprintActuals: { none: {} } },
            },
          },
        })
      ).count;
    }

    await tx.activityLog.create({
      data: {
        workspaceId,
        actorId,
        action: 'IMPORT_ROLLED_BACK',
        entityType: 'import',
        entityId: importId,
        diff: {
          deletedTasks: taskIds.length,
          deletedSprints: removed.sprints,
          deletedEpics: removed.epics,
          deletedMembers: removed.members,
        } as Prisma.InputJsonValue,
      },
    });
  }, { timeout: 30000 });

  return {
    deletedTasks: taskIds.length,
    deletedSprints: removed.sprints,
    deletedEpics: removed.epics,
    deletedMembers: removed.members,
  };
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

async function getImportOrThrow(importId: string, workspaceId: string, userId: string) {
  await assertWorkspaceMember(userId, workspaceId, 'VIEWER');
  const imp = await prisma.import.findUnique({ where: { id: importId } });
  if (!imp) throw new NotFoundError('Import');
  if (imp.workspaceId !== workspaceId) throw new ForbiddenError('Import not in this workspace');
  return imp;
}

function serializeStats(result: ParseResult) {
  return {
    total: result.stats.total,
    valid: result.stats.valid,
    warnings: result.stats.warnings,
    errors: result.stats.errors,
    skipped: result.stats.skipped,
    sprints: result.stats.sprints.size,
    epics: result.stats.epics.size,
    owners: result.stats.owners.size,
    sprintMeta: result.sprintMeta as unknown as Prisma.InputJsonValue,
  };
}
