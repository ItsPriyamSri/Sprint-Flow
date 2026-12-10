# SprintFlow

SprintFlow is a Scrum planning app for teams that track their work in Excel. Upload the workbook you already use and it turns into a live dashboard with sprints, epics, a Kanban board, and per-person capacity. If you don't have a spreadsheet yet, attach a spec and describe the work in plain text (or dictate it), and Gemini drafts the sprint plan, which you review before anything is saved.

The scrum master plans and assigns work, team members update their own tasks, and everyone works from the same board instead of passing spreadsheets around.

## What's in it

- **Overview**: sprint health, capacity, and task counts for the active project
- **Sprints**: tasks grouped by epic; **Flow** is the drag-and-drop Kanban view
- **My Work**: members see their own assignments, leads and admins see everyone's
- **Team capacity and Backlog** views
- **Excel import** with column mapping, row-level validation, preview, and rollback
- **AI sprint generation** from a PRD or spec file plus typed or dictated context

## Run locally

You need Node.js 20+, pnpm 9+, and Docker for Postgres.

```bash
pnpm install
cp .env.example .env          # first time only; the defaults work for local dev
docker compose -f docker-compose.dev.yml up -d
pnpm db:migrate && pnpm db:seed
pnpm dev
```

| Service | URL |
|---------|-----|
| Web app | http://localhost:3002 |
| API | http://localhost:3001 |
| Health check | http://localhost:3001/api/v1/health |

After seeding, log in with `admin@sprintflow.local` / `Admin1234!`. These are local dev defaults; the seed script refuses to run with weak or default passwords when `NODE_ENV=production`.

`pnpm dev` starts the API and web together through Turbo. To run just one:

```bash
pnpm --filter @sprintflow/api dev   # API on :3001
pnpm --filter @sprintflow/web dev   # Web on :3002
```

Postgres runs in Docker on host port 5433 (`postgresql://sprintflow:sprintflow@localhost:5433/sprintflow`). Stop it with `docker compose -f docker-compose.dev.yml down`.

## Importing work

Both import types live on the Import page and bind to the active project.

### From Excel

Upload an `.xlsx`, map the columns, review the preview, and commit. The parser finds the task sheet and header row on its own, keeps decimal IDs like `0.7` intact, and flags each row as valid, warning, error, or skipped. Re-importing the same workbook upserts by `externalId` rather than duplicating tasks.

### From a spec with AI

Attach a PDF, Markdown, or text spec (or skip the file) and describe the work: team, roles, deadlines. There's a dictation button if you'd rather talk than type. Gemini returns sprints, epics, and tasks with owners matched against your project roster; people named in the context who don't have accounts become placeholder members an admin can link later.

This needs `GEMINI_API_KEY` in `.env` (a free-tier key from Google AI Studio works). Usage is capped so one shared key doesn't get drained: 10 generations per user per hour, and 10 per minute / 200 per day across the server by default. All of these are configurable in `.env`.

### Undoing an import

Every import can be rolled back with `POST /api/v1/imports/:importId/rollback`. Rollback deletes that import's tasks, the sprints and epics it created (if nothing else uses them), and any placeholder members it added. Nothing from other imports is touched.

## Deployment

The hosted instance runs the web app on Vercel and the API plus Postgres on Railway. The API builds from `docker/Dockerfile.api` per `railway.toml`, runs `prisma migrate deploy` on startup, and is health-checked at `/api/v1/health`. Pushes to `main` deploy automatically on both platforms. Set `CORS_ORIGIN` on the API to the web URL, and `NEXT_PUBLIC_API_URL` on the web to the API URL.

To self-host instead, there's a full-stack compose file:

```bash
cp .env.example .env
# set strong secrets; the API rejects dev placeholders in production
openssl rand -hex 32   # JWT_ACCESS_SECRET
openssl rand -hex 32   # JWT_REFRESH_SECRET
docker compose up --build -d
```

Required env vars: `DATABASE_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `CORS_ORIGIN`, `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`. The web container serves on port 3000 in this setup.

## Roles and access

There are three levels that matter day to day:

- **Super admin**: manages users at `/settings/admin`, bypasses project checks, stays out of assignee rosters. Set via seed or the admin API.
- **Lead**: per project. Creates and edits tasks, sprints, epics, and assignments; imports work; sees the whole team's load.
- **Member**: the default. Reads everything, but only updates workflow fields (done, blocked, deferred, column) on tasks assigned to them.

Users whose email matches `ALLOWED_EMAIL_DOMAINS` can log in with the `DEFAULT_MEMBER_PASSWORD` and get provisioned automatically as members, forced to change their password on first login. Super admin emails (`SUPER_ADMIN_EMAILS`) are excluded from this and must be seeded.

Auth is JWT: 15-minute access tokens plus a rotating 7-day refresh token in an httpOnly cookie. Every write route goes through the permission engine in `apps/api/src/lib/permissions.ts`. Login is rate-limited to 10 attempts per minute per IP.

## Repository layout

```
apps/
  api/          Express REST API, mounted at /api/v1
  web/          Next.js 15 App Router
packages/
  db/           Prisma schema, migrations, seed
  shared/       Zod schemas and shared types
  ui/           Shared Tailwind components
docker-compose.dev.yml    Postgres only, for local dev
docker-compose.yml        Full stack, for self-hosting
```

## Common commands

| Task | Command |
|------|---------|
| Typecheck | `pnpm typecheck` |
| Tests | `pnpm test` |
| Format | `pnpm format` |
| Browse the database | `pnpm --filter @sprintflow/db studio` |
| Regenerate Prisma client | `pnpm db:generate` |
| New migration | `cd packages/db && pnpm exec prisma migrate dev --name describe_change` |
| Reset local DB (destructive) | `pnpm --filter @sprintflow/db exec prisma migrate reset --force` |

## Ops notes

- Migrations apply automatically on API startup; a deploy is usually all an upgrade needs.
- Rotating `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` invalidates all sessions.
- Uploads go to local disk by default. To use S3, implement the driver interface in `apps/api/src/lib/storage.ts` and set `STORAGE_DRIVER=s3`.
- If the API can't reach Postgres it fails its healthcheck and Railway stops the deploy. Check the database service first when a deploy goes red.