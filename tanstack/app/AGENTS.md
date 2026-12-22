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

## Organizations in the URL

With `ui.workspace` in the AppSpec (`src/config/scopes.ts` has a `workspace` scope), the URL names the active organization: every signed-in page lives under `/<orgId>/` (`/<orgId>/deals`, `/<orgId>/deals/view/?id=<id>`), and the personal workspace's id is the user's own id. The workspace switcher navigates to another organization; it never keeps the choice in memory alone.

- Keep writing app paths (`/deals`, `/<slug>`) in links, `customNav` and `useAppNavigate()`: `RouterLink` and `useAppNavigate()` from `src/components/router-adapter.tsx` add the current organization, and `useAppPathname()` returns the path under it. Never build an `<a href>` or `window.location` URL by hand for an in-app page; it drops the organization.
- Read the organization with `useAppOrgId()`. Records whose AppSpec default is `"$scope:org"` and the filtered lists follow it already.
- A path without an organization (`/`, an old `/deals` link) opens under the last organization the user had, else their personal workspace. Deep links need the site's SPA fallback, which the desktop's Deploy turns on.

## Commands

- `pnpm dev`: Vite dev server
- `pnpm lint:types`: TypeScript check (`tsc --noEmit`)
- `pnpm codegen`: Regenerate typed auth + app GraphQL SDKs
- `pnpm gen:resources --meta .constructive/meta.json --spec .constructive/app-spec.json`: Regenerate resource configs, dashboard, and TanStack routes (`--emitter tanstack`)
- `pnpm build`: Production static build into `dist/` (with per-route `<route>/index.html` and `404.html` stubs for Constructive static site hosting)
