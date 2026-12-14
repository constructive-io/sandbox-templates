# AGENTS.md

A Vite + React 19 + TanStack Router app over a Constructive database. Most screens are generated from the database's `_meta`; change the app by editing generated resource configs (`src/resources/<resource>.ts`) rather than rewriting screens from scratch.

## Where things live

- `src/resources/<resource>.ts`: one config per table (labels, fields, inputs, columns, forms, search, sort). Delete its first line (`// @generated ...`) before hand-editing so later generator runs keep your edits.
- `src/resources/index.ts`: resource registry and sidebar order.
- `src/routes.generated.tsx`: generated TanStack Router route definitions (`/<resource>` and `/<resource>/view/?id=<id>`) plus `STATIC_ROUTES`.
- `src/pages/dashboard.tsx`: dashboard screen; `src/config/app.ts` holds app name and tagline.
- `src/pages/{sign-in,sign-up,register,check-email,verify-email,forgot-password,reset-password,login,access,account,not-found}.tsx`: auth, access, and account screens.
- `src/components/ui/`: installed Constructive Blocks source (`resource-kit`, `auth-pages`, `dashboard-tiles`, `workspace-kit`, primitives).
- `src/lib/`: session and token (`lib/auth`), ORM client `db` (`lib/graphql`), runtime endpoints (`lib/runtime`), `ormSource` (`lib/resources`).
- `src/graphql/sdk/{auth,app}`: generated SDK — run `pnpm codegen` after schema changes.

## Commands

- `pnpm dev`: Vite dev server
- `pnpm lint:types`: TypeScript check (`tsc --noEmit`)
- `pnpm codegen`: Regenerate typed auth + app GraphQL SDKs
- `pnpm gen:resources --meta .constructive/meta.json --spec .constructive/app-spec.json`: Regenerate resource configs, dashboard, and TanStack routes (`--emitter tanstack`)
- `pnpm build`: Production static build into `dist/` (with per-route `<route>/index.html` and `404.html` stubs for Constructive static site hosting)
