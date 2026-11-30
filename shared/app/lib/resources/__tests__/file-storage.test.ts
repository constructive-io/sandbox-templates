import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';

import { createFileField } from '../file-storage.ts';

type Request = { endpoint: string; query: string; variables: Record<string, unknown> };

const FILES_TABLE = {
	name: 'OrgFile',
	query: { all: 'orgFiles' },
	storage: {
		isFilesTable: true,
		filesType: 'OrgFile',
		downloadUrlField: 'downloadUrl',
		upload: { mutation: 'uploadOrgFile', inputType: 'UploadOrgFileInput', requiresOwnerId: false },
	},
};

/** Answers the storage `_meta` query, the download query and the upload ticket; records every request. */
function serve(
	tables: unknown[] | ((endpoint: string) => unknown[]) = [FILES_TABLE],
	ticket: unknown = { file: { id: 'f-new', key: 'k-new' }, deduplicated: true, uploadUrl: null, uploadHeaders: null },
) {
	const requests: Request[] = [];
	mock.method(globalThis, 'fetch', async (endpoint: string, init: RequestInit) => {
		const { query, variables } = JSON.parse(String(init.body)) as { query: string; variables: Record<string, unknown> };
		requests.push({ endpoint, query, variables });
		if (query.includes('_meta')) return Response.json({ data: { _meta: { tables: typeof tables === 'function' ? tables(endpoint) : tables } } });
		if (query.includes('FileDownload')) return Response.json({ data: { files: { nodes: [{ url: `https://files.test/${variables.id}` }] } } });
		return Response.json({ data: { ticket } });
	});
	return requests;
}

/** A database with several files tables, each with its buckets table; `bucketKeys` are the keys each buckets table holds. */
function serveStores(bucketKeys: Record<string, string[]>) {
	const tables = Object.keys(bucketKeys).flatMap((store) => [
		{ name: `${store}File`, query: { all: `${store}Files` }, storage: { isFilesTable: true, isBucketsTable: false, filesType: `${store}File`, bucketsType: `${store}Bucket`, downloadUrlField: 'downloadUrl', upload: null } },
		{ name: `${store}Bucket`, query: { all: `${store}Buckets` }, storage: { isFilesTable: false, isBucketsTable: true, filesType: `${store}File`, bucketsType: `${store}Bucket`, downloadUrlField: null, upload: null } },
	]);
	const requests: Request[] = [];
	mock.method(globalThis, 'fetch', async (endpoint: string, init: RequestInit) => {
		const { query, variables } = JSON.parse(String(init.body)) as { query: string; variables: Record<string, unknown> };
		requests.push({ endpoint, query, variables });
		if (query.includes('_meta')) return Response.json({ data: { _meta: { tables } } });
		const store = Object.keys(bucketKeys).find((name) => query.includes(`${name}Buckets(`));
		if (store) return Response.json({ data: { buckets: { totalCount: bucketKeys[store]!.includes(String(variables.key)) ? 1 : 0 } } });
		const files = Object.keys(bucketKeys).find((name) => query.includes(`${name}Files(`));
		return Response.json({ data: { files: { nodes: [{ url: `https://files.test/${files}/${variables.id}` }] } } });
	});
	return requests;
}

const metaQueries = (requests: Request[]) => requests.filter((request) => request.query.includes('_meta')).length;
const context = { row: {}, signal: new AbortController().signal };

afterEach(() => mock.restoreAll());

describe('createFileField', () => {
	it('looks the storage up once for a list of files', async () => {
		const requests = serve();
		const field = createFileField({ filesType: 'OrgFile' }, { appEndpoint: 'http://api-list.test/graphql', storageEndpoint: '', defaultOwner: () => null });

		const urls = await Promise.all(Array.from({ length: 5 }, (_, i) => field.resolveUrl({ id: `f${i}`, key: `k${i}` }, context)));

		assert.deepEqual(urls, [0, 1, 2, 3, 4].map((i) => `https://files.test/f${i}`));
		assert.equal(metaQueries(requests), 1);
		assert.equal(requests.length, 6);
	});

	it("finds the files table by the field's bucket when several files tables exist and the field names none", async () => {
		serveStores({ s1: ['avatars'], s2: ['images', 'attachments'], s3: [], s4: ['documents'] });
		const field = createFileField({ bucketKey: 'images' }, { appEndpoint: 'http://api-buckets.test/graphql', storageEndpoint: '', defaultOwner: () => null });

		assert.equal(await field.resolveUrl({ id: 'f1', key: 'k1' }, context), 'https://files.test/s2/f1');
	});

	it('starts a fresh lookup after a cancelled wait on a stalled one, and other waiters keep theirs', { timeout: 2000 }, async () => {
		let release = () => {};
		let metas = 0;
		mock.method(globalThis, 'fetch', async (_endpoint: string, init: RequestInit) => {
			const { query, variables } = JSON.parse(String(init.body)) as { query: string; variables: Record<string, unknown> };
			if (query.includes('_meta') && ++metas === 1) await new Promise<void>((resolve) => { release = resolve; });
			if (query.includes('_meta')) return Response.json({ data: { _meta: { tables: [FILES_TABLE] } } });
			return Response.json({ data: { files: { nodes: [{ url: `https://files.test/${variables.id}` }] } } });
		});
		const field = createFileField({ filesType: 'OrgFile' }, { appEndpoint: 'http://api-evict.test/graphql', storageEndpoint: '', defaultOwner: () => null });
		const controller = new AbortController();

		const cancelled = field.resolveUrl({ id: 'f1', key: 'k1' }, { row: {}, signal: controller.signal });
		const other = field.resolveUrl({ id: 'f2', key: 'k2' }, context);
		controller.abort();
		await assert.rejects(cancelled);

		assert.equal(await field.resolveUrl({ id: 'f3', key: 'k3' }, context), 'https://files.test/f3');
		release();
		assert.equal(await other, 'https://files.test/f2');
	});

	it("uploads an unbound column into the app's own files table, not the platform's or an owner's", async () => {
		const store = (name: string, extra: { requiresOwnerId?: boolean; fields?: string[] } = {}) => ({
			name: `${name}File`,
			query: { all: `${name}Files` },
			scope: null,
			fields: ['id', 'key', ...(extra.fields ?? [])].map((field) => ({ name: field })),
			storage: {
				isFilesTable: true,
				isBucketsTable: false,
				filesType: `${name}File`,
				bucketsType: `${name}Bucket`,
				downloadUrlField: 'downloadUrl',
				upload: { mutation: `upload${name}File`, inputType: `Upload${name}FileInput`, requiresOwnerId: extra.requiresOwnerId ?? false },
			},
		});
		// A platform table (a site's pages) says which key column marks the platform's own rows.
		const sitePages = { name: 'SitePage', query: { all: 'sitePages' }, scope: { scope: 'database', keyColumn: 'databaseId' }, fields: [{ name: 'databaseId' }], storage: null };
		// The storage API serves only the storage tables; the app API also serves the platform's.
		const stores = [store('s1', { fields: ['databaseId'] }), store('s2'), store('s3', { requiresOwnerId: true, fields: ['ownerId'] })];
		const requests = serve((endpoint) => (endpoint.includes('storage') ? stores : [sitePages, ...stores]));
		const field = createFileField({}, { appEndpoint: 'http://api-unbound.test/graphql', storageEndpoint: 'http://storage-unbound.test/graphql', defaultOwner: () => null });

		const ticket = await field.upload!(new File(['%PDF'], 'manual.pdf', { type: 'application/pdf' }), { values: {}, record: null, signal: context.signal, onProgress() {} });

		assert.deepEqual(ticket, { id: 'f-new', key: 'k-new' });
		assert.match(requests.find((request) => request.query.includes('ResourceUpload'))?.query ?? '', /uploads2File\(/);
	});

	it('reports the upload progress and stops the upload on cancel', async () => {
		const sent: { url: string; headers: Record<string, string>; aborted: boolean }[] = [];
		let stall = false;
		class FakeXhr {
			upload: { onprogress: ((event: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null };
			onload: (() => void) | null = null;
			onerror: (() => void) | null = null;
			onabort: (() => void) | null = null;
			status = 0;
			private request = { url: '', headers: {} as Record<string, string>, aborted: false };
			open(_method: string, url: string) { this.request.url = url; }
			setRequestHeader(name: string, value: string) { this.request.headers[name] = value; }
			send() {
				sent.push(this.request);
				if (stall) return;
				queueMicrotask(() => {
					this.upload.onprogress?.({ lengthComputable: true, loaded: 2, total: 8 });
					this.upload.onprogress?.({ lengthComputable: true, loaded: 8, total: 8 });
					this.status = 200;
					this.onload?.();
				});
			}
			abort() { this.request.aborted = true; this.onabort?.(); }
		}
		Object.assign(globalThis, { XMLHttpRequest: FakeXhr });
		serve([FILES_TABLE], { file: { id: 'f-put', key: 'k-put' }, deduplicated: false, uploadUrl: 'https://s3.test/put', uploadHeaders: { 'x-amz-acl': 'private' } });
		const field = createFileField({ filesType: 'OrgFile' }, { appEndpoint: 'http://api-progress.test/graphql', storageEndpoint: '', defaultOwner: () => null });
		const file = new File(['12345678'], 'a.pdf', { type: 'application/pdf' });

		const progress: number[] = [];
		const uploaded = await field.upload!(file, { values: {}, record: null, signal: context.signal, onProgress: (fraction: number) => progress.push(fraction) });
		assert.deepEqual(uploaded, { id: 'f-put', key: 'k-put' });
		assert.deepEqual(progress, [0.25, 1]);
		assert.deepEqual(sent[0]?.headers, { 'x-amz-acl': 'private' });

		stall = true;
		const controller = new AbortController();
		const pending = field.upload!(file, { values: {}, record: null, signal: controller.signal, onProgress() {} });
		while (sent.length < 2) await new Promise((resolve) => setTimeout(resolve, 1));
		controller.abort();
		await assert.rejects(pending);
		assert.equal(sent.at(-1)?.aborted, true);
		delete (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest;
	});

	it("uploads into the app's active owner when the files table needs one and the record names none", async () => {
		const ownedTable = { ...FILES_TABLE, storage: { ...FILES_TABLE.storage, upload: { ...FILES_TABLE.storage.upload, requiresOwnerId: true } } };
		const requests = serve([ownedTable]);
		const field = createFileField({ filesType: 'OrgFile' }, { appEndpoint: 'http://api-owner.test/graphql', storageEndpoint: '', defaultOwner: () => 'org-1' });

		const uploaded = await field.upload!(new File(['x'], 'a.txt', { type: 'text/plain' }), { values: {}, record: null, signal: context.signal });

		assert.deepEqual(uploaded, { id: 'f-new', key: 'k-new' });
		const ticket = requests.find((request) => request.query.includes('ResourceUpload'));
		assert.equal((ticket?.variables.input as { ownerId?: string }).ownerId, 'org-1');
	});
});
