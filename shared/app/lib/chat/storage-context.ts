// Dynamic storage reads for chat attachments, built from the storage API's
// `_meta` through @constructive-io/data table models. No hand-written GraphQL
// documents live here: loadMeta / buildListDocument emit every document from
// `_meta` plus schema introspection, and the template's session request runs it.

import {
	buildListDocument,
	createTableModelResolver,
	loadMeta,
	metaTablesOf,
	type GraphQLExecutor,
	type ListDocument,
	type MetaTable,
	type TableModel,
	type TableModelResolver,
} from '@constructive-io/data';

import { RequestFailure } from '../graphql/errors.ts';
import { graphqlRequest } from '../graphql/request.ts';
import {
	classifyAttachmentTables,
	loadAttachmentContexts,
	type AttachmentContext,
	type AttachmentStorageQuery,
	type AttachmentStorageRows,
	type AttachmentTableRef,
	type StoredArtifact,
	type StoredChunk,
} from './attachments.ts';

const ARTIFACT_COLUMNS = ['id', 'kind', 'name', 'status', 'content', 'error'] as const;
const CHUNK_COLUMNS = ['id', 'chunkIndex', 'artifactId', 'content'] as const;
const ARTIFACT_LIMIT = 50;
const CHUNK_LIMIT = 200;

function createExecutor(endpoint: string): GraphQLExecutor {
	return async <T>(document: string, variables?: Record<string, unknown>): Promise<T> => {
		const result = await graphqlRequest<T>(endpoint, document, variables);
		if (!result.ok) throw new RequestFailure(result.errors ?? []);
		return result.data as T;
	};
}

type StorageSource = {
	execute: GraphQLExecutor;
	resolver: TableModelResolver;
	tables: readonly MetaTable[];
	tenantRefs: AttachmentTableRef[];
	platformRefs: AttachmentTableRef[];
};

const sources = new Map<string, Promise<StorageSource>>();

async function storageSource(endpoint: string): Promise<StorageSource> {
	let pending = sources.get(endpoint);
	if (!pending) {
		pending = (async () => {
			const execute = createExecutor(endpoint);
			const loaded = await loadMeta(execute);
			const tables = metaTablesOf(loaded.meta);
			const refs = classifyAttachmentTables(tables);
			return {
				execute,
				resolver: createTableModelResolver(loaded.meta),
				tables,
				tenantRefs: refs.filter((ref) => !ref.platform),
				platformRefs: refs.filter((ref) => ref.platform),
			};
		})();
		sources.set(endpoint, pending);
		pending.catch(() => {
			if (sources.get(endpoint) === pending) sources.delete(endpoint);
		});
	}
	return pending;
}

/** Clears cached `_meta` models (tests and schema changes). */
export function clearStorageContextCache(): void {
	sources.clear();
}

function asString(value: unknown): string | null {
	return typeof value === 'string' ? value : null;
}

function asNumber(value: unknown): number | null {
	return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function readableColumns(model: TableModel, wanted: readonly string[]): string[] {
	const readable = new Set(model.columns.filter((column) => column.readable).map((column) => column.name));
	return wanted.filter((name) => readable.has(name));
}

function buildTableList(
	model: TableModel,
	ref: AttachmentTableRef,
	fileId: string,
): ListDocument {
	const wanted = ref.kind === 'artifact' ? ARTIFACT_COLUMNS : CHUNK_COLUMNS;
	const columns = readableColumns(model, wanted);
	if (columns.length === 0) {
		throw new Error(`No readable attachment columns (${wanted.join(', ')})`);
	}
	const fkColumn = model.columns.find((column) => column.name === ref.fkField);
	if (!fkColumn || !fkColumn.filter?.operators.some((operator) => operator.name === 'equalTo')) {
		throw new Error(`Cannot filter ${model.name}.${ref.fkField} by equalTo`);
	}
	const first = ref.kind === 'artifact' ? ARTIFACT_LIMIT : CHUNK_LIMIT;
	const orderBy: Array<{ field: string; direction: 'asc' | 'desc' }> = [];
	if (ref.kind === 'chunk') {
		const indexColumn = model.columns.find((column) => column.name === 'chunkIndex');
		if (indexColumn?.sort) orderBy.push({ field: 'chunkIndex', direction: 'asc' });
	}
	if (orderBy.length === 0) {
		for (const key of model.primaryKey.slice(0, 1)) {
			const keyColumn = model.columns.find((column) => column.name === key);
			if (keyColumn?.sort) orderBy.push({ field: key, direction: 'asc' });
		}
	}
	return buildListDocument(model, {
		columns,
		where: { [ref.fkField]: { equalTo: fileId } },
		first,
		totalCount: true,
		pageInfo: false,
		...(orderBy.length ? { orderBy } : {}),
	});
}

async function loadRowsFor(
	source: StorageSource,
	refs: readonly AttachmentTableRef[],
	fileId: string,
	family: 'tenant' | 'platform',
): Promise<AttachmentStorageRows> {
	const artifacts: StoredArtifact[] = [];
	const chunks: StoredChunk[] = [];
	const errors: string[] = [];
	let truncated = false;
	if (refs.length === 0) return { artifacts, chunks };
	await Promise.all(
		refs.map(async (ref) => {
			try {
				const model = await source.resolver.resolve(source.execute, ref.tableName);
				const document = buildTableList(model, ref, fileId);
				const data = await source.execute<unknown>(document.source, document.variables);
				const result = document.read(data);
				const limit = ref.kind === 'artifact' ? ARTIFACT_LIMIT : CHUNK_LIMIT;
				if ((result.totalCount !== null && result.totalCount > result.rows.length) || result.rows.length >= limit) {
					truncated = true;
				}
				for (const row of result.rows) {
					if (ref.kind === 'artifact') {
						artifacts.push({
							id: asString(row.id) ?? '',
							kind: asString(row.kind),
							name: asString(row.name),
							status: asString(row.status),
							content: asString(row.content),
							error: asString(row.error),
						});
					} else {
						chunks.push({
							id: asString(row.id) ?? '',
							chunkIndex: asNumber(row.chunkIndex),
							artifactId: asString(row.artifactId),
							content: asString(row.content),
						});
					}
				}
			} catch (error) {
				errors.push(`${ref.tableName}: ${error instanceof Error ? error.message : String(error)}`);
			}
		}),
	);
	chunks.sort((a, b) => (a.chunkIndex ?? 0) - (b.chunkIndex ?? 0));
	return {
		artifacts,
		chunks,
		...(errors.length ? { errors } : {}),
		...(truncated ? { truncated } : {}),
	};
}

/** A `_meta`-driven storage query for one endpoint (tenant and platform families). */
export function createStorageAttachmentQuery(storageEndpoint: string): AttachmentStorageQuery {
	return {
		async listTenant(fileId) {
			const source = await storageSource(storageEndpoint);
			return loadRowsFor(source, source.tenantRefs, fileId, 'tenant');
		},
		async listPlatform(fileId) {
			const source = await storageSource(storageEndpoint);
			return loadRowsFor(source, source.platformRefs, fileId, 'platform');
		},
	};
}

/** Loads artifacts/chunks for uploaded chat files from the app's storage API. */
export function loadStorageAttachmentContexts(options: {
	storageEndpoint: string;
	fileIds: readonly string[];
	maxChars?: number;
}): Promise<Map<string, Omit<AttachmentContext, 'name' | 'fileId'>>> {
	if (!options.storageEndpoint) {
		const contexts = new Map<string, Omit<AttachmentContext, 'name' | 'fileId'>>();
		for (const fileId of [...new Set(options.fileIds.filter(Boolean))]) {
			contexts.set(fileId, {
				text: '',
				source: 'none',
				note: 'Storage is not configured for this app, so the attachment content could not be read.',
			});
		}
		return Promise.resolve(contexts);
	}
	return loadAttachmentContexts({
		fileIds: options.fileIds,
		query: createStorageAttachmentQuery(options.storageEndpoint),
		...(options.maxChars ? { maxChars: options.maxChars } : {}),
	});
}
