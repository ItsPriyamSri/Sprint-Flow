// Pure conversion of a model-generated plan into import rows. Nothing here trusts
// the model: owners, epics, sprint names and new people are checked against
// project facts before anything can reach commitImport.
import type { AiSprintPlan } from '@sprintflow/shared';
import type { NormalizedRow, ValidationMessage } from '../parser/normalize';
import type { SprintMeta } from '../parser';

export interface MemberFact {
  projectMemberId: string;
  userId: string;
  name: string;
  hoursPerDay: number;
}

export interface PlanFacts {
  projectId: string;
  members: MemberFact[]; // project roster
  workspaceUsers: { userId: string; name: string }[]; // in workspace, not in project
  existingEpics: { name: string; projectId: string | null }[]; // whole workspace
  daysPerSprint: number;
  releaseDate: string | null; // YYYY-MM-DD
  context: string; // what the user typed or dictated
}

export interface PlanRow {
  raw: Record<string, string | null>;
  normalized: NormalizedRow;
  status: 'VALID' | 'WARNING';
  messages: ValidationMessage[];
}

export interface PlanImport {
  rows: PlanRow[];
  sprintMeta: Record<string, SprintMeta>;
  newMembers: string[];
  addedMembers: string[];
  importWarnings: string[];
  notes: string | null;
  counts: { sprints: number; epics: number; owners: number };
}

const DEFAULT_HOURS_PER_DAY = 6; // matches commit's ProjectMember default

export const nameKey = (s: string) => s.toLowerCase().trim().replace(/\s+/g, ' ');

function escapeRegex(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Whole-word, case-insensitive: "Meera" matches "Meera, QA" but not "Meeran". */
export function mentions(text: string, name: string): boolean {
  const re = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegex(nameKey(name))}($|[^\\p{L}\\p{N}])`, 'u');
  return re.test(nameKey(text));
}

/** Map of name key → value; names that appear twice map to null (ambiguous). */
function byName<T>(items: T[], name: (t: T) => string): Map<string, T | null> {
  const m = new Map<string, T | null>();
  for (const it of items) {
    const k = nameKey(name(it));
    m.set(k, m.has(k) ? null : it);
  }
  return m;
}

function similarName(a: string, b: string): boolean {
  const [ka, kb] = [nameKey(a), nameKey(b)];
  if (ka === kb) return false;
  return ka.startsWith(kb + ' ') || kb.startsWith(ka + ' ') || ka.split(' ')[0] === kb.split(' ')[0];
}

export function planToImport(plan: AiSprintPlan, facts: PlanFacts): PlanImport {
  const importWarnings: string[] = [];

  // ── Sprints ────────────────────────────────────────────────────────────────
  const sprintMeta: Record<string, SprintMeta> = {};
  const sprintNames = new Map<string, string>(); // key → display name
  let lastEnd: string | null = null;
  for (const s of plan.sprints) {
    const k = nameKey(s.name);
    if (sprintNames.has(k)) {
      importWarnings.push(`Duplicate sprint "${s.name}" ignored.`);
      continue;
    }
    sprintNames.set(k, s.name.trim().replace(/\s+/g, ' ')); // commit keys meta by this
    const datesOk = s.startDate <= s.endDate;
    if (!datesOk) importWarnings.push(`Sprint "${s.name}" ends before it starts; dates dropped.`);
    sprintMeta[k] = {
      ...(s.goal ? { goal: s.goal } : {}),
      ...(datesOk ? { startDate: s.startDate, endDate: s.endDate } : {}),
    };
    if (datesOk && (!lastEnd || s.endDate > lastEnd)) lastEnd = s.endDate;
  }
  if (facts.releaseDate && lastEnd && lastEnd > facts.releaseDate) {
    importWarnings.push(
      `The plan ends on ${lastEnd}, after the project's release date (${facts.releaseDate}).`,
    );
  }

  // ── People ─────────────────────────────────────────────────────────────────
  const members = byName(facts.members, (m) => m.name);
  const wsUsers = byName(facts.workspaceUsers, (u) => u.name);
  const newMembers = new Map<string, string>(); // key → display name
  for (const nm of plan.newMembers) {
    const name = nm.name.trim().replace(/\s+/g, ' ');
    const k = nameKey(name);
    if (members.has(k) || wsUsers.has(k) || newMembers.has(k) || k === 'shared') continue;
    if (name.length > 60 || !/\p{L}/u.test(name)) continue;
    if (!mentions(facts.context, name)) {
      importWarnings.push(`"${name}" was suggested as a new member but isn't named in your context; ignored.`);
      continue;
    }
    if (newMembers.size >= 30) {
      importWarnings.push('More than 30 new members; the rest were ignored.');
      break;
    }
    newMembers.set(k, name);
    const similar = facts.members.find((m) => similarName(m.name, name));
    if (similar) {
      importWarnings.push(`New member "${name}" looks like existing member "${similar.name}". Check before importing.`);
    }
  }

  // ── Epics: never adopt another project's epic ───────────────────────────────
  const epicOwner = new Map(facts.existingEpics.map((e) => [e.name, e.projectId]));
  const epicRename = new Map<string, string>();
  const taken = (n: string) => epicOwner.has(n) || [...epicRename.values()].includes(n) || epicRename.has(n);
  const resolveEpic = (raw: string): string => {
    const name = raw.trim();
    const cached = epicRename.get(name);
    if (cached) return cached;
    let out = name;
    const owner = epicOwner.get(name);
    if (owner !== undefined && owner !== null && owner !== facts.projectId) {
      for (let i = 1; ; i++) {
        out = i === 1 ? `${name} (AI)` : `${name} (AI ${i})`;
        if (!taken(out)) break;
      }
    }
    epicRename.set(name, out);
    return out;
  };

  // ── Tasks ──────────────────────────────────────────────────────────────────
  const addedMembers = new Map<string, string>();
  const capacity = new Map<string, number>(); // owner key → hours per sprint
  const load = new Map<string, number>(); // `${sprintKey}|${ownerKey}` → hours
  const owners = new Set<string>();
  const epics = new Set<string>();

  const rows: PlanRow[] = plan.tasks.map((t) => {
    const messages: ValidationMessage[] = [];
    const warn = (field: string, message: string) => messages.push({ level: 'warning', field, message });

    // Sprint
    const sk = nameKey(t.sprintName);
    const sprintName = sprintNames.get(sk) ?? null;
    if (!sprintName) warn('sprintName', `Sprint "${t.sprintName}" isn't in the plan; task left unscheduled.`);

    // Epic
    let epicName: string | null = null;
    if (t.epicName) {
      epicName = resolveEpic(t.epicName);
      if (epicName !== t.epicName.trim()) {
        warn('epicName', `Epic "${t.epicName}" belongs to another project; using "${epicName}".`);
      }
      epics.add(epicName);
    }

    // Owner, in order: project member → workspace user → new member named in context
    const owner: Pick<NormalizedRow, 'ownerName' | 'projectMemberId' | 'userId' | 'newMember'> = {
      ownerName: null,
    };
    const ok = t.ownerName ? nameKey(t.ownerName) : '';
    const member = ok ? members.get(ok) : undefined;
    const wsUser = ok ? wsUsers.get(ok) : undefined;
    if (member) {
      Object.assign(owner, { ownerName: member.name, projectMemberId: member.projectMemberId });
      capacity.set(ok, member.hoursPerDay * facts.daysPerSprint);
    } else if (wsUser) {
      Object.assign(owner, { ownerName: wsUser.name, userId: wsUser.userId });
      addedMembers.set(ok, wsUser.name);
      capacity.set(ok, DEFAULT_HOURS_PER_DAY * facts.daysPerSprint);
    } else if (ok && newMembers.has(ok)) {
      Object.assign(owner, { ownerName: newMembers.get(ok)!, newMember: true });
      capacity.set(ok, DEFAULT_HOURS_PER_DAY * facts.daysPerSprint);
    } else if (t.ownerName) {
      const why = member === null || wsUser === null ? 'matches more than one person' : "isn't on the team";
      warn('ownerName', `Owner "${t.ownerName}" ${why}; left unassigned.`);
    }
    if (owner.ownerName) owners.add(ok);
    else if (t.hours > 0) warn('hoursTotal', `${t.hours}h estimate dropped: task has no owner.`);

    if (owner.ownerName && sprintName) {
      const lk = `${sk}|${ok}`;
      load.set(lk, (load.get(lk) ?? 0) + t.hours);
    }

    const criteria = t.acceptanceCriteria.filter((c) => c.trim());
    const notes =
      [t.description.trim(), criteria.length ? `Acceptance criteria:\n${criteria.map((c) => `- ${c.trim()}`).join('\n')}` : '']
        .filter(Boolean)
        .join('\n\n') || null;

    const normalized: NormalizedRow = {
      externalId: null, // never upsert over existing tasks
      title: t.title,
      sprintName,
      epicName,
      ...owner,
      priority: t.priority,
      columnKey: 'backlog',
      rawStatus: null,
      notes,
      hoursN: null,
      hoursI: null,
      hoursTotal: owner.ownerName ? t.hours : null,
    };

    return {
      raw: {
        title: t.title,
        sprintName: t.sprintName,
        epicName: t.epicName ?? null,
        ownerName: t.ownerName ?? null,
        priority: t.priority,
        hours: String(t.hours),
      },
      normalized,
      status: messages.length ? 'WARNING' : 'VALID',
      messages,
    };
  });

  // ── Capacity: flag every row of an overloaded owner in that sprint ─────────
  const over = new Set<string>();
  for (const [lk, hours] of load) {
    const ownerKey = lk.split('|')[1]!;
    const cap = capacity.get(ownerKey) ?? 0;
    if (hours > cap) over.add(lk);
  }
  for (const r of rows) {
    const n = r.normalized;
    if (!n.ownerName || !n.sprintName) continue;
    const lk = `${nameKey(n.sprintName)}|${nameKey(n.ownerName)}`;
    if (over.has(lk)) {
      r.messages.push({
        level: 'warning',
        field: 'hoursTotal',
        message: `${n.ownerName} is over capacity in ${n.sprintName} (${load.get(lk)}h planned, ${capacity.get(nameKey(n.ownerName))}h available).`,
      });
      r.status = 'WARNING';
    }
  }

  return {
    rows,
    sprintMeta,
    newMembers: [...newMembers.values()].filter((n) => owners.has(nameKey(n))),
    addedMembers: [...addedMembers.values()],
    importWarnings,
    notes: plan.notes?.trim() || null,
    counts: { sprints: sprintNames.size, epics: epics.size, owners: owners.size },
  };
}
