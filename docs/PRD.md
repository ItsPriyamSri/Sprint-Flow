# SprintFlow — Product Requirements Document

| | |
|---|---|
| **Version** | 1.0 |
| **Status** | Retrospective — describes the shipped system at repo version `0.1.0` |
| **Last updated** | 2026-08-03 |
| **Owner** | Priyam Srivastava |
| **Companion doc** | [ARCHITECTURE.md](./ARCHITECTURE.md) |

> **How to read this document.** SprintFlow was built before this PRD existed. Every requirement
> below was written by reading the shipped code, so the "Requirements" sections are a specification
> *of what exists*, not a wish list. Where a requirement is intent rather than verified behaviour it
> is marked **[intent]**. Where the schema anticipates a feature that is not wired up it is listed
> under [§11 Modelled but not shipped](#11-modelled-but-not-shipped). Product decisions still open
> are in [§13](#13-open-product-questions).

---

## 1. Problem

Teams at GETI plan sprint work in an Excel workbook (the *CARR Master Task List*). The workbook is
the single source of truth for tasks, sprint assignment, epic grouping, and per-person hour
estimates. It works for authoring, and fails for everything else:

- **No shared live state.** Progress is only as current as the last person to save and re-share the file.
- **No per-person view.** A member has to scan the whole sheet to find their own work.
- **No sprint health.** Planned versus actual hours, blocked items, and completion rates are manual arithmetic.
- **No workflow.** Moving a task through stages means editing a cell, with no history of who changed what.

Replacing the workbook outright fails on adoption — the workbook is how the team already thinks. The
product opportunity is to **keep the workbook as the authoring surface and make it live**.

## 2. Product goal

> Upload the workbook you already use. Within a minute, the same tasks are a live, role-aware Scrum
> platform — sprint boards, personal work queues, capacity and variance reporting, and a Kanban flow
> view — with the workbook remaining safe to re-upload at any time.

Three properties this implies, and which drive most of the requirements below:

1. **Import is repeatable, not one-shot.** Re-uploading the same workbook must update the existing
   data rather than duplicating it, and must be reversible if it goes wrong.
2. **Fidelity to the sheet.** Task identifiers in the workbook are decimals (`0.7`, `13.5`).
   Anything that reads them as floats or truncates them destroys the team's mental index.
3. **Authorization is not cosmetic.** A member seeing another member's tasks is an accepted read;
   a member *editing* them is not. Enforcement belongs on the server.

## 3. Non-goals

| Not building | Why |
|---|---|
| A workbook editor | Excel is the authoring tool. SprintFlow reads it; it never writes it back. |
| Full Jira parity — custom workflows, automation rules, plugin surface | The audience is a handful of internal teams, not a market. |
| Real-time multiplayer (WebSocket presence, live cursors) | Request/response with client-side refetch is sufficient at this team size. |
| Time tracking with timers | Hours come from the workbook and from a per-sprint actuals entry, not a stopwatch. |
| Self-service public signup | Access is domain-gated to the organisation. |
| Mobile-native apps | Responsive web only. |

## 4. Users

### 4.1 Personas

**Priya — Super Admin / system owner.** Owns the deployment and the roster. Needs to add a colleague
by email address in seconds, hand out and reset temporary passwords, promote someone to lead, and
deactivate leavers. Does not want to be assigned sprint tasks — she manages, she does not deliver.

**Arjun — Team lead.** Owns a project's plan. Uploads the workbook, fixes column mappings when the
sheet drifts, creates and closes sprints, grooms the backlog, assigns hours to people, and records
each member's actual hours at sprint close. Needs to see everyone's work in one place.

**Neha — Team member.** Wants one screen answering "what am I supposed to do now". Ticks work off,
flags blockers, drags cards between stages. Should not be able to reassign or retitle other people's
tasks, and should not have to think about permissions at all.

### 4.2 Role model

Three independent axes, resolved together on every request. This is deliberate: global role governs
system administration, workspace role governs a team's shared space, project role governs delivery
authority within one project.

| Axis | Values | Purpose |
|---|---|---|
| **Global** | `SUPER_ADMIN`, `MEMBER` | System administration. `SUPER_ADMIN` bypasses every permission check. |
| **Workspace** | `OWNER`, `ADMIN`, `MEMBER`, `VIEWER` | Team-level. `OWNER`/`ADMIN` are permitted every non-global action inside their workspace. |
| **Project** | `LEAD`, `MEMBER`, `VIEWER` | Delivery authority for one project. |

**PRD-ROLE-1** — A user's effective permission is the most permissive of their three roles, resolved
server-side per request.
**PRD-ROLE-2** — `SUPER_ADMIN` accounts are excluded from assignee rosters, so managers are never
accidentally given delivery work.
**PRD-ROLE-3** — Only `SUPER_ADMIN` may create a project.

## 5. Core journeys

### 5.1 First login (JIT provisioning)

1. A colleague with an `@geti.education` address opens the app and enters the shared default member password.
2. If no account exists, one is created as `MEMBER` with `mustChangePassword = true`.
3. They are forced through a password change before reaching any application screen — the sidebar is
   hidden during this step so there is no way to navigate around it.
4. They land with no workspace until a lead or super admin adds them to a team.

**PRD-AUTH-1** — Only email addresses whose domain is in the configured allowlist may sign in.
**PRD-AUTH-2** — Addresses on the super-admin list are excluded from just-in-time provisioning and
must be seeded explicitly, so the highest-privilege role can never be self-granted.
**PRD-AUTH-3** — A user with `mustChangePassword` set cannot use the application until the password
is changed.
**PRD-AUTH-4** — A user whose status is not `ACTIVE` cannot log in.

### 5.2 Workbook import

The pipeline is six stages plus a reversal:

| Stage | Behaviour |
|---|---|
| **1 · Upload** | Accepts `.xlsx` / `.xls`. Rejected above the configured size limit. Stored via the storage driver. |
| **2 · Detect** | Locates the *Master Task List* sheet and finds the header row dynamically — it is not assumed to be row 1. |
| **3 · Normalize** | Reads each cell's *formatted text*, so decimal task IDs survive as written. |
| **4 · Validate** | Classifies every row `VALID` / `WARNING` / `ERROR` / `SKIPPED`, retained as `ImportRow` records. |
| **5 · Preview** | The user reviews the parse and can remap columns before anything is written. |
| **6 · Commit** | One database transaction writes project, sprints, epics, tasks, and per-person hour assignments. |
| **7 · Rollback** | Removes only the tasks created by that specific import. |

**PRD-IMP-1** — Decimal task identifiers must round-trip exactly. Reading them as numbers is a defect.
**PRD-IMP-2** — Re-importing the same workbook upserts by external identifier and re-links sprints
and epics to the active project. It must never duplicate tasks.
**PRD-IMP-3** — Commit is all-or-nothing. A partial import is not an acceptable outcome.
**PRD-IMP-4** — Rollback is scoped to a single import and must not touch tasks from other imports.
**PRD-IMP-5** — Imports bind to the **active project**. Tasks with no sprint linkage appear on the
Flow board but not on Overview; re-importing repairs the linkage. *(Known sharp edge, documented in
the README rather than fixed.)*
**PRD-IMP-6** — Importing requires `import:write` — project lead or above.

### 5.3 Sprint execution

- **Overview** — sprint health for the active project: task counts, blocked count, planned versus actual hours, capacity, variance, efficiency.
- **Sprints** — the epic-grouped board for one sprint, with checkbox completion.
- **Flow** — a Kanban board with drag-and-drop across columns.
- **Backlog** — unscheduled work, groomed into sprints.
- **Epics** — epic management, including destructive delete.
- **My Work** — one queue per person, grouped *Working On* / *Up Next* / *Upcoming* / *In Review* / *Completed* / *Blocked*.
- **Team** — per-member capacity and assigned hours.
- **Activity** — an audit feed of task changes.

**PRD-WORK-1** — On **My Work**, a lead or super admin receives every member's work; a plain member
receives only their own assignments.
**PRD-WORK-2** — A member may change *workflow* fields (`done`, `blocked`, `deferred`, column,
position) on tasks assigned to them, and nothing else.
**PRD-WORK-3** — Reordering a card must not require rewriting sibling rows. *(Met via fractional
positions.)*
**PRD-WORK-4** — Every task mutation is written to the activity log with actor and action.
**PRD-WORK-5** — A change made in one view must be reflected in the others without a manual reload.

### 5.4 Capacity and variance

**PRD-CAP-1** — Planned hours per person per task come from the workbook at import time.
**PRD-CAP-2** — A lead records each member's **actual** hours for a sprint (`sprint:actuals_write`);
members cannot edit their own actuals.
**PRD-CAP-3** — Variance and efficiency are derived from planned versus actual, never entered by hand.

### 5.5 Roster administration

Admin screens are `SUPER_ADMIN`-only and email-first: the organisational email address is the
identity, everything else hangs off it.

**PRD-ADM-1** — A super admin can pre-create an account by email. It is created `ACTIVE` with the
default password and `mustChangePassword` set, so the person can log in immediately.
**PRD-ADM-2** — Name-only stubs created by import or onboarding (`UNCLAIMED`, no email) can be
explicitly **linked** to a real email account, and unlinked again. This is how workbook names become
real users without duplicating people.
**PRD-ADM-3** — A super admin can promote or demote a project lead, activate or deactivate an
account, and reset a password to the default.
**PRD-ADM-4** — Deactivation is reversible and preserves history. There is no user deletion.

### 5.6 Teams

**PRD-TEAM-1** — A team maps to a workspace; a user has no workspace until a lead or super admin adds
them to one.
**PRD-TEAM-2** — Team administration requires team-admin authority; the UI exposes a team switcher for
users who belong to more than one.
**PRD-TEAM-3** — Data is isolated per workspace. Every read is scoped by workspace membership, not by
authentication alone.

## 6. Functional surface

Twelve API groups under `/api/v1`, all versioned from day one.

| Group | Provides |
|---|---|
`auth` | login, logout, refresh, current user, password change
`users` | user lookup, stub claim, workspace invite
`admin` | roster: list, create, link/unlink name stubs, lead, status, password reset, teams
`teams` | team CRUD, membership add/remove, member role change
`workspaces` | list, mine, detail, hydrate *(one bootstrap payload for the shell)*
`projects` | CRUD, members, dashboard, backlog, team, my-work, epics CRUD
`sprints` | CRUD, sprint board, per-member actuals write/delete
`tasks` | CRUD, move, assignments, comments
`boards` | board fetch, column create/patch/reorder/delete
`imports` | upload, preview, mapping patch, commit, rollback
`activity` | activity feed
`health` | liveness plus a database probe

## 7. Non-functional requirements

### Security

**PRD-NFR-SEC-1** — Passwords hashed with argon2. Never logged, never returned.
**PRD-NFR-SEC-2** — 15-minute access token; rotating 7-day refresh token in an `httpOnly` cookie.
**PRD-NFR-SEC-3** — The API refuses to start in production with a weak or placeholder JWT secret.
**PRD-NFR-SEC-4** — The API refuses to start in production without an explicit CORS origin allowlist.
**PRD-NFR-SEC-5** — Login is rate-limited per IP (default 10/min); all traffic is rate-limited
(default 500 / 15 min).
**PRD-NFR-SEC-6** — Every write route passes a permission check before mutating data. The frontend
enforces nothing.
**PRD-NFR-SEC-7** — All request bodies validated against Zod schemas at the boundary.
**PRD-NFR-SEC-8** — Uploads capped (25 MB hard ceiling, lower configurable limit) and restricted by
extension.

### Operability

**PRD-NFR-OPS-1** — `GET /api/v1/health` returns `503` when the database is unreachable, so a load
balancer removes a broken instance automatically.
**PRD-NFR-OPS-2** — Structured JSON logs to stdout.
**PRD-NFR-OPS-3** — Graceful shutdown: stop accepting connections, drain in-flight requests for up
to 10 seconds, disconnect cleanly.
**PRD-NFR-OPS-4** — Schema changes ship as versioned migrations; no hand-applied SQL.
**PRD-NFR-OPS-5** — Both containers run as a non-root user.
**PRD-NFR-OPS-6 [intent]** — No metrics, tracing, or alerting exists yet. See ARCHITECTURE.md §9.

### Performance

**PRD-NFR-PERF-1** — Import of a full workbook completes inside one HTTP request. There is no job
queue, which caps practical workbook size.
**PRD-NFR-PERF-2** — Card reorder is O(1) writes.
**PRD-NFR-PERF-3 [intent]** — No formal latency budget has been set or measured.

## 8. Access-control matrix

| Action | Member | Assigned member | Project lead | Workspace OWNER/ADMIN | Super admin |
|---|---|---|---|---|---|
| Read project data | ✅ | ✅ | ✅ | ✅ | ✅ |
| `task:workflow` — done / blocked / deferred / move | — | ✅ | ✅ | ✅ | ✅ |
| `task:create`, `task:edit_meta`, `task:delete`, `task:assign` | — | — | ✅ | ✅ | ✅ |
| `task:comment_add` | ✅ | ✅ | ✅ | ✅ | ✅ |
| `task:comment_delete` | own only | own only | ✅ | ✅ | ✅ |
| `sprint:*`, `epic:*`, `board:column_write`, `import:write` | — | — | ✅ | ✅ | ✅ |
| `sprint:actuals_write` | — | — | ✅ | ✅ | ✅ |
| `project:update`, `project:member_patch` | — | — | ✅ | ✅ | ✅ |
| `project:create` | — | — | — | — | ✅ |
| Roster administration | — | — | — | — | ✅ |

Derived from `apps/api/src/lib/permissions.ts`. That file is the authority; if this table and the
code disagree, the code is right and this table is a bug.

## 9. Success criteria

| Criterion | Target |
|---|---|
| Workbook to live board | Under one minute, no manual data entry |
| Decimal ID fidelity | 100% — any truncation is a release blocker |
| Duplicate tasks after re-import | Zero |
| Member time to answer "what's next" | One screen, no filtering |
| Unauthorized write reaching the database | Zero |
| Manual steps to add a colleague | One — enter their email |

## 10. Shipped scope by release

Nineteen phases, condensed:

| Phases | Delivered |
|---|---|
| 0–5 | Foundation: monorepo, auth, schema, import pipeline, hardening |
| 6–7 | Scrum platform; dashboard customization; backlog import |
| 8–10 | Collaboration and reporting; backlog UX; sprint and epic CRUD |
| 11–12 | Role-based **My Work**; super admins excluded from delivery work |
| 13–15 | Cross-view sync; persistent activity log; sprint actuals, variance, efficiency; Overview polish |
| 16–18 | AWS deployment readiness; Vercel + Railway deploy; production-only auth fixes |
| 19 | RBAC hardening, dead-code removal, email-first admin dashboard with name linking |
| current | Team-based access control and team-scoped user management |

Current deployment: web on Vercel, API on Railway. An AWS ECS pipeline is committed and dormant.

## 11. Modelled but not shipped

Present in the Prisma schema with **no runtime code path**. Listed so nobody assumes they work:

| Model | Status |
|---|---|
`Notification` | Table exists. Nothing writes or reads it. No notification feature exists.
`Label`, `TaskLabel` | Tables exist. No labelling UI or API.
`Attachment` | Table exists. Task file attachments are not implemented — the only file handling is workbook import.
`UserPreference` | Table exists. Unused; dashboard customization does not persist through it.

**Decision needed:** implement or drop. Dormant tables in a schema read as capability to anyone
reviewing the data model.

## 12. Known product gaps

| Gap | Effect |
|---|---|
| Import binds to the active project | Selecting the wrong project silently imports into it. Recovery is rollback plus re-import. |
| Tasks without sprint linkage | Visible on Flow, absent from Overview — looks like data loss to a user. |
| Shared default member password | One secret for all new joiners, distributed out of band. Forced rotation on first login limits but does not remove the exposure. |
| No email delivery | Invites, resets, and temporary passwords are all communicated manually. |
| Rate limit is per API instance | The effective limit multiplies by instance count. |

## 13. Open product questions

1. **Notifications** — build the feature the table implies, or drop the table?
2. **Default password** — replace with per-user one-time invite tokens? That requires email delivery,
   which the system does not have.
3. **Import to explicit project** — should commit require naming the target project rather than
   inheriting the active one?
4. **Multi-team ownership** — with teams now first class, who owns cross-team projects?
5. **Attachments and labels** — genuinely wanted, or schema left over from early design?
6. **Sprint close ritual** — should recording actuals be a guarded end-of-sprint step rather than an
   always-available edit?

---

## Appendix — glossary

| Term | Meaning here |
|---|---|
**Workspace** | A team's isolated container of projects, members, and data. |
**Project** | One delivery effort inside a workspace. The unit imports bind to. |
**Sprint** | A time-boxed iteration with member capacity and actuals. |
**Epic** | A grouping of tasks, used to section the sprint board. |
**Task** | The atomic work item; mirrors one workbook row. |
**Board / Column** | The Kanban surface and its stages, with fractional card ordering. |
**Assignment** | A person-to-task link carrying planned hours from the workbook. |
**Actuals** | Hours a member really spent in a sprint, entered by a lead. |
**UNCLAIMED stub** | A name-only user created from a workbook or onboarding, not yet linked to an email account. |
**JIT provisioning** | Account creation on first successful login for an allowlisted email domain. |
