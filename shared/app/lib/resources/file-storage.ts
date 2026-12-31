import { resolveFilesTable, uploadBucket, uploadOwner } from '@constructive-io/data';

import type { FileFieldStorage, FileProjection } from '@/components/ui/resource-kit';

import { describeError } from '../graphql/errors.ts';
import { graphqlRequest } from '../graphql/request.ts';

export type FileBinding = {
	filesType?: string;
	bucketKey?: string;
	isPublic?: boolean;
	readOnly?: boolean;
	/** The row key that lists an image's rendered sizes, when the API serves them. */
	versionsField?: string;
	ownerId?: (context: Parameters<NonNullable<FileFieldStorage['upload']>>[1]) => unknown;
};

export type FileStorageEnvironment = {
	appEndpoint: string;
	storageEndpoint: string;
	/** The owner of an upload when the files table needs one and the record names none. */
	defaultOwner: () => string | null;
};

type StorageTable = {
	name: string;
	query: { all: string | null } | null;
	scope: { scope: string | null; keyColumn: string | null } | null;
	fields: { name: string }[] | null;
	storage: {
		isFilesTable: boolean;
		isBucketsTable: boolean;
		filesType: string;
		bucketsType: string | null;
		downloadUrlField: string | null;
		upload: { mutation: string; inputType: string; requiresOwnerId: boolean } | null;
	} | null;
};

type Ticket = {
	file: FileProjection;
	deduplicated: boolean;
	uploadUrl: string | null;
	uploadHeaders: Record<string, string> | null;
};

const STORAGE_META = `{
	_meta {
		tables {
			name
			query { all }
			scope { scope keyColumn }
			fields { name }
			storage { isFilesTable isBucketsTable filesType bucketsType downloadUrlField upload { mutation inputType requiresOwnerId } }
		}
	}
}`;

async function request<T>(endpoint: string, query: string, variables: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
	signal?.throwIfAborted();
	const result = await graphqlRequest<T>(endpoint, query, variables, { signal });
	signal?.throwIfAborted();
	if (!result.ok) throw new Error(describeError(result));
	return result.data;
}

type FilesTable = StorageTable & { query: { all: string }; storage: NonNullable<StorageTable['storage']> & { downloadUrlField: string } };

async function holdsBucket(endpoint: string, tables: StorageTable[], table: FilesTable, bucketKey: string): Promise<boolean> {
	const buckets = tables.find(({ storage }) => storage?.isBucketsTable && storage.bucketsType === table.storage.bucketsType)?.query?.all;
	if (!buckets) return false;
	const data = await request<{ buckets: { totalCount: number } }>(
		endpoint,
		`query StorageBucket($key: String!) { buckets: ${buckets}(where: { key: { equalTo: $key } }, first: 1) { totalCount } }`,
		{ key: bucketKey },
	);
	return data.buckets.totalCount > 0;
}

async function lookUpPlane(binding: FileBinding, { appEndpoint, storageEndpoint }: FileStorageEnvironment) {
	const unbound = !binding.filesType && !binding.bucketKey;
	const endpoints = binding.filesType ? [appEndpoint, storageEndpoint] : [storageEndpoint || appEndpoint];
	const metas = new Map<string, Promise<StorageTable[]>>();
	const tablesOf = (endpoint: string) => {
		let tables = metas.get(endpoint);
		if (!tables) {
			tables = request<{ _meta: { tables: StorageTable[] } }>(endpoint, STORAGE_META, {}).then((data) => data._meta.tables);
			metas.set(endpoint, tables);
		}
		return tables;
	};
	let reason = 'No file store is available.';
	for (const endpoint of new Set(endpoints.filter(Boolean))) {
		const tables = await tablesOf(endpoint);
		const resolution = await resolveFilesTable({
			binding,
			filesTables: tables.filter((table): table is FilesTable => Boolean(table.storage?.isFilesTable && table.query?.all && table.storage.downloadUrlField)),
			// The storage API may serve only storage tables; the app API also serves the platform's.
			tables: unbound ? (await Promise.all([...new Set([endpoint, appEndpoint].filter(Boolean))].map(tablesOf))).flat() : tables,
			holdsBucket: (table, bucketKey) => holdsBucket(endpoint, tables, table, bucketKey),
		});
		if (resolution.status === 'found') {
			const { query, storage } = resolution.table;
			return { endpoint, all: query.all, downloadUrlField: storage.downloadUrlField, upload: storage.upload };
		}
		reason = resolution.reason;
	}
	throw new Error(`Couldn’t find where to store this file. ${reason} Ask the app’s builder to check this field’s file storage.`);
}

type Plane = Awaited<ReturnType<typeof lookUpPlane>>;

// One lookup per binding, shared by every field and row. A failed lookup leaves the cache, and so
// does one a caller cancels its wait on, since it may have stalled.
const planes = new Map<string, Promise<Plane>>();

/** One caller's wait on the shared lookup: its signal ends only its own wait. */
function waitFor<T>(shared: Promise<T>, signal: AbortSignal): Promise<T> {
	return new Promise((resolve, reject) => {
		const abort = () => reject(signal.reason);
		signal.addEventListener('abort', abort, { once: true });
		shared.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
	});
}

async function findPlane(binding: FileBinding, environment: FileStorageEnvironment, signal: AbortSignal): Promise<Plane> {
	signal.throwIfAborted();
	const key = JSON.stringify([binding.filesType ?? null, binding.bucketKey ?? null, environment.appEndpoint, environment.storageEndpoint]);
	let plane = planes.get(key);
	if (!plane) {
		const started = lookUpPlane(binding, environment);
		started.catch(() => {
			if (planes.get(key) === started) planes.delete(key);
		});
		planes.set(key, started);
		plane = started;
	}
	try {
		return await waitFor(plane, signal);
	} catch (error) {
		if (signal.aborted && planes.get(key) === plane) planes.delete(key);
		throw error;
	}
}

async function downloadUrl(plane: Plane, file: FileProjection, signal: AbortSignal): Promise<string | null> {
	const { endpoint, all, downloadUrlField } = plane;
	const data = await request<{ files: { nodes: { url: string | null }[] } }>(
		endpoint,
		`query FileDownload($id: UUID!) {
			files: ${all}(where: { id: { equalTo: $id } }) { nodes { url: ${downloadUrlField} } }
		}`,
		{ id: file.id },
		signal,
	);
	return data.files.nodes[0]?.url ?? null;
}

// XMLHttpRequest, unlike fetch, reports how much of the body it has sent.
function putFile(url: string, file: File, headers: Record<string, string>, signal: AbortSignal, onProgress: (fraction: number) => void): Promise<void> {
	signal.throwIfAborted();
	return new Promise((resolve, reject) => {
		const xhr = new XMLHttpRequest();
		const abort = () => xhr.abort();
		const settle = (error?: unknown) => {
			signal.removeEventListener('abort', abort);
			if (error === undefined) resolve();
			else reject(error);
		};
		xhr.open('PUT', url);
		for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
		xhr.upload.onprogress = (event) => {
			if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total);
		};
		xhr.onload = () =>
			settle(xhr.status >= 200 && xhr.status < 300 ? undefined : new Error(`The file could not be uploaded (HTTP ${xhr.status}). Try again.`));
		xhr.onerror = () => settle(new Error('The file could not be uploaded: the connection to storage failed. Check your connection and try again.'));
		xhr.onabort = () => settle(signal.reason);
		signal.addEventListener('abort', abort, { once: true });
		xhr.send(file);
	});
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
	signal.throwIfAborted();
	return new Promise((resolve, reject) => {
		const abort = () => {
			clearTimeout(timer);
			reject(signal.reason);
		};
		const timer = setTimeout(() => {
			signal.removeEventListener('abort', abort);
			resolve();
		}, ms);
		signal.addEventListener('abort', abort, { once: true });
	});
}

export function createFileField(binding: FileBinding, environment: FileStorageEnvironment): FileFieldStorage {
	return {
		versionsField: binding.versionsField,
		resolveUrl: async (file, { signal }) => downloadUrl(await findPlane(binding, environment, signal), file, signal),
		upload: binding.readOnly ? undefined : async (file, context) => {
			const { signal } = context;
			const plane = await findPlane(binding, environment, signal);
			const operation = plane.upload;
			if (!operation) throw new Error('Uploads are not enabled for this field’s storage.');
			const ownerId = operation.requiresOwnerId ? uploadOwner(binding.ownerId?.(context), environment.defaultOwner()) : undefined;
			if (operation.requiresOwnerId && !ownerId) {
				throw new Error('This file needs an owner before it can be uploaded. Sign in again, then retry.');
			}
			const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
			const contentHash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
			const { mutation, inputType } = operation;
			const { ticket } = await request<{ ticket: Ticket }>(
				plane.endpoint,
				`mutation ResourceUpload($input: ${inputType}!) {
					ticket: ${mutation}(input: $input) { uploadUrl uploadHeaders deduplicated file }
				}`,
				{ input: {
					...uploadBucket(binding),
					ownerId,
					contentHash,
					contentType: file.type || 'application/octet-stream',
					size: file.size,
					filename: file.name,
				} },
				signal,
			);
			if (!ticket.file?.id || !ticket.file.key) throw new Error('Storage did not return a file reference.');
			if (!ticket.deduplicated) {
				if (!ticket.uploadUrl || !ticket.uploadHeaders) throw new Error('Storage did not return an upload ticket.');
				await putFile(ticket.uploadUrl, file, ticket.uploadHeaders, signal, context.onProgress);
			}
			// The storage worker confirms the PUT asynchronously. Don't save a record whose file isn't ready to read.
			for (let attempt = 0; attempt < 30; attempt++) {
				if (await downloadUrl(plane, ticket.file, signal)) return ticket.file;
				await wait(1000, signal);
			}
			throw new Error('Storage did not confirm the upload. Try again.');
		},
	};
}
