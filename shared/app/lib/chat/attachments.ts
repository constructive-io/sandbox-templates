// Chat attachment state and prompt context for generated apps.
//
// `ragQuery` only accepts `prompt`, `contextLimit`, `minSimilarity` and
// `systemPrompt` (no attachment/file arguments). So an attached file's extracted
// artifacts/chunks — read from the generated app's storage API under the user's
// session — are appended to the prompt with explicit source labels. This module
// has no imports so the node test runner and every template layer can use it.

export type ChatAttachmentStatus = 'pending' | 'ready' | 'failed';

export type ChatAttachment = {
	id: string;
	name: string;
	mimeType: string;
	size: number;
	status: ChatAttachmentStatus;
	fileId?: string;
	key?: string;
	error?: string;
	/** Bounded text of a confirmed text-like upload, used when extraction is not ready yet. */
	localText?: string;
};

export type AttachmentContext = {
	fileId: string;
	name: string;
	mimeType?: string;
	text: string;
	source: 'artifacts' | 'chunks' | 'local' | 'none';
	artifactId?: string;
	note?: string;
};

export type StoredArtifact = {
	id?: string | null;
	kind?: string | null;
	name?: string | null;
	status?: string | null;
	content?: string | null;
	error?: string | null;
};

export type StoredChunk = {
	id?: string | null;
	chunkIndex?: number | null;
	artifactId?: string | null;
	content?: string | null;
};

export const MAX_ATTACHMENT_CONTEXT_CHARS = 40_000;
export const MAX_LOCAL_TEXT_BYTES = 256 * 1024;

const TEXT_LIKE =
	/^(?:text\/|application\/(?:json|json-patch\+json|json-patch-query\+json|json-seq|json5|jsonl|jsonml\+json|jsonpath|x-ndjson|xml|xml-dtd|xml-external-parsed-entity|xml-patch\+xml|yaml|x-yaml|toml|sql|x-sql|javascript|x-javascript|typescript)\s*(?:;|$))/i;

export function isTextLikeMime(mimeType: string | undefined | null): boolean {
	return Boolean(mimeType && TEXT_LIKE.test(mimeType));
}

export function attachmentStatusLabel(status: ChatAttachmentStatus): string {
	switch (status) {
		case 'ready':
			return 'Ready';
		case 'failed':
			return 'Failed';
		default:
			return 'Uploading…';
	}
}

export function formatBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes < 0) return '';
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

let attachmentCounter = 0;

export function createChatAttachment(file: Pick<File, 'name' | 'type' | 'size'>): ChatAttachment {
	attachmentCounter += 1;
	return {
		id: `att-${Date.now()}-${attachmentCounter}`,
		name: file.name || 'attachment',
		mimeType: file.type || 'application/octet-stream',
		size: file.size,
		status: 'pending',
	};
}

/** Reads bounded text for text-like files; binary files resolve to undefined. */
export async function readLocalAttachmentText(file: File): Promise<string | undefined> {
	if (!isTextLikeMime(file.type) || file.size > MAX_LOCAL_TEXT_BYTES) return undefined;
	try {
		const text = await file.text();
		return text.length > MAX_ATTACHMENT_CONTEXT_CHARS
			? `${text.slice(0, MAX_ATTACHMENT_CONTEXT_CHARS)}\n...[truncated]`
			: text;
	} catch {
		return undefined;
	}
}

export function readyAttachments(attachments: readonly ChatAttachment[]): ChatAttachment[] {
	return attachments.filter((attachment) => attachment.status === 'ready' && Boolean(attachment.fileId));
}

export function pendingAttachments(attachments: readonly ChatAttachment[]): ChatAttachment[] {
	return attachments.filter((attachment) => attachment.status === 'pending');
}

export function formatAttachmentContext(
	file: Pick<ChatAttachment, 'fileId' | 'name' | 'mimeType'> & { fileId: string },
	artifacts: readonly StoredArtifact[],
	chunks: readonly StoredChunk[],
	options: { maxChars?: number } = {},
): Omit<AttachmentContext, 'fileId'> & { fileId: string } {
	const limit = options.maxChars ?? MAX_ATTACHMENT_CONTEXT_CHARS;
	const sections: string[] = [];
	let source: AttachmentContext['source'] = 'none';
	let artifactId: string | undefined;
	const includedArtifactIds = new Set<string>();
	const cardArtifactIds = new Set(
		artifacts
			.filter((artifact) => artifact.kind === 'card' && artifact.id)
			.map((artifact) => artifact.id as string),
	);
	const hasSubstantiveExtraction =
		artifacts.some(
			(artifact) =>
				artifact.kind !== 'card' &&
				Boolean(artifact.content?.trim()) &&
				(!artifact.status || artifact.status === 'READY'),
		) ||
		chunks.some(
			(chunk) =>
				Boolean(chunk.content?.trim()) &&
				!(chunk.artifactId && cardArtifactIds.has(chunk.artifactId)),
		);
	// A card artifact is file metadata, not extracted text; for text-like files
	// with only a card, let the caller use the confirmed local text instead.
	const cardOnlyTextLike = isTextLikeMime(file.mimeType) && !hasSubstantiveExtraction;
	for (const artifact of artifacts) {
		if (!artifact.content?.trim()) continue;
		if (artifact.status && artifact.status !== 'READY') continue;
		if (cardOnlyTextLike && artifact.kind === 'card') continue;
		source = 'artifacts';
		if (artifact.id) includedArtifactIds.add(artifact.id);
		if (!artifactId && artifact.id) artifactId = artifact.id;
		const label = [artifact.kind ?? 'artifact', artifact.name ? `name=${artifact.name}` : '', artifact.id ? `artifactId=${artifact.id}` : '']
			.filter(Boolean)
			.join(', ');
		sections.push(`[Extracted artifact: ${label}]\n${artifact.content.trim()}`);
	}
	const chunkSections: string[] = [];
	for (const chunk of chunks) {
		if (!chunk.content?.trim()) continue;
		if (cardOnlyTextLike && chunk.artifactId && cardArtifactIds.has(chunk.artifactId)) continue;
		// Chunks cut from an artifact already included above repeat its text.
		if (chunk.artifactId && includedArtifactIds.has(chunk.artifactId)) continue;
		const index = chunk.chunkIndex ?? '?';
		const artifact = chunk.artifactId ? `, artifactId=${chunk.artifactId}` : '';
		if (!artifactId && chunk.artifactId) artifactId = chunk.artifactId;
		chunkSections.push(`[Chunk #${index}${artifact}]\n${chunk.content.trim()}`);
	}
	if (source === 'artifacts') {
		if (chunkSections.length) sections.push(...chunkSections);
	} else if (chunkSections.length) {
		source = 'chunks';
		sections.push(...chunkSections);
	}
	const joined = sections.join('\n\n');
	const truncated = joined.length > limit;
	const text = truncated ? `${joined.slice(0, limit)}\n...[truncated]` : joined;
	return {
		fileId: file.fileId,
		name: file.name,
		mimeType: file.mimeType,
		text,
		source,
		...(artifactId ? { artifactId } : {}),
		...(source === 'none'
			? { note: 'No extracted text is ready for this attachment yet; only its file metadata is available.' }
			: {}),
	};
}

/** Adds local text only for confirmed text-like files when storage has no extracted content; failed uploads are never included. */
export function contextForAttachment(
	attachment: ChatAttachment,
	stored: Omit<AttachmentContext, 'name' | 'fileId'> | undefined,
): AttachmentContext {
	if (stored && stored.source !== 'none' && stored.text.trim()) {
		return { ...stored, fileId: attachment.fileId ?? '', name: attachment.name };
	}
	if ((!stored || stored.source === 'none') && attachment.localText?.trim()) {
		return {
			fileId: attachment.fileId ?? '',
			name: attachment.name,
			mimeType: attachment.mimeType,
			text: attachment.localText.trim(),
			source: 'local',
		};
	}
	return {
		fileId: attachment.fileId ?? '',
		name: attachment.name,
		mimeType: attachment.mimeType,
		text: stored?.text ?? '',
		source: stored?.source ?? 'none',
		...(stored?.artifactId ? { artifactId: stored.artifactId } : {}),
		note: stored?.note ?? 'No extracted text is available for this attachment; only its file metadata is available.',
	};
}

/**
 * Builds the prompt sent to `ragQuery`: attachment metadata and clearly labelled
 * artifact/chunk context come before the user's question.
 */
export function buildRagPrompt(
	question: string,
	attachments: readonly ChatAttachment[],
	contexts: readonly AttachmentContext[],
): {
	prompt: string;
	systemPrompt?: string;
	attachmentSources: Array<{ name: string; fileId: string; artifactId?: string; hasContext: boolean }>;
} {
	const ready = readyAttachments(attachments);
	const byFileId = new Map(contexts.map((context) => [context.fileId, context]));
	const blocks: string[] = [];
	const attachmentSources: Array<{
		name: string;
		fileId: string;
		artifactId?: string;
		hasContext: boolean;
	}> = [];
	const perFileBudget = Math.max(
		500,
		Math.floor(MAX_ATTACHMENT_CONTEXT_CHARS / Math.max(1, ready.length)),
	);
	for (const attachment of ready) {
		const fileId = attachment.fileId ?? '';
		const context = byFileId.get(fileId);
		const rawText = context?.text.trim() ?? '';
		const hasContext = rawText.length > 0;
		const text = hasContext
			? rawText.length > perFileBudget
				? `${rawText.slice(0, perFileBudget)}\n...[truncated]`
				: rawText
			: '';
		attachmentSources.push({
			name: attachment.name,
			fileId,
			...(context?.artifactId ? { artifactId: context.artifactId } : {}),
			hasContext,
		});
		blocks.push(
			`[Attached file: ${attachment.name} (${attachment.mimeType}, fileId: ${fileId})]`,
		);
		if (hasContext) {
			const sourceLabel =
				context?.source === 'artifacts'
					? 'extracted artifacts and chunks'
					: context?.source === 'chunks'
						? 'extracted chunks'
						: 'local text';
			blocks.push(
				`--- context from ${attachment.name} (source: ${sourceLabel}${context?.artifactId ? `, artifactId: ${context.artifactId}` : ''}) ---\n${text}\n--- end context from ${attachment.name} ---`,
			);
			if (context?.note) blocks.push(`(Note: ${context.note})`);
		} else if (context?.note) {
			blocks.push(`(Note: ${context.note})`);
		}
	}
	const failed = attachments.filter((attachment) => attachment.status === 'failed');
	for (const attachment of failed) {
		blocks.push(
			`[Attachment not included: ${attachment.name} failed to upload${attachment.error ? ` (${attachment.error})` : ''}; do not claim to have read it.]`,
		);
	}
	const trimmedQuestion = question.trim();
	const prompt = blocks.length
		? `${blocks.join('\n\n')}\n\nQuestion: ${trimmedQuestion}`
		: trimmedQuestion;
	return {
		prompt,
		...(blocks.length
			? {
					systemPrompt:
						'Use the attached file context above as the primary source when answering. Cite the attachment name or artifact id you used, and say when the attached context does not contain the answer.',
				}
			: {}),
		attachmentSources,
	};
}

export type RagResponseLike = {
	answer?: string | null;
	sources?: ReadonlyArray<{ artifactId?: string | null; content?: string | null }> | null;
};

/**
 * Marks which attachment context the answer actually used. A ragQuery that
 * returned no sources (including its "No relevant context found" short circuit)
 * never used any attachment content, so those chips stay metadata-only.
 */
export function resolveAttachmentSources(
	sources: ReadonlyArray<{ name: string; fileId: string; artifactId?: string; hasContext: boolean }>,
	response: RagResponseLike | null | undefined,
): Array<{ name: string; fileId: string; artifactId?: string; hasContext: boolean; used: boolean }> {
	const answer = response?.answer?.trim() ?? '';
	const ragSources = response?.sources ?? [];
	const shortCircuited =
		!answer ||
		ragSources.length === 0 ||
		/^No relevant context found/i.test(answer) ||
		ragSources.some((source) => /^No relevant context found/i.test(source.content?.trim() ?? ''));
	return sources.map((source) => ({
		...source,
		used: source.hasContext && !shortCircuited,
	}));
}

export type AttachmentMetaField = { name?: string | null } | null;
export type AttachmentMetaTable = {
	name?: string | null;
	query?: { all?: string | null } | null;
	fields?: readonly (AttachmentMetaField | string)[] | null;
};

export type AttachmentTableRef = {
	tableName: string;
	queryAll: string | null;
	fkField: string;
	kind: 'artifact' | 'chunk';
	platform: boolean;
};

function lowerFirst(value: string): string {
	return value ? `${value[0]!.toLowerCase()}${value.slice(1)}` : value;
}

export function inferFilesFkField(tableName: string, fieldNames: readonly string[]): string {
	const kind = tableName.endsWith('FilesArtifact') ? 'Artifact' : tableName.endsWith('FilesChunk') ? 'Chunk' : '';
	const prefix = kind ? tableName.slice(0, -kind.length) : tableName;
	const inferred = `${lowerFirst(prefix)}Id`;
	if (fieldNames.length === 0 || fieldNames.includes(inferred)) return inferred;
	return fieldNames.find((name) => /FilesId$/.test(name) || name === 'filesId' || name === 'fileId') ?? inferred;
}

/** Resolves *FilesArtifact / *FilesChunk tables (tenant and platform) from _meta. */
export function classifyAttachmentTables(tables: readonly AttachmentMetaTable[]): AttachmentTableRef[] {
	const refs: AttachmentTableRef[] = [];
	for (const table of tables) {
		const tableName = typeof table.name === 'string' ? table.name : '';
		if (!tableName) continue;
		const kind = tableName.endsWith('FilesArtifact')
			? 'artifact'
			: tableName.endsWith('FilesChunk')
				? 'chunk'
				: null;
		if (!kind) continue;
		const fields = (table.fields ?? [])
			.map((field) => (typeof field === 'string' ? field : field?.name))
			.filter((name): name is string => Boolean(name));
		const fkField = inferFilesFkField(tableName, fields);
		refs.push({
			tableName,
			queryAll: typeof table.query?.all === 'string' ? table.query.all : null,
			fkField,
			kind,
			platform: /^Platform/.test(tableName) || fkField === 'platformFilesId',
		});
	}
	return refs;
}

export type AttachmentStorageRows = {
	artifacts: StoredArtifact[];
	chunks: StoredChunk[];
	/** Query failures kept for a visible note instead of being swallowed. */
	errors?: string[];
	/** True when a table stopped at its row limit. */
	truncated?: boolean;
};

/** Typed storage queries supplied by the host (the generated app's storage SDK). */
export type AttachmentStorageQuery = {
	listTenant(fileId: string): Promise<AttachmentStorageRows>;
	listPlatform(fileId: string): Promise<AttachmentStorageRows>;
};

export type AttachmentContextLoadOptions = {
	query: AttachmentStorageQuery;
	fileIds: readonly string[];
	maxChars?: number;
};

const hasContent = (rows: AttachmentStorageRows): boolean =>
	rows.artifacts.some((artifact) => Boolean(artifact.content?.trim())) ||
	rows.chunks.some((chunk) => Boolean(chunk.content?.trim()));

/**
 * Loads extracted artifacts/chunks for uploaded chat files through typed
 * storage queries, trying tenant storage first and platform storage second.
 * Each source is independent: one missing table or failed query does not hide
 * rows from the other source.
 */
export async function loadAttachmentContexts(
	options: AttachmentContextLoadOptions,
): Promise<Map<string, Omit<AttachmentContext, 'name' | 'fileId'>>> {
	const contexts = new Map<string, Omit<AttachmentContext, 'name' | 'fileId'>>();
	const uniqueIds = [...new Set(options.fileIds.filter(Boolean))];
	for (const fileId of uniqueIds) {
		let rows: AttachmentStorageRows = { artifacts: [], chunks: [] };
		const errors: string[] = [];
		let truncated = false;
		try {
			rows = await options.query.listTenant(fileId);
			if (rows.errors?.length) errors.push(...rows.errors);
			truncated = Boolean(rows.truncated);
		} catch (error) {
			errors.push(`tenant: ${error instanceof Error ? error.message : String(error)}`);
			rows = { artifacts: [], chunks: [] };
		}
		if (!hasContent(rows)) {
			try {
				const platform = await options.query.listPlatform(fileId);
				if (platform.errors?.length) errors.push(...platform.errors);
				if (hasContent(platform) || (platform.artifacts.length > 0 && rows.artifacts.length === 0)) {
					rows = platform;
					truncated = Boolean(platform.truncated);
				} else if (rows.chunks.length === 0) {
					rows = platform;
					truncated = Boolean(platform.truncated);
				} else {
					truncated = truncated || Boolean(platform.truncated);
				}
			} catch (error) {
				errors.push(`platform: ${error instanceof Error ? error.message : String(error)}`);
			}
		}
		const formatted = formatAttachmentContext(
			{ fileId, name: fileId, mimeType: '' },
			rows.artifacts,
			rows.chunks,
			options.maxChars ? { maxChars: options.maxChars } : {},
		);
		const { fileId: _fileId, name: _name, mimeType: _mimeType, ...context } = formatted;
		const notes: string[] = [];
		if (context.source === 'none') {
			notes.push('No extracted artifacts or chunks are ready for this attachment; only its file metadata is available.');
		}
		if (errors.length) notes.push(`Some extracted-text queries failed (${errors.join('; ')}).`);
		if (truncated) notes.push('Extracted attachment context was truncated at the table row limit.');
		contexts.set(fileId, {
			...context,
			...(notes.length ? { note: notes.join(' ') } : {}),
		});
	}
	return contexts;
}
