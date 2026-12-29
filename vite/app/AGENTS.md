# AGENTS.md

A Vite + React 19 + React Router app over a Constructive database. Most screens are generated from the database's `_meta`; change the app by editing generated resource configs (`src/resources/<resource>.ts`) rather than rewriting screens from scratch.

## Where things live

- `src/resources/<resource>.ts`: one config per table (labels, fields, inputs, columns, forms, search, sort). Delete its first line (`// @generated ...`) before hand-editing so later generator runs keep your edits.
- `src/resources/index.ts`: resource registry and sidebar order.
- `src/routes.generated.tsx`: generated list/detail routes (`/<resource>` and `/<resource>/view/?id=<id>`) plus `STATIC_ROUTES`.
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

## Sites and deploy

- **Account site**: every database starts with one locked site (`isLocked: true`), named after the database. It serves the database's auth pages and is the origin its emails link to. It has no bucket; never upload app files to it or delete it.
- **App site**: `constructive app deploy` publishes this app to a separate site with its own bucket and hostname. It creates that site with `sitesProvisionStaticSite` on the first deploy and reuses it afterwards.
- **Repairing auth pages**: the generated `sitesEnsureAuthRoutes` mutation (input `siteId`) adds back the auth routes a site is missing and leaves existing ones alone. `platformSitesEnsureAuthRoutes` does the same for the platform's own sites. Both need permission to manage sites; call them through the generated SDK or CLI, never handwritten GraphQL.
- **`constructive app apply --spec @app-spec.json`** builds the app from an AppSpec: database, schema, sample rows (when an app owner is signed in), generated SDK and screens. It does not deploy.
- **`constructive app seed`** inserts only the AppSpec's sample rows, using the app owner sign-in from `constructive app login`. It skips tables that already have rows.

## Add AI chat or semantic search (agentic server)

When the user asks to "chat with our database", "add an AI chat", or add **semantic search / embeddings** to an app:

- **Chat UI shape:** Unless building a dedicated chat-first app, build a **compact floating popover pinned to the bottom-right corner** in `src/components/shell-overlay.tsx` (`fixed bottom-4 right-4 z-50`, about `w-[380px] h-[520px]`, responsive on narrow viewports) so it stays accessible on every signed-in screen without editing `app-shell.tsx` or the layouts.
- **Chat UI pieces:** Install `@constructive/ai` (`pnpm dlx shadcn@4.13.1 add @constructive/ai`) and compose `ChatContainer`, `Message`, `Markdown` and `PromptInput` instead of hand-building bubbles. Render every answer's citations with `Sources` / `Source` (one chip per source) or `ContextCards` (the quoted chunk).
- **Attachment uploads:** Let people attach files from the composer with `FileUpload` and show each staged file with `PromptInputAttachment` / `PromptInputAttachments` (uploading, ready, failed states plus a remove button), with drag-and-drop on the composer. Upload through the generated app's scoped storage path — `createFileField` from `@/lib/resources/file-storage` (it resolves the files table from storage `_meta`, signs the upload mutation, PUTs the bytes, and polls until storage confirms the file is readable). Only mark an attachment ready and send its `fileId` after that confirmation; keep pending uploads from sending, disable drop/send while a turn is in flight, surface failed uploads with their error, and never claim an unconfirmed file was read. `ragQuery` has no attachment/file argument yet: after confirmation read the file's extracted artifacts/chunks through the `_meta`-driven table models (`createStorageAttachmentQuery` / `loadStorageAttachmentContexts` from `@/lib/chat/storage-context`, using `@constructive-io/data` `loadMeta` + `buildListDocument` to find `*FilesArtifact` / `*FilesChunk` tables and their FK fields for tenant and platform separately — no hand-written GraphQL) and prepend them to the `ragQuery` `prompt` under a clearly labelled `[Attached file: name (mime, fileId: …)]` block with source/`artifactId` labels (`buildRagPrompt` in `@/lib/chat/attachments`). If no extracted text is ready, pass the file metadata with a note instead of inventing content, and label files with no extracted/local text or unused attachments as metadata-only (show attachments as used via `Sources` only when the `ragQuery` response returned sources and did not short-circuit; use `resolveAttachmentSources`). Bounded local text may be used only as fallback context for a confirmed text-like file whose extraction is not ready yet; failed uploads are never included and are marked as not included. Show the attachments actually used as `Sources` chips beside the answer's database sources, and keep file contents within the user's RLS/scope.
- **Document Q&A (`ragQuery`):** When `@sdk/app` exports `fetchRagQueryQuery`, one call embeds the question, searches the `@hasChunks` tables under RLS and returns a grounded `answer` with its `sources`; no `agent_module`, `/v1/threads` or hand-written GraphQL. `Providers` already mounts `<ConstructiveClientProvider client={db}>`, so `@sdk/app` hooks work in any client component with no setup. A chat turn is an event, so run it through `useMutation`:

```tsx
import { useMutation } from '@tanstack/react-query';
import { fetchRagQueryQuery } from '@sdk/app';

const ask = useMutation({
	mutationFn: (prompt: string) =>
		fetchRagQueryQuery({
			variables: { prompt, contextLimit: 5 },
			selection: {
				fields: {
					answer: true,
					sources: { select: { content: true, similarity: true, tableName: true, parentId: true, artifactId: true } },
				},
			},
		}),
});
// ask.data?.ragQuery -> { answer, sources }; show ask.error with describeError.
```

- **Citations:** `parentId` is the row the chunk came from, so link each chip to that record's page. `artifactId` is set when the chunk was extracted from an uploaded file; the file row's `artifact(kind)` field returns that extracted artifact. Drop `artifactId` from the selection if the generated `RagSourceSelect` type does not list it.
- **Semantic search & embeddings:** Prefer the generated hooks and typed SDK over raw `fetch`: use `use<Model>sQuery` with `where: { unifiedSearch }` or `where: { vectorEmbedding: { text } }`, and `useEmbedTextQuery` / `fetchEmbedTextQuery` when `graphile-llm` is active. Only call `POST ${embedUrl}` directly when raw client-side embedding vectors are explicitly required without `graphile-llm`. When using multi-turn threads or tables without `@hasChunks`, retrieve relevant rows first via the generated hooks / typed SDK and include that context in the message sent to the agentic server.
- **Agent module (multi-turn conversations):** Persist multi-turn conversations in `agent_thread` / `agent_message` (or `org_agent_thread` / `org_agent_message` on org-scoped blueprints) registered via `agent_module` on the database, and load existing threads and messages through the generated hooks (`useAgentThreadsQuery` / `useAgentMessagesQuery` or `useOrgAgentThreadsQuery` / `useOrgAgentMessagesQuery`) or `db`, never local-only state. If `/v1/threads` returns `404 Agent module not provisioned for this database`, surface that clearly instead of falling back to local state or direct provider calls.
- **Agentic server endpoint (`runtimeConfig.agenticEndpoint`):** Route all browser AI chat and embedding requests through `runtimeConfig.agenticEndpoint` (from `@/lib/runtime/config`, plain typed per-environment JSON — never hardcode domains) with `Authorization: Bearer ${TokenManager.read().token?.accessToken}`. Never call `api.anthropic.com`, `api.openai.com`, or `generativelanguage.googleapis.com` from the browser, and never render an API-key input.
- **Org vs personal billing context:** Read the active workspace with `useWorkspaceOrNull()` from `@/blocks/scope-access/workspace`:
  - When `orgId` is set, threads, RLS, quota checks, and Constructive inference/embedding billing attach to that organization; when `orgId` is `null`, they attach to the user's personal account.
  - Show the active billing context (`active.name` vs `Personal`) in the popover header, switch/reload threads when `orgId` changes, and surface HTTP `429` (`Token quota exceeded` / `Embedding quota exceeded`) as a clear billing/quota notice.

## Commands

- `pnpm dev`: Vite dev server
- `pnpm lint:types`: TypeScript check (`tsc --noEmit`)
- `pnpm codegen`: Regenerate typed auth + app GraphQL SDKs
- `pnpm gen:resources --meta .constructive/meta.json --spec .constructive/app-spec.json`: Regenerate resource configs, dashboard, and routes (`--emitter vite`)
- `pnpm build`: Production static build into `dist/` (with per-route `<route>/index.html` and `404.html` stubs for Constructive static site hosting)
