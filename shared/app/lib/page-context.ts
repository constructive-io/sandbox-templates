// Browser Page Context helper: scans the current document for `data-page-context-*`
// pointers and appends them to chat prompts as untrusted, delimited JSON.
//
// Import from `@/lib/page-context` in the generated app. The pure logic lives in
// page-context-core.ts so node tests can inject a scanner without the dependency.

import { scanPageContext, type PageContextSnapshot } from '@constructive-io/data/page-context';

import {
	buildPageContextPrompt as withSnapshot,
	buildRagPrompt as withSnapshotForRag,
	capturePageContext,
	type PageContextScanner,
} from './page-context-core';

export {
	PAGE_CONTEXT_NOTE,
	PAGE_CONTEXT_TAG,
	appendPageContext,
	capturePageContext,
	isEmptyPageContext,
	type PageContextScanner,
} from './page-context-core';

/** Scans the current document; null when there is no DOM or the scan fails. */
export function scanCurrentPage(
	root?: ParentNode,
	scanner: PageContextScanner = (node) => scanPageContext(node),
): PageContextSnapshot | null {
	const boundary = root ?? (typeof document === 'undefined' ? undefined : document);
	return capturePageContext(scanner, boundary);
}

/** `prompt` with the live page's snapshot for a `ragQuery` request (unchanged when snapshot is empty). */
export function buildPageContextPrompt(prompt: string, snapshot: PageContextSnapshot | null = scanCurrentPage()): string {
	return withSnapshot(prompt, snapshot);
}

/** `prompt` with the live page's snapshot for a `/v1/threads` message content. */
export function buildRagPrompt(prompt: string, snapshot: PageContextSnapshot | null = scanCurrentPage()): string {
	return withSnapshotForRag(prompt, snapshot);
}
