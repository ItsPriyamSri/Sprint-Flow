# SprintFlow — Production Readiness Analysis

_Read-only assessment. No code, config, or files were changed while producing this report._

Stack: pnpm/Turborepo monorepo — `apps/api` (Express 4 + Prisma 6 + PostgreSQL + JWT auth), `apps/web` (Next.js 15 / React 19 App Router + TanStack Query + Zustand + dnd-kit), `packages/db` (Prisma schema/migrations/seed), `packages/shared` (Zod schemas + types), `packages/ui` (Tailwind component library). Deployed today on Vercel (web) + Railway (api), per `PROGRESS.md`.

---

## Architecture Summary

SprintFlow converts an uploaded Excel workbook into a hierarchical Scrum/Kanban tool. (verified, via `README.md`, `packages/db/prisma/schema.prisma`, `apps/api/src/app.ts`)

**Data model** (verified, `packages/db/prisma/schema.prisma`): `Workspace` ("Team") → `Project` → `Sprint`/`Epic`/`Task`, with a parallel legacy `Board`/`BoardColumn` shape still in use for the Kanban "Flow view." Users have a `GlobalRole` (`SUPER_ADMIN`/`ADMIN`-orphaned/`MEMBER`), a `WorkspaceRole` per workspace (`OWNER`/`ADMIN`/`MEMBER`/`VIEWER`), and a `ProjectRole` per project (`LEAD`/`MEMBER`/`VIEWER`) — three independent role hierarchies. `UNCLAIMED` name-stub users (created from Excel owner names with no email) can later be linked to a real account (`User.linkedToId`).

**Auth flow** (verified, `apps/api/src/lib/jwt.ts`, `modules/auth/*`): JWT access tokens (15 min, Bearer header) + rotating refresh tokens (7 days, httpOnly cookie, persisted in `RefreshToken` table for server-side revocation). A JIT-provisioning path (`auth.service.ts:44-101`) auto-creates `ACTIVE` accounts for any email at an allowed domain on first login with a shared `DEFAULT_MEMBER_PASSWORD`.

**Authorization** (verified, `apps/api/src/lib/permissions.ts`, `lib/rbac.ts`): a central `can()`/`assertCan()` resolver — SUPER_ADMIN bypasses everything; workspace OWNER/ADMIN can do anything in their workspace; ProjectRole.LEAD gets lead-scoped actions on their project; ordinary members get workflow-only actions on tasks they're assigned to. This is consistently used in the newer/central modules (`tasks.service.ts`, `sprints.routes.ts`, most of `projects.routes.ts`) but several modules bypass it with hand-rolled membership checks instead (see Technical Debt). (verified, via subagent review of all route modules)

**Import pipeline** (verified, `modules/import/*`): upload → sheet/header detection → per-row normalize/validate → user-reviewed column mapping/preview → transactional commit (upserts sprints/epics/tasks/assignments by deterministic keys, single 30s Prisma transaction) → rollback. The parser is explicitly tuned to one customer's known spreadsheet layout (`parser/index.ts:141-143` literally names the source template file) rather than being a general-purpose importer — this is a targeted tool, not a generic bulk-import feature. (verified)

**Frontend** (verified, subagent review of `apps/web/src/lib/api/client.ts`, `store/auth.store.ts`, `hooks/usePermissions.ts`): server state via TanStack Query with optimistic updates; ephemeral/auth state via Zustand, persisted to `localStorage`. Client-side permission checks (`usePermissions.ts`) are consistently cosmetic (hide/show controls only) — every write path is independently re-checked server-side. This is the correct security posture for a frontend permission layer. (verified)

**Team-based access control** is the most recently shipped feature (commit `2903dd7`) layered on top of an already-"DONE" RBAC implementation (`.claude/goals/implement-rbac.md`). This layering is the source of most of the drift and bugs found below — the RBAC goal doc and `README.md` both describe the *pre-teams* behavior (e.g., README still says admin routes "require SUPER_ADMIN" and JIT users get "joined to the default workspace" — both now false). (verified, cross-referencing README/goal doc against current route/service code)

---

## Technical Debt

| # | Finding | File(s) | Severity |
|---|---|---|---|
| 1 | **Zero automated test suite.** No `*.test.*`/`*.spec.*` files exist anywhere in first-party code. `apps/api/package.json` has no `test` script; `scripts/gate.sh`'s test gate silently no-ops. The project's own RBAC goal doc admits this ("No test infra — Phase B gate is `apps/api/scripts/rbac-smoke.sh`"), and that smoke script is **not** wired into `gate.sh` at all. | `apps/api/package.json`, `scripts/gate.sh`, `apps/api/scripts/rbac-smoke.sh` | High |
| 2 | **Ad-hoc authorization checks bypass the `can()`/`assertCan()` engine** in several read/list paths, inconsistent with the rest of the codebase: `GET /boards/:boardId` hand-rolls membership checks while its own sibling column-mutation routes correctly use `assertCan`; `workspaces.routes.ts` re-implements the same "is caller SUPER_ADMIN or member" branch inline in three separate handlers instead of using `requireWorkspaceRole`; `users.service.ts` hardcodes a `role !== 'SUPER_ADMIN'` filter instead of reusing `rosterExclusionWhere` from `permissions.ts`. | `apps/api/src/modules/boards/boards.routes.ts:24-25`, `modules/workspaces/workspaces.routes.ts:100-193`, `modules/users/users.service.ts:58-75` | Medium |
| 3 | **Import mapping-update endpoint under-scopes access.** `updateMapping` only requires workspace `VIEWER` role yet deletes/recreates all `ImportRow` records and mutates the `Import` row — a nominally read-only role can trigger real mutations. Commit correctly requires `MEMBER` + `import:write`; the mapping step does not. | `apps/api/src/modules/import/import.service.ts:84-132` (via `getImportOrThrow` at `:565-566`) | Medium |
| 4 | **Doc/code drift.** `README.md`'s Auth & Roles section is stale against the current teams feature: it says admin API routes "require SUPER_ADMIN" (actually `requireTeamAdmin`, which also allows workspace OWNER/ADMIN), and that JIT users are "joined to the default workspace" (code explicitly does *not* auto-join — see `auth.service.ts:67-68` comment). README also claims `PROGRESS.md`/`AI_ROADMAP.md` are gitignored; `PROGRESS.md` is actually tracked in git. `implementation-plan.md` (the teams-feature plan)'s own "gaps to close" list is more stale than the code — several items it lists as open are already implemented. | `README.md` (Auth & Roles, Monorepo structure sections), `implementation-plan.md` | Medium |
| 5 | **Destructive migration with no backfill, already shipped.** `20260608055919_pivot_to_sprint_member_actuals` drops `TaskAssignment.actualHours` (Prisma's own generated comment: "All the data in the column will be lost") while introducing `SprintMemberActual`, with no migration script moving old data into the new shape. Historical data is already gone; the concerning part is the *pattern* — destructive `DROP COLUMN` migrations shipping without backfills — which could repeat on the next schema pivot. | `packages/db/prisma/migrations/20260608055919_pivot_to_sprint_member_actuals/migration.sql` | Medium |
| 6 | **Unfinished data-model migration seam.** The schema is mid-transition from workspace-scoped `Sprint`/`Epic` (legacy, single-team model) to project-scoped ones. Both shapes are still served by the API (`workspaces.routes.ts:37-46`) and the frontend has bespoke merge/de-dupe logic to reconcile them (`FilterBar.tsx:43-44`, explicit comments about "legacy" vs. project-scoped lists). | `apps/api/src/modules/workspaces/workspaces.routes.ts`, `apps/web/src/components/board/FilterBar.tsx:43-44` | Medium |
| 7 | **Real N+1 query.** The lead/admin branch of the project "my-work" endpoint issues one `taskAssignment.findMany` per project member inside a `Promise.all` instead of a single scoped query grouped client-side — 20 members ≈ 20 round trips instead of 1. | `apps/api/src/modules/projects/projects.routes.ts:832-874` | Low |
| 8 | **Dead-but-legal enum value.** `GlobalRole.ADMIN` is explicitly commented "orphaned — do not use for new logic" but nothing in the type system prevents reintroducing it; a shared secret (`DEFAULT_MEMBER_PASSWORD`) with no strength enforcement (contrast with `SEED_SUPER_ADMIN_PASSWORD`, which the seed script hard-blocks if weak) is a related "no enforcement backing a documented rule" pattern. | `packages/shared/src/enums.ts:3`, `apps/api/src/lib/env.ts:46` vs. `packages/db/src/seed.ts:12-35` | Low |
| 9 | **Manual one-off scripts standing in for real data-migration tooling.** `remove-admin-memberships.ts` and `remove-dummy-users.ts` are hand-run cleanup scripts with no record of when/where they were last executed — fragile operational pattern if not re-run consistently across environments. | `packages/db/src/scripts/remove-admin-memberships.ts`, `remove-dummy-users.ts` | Low |
| 10 | **Single-tenant assumptions hardcoded into generic-looking code.** The `@geti.education` email domain is hardcoded directly in route code (not just env config) in two places, permanently coupling the "teams" feature to one organization. | `apps/api/src/modules/teams/teams.routes.ts:14` (used at `:24-26`, `:197-199`), `modules/admin/admin.routes.ts:15` | Low |
| 11 | **Duplicated business-logic heuristic.** The "did this task just move into a Done-named column" regex/logic (`/^(done|completed|finished)$/i`) is duplicated verbatim in `updateTask` and `moveTask` rather than factored into one helper — renaming a "Done" column breaks the auto-complete heuristic in two places instead of one. | `apps/api/src/modules/tasks/tasks.service.ts:189-205`, `:273-291` | Low |
| 12 | **Access-token stored in localStorage.** The JWT access token is persisted via Zustand `persist`/`partialize`, making it readable by any injected script (standard XSS-token-theft exposure), though the longer-lived refresh token is correctly httpOnly-cookie-based. | `apps/web/src/store/auth.store.ts:76-91` | Low |

---

## Security Issues

The `security` subagent performed a full audit of every route module mounted in `app.ts`, the auth/RBAC layer, the import/upload pipeline, and ran `pnpm audit`. Its full verdict:

```
VERDICT: FAIL

BLOCKING:
- apps/api/src/modules/admin/admin.routes.ts:280 — `assertCanManage(req, workspaceId ?? project.workspaceId)`
  authorizes against a caller-supplied workspaceId instead of the target project's real workspace,
  letting any team lead grant themselves/others ProjectRole.LEAD (full task/sprint/epic/import control)
  on any project in any other team's workspace.
  [Independently re-verified against the file — confirmed exploitable: `workspaceId` is an optional
  body field the caller controls, and `requireTeamAdmin` itself reads the same attacker-supplied
  value, so both the middleware gate and the inline check validate against the wrong workspace.]

- apps/api/src/modules/admin/admin.routes.ts:149-231 — POST /admin/users/:userId/link never verifies
  that realUser/nameUser belong to the workspace the caller administers, allowing cross-tenant
  re-parenting of ProjectMember/TaskAssignment records.

- apps/api/src/modules/projects/projects.routes.ts:71-83 — GET /projects with an explicit workspaceId
  query param performs no membership check, exposing project names, descriptions, sprints, epics, and
  member emails/status of any workspace to any authenticated user (confirmed reachable from
  apps/web/src/lib/api/projects.ts:32).

- apps/api/src/modules/auth/auth.service.ts:44-101 combined with env.ts:46 (DEFAULT_MEMBER_PASSWORD) —
  JIT provisioning creates ACTIVE accounts for any allowed-domain email on first use of a long-lived,
  org-wide shared password with no ownership/invite-token verification, enabling account squatting/
  impersonation of any not-yet-claimed identity; the same shared-password pattern also applies to
  admin.routes.ts:119-140 and teams.routes.ts:42-60,217-230.

- apps/api/package.json:22 (xlsx@0.18.5) — two high-severity, permanently-unpatched-on-npm CVEs
  (CVE-2023-30533 prototype pollution, CVE-2024-22363 ReDoS; `pnpm audit` shows patched_versions:
  "<0.0.0" — no fix exists on the npm registry) in the exact code path
  (import/parser/index.ts:271-280,370-376) that parses files uploaded by any authenticated workspace
  member via POST /api/v1/imports.

NON_BLOCKING:
- apps/api/src/lib/env.ts:27-28 — JWT secrets validated for presence only, not minimum length/entropy.
- apps/api/src/lib/jwt.ts:47-51 — invite tokens signed with JWT_REFRESH_SECRET (secret reuse across
  token purposes).
- apps/api/src/app.ts:25 — `trust proxy: 1` correctness depends on actual production proxy topology,
  not verifiable from this repo; an extra hop in front of the app could allow X-Forwarded-For spoofing
  to defeat per-IP rate limiting.
- packages/shared/src/schemas/auth.ts:3-6 — login password has no max length, allowing large-payload
  argon2 verify cost amplification.
- apps/api/src/lib/env.ts:46 — DEFAULT_MEMBER_PASSWORD has no weak-password enforcement (unlike
  SEED_SUPER_ADMIN_PASSWORD in packages/db/src/seed.ts:15-34).
- Transitive advisories: postcss@8.4.31 (via apps/web > next) GHSA-qx2v-qp2m-jg93; esbuild@0.28.0
  (via tsx) GHSA-g7r4-m6w7-qqqr — both low production-runtime risk, recommend routine bump.

CHECKED: auth (jwt.ts, password.ts, auth.service.ts/controller.ts/routes.ts), RBAC/permissions
(rbac.ts, permissions.ts, middleware/auth.ts, middleware/workspaceAccess.ts), all 12 route modules
mounted in app.ts, import/upload pipeline, validation/error middleware, CORS/cookie config, env.ts,
seed.ts, Dockerfiles, GitHub Actions deploy workflow, .env/.gitignore history via git log, dependency
audit via `pnpm audit`.
```

**What the audit explicitly cleared** (worth noting, since it shows the RBAC engine works correctly *where it's used*): password hashing (argon2), error-handler leakage, Zod validation short-circuiting, CORS/cookie config, storage-key generation, and — critically — every task/sprint/board-detail service function correctly re-derives `workspaceId`/`projectId` from the database record rather than trusting the caller, which is exactly the pattern the admin-routes findings above violate. This makes Finding 1/2 look like an isolated regression in the admin module rather than a systemic pattern across the codebase.

---

## Deployment Readiness

**CI/CD gate: effectively none.** (verified, `.github/workflows/deploy.yml`) The only workflow file is gated on `if: vars.AWS_REGION != ''`, a repo variable that has apparently never been set — this project actually ships via Vercel (web) + Railway (api), neither of which runs this workflow or any `pnpm test`/`lint`/`typecheck` step before deploying. **A broken build's only feedback loop is a live production failure.** This already happened: `PROGRESS.md` Phase 18 documents five real first-deploy production bugs (uncompiled shared package, Railway `PORT` mismatch, cookie `SameSite` breaking cross-origin auth, missing lockfile in Docker build, conflicting root `vercel.json`) — all fixed reactively after the fact.

**Migrations run on every container boot.** (verified, `docker/docker-entrypoint.sh`) `prisma migrate deploy` executes on every API container start before the server boots. Safe today on Railway's single-instance deploy, but `deployment-plan.md` itself flags this as a landmine for any future multi-replica deploy (migration lock contention, crash-looping on a bad migration) and recommends moving it to a one-off pre-deploy step — not yet done.

**Rate limiting is in-memory, per-instance.** (verified, `apps/api/src/app.ts:42`, `deployment-plan.md`) `express-rate-limit` uses the default in-memory store with no shared backend (Redis, etc.). Fine for one replica; on any horizontal scale-out, the effective global and per-IP login limits multiply by replica count with no coordination — explicitly called out and deferred in the project's own deployment plan, not a surprise but not fixed either.

**Config/env handling is solid overall**: every var in `turbo.json`'s `globalEnv` has a corresponding required/defaulted entry in `apps/api/src/lib/env.ts`; production-only requirements (`CORS_ORIGIN`) are enforced by throwing at startup; secrets are consistently gitignored and never appear in git history (verified via `git log -p -- .env`); Dockerfiles run non-root; the CI pipeline (dormant as it is) uses OIDC federation rather than long-lived AWS keys.

**Minor but real gaps**:
- `docker-compose.yml`'s `web` service overrides `NODE_ENV=development` at the compose level despite being built by the production Dockerfile — local full-stack smoke tests don't actually represent prod behavior.
- `packages/db/prisma/.env` (pinned to the local dev DB on port 5433) coexists with the root `.env` — someone running Prisma CLI directly from `packages/db` gets the dev database by default, a plausible source of "I thought I migrated prod" mistakes.
- The unhandled-error log line (`middleware/error.ts:48`) logs via the standalone `logger`, not the per-request `req.log` from `pino-http`, so 500s aren't correlated with their originating request's access-log line by request ID — slows incident triage.
- One functional gap flagged by the deployment/planning-docs review but not independently verified in this pass: whether the team-based-access-control feature's "re-point name-stub to real account on link" step actually re-parents historical `TaskAssignment` rows in all cases (`implementation-plan.md` names this as its own top risk).

**What breaks in week 1, ranked:**
1. Any regression in a `main` push ships straight to production with no automated check.
2. An attacker who knows the shared `DEFAULT_MEMBER_PASSWORD` (Security Finding 3) squats an unclaimed `@geti.education` identity before its real owner logs in.
3. The admin `PATCH /admin/users/:userId/lead` bug (Security Finding 1) gets exercised — accidentally or otherwise — by a team lead operating across two workspaces, corrupting cross-team project membership.
4. A malicious or malformed `.xlsx` upload triggers the unpatched `xlsx` ReDoS/prototype-pollution path.

---

## Refactor Opportunities

Ranked by leverage (impact × how much it currently costs to work around):

1. **Consolidate workspace/project access checks behind the existing `assertCan`/`requireWorkspaceRole` layer.** What: replace the hand-rolled checks in `boards.routes.ts` (`GET /:boardId`), `workspaces.routes.ts` (three list/hydrate handlers), and the unguarded `GET /projects` list endpoint with the middleware/permission functions already used everywhere else. Why: this is both the root cause of Security Findings 1–2 and Tech Debt #2 — one consistent enforcement point instead of N ad-hoc ones. Blast radius: ~5 files, all in `apps/api/src/modules/{boards,workspaces,projects}`. Safe to do incrementally: yes, one route at a time, each independently testable via `rbac-smoke.sh`-style curl checks.

2. **Fix the admin-routes workspace/project confusion (Security Finding 1) and the `link` endpoint's missing cross-tenant check (Finding 2).** What: in `admin.routes.ts:280`, derive the authorization workspace strictly from `project.workspaceId`, never from a caller-supplied fallback; in the `/link` handler, verify both `realUser` and `nameUser` actually belong to a project within the workspace being managed. Why: this is the highest-severity, most narrowly-scoped fix in the whole report — a `FAIL` blocker. Blast radius: 1 file, ~2 functions. Safe incrementally: yes, this is a pure tightening of an existing check, no API contract change for legitimate callers.

3. **Replace or upgrade the `xlsx` dependency.** What: move to the SheetJS CDN distribution (`>=0.20.2`) or evaluate an alternative parser (`exceljs`, etc.) given no npm-registry fix exists for the two CVEs. Why: closes a concrete unpatched-CVE gap in a path any authenticated member can reach. Blast radius: `apps/api/src/modules/import/parser/*` (4 files) plus a dependency/lockfile change — contained to one module. Safe incrementally: mostly — needs a compatibility pass against the existing heuristic column-detection logic, so budget for regression testing against a real sample workbook, not a one-line bump.

4. **Redesign the member-provisioning story to remove the shared long-lived password (Security Finding 3).** What: replace `DEFAULT_MEMBER_PASSWORD`-based JIT/admin-created accounts with per-invite tokens (the codebase already has `signInviteToken`/`verifyInviteToken` machinery in `lib/jwt.ts` — it just isn't used for this path) so an account only becomes claimable by whoever holds a single-use link, not by anyone who knows an org-wide secret. Why: closes the account-squatting vector at its root rather than patching around it. Blast radius: `auth.service.ts`, `admin.routes.ts`, `teams.routes.ts`, plus the corresponding frontend invite flow — a real feature change, not a one-liner. Safe incrementally: partially — could ship "invite-token path" alongside the existing shared-password path behind a flag, then retire the old path once verified, rather than a single big-bang cutover.

5. **Add a minimal automated test gate.** What: at minimum, wire the existing `apps/api/scripts/rbac-smoke.sh` into `scripts/gate.sh` (it exists but currently isn't invoked by the project's own completion gate), and add a handful of integration tests around the permission engine (`can()`/`assertCan()`) and the admin routes, since that's exactly where this audit found real bugs. Why: this is the single highest-leverage structural fix — every other finding in this report would have been substantially cheaper to catch with even minimal test coverage. Blast radius: new files only (`apps/api/src/**/*.test.ts` + a `test` npm script + a `gate.sh` line); zero risk to existing behavior. Safe incrementally: yes, purely additive.

6. **Un-couple single-tenant assumptions from the teams feature.** What: move the hardcoded `@geti.education` domain checks in `teams.routes.ts`/`admin.routes.ts` fully into the existing `ALLOWED_EMAIL_DOMAINS` env-driven validation (already used elsewhere) rather than a second hardcoded literal. Why: low urgency, but currently the "multi-team" feature isn't actually multi-tenant across organizations. Blast radius: 2 files. Safe incrementally: yes.

---

## Production Readiness Score

**4/10.**

The engineering fundamentals are genuinely good — a real three-tier permission engine that's correctly applied in the majority of the codebase, transactional writes where they matter (import commit, project delete), production-safe error handling with no internal leakage, non-root Docker images, OIDC-based CI credentials, and a team that's clearly already fixed real production incidents (`PROGRESS.md` Phase 18) rather than ignoring them. But the score is capped low by a `FAIL` security verdict with five blocking findings, two of which are exploitable cross-tenant privilege-escalation bugs in exactly the feature (team-based access control) that just shipped — meaning the newest, least-tested code is also the most dangerous. Compounding that, there is no automated test suite and no CI gate of any kind on the actual deploy path, so there's no mechanical safety net that would have caught these bugs before merge, and none that will catch the next regression either.

**The 3 changes that would most improve this score:**
1. Fix the two admin-routes cross-tenant authorization bugs and the unguarded `GET /projects` endpoint (Security Findings 1–2) — these alone are the difference between "isolated regression" and "the team-isolation feature doesn't actually isolate teams."
2. Replace the shared `DEFAULT_MEMBER_PASSWORD` provisioning model with per-invite tokens, closing the account-squatting vector at its root.
3. Stand up a minimal CI gate (typecheck + lint + the existing but unused `rbac-smoke.sh`) on the actual deploy path, so the next permission-engine regression is caught before it reaches production instead of after.

---

_End of analysis. No fixes were applied. Pick an item above and run `/feature` on it._
