// Typed storage reads for chat attachments, using @constructive-io/sdk's
// generated storage models. No hand-written GraphQL documents live here: the
// SDK builds each query from the model's select/filter arguments and runs it
// through the signed-in session adapter.

import { storage } from '@constructive-io/sdk';

import { sessionAdapter } from '../graphql/request.ts';
import {
	loadAttachmentContexts,
	type AttachmentContext,
	type AttachmentStorageQuery,
	type AttachmentStorageRows,
	type StoredArtifact,
	type StoredChunk,
} from './attachments.ts';

const ARTIFACT_SELECT = {
	id: true,
	kind: true,
	name: true,
	status: true,
	content: true,
	error: true,
} as const;

const CHUNK_SELECT = {
	id: true,
	chunkIndex: true,
	artifactId: true,
	content: true,
} as const;

type Connection<T> = { nodes?: T[] | null } | null | undefined;

async function loadRows(
	loadArtifacts: () => Promise<Connection<StoredArtifact>>,
	loadChunks: () => Promise<Connection<StoredChunk>>,
): Promise<AttachmentStorageRows> {
	const [artifacts, chunks] = await Promise.allSettled([loadArtifacts(), loadChunks()]);
	if (artifacts.status === 'rejected' && chunks.status === 'rejected') {
		throw artifacts.reason;
	}
	return {
		artifacts:
			artifacts.status === 'fulfilled' ? [...(artifacts.value?.nodes ?? [])] : [],
		chunks: chunks.status === 'fulfilled' ? [...(chunks.value?.nodes ?? [])] : [],
	};
}

/** A typed storage query over the generated storage SDK for one endpoint. */
export function createStorageAttachmentQuery(storageEndpoint: string): AttachmentStorageQuery {
	const client = storage.createClient({
		adapter: sessionAdapter(() => storageEndpoint),
	});
	return {
		async listTenant(fileId) {
			return loadRows(
				async () =>
					(
						await client.filesArtifact
							.findMany({
								where: { filesId: { equalTo: fileId } },
								select: ARTIFACT_SELECT,
								orderBy: ['ID_ASC'],
								first: 50,
							})
							.execute()
					).data?.filesArtifacts,
				async () =>
					(
						await client.filesChunk
							.findMany({
								where: { filesId: { equalTo: fileId } },
								select: CHUNK_SELECT,
								orderBy: ['CHUNK_INDEX_ASC', 'ID_ASC'],
								first: 200,
							})
							.execute()
					).data?.filesChunks,
			);
		},
		async listPlatform(fileId) {
			return loadRows(
				async () =>
					(
						await client.platformFilesArtifact
							.findMany({
								where: { platformFilesId: { equalTo: fileId } },
								select: ARTIFACT_SELECT,
								orderBy: ['ID_ASC'],
								first: 50,
							})
							.execute()
					).data?.platformFilesArtifacts,
				async () =>
					(
						await client.platformFilesChunk
							.findMany({
								where: { platformFilesId: { equalTo: fileId } },
								select: CHUNK_SELECT,
								orderBy: ['CHUNK_INDEX_ASC', 'ID_ASC'],
								first: 200,
							})
							.execute()
					).data?.platformFilesChunks,
			);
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
