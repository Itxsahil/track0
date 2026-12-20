# track0

This project was created with [Better-T-Stack](https://github.com/AmanVarshney01/create-better-t-stack), a modern TypeScript stack that combines Next.js, Hono, ORPC, and more.

## Features

- **TypeScript** - For type safety and improved developer experience
- **Next.js** - Full-stack React framework
- **TailwindCSS** - Utility-first CSS for rapid UI development
- **Shared UI package** - shadcn/ui primitives live in `packages/ui`
- **Hono** - Lightweight, performant server framework
- **oRPC** - End-to-end type-safe APIs with OpenAPI integration
- **Bun** - Runtime environment
- **Drizzle** - TypeScript-first ORM
- **PostgreSQL** - Database engine
- **Authentication** - Better-Auth
- **Turborepo** - Optimized monorepo build system

## Getting Started

You need [Bun](https://bun.sh) 1.4.4 or newer and Docker.

Install the dependencies:

```bash
bun install
```

Set up your local environment. This creates `apps/server/.env` and `apps/web/.env` from their `.env.example` files, generates an auth secret, starts Postgres in Docker and pushes the schema. Running it again keeps your existing `.env` files and data.

```bash
bun run setup
```

## Database (local development)

Local Postgres runs from `docker-compose.dev.yml` and listens on `127.0.0.1:5432`. Its init script enables `pg_trgm` and creates a separate `track0_test` database for tests.

| Command | What it does |
| --- | --- |
| `bun run db:start` | Start Postgres and wait until it's healthy |
| `bun run db:stop` | Stop it and keep the data |
| `bun run db:down` | Remove the container and keep the data |
| `bun run db:reset` | Delete all local data, start fresh and push the schema |
| `bun run db:push` | Apply schema changes to the database |
| `bun run db:psql` | Open a `psql` shell |
| `bun run db:studio` | Open Drizzle Studio |
| `bun run db:logs` | Follow the Postgres logs |

If port 5432 is already taken, set `POSTGRES_PORT` and change the port in `DATABASE_URL` in `apps/server/.env` to match.

`docker-compose.yml` is the full self-hosted deployment (web, server and Postgres). Its Postgres isn't published to the host, so only the server can reach it.

## Running the apps

Run the development servers:

```bash
bun run dev
```

Open [http://localhost:3001](http://localhost:3001) in your browser to see the web application.
The API is running at [http://localhost:3000](http://localhost:3000).

### Sign-in

Email and password sign-in always works, so a self-hosted instance needs no outside services. To add Google sign-in, set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `apps/server/.env`. Use `http://localhost:3000/api/auth/callback/google` as the redirect URI in development.

Workspaces are Better Auth organizations, with members, roles and invitations. Until track0 can send email, invitation links are printed in the server log.

## Changing the database schema

The schema lives in `packages/db/src/schema`. `auth.ts` is generated (see [Better Auth Schema Generation](#better-auth-schema-generation)); the tracker tables are in `tracker.ts`.

1. Edit the schema, then run `bun run db:push` to apply it to your local database while you iterate.
2. When it's ready, run `bun run db:generate` and commit the new folder in `packages/db/src/migrations`.

CI fails if the schema changed without a matching migration. In production, the `migrate` service in `docker-compose.yml` applies pending migrations before the server starts.

## Tests

```bash
bun run test
```

The tests run against the `track0_test` database, which `bun run db:start` creates. Each run rebuilds it from the migrations, so tests never touch your dev data. Set `TEST_DATABASE_URL` to point them somewhere else.

## UI Customization

React web apps in this stack share shadcn/ui primitives through `packages/ui`.

- Change design tokens and global styles in `packages/ui/src/styles/globals.css`
- Update shared primitives in `packages/ui/src/components/*`
- Adjust shadcn aliases or style config in `packages/ui/components.json` and `apps/web/components.json`

### Add more shared components

Run this from the project root to add more primitives to the shared UI package:

```bash
npx shadcn@latest add accordion dialog popover sheet table -c packages/ui
```

Import shared components like this:

```tsx
import { Button } from "@track0/ui/components/button";
```

### Add app-specific blocks

If you want to add app-specific blocks instead of shared primitives, run the shadcn CLI from `apps/web`.

## Environment Configuration

Each app owns its environment schema in `.env.schema`. Varlock generates `src/env.ts` during installation. Run `bun run env:generate` after changing a schema. Commit schemas, and keep secrets in ignored env files or your deployment platform.

Import the generated `ENV` accessor in application code. Shared database and auth packages receive configuration or initialized clients from the application. See [Varlock's monorepo guide](https://varlock.dev/guides/monorepos/).

Bun's automatic env loading is disabled in `bunfig.toml`. The framework integration or server bootstrap loads Varlock. Node deployments must include Varlock and its dependencies alongside the app schema.

Run standalone Node/Bun tools that use Varlock from the owning app directory so they load that app's schema and env files. `env:generate` only generates TypeScript files; it does not initialize environment values in a subsequent command.

## Deployment

### Docker Compose

- Target: web + server + Postgres, plus a one-shot `migrate` service that applies database migrations before the server starts
- Config: `docker-compose.yml` (app Dockerfiles live in `apps/*/Dockerfile`)
- Set a real `POSTGRES_PASSWORD` before deploying; the default is only for local use
- Build images: bun run docker:build
- Start: bun run docker:up
- Logs: bun run docker:logs
- Stop: bun run docker:down

Environment variables are read from each app's `.env` file (baked into web builds for public variables) and overridden in `docker-compose.yml` for container networking.

For more details, see the guide on [Deploying with Docker Compose](https://www.better-t-stack.dev/docs/guides/docker).

## Project Structure

```
track0/
├── apps/
│   ├── web/         # Frontend application (Next.js)
│   └── server/      # Backend API (Hono, ORPC)
├── packages/
│   ├── ui/          # Shared shadcn/ui components and styles
│   ├── api/         # API layer / business logic
│   ├── auth/        # Authentication configuration & logic
│   └── db/          # Database schema & queries
```

## Available Scripts

- `bun run dev`: Start all applications in development mode
- `bun run build`: Build all applications
- `bun run dev:web`: Start only the web application
- `bun run dev:server`: Start only the server
- `bun run setup`: Create `.env` files, start Postgres and push the schema
- `bun run check-types`: Check TypeScript types across all apps
- `bun run test`: Run the tests against the `track0_test` database
- `bun run check` / `bun run fix`: Lint and format with Ultracite
- `bun run db:push`: Push schema changes to the local database
- `bun run db:generate`: Generate a SQL migration from schema changes
- `bun run db:migrate`: Apply pending migrations
- `bun run db:studio`: Open database studio UI
- `bun run docker:build`: Build the Docker Compose images
- `bun run docker:up`: Build and start the Docker Compose stack
- `bun run docker:logs`: Tail logs from the Docker Compose stack
- `bun run docker:down`: Stop the Docker Compose stack

## Better Auth Schema Generation

After changing auth plugins or schema options, run `bun run auth:generate` from the project root. The script runs the Better Auth CLI through `varlock run` from the owning app directory, loading the auth instance from `src/services.ts`. Review the schema changes, then use your ORM's migration workflow to apply them.
