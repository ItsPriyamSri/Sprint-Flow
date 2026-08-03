# SprintFlow — Architecture

| | |
|---|---|
| **Version** | 1.0 |
| **Status** | Current as of repo version `0.1.0` |
| **Last updated** | 2026-08-03 |
| **Companion docs** | [PRD.md](./PRD.md) · [`../deployment-plan.md`](../deployment-plan.md) · [`../ANALYSIS.md`](../ANALYSIS.md) |

Everything below was read out of the codebase. Where a statement is a recommendation rather than
present behaviour it is marked **[proposed]**.

---

## 1. System in one paragraph

SprintFlow is a **pnpm workspace with two deployable containers**: a Next.js 15 frontend and an
Express 4 JSON API, backed by **PostgreSQL 16 via Prisma** and an **object store for uploaded
workbooks**. There is no queue, no cache tier, no background worker, and no scheduled job. Every
request — including Excel import — is served synchronously. Both containers are stateless: the
frontend holds no server-side session, and the only server-held session state is refresh-token rows
in Postgres. This is deliberate, and it is what makes hosting cheap: scale the two services
horizontally, keep Postgres healthy, give the API a bucket.

## 2. Context

```mermaid
flowchart LR
  U["Team member<br/>browser"]
  XL["Excel workbook<br/>Master Task List"]
  subgraph SF["SprintFlow"]
    WEB["web<br/>Next.js 15"]
    API["api<br/>Express + Prisma"]
  end
  PG[("PostgreSQL 16")]
  OBJ[("Object store<br/>local FS or S3")]

  U -->|"HTTPS, HTML + JSON"| WEB
  U -->|"XHR: Bearer token<br/>+ refresh cookie"| API
  XL -->|"upload .xlsx"| API
  API --> PG
  API --> OBJ
```

The frontend does **not** proxy API calls. `NEXT_PUBLIC_API_URL` is inlined into the browser bundle at
build time, so the browser talks to the API directly. Two consequences that shape hosting:

1. The API must be **internet-reachable**, not internal-only.
2. CORS and cookie policy are load-bearing, not incidental. See [§7.3](#73-the-cookie-constraint).

## 3. Repository layout

```
apps/
  api/                    Express REST API — /api/v1/*
    src/
      app.ts              middleware chain + router mounting
      server.ts           listen, weak-secret guard, graceful shutdown
      lib/                env, jwt, password, permissions, rbac, prisma, storage, logger, errors
      middleware/         auth, error, validate, workspaceAccess
      modules/            12 feature modules, each *.routes.ts (+ .service.ts where non-trivial)
  web/                    Next.js 15 App Router, React 19
    src/app/(app)/        authenticated shell: overview, sprints, board, backlog, epics,
                          my-work, team, activity, import, onboarding, settings/{admin,team,password}
    src/{components,hooks,lib,providers,store}
packages/
  db/                     Prisma schema, 10 migrations, seed
  shared/                 Zod schemas + shared types (compiled to CJS for the API runtime)
  ui/                     shared Tailwind components
docker/                   Dockerfile.api, Dockerfile.web, docker-entrypoint.sh
scripts/gate.sh           the completeness gate: lint, typecheck, test, build
```

```mermaid
flowchart LR
  subgraph APPS["apps/"]
    WEBP["web<br/>Next.js · React 19<br/>TanStack Query · Zustand<br/>dnd-kit · Tailwind"]
    APIP["api<br/>Express · Prisma · Zod<br/>argon2 · helmet · pino<br/>multer · xlsx"]
  end
  subgraph PKGS["packages/"]
    DBP["db<br/>schema · migrations · seed"]
    SHP["shared<br/>Zod schemas · types"]
    UIP["ui<br/>Tailwind components"]
  end
  WEBP --> SHP
  WEBP --> UIP
  APIP --> SHP
  APIP --> DBP
  DBP --> PG[("PostgreSQL")]
```

`packages/shared` is consumed by both sides, which is why the API Dockerfile compiles it to CommonJS
and rewrites its `package.json` entry points before the runtime stage — the production container has
no TypeScript loader.

## 4. API architecture

### 4.1 Middleware chain

Order matters and is fixed in `apps/api/src/app.ts`:

```
trust proxy = 1
  → pino-http            structured request logging
  → helmet               security headers (CSP off — JSON API, serves no HTML)
  → cors                 explicit origin allowlist, credentials: true
  → cookie-parser        refresh cookie
  → express.json         1 MB body cap
  → rate limit           global, per IP
  → /api/v1/* routers    12 groups
  → errorHandler         terminal error mapping
```

`trust proxy = 1` is correct for exactly one reverse proxy in front (one ALB, one Railway edge). Add a
second hop — CloudFront in front of an ALB — and client IPs, and therefore rate limiting, become
wrong.

### 4.2 Module surface

All routes are mounted under `/api/v1`.

| Module | Routes |
|---|---|
`health` | `GET /` |
`auth` | `POST /login`, `POST /logout`, `POST /refresh`, `GET /me`, `PATCH /me/password` |
`users` | `GET /:userId`, `GET /workspace/:workspaceId`, `POST /claim`, `POST /workspace/:workspaceId/invite` |
`admin` | `GET /users`, `POST /users`, `GET /teams`, `POST /users/:id/link`, `DELETE /users/:id/unlink/:nameId`, `PATCH /users/:id/{lead,status}`, `POST /users/:id/reset-password` |
`teams` | `GET /`, `POST /`, `PATCH /:teamId`, `DELETE /:teamId`, `GET|POST /:teamId/members`, `PATCH /:teamId/members/:userId/role`, `DELETE /:teamId/members/:userId` |
`workspaces` | `GET /`, `GET /mine`, `GET /:workspaceId`, `GET /:workspaceId/hydrate` |
`projects` | `GET|POST /`, `GET|PATCH|DELETE /:projectId`, `PATCH /:projectId/members/:memberId`, `GET /:projectId/{dashboard,backlog,team,my-work,epics}`, epic create/patch/delete |
`sprints` | `GET|POST /`, `PATCH|DELETE /:sprintId`, `GET /:sprintId/board`, `PUT|DELETE /:sprintId/actuals/:projectMemberId` |
`tasks` | `POST /`, `GET|PATCH|DELETE /:taskId`, `PATCH /:taskId/move`, `PUT|DELETE /:taskId/assignments/:projectMemberId`, comments create/patch/delete |
`boards` | `GET /:boardId`, `POST /:boardId/columns`, `PATCH /:boardId/columns/reorder`, `DELETE /:boardId/columns/:columnId` |
`imports` | `POST /`, `GET /:importId/preview`, `PATCH /:importId/mapping`, `POST /:importId/{commit,rollback}` |
`activity` | `GET /` |

`GET /workspaces/:id/hydrate` is the shell bootstrap: one round trip returns everything the
authenticated layout needs, instead of a waterfall on first paint.

### 4.3 Authorization

`apps/api/src/lib/permissions.ts` is the single authority. Every write route calls `assertCan` before
mutating. The resolution order in `can()`:

```mermaid
flowchart TB
  A["assertCan(actor, action, ctx)"] --> B{"global role<br/>SUPER_ADMIN?"}
  B -->|yes| ALLOW["allow"]
  B -->|no| C{"workspace<br/>membership exists?"}
  C -->|no| DENY["ForbiddenError"]
  C -->|yes| D{"workspace role<br/>OWNER or ADMIN?"}
  D -->|"yes — any non-global action"| ALLOW
  D -->|no| E{"project LEAD<br/>and action in leadActions?"}
  E -->|yes| ALLOW
  E -->|no| F{"action = task:workflow<br/>and assigned to task?"}
  F -->|yes| ALLOW
  F -->|no| G{"action = task:comment_add?"}
  G -->|yes| ALLOW
  G -->|no| DENY
```

Two action families, typed as string unions so an unhandled action is a compile error, not a silent
allow:

- `TaskAction` — `task:create`, `task:edit_meta`, `task:workflow`, `task:delete`, `task:assign`, `task:comment_add`, `task:comment_delete`
- `ProjectAction` — `project:create`, `project:update`, `project:member_patch`, `sprint:{create,update,delete,actuals_write}`, `epic:{create,update,delete}`, `import:write`, `board:column_write`

`rosterExclusionWhere` keeps `SUPER_ADMIN` accounts out of assignee rosters at the query level, rather
than filtering in the UI.

> **Design note.** The workspace `OWNER`/`ADMIN` early-return is a broad grant: it allows every
> non-global action inside the workspace, bypassing project-lead checks entirely. It was added in
> Phase 19 to fix production 403s on task moves. It is correct for the current single-team
> deployment; it is the first thing to revisit if workspaces ever hold projects with distinct
> ownership.

### 4.4 Authentication

| Element | Detail |
|---|---|
Hashing | argon2
Access token | JWT, 15 minutes, `Authorization: Bearer`, held client-side
Refresh token | opaque, 7 days, `httpOnly` cookie, **rotated on use**, row persisted in Postgres
Production cookie | `secure: true`, `sameSite: 'none'`
Dev cookie | `secure: false`, `sameSite: 'lax'`
Startup guard | production refuses to boot if a JWT secret is under 32 chars or contains `change-me`, `test-`, `dev-`, `secret`
Login limiter | default 10 attempts / minute / IP → `429`

Rotating refresh tokens through the database means logout and secret rotation genuinely invalidate
sessions, and it is the only reason the API is not fully stateless.

### 4.5 Import pipeline

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant A as api
    participant S as Storage driver
    participant P as PostgreSQL

    B->>A: POST /imports (multipart .xlsx)
    A->>A: multer memory buffer, 25 MB ceiling + env limit
    A->>S: store(file)
    A->>A: detect "Master Task List" sheet, find header row
    A->>A: normalize via formatted cell text (decimal IDs survive)
    A->>A: validate rows → VALID / WARNING / ERROR / SKIPPED
    A->>P: persist Import + ImportRow records
    A-->>B: preview
    B->>A: PATCH /imports/:id/mapping (optional remap)
    B->>A: POST /imports/:id/commit
    A->>P: single transaction — project, sprints, epics, tasks, TaskAssignment hours
    A-->>B: summary
    Note over B,A: POST /imports/:id/rollback removes only this import's tasks
```

Two decisions worth knowing:

- **Formatted text, not cell values.** Reading `0.7` as a number and formatting it back is lossy for
  the team's task index. The parser reads what the cell displays.
- **Upload buffered in memory** (`multer.memoryStorage()`), so a concurrent burst of large uploads is
  bounded by container memory, not disk. At a 25 MB ceiling and this user count, that is an accepted
  trade rather than an oversight.

## 5. Data model

22 models, 9 enums, 10 migrations. Grouped by concern:

| Concern | Models |
|---|---|
**Identity** | `User`, `RefreshToken`, `UserPreference` |
**Tenancy** | `Workspace`, `WorkspaceMember`, `Project`, `ProjectMember` |
**Work** | `Sprint`, `Epic`, `Task`, `Board`, `BoardColumn` |
**Effort** | `TaskAssignment` (planned hours), `SprintMemberActual` (actual hours) |
**Collaboration** | `Comment`, `Attachment`, `Label`, `TaskLabel`, `Notification` |
**Provenance** | `Import`, `ImportRow`, `ActivityLog` |

```mermaid
erDiagram
  Workspace ||--o{ WorkspaceMember : has
  Workspace ||--o{ Project : contains
  User ||--o{ WorkspaceMember : joins
  User ||--o{ RefreshToken : holds
  User ||--o{ User : "linkedTo (name stubs)"
  Project ||--o{ ProjectMember : staffs
  Project ||--o{ Sprint : plans
  Project ||--o{ Epic : groups
  Project ||--o{ Task : owns
  Project ||--o{ Board : has
  Board ||--o{ BoardColumn : has
  Sprint ||--o{ Task : schedules
  Epic ||--o{ Task : groups
  BoardColumn ||--o{ Task : stages
  Task ||--o{ TaskAssignment : "planned hours"
  Task ||--o{ Comment : has
  ProjectMember ||--o{ TaskAssignment : receives
  ProjectMember ||--o{ SprintMemberActual : "actual hours"
  Sprint ||--o{ SprintMemberActual : records
  Import ||--o{ ImportRow : parsed
  Import ||--o{ Task : created
  User ||--o{ ActivityLog : performed
```

**Unused tables.** `Notification`, `Label`, `TaskLabel`, `Attachment`, and `UserPreference` have no
runtime code path — nothing reads or writes them. They read as capability to anyone reviewing the
schema. Tracked as an open decision in PRD §11.

**`User.linkedTo`** is a self-referential optional FK (`onDelete: SetNull`) that links an `UNCLAIMED`
name stub, created by workbook import or onboarding, to a real email account. It is how workbook
names become users without duplicating people.

**Fractional positions.** Task ordering within a column uses a fractional `position`, so reordering a
card writes one row instead of renumbering siblings. The cost is eventual precision exhaustion under
pathological repeated insertion between two adjacent cards; no renormalisation pass exists.
**[proposed]** add one if ordering ever misbehaves.

## 6. Frontend architecture

| Concern | Choice |
|---|---|
Framework | Next.js 15 App Router, React 19, `output: 'standalone'` for Docker (skipped on Vercel) |
Server state | TanStack Query — fetching, caching, cross-view invalidation |
Client state | Zustand, including the auth store |
Drag and drop | dnd-kit (`core` + `sortable`) |
Styling | Tailwind 3, shared primitives in `packages/ui` |
Route protection | **client-side only** — no Next.js middleware exists |

The `(app)` route group is the authenticated shell. `/` renders a real page and redirects
client-side after the auth store hydrates, so it always returns `200` — convenient for a load
balancer health check, and the reason no 3xx matcher is needed.

**There is no server-side authorization in the frontend.** Route guards are UX, not security; the API
is the enforcement point. That is the correct split, and it means a bypassed frontend guard exposes
nothing.

Security headers are set in `next.config.ts`: `nosniff`, `X-Frame-Options: DENY`,
`strict-origin-when-cross-origin`, and a `Permissions-Policy` disabling camera, microphone, and
geolocation.

## 7. Deployment

### 7.1 Current

| Component | Where |
|---|---|
web | Vercel — builds its own optimised output, `NEXT_PUBLIC_API_URL` as a project env var |
api | Railway — `railway.toml` → `docker/Dockerfile.api`, health check `/api/v1/health`, restart on failure, max 3 retries |
database | Managed Postgres (Railway plugin or Neon) |
storage | `local` driver |

`docker-compose.yml` runs the full stack — Postgres, API, web — for a local production-shaped run.
`docker-compose.dev.yml` runs Postgres only, on host port 5433, for `pnpm dev`.

### 7.2 Target AWS topology

`.github/workflows/deploy.yml` is committed and **dormant** — gated on
`if: vars.AWS_REGION != ''`, so it does nothing until that repository variable is set.

```mermaid
flowchart TB
  U["User browser"]
  GH["GitHub Actions<br/>push to main"]

  subgraph AWS["AWS — single region"]
    R53["Route 53"]
    ECR["ECR<br/>sprintflow-api / sprintflow-web"]
    SM["Secrets Manager / SSM"]
    CW["CloudWatch Logs"]
    S3[("S3 — uploaded workbooks")]
    subgraph VPC["VPC"]
      ALB["ALB · HTTPS 443 · ACM<br/>/api/* → api:3001<br/>default → web:3000"]
      subgraph APPSUB["Private subnets — ECS Fargate"]
        WEB["service: web · 3000"]
        API["service: api · 3001"]
        MIG["run-once task: migrate"]
      end
      RDS[("RDS PostgreSQL 16<br/>private, Multi-AZ")]
    end
  end

  U --> R53 --> ALB
  ALB --> WEB
  ALB --> API
  API -->|"5432, SG-restricted"| RDS
  MIG --> RDS
  API -->|"task role"| S3
  API -.->|"secrets block"| SM
  API -.-> CW
  WEB -.-> CW
  GH -->|"OIDC assume-role<br/>build + push :SHA"| ECR
  ECR --> API
  ECR --> WEB
  GH -->|"ecs update-service"| APPSUB
```

Release sequence in the workflow: OIDC role assumption → ECR login → build both images
`--platform linux/amd64` (web receives `NEXT_PUBLIC_API_URL` as a build arg) → push `:SHA` and
`:latest` → download current task definitions → render revisions with the SHA-tagged images → deploy
both services and wait for stability. **[proposed]** insert a one-off migration task between push and
deploy; see [§9](#9-known-risks).

The workflow expects task definitions named `sprintflow-api` and `sprintflow-web` with container
names `api` and `web` to already exist — it swaps only the image.

### 7.3 The cookie constraint

In production the refresh cookie is `SameSite=None; Secure`. If the API lives on a different
registrable domain than the web app, that cookie is a third-party cookie and subject to browser
restrictions — which surfaces as users being logged out every 15 minutes when the access token
expires and the refresh call has no cookie to send.

**[proposed]** in order of preference:

1. **One hostname, path-routed** — `/api/*` to the API target group, everything else to web. API
   calls become same-origin: CORS stops mattering and the cookie is first-party.
2. **Two subdomains of one parent** — `app.example.com` + `api.example.com`. Still same-site.
3. Two unrelated domains — works today, fragile.

### 7.4 Health checks and lifecycle

| | |
|---|---|
API health | `GET /api/v1/health` — runs `SELECT 1`, returns `503` if Postgres is unreachable |
web health | `GET /` — always `200` |
Shutdown | `SIGTERM`/`SIGINT` → close listener → drain in-flight → `prisma.$disconnect()` → exit; hard exit after 10s |
**[proposed]** | ECS task `stopTimeout` 30s and target-group `deregistration_delay` 30s so the drain window is usable |

### 7.5 Container images

Both are multi-stage `node:22-alpine`, running as a non-root user (`uid 1001`).

**API:** install workspace deps → build `shared` to CJS → `prisma generate` → `tsc` → runtime stage
with `--prod` deps, generated client, compiled output, migration files, and a rewritten `shared`
`package.json` pointing at `dist/`. Entrypoint runs `prisma migrate deploy` then `node dist/server.js`.

**Web:** install → `next build` with `NEXT_PUBLIC_API_URL` as a build ARG → runtime stage with the
standalone bundle. `outputFileTracingRoot` is the monorepo root, so the server entry is
`apps/web/server.js` at the standalone root.

## 8. Configuration

Read once at startup by `apps/api/src/lib/env.ts`. Missing required values throw; they do not
default.

| Variable | Class | Notes |
|---|---|---|
`DATABASE_URL` | secret | **[proposed]** append `?schema=public&connection_limit=5` — see §9 |
`JWT_ACCESS_SECRET` | secret | ≥32 chars, random. Production rejects placeholder substrings |
`JWT_REFRESH_SECRET` | secret | same rules; rotating either invalidates all sessions |
`DEFAULT_MEMBER_PASSWORD` | secret | given to newly provisioned members |
`SEED_ADMIN_PASSWORD`, `SEED_SUPER_ADMIN_PASSWORD` | secret | seed only, not needed by the running service |
`CORS_ORIGIN` | required in prod | comma-separated exact origins; **startup fails if unset** |
`NODE_ENV` | required | `production` drives cookie flags and the weak-secret guard |
`STORAGE_DRIVER` | required on ECS | `s3`. Defaults to `local`, which loses files on ephemeral storage |
`S3_BUCKET`, `S3_REGION` | required with s3 | driver throws at construction without them |
`ALLOWED_EMAIL_DOMAINS` | required | gates who may self-provision |
`SUPER_ADMIN_EMAILS` | required | these accounts bypass every permission check |
`NEXT_PUBLIC_API_URL` | **build-time** | inlined by `next build`; setting it at runtime does nothing |
`PORT` / `API_PORT` | default 3001 | `PORT` wins |
`JWT_ACCESS_EXPIRES_IN` / `JWT_REFRESH_EXPIRES_IN` | default `15m` / `7d` | refresh value must match the cookie `maxAge` if changed |
`RATE_LIMIT_WINDOW_MS` / `RATE_LIMIT_MAX` | default 900000 / 500 | per IP, in-memory |
`LOGIN_RATE_LIMIT_WINDOW_MS` / `LOGIN_RATE_LIMIT_MAX` | default 60000 / 10 | per IP |
`STORAGE_MAX_FILE_SIZE_MB` | default 20 | multer ceiling is 25 MB regardless |
`STORAGE_LOCAL_DIR` | default `./storage` | `local` driver only |
`AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` | **omit on ECS** | the S3 client uses the task role via the default credential chain |

`DEFAULT_WORKSPACE_SLUG` and `DEFAULT_PROJECT_ID` are still parsed but deprecated — users are no
longer auto-joined to a default workspace. **[proposed]** remove from `env.ts` and `.env.example`.

### Storage abstraction

`apps/api/src/lib/storage.ts` exposes one `StorageDriver` interface (`store` / `read` / `remove`) with
two implementations selected by `STORAGE_DRIVER`. The S3 driver imports the AWS SDK lazily and
constructs `new S3Client({ region })` with **no explicit credentials**, so it resolves the ECS task
role through the default provider chain. Never set access keys on ECS.

## 9. Known risks

Ordered by what breaks first.

| # | Risk | Severity | Detail | Resolution |
|---|---|---|---|---|
1 | Migrations run on every container start | **blocker for multi-instance** | `docker-entrypoint.sh` runs `prisma migrate deploy` per task. The advisory lock prevents corruption, but tasks stall behind it and a failing migration crash-loops the whole service | Run migrations as a one-off task before the service update; drop it from the entrypoint so service tasks only `exec node` |
2 | `STORAGE_DRIVER` defaults to `local` | **blocker on Fargate** | Container filesystems are ephemeral. Uploads vanish on redeploy and rollback loses its source file — silently | Set `STORAGE_DRIVER=s3` plus bucket and region. Driver code already exists |
3 | Prisma pool size not pinned | high | Default is `cpus × 2 + 1` **per instance**; `lib/prisma.ts` sets no limit. Several instances can exhaust a small RDS connection cap and lock out migrations | Add `connection_limit` to `DATABASE_URL`, sized so `limit × max instances` < `max_connections` |
4 | Cross-site refresh cookie | high | `SameSite=None` on an unrelated API domain is a third-party cookie | See §7.3 |
5 | `NEXT_PUBLIC_API_URL` is build-time | high | Unset at build → the shipped bundle points at nothing, failing only in the browser | Set the repository variable before the first pipeline run; changing the API host later needs a web rebuild |
6 | Rate limiter is per instance, in-memory | medium | 10 logins/min becomes 10 × instance count; restarts reset counters | Accept plus WAF rate rules, or move to a shared store |
7 | No metrics, tracing, or alarms | medium | Observability is structured stdout only. No latency or error-rate visibility | Start with load-balancer and platform metrics plus alarms on 5xx rate, unhealthy targets, running count, RDS CPU / storage / connections |
8 | Import runs inside the HTTP request | medium | A large workbook is bounded by request timeout and container memory (`multer.memoryStorage()`) | Acceptable at current scale. A queue is the answer if workbooks grow |
9 | Bootstrapping the first super admin | medium | A fresh database has no accounts, and super admins are excluded from JIT provisioning — nobody can log in | Run the seed once as a one-off task with `SEED_ADMIN_*` from secrets, then remove those values |
10 | Fractional position precision | low | No renormalisation pass for repeated insertion between adjacent cards | Add one if ordering misbehaves |
11 | Dormant schema tables | low | 5 models with no code path read as working features | Implement or drop — PRD §11 |

## 10. Decisions worth recording

Candidates for `docs/adr/` if the project adopts ADRs. Recorded here so the reasoning is not lost.

| Decision | Rationale |
|---|---|
**PostgreSQL + Prisma** | Relational data with heavy cross-entity reads; migrations and generated types matter more than write throughput |
**Express over a batteries-included framework** | Small, explicit middleware chain; the permission engine is the interesting part and wants no framework opinion |
**Two containers, not a Next.js monolith with route handlers** | The API is consumed by the browser directly and can scale and deploy independently of the frontend |
**No queue, no worker** | There is no genuinely asynchronous work. Import is transactional and user-facing; a queue would add failure modes without removing any |
**Synchronous transactional import** | All-or-nothing beats partial state a user has to reconcile by hand |
**Fractional positions** | O(1) reorder writes, at the cost of an eventual renormalisation need |
**Three-axis RBAC (global / workspace / project)** | System administration, team boundaries, and delivery authority are genuinely different questions |
**Rotating refresh tokens in the database** | Real logout and real revocation; worth the one piece of server-side state |
**Client-held access token, no server session** | Keeps the frontend fully stateless — no sticky sessions, trivial horizontal scale |
**Formatted-text cell reads on import** | Preserves decimal task IDs, which are the team's index into the workbook |
**Startup guards over runtime warnings** | Refusing to boot on a weak secret or missing CORS origin makes a misconfiguration loud instead of silent |

## 11. Verification

`scripts/gate.sh` is the completeness gate — lint, typecheck, test, build, in that order. Exit 0 is
the only acceptable result. There is no automated test suite yet; `pnpm test` is absent, so the gate
currently proves compilation and build integrity, not behaviour. **[proposed]** integration tests for
the permission engine and the import pipeline are the highest-value first tests — they are where a
regression is both most likely and most damaging.

Post-deploy smoke test:

```bash
curl https://<host>/api/v1/health     # → {"status":"ok","db":"ok"}
```

Then sign in, open **Overview**, and run one `.xlsx` through preview and commit — that single path
exercises the database, the storage driver, and the permission engine together.
