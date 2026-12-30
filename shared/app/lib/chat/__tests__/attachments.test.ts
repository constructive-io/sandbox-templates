import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
	attachmentStatusLabel,
	buildRagPrompt,
	classifyAttachmentTables,
	contextForAttachment,
	createChatAttachment,
	formatAttachmentContext,
	isTextLikeMime,
	loadAttachmentContexts,
	readLocalAttachmentText,
	readyAttachments,
	resolveAttachmentSources,
} from '../attachments.ts';

const file = { name: 'report.pdf', type: 'application/pdf', size: 2048 };

test('attachment state helpers label pending/ready/failed and only send ready files', () => {
	const attachment = createChatAttachment(file as File);
	assert.equal(attachment.status, 'pending');
	assert.equal(attachment.name, 'report.pdf');
	assert.equal(attachment.mimeType, 'application/pdf');
	assert.equal(attachmentStatusLabel('pending'), 'Uploading…');
	assert.equal(attachmentStatusLabel('ready'), 'Ready');
	assert.equal(attachmentStatusLabel('failed'), 'Failed');
	assert.deepEqual(
		readyAttachments([
			{ ...attachment, status: 'pending' },
			{ ...attachment, id: 'a2', status: 'ready', fileId: 'file-1' },
			{ ...attachment, id: 'a3', status: 'failed' },
		]).map((item) => item.id),
		['a2'],
	);
});

test('formatAttachmentContext labels artifacts and chunks with artifact ids', () => {
	const formatted = formatAttachmentContext(
		{ fileId: 'file-1', name: 'report.pdf', mimeType: 'application/pdf' },
		[
			{
				id: 'artifact-1',
				kind: 'text',
				name: '',
				status: 'READY',
				content: 'Revenue grew 42 percent.',
			},
		],
		[{ id: 'chunk-1', chunkIndex: 0, artifactId: 'artifact-1', content: 'Revenue grew 42 percent.' }],
	);
	assert.equal(formatted.source, 'artifacts');
	assert.equal(formatted.artifactId, 'artifact-1');
	assert.match(formatted.text, /\[Extracted artifact: text, artifactId=artifact-1\]/);
	assert.doesNotMatch(formatted.text, /\[Chunk #0/);

	const pending = formatAttachmentContext({ fileId: 'file-2', name: 'scan.pdf', mimeType: 'application/pdf' }, [], []);
	assert.equal(pending.source, 'none');
	assert.match(pending.note ?? '', /No extracted text is ready/);
});

test('formatAttachmentContext truncates bounded context', () => {
	const formatted = formatAttachmentContext(
		{ fileId: 'file-1', name: 'long.txt', mimeType: 'text/plain' },
		[{ id: 'a1', kind: 'text', status: 'READY', content: 'x'.repeat(2000) }],
		[],
		{ maxChars: 1000 },
	);
	assert.equal(formatted.text.length < 1100, true);
	assert.match(formatted.text, /\.\.\.\[truncated\]/);
});

test('TOML and SQL MIME types are text-like and card-only artifacts fall back to local text', () => {
	assert.equal(isTextLikeMime('application/toml'), true);
	assert.equal(isTextLikeMime('application/sql'), true);
	assert.equal(isTextLikeMime('application/x-sql'), true);

	const attachment = {
		...createChatAttachment({ name: 'settings.toml', type: 'application/toml', size: 24 } as File),
		status: 'ready' as const,
		fileId: 'file-toml',
		localText: 'secret = "MATRIX-TOML-1006"',
	};
	const stored = formatAttachmentContext(
		{ fileId: 'file-toml', name: 'settings.toml', mimeType: 'application/toml' },
		[
			{
				id: 'card-1',
				kind: 'card',
				status: 'READY',
				content: 'settings.toml\nText (TOML, application/toml)\n24 bytes',
			},
			{ id: 'text-1', kind: 'text', status: 'FAILED', content: null },
		],
		[{ id: 'chunk-card', chunkIndex: 0, artifactId: 'card-1', content: 'settings.toml\nText (TOML)' }],
	);
	const context = contextForAttachment(attachment, stored);
	assert.equal(context.source, 'local');
	assert.match(context.text ?? '', /MATRIX-TOML-1006/);
	assert.doesNotMatch(context.text ?? '', /Text \(TOML/);
});

test('isTextLikeMime compares application types as whole names, with or without parameters', () => {
	for (const mimeType of [
		'text/csv',
		'application/json',
		'application/json; charset=utf-8',
		'application/json5',
		'application/xml-dtd',
		'application/toml',
		'application/sql',
		'application/SQL;charset=utf-8',
		'application/x-sql',
	]) {
		assert.equal(isTextLikeMime(mimeType), true, mimeType);
	}
	for (const mimeType of ['application/x-sqlite3', 'application/sqlfoo', 'application/tomlfoo', 'application/pdf']) {
		assert.equal(isTextLikeMime(mimeType), false, mimeType);
	}
});

test('readLocalAttachmentText reads a SQL script but not a SQLite database', async () => {
	const script = new File(['SELECT 1;'], 'query.sql', { type: 'application/x-sql' });
	assert.equal(await readLocalAttachmentText(script), 'SELECT 1;');
	const database = new File(['SQLite format 3\0'], 'data.sqlite', { type: 'application/x-sqlite3' });
	assert.equal(await readLocalAttachmentText(database), undefined);
});

test('buildRagPrompt prepends attachment metadata and extracted context before the question', () => {
	const attachment = {
		...createChatAttachment(file as File),
		status: 'ready' as const,
		fileId: 'file-1',
		key: 'originals/file-1',
	};
	const failed = {
		...createChatAttachment({ name: 'bad.txt', type: 'text/plain', size: 1 } as File),
		id: 'att-failed',
		status: 'failed' as const,
		error: 'upload failed',
		localText: 'failed local text must not be included',
	};
	const built = buildRagPrompt('What grew?', [attachment, failed], [
		{
			fileId: 'file-1',
			name: 'report.pdf',
			mimeType: 'application/pdf',
			text: 'Revenue grew 42 percent.',
			source: 'artifacts',
			artifactId: 'artifact-1',
		},
	]);
	assert.match(
		built.prompt,
		/^\[Attached file: report\.pdf \(application\/pdf, fileId: file-1\)\]/,
	);
	assert.match(built.prompt, /source: extracted artifacts and chunks, artifactId: artifact-1/);
	assert.match(built.prompt, /Revenue grew 42 percent\./);
	assert.match(built.prompt, /Question: What grew\?$/);
	assert.match(built.prompt, /Attachment not included: bad\.txt failed to upload/);
	assert.doesNotMatch(built.prompt, /failed local text must not be included/);
	assert.match(built.systemPrompt ?? '', /attached file context/i);
	assert.deepEqual(built.attachmentSources, [
		{ name: 'report.pdf', fileId: 'file-1', artifactId: 'artifact-1', hasContext: true },
	]);
});

test('contextForAttachment prefers extracted text, else bounded local text, else a note', () => {
	const local = contextForAttachment(
		{
			...createChatAttachment({ name: 'notes.txt', type: 'text/plain', size: 5 } as File),
			status: 'failed',
			localText: 'local text',
		},
		undefined,
	);
	assert.equal(local.source, 'local');
	assert.equal(local.text, 'local text');

	const none = contextForAttachment(
		{ ...createChatAttachment(file as File), status: 'ready', fileId: 'file-x' },
		{ text: '', source: 'none', note: 'No extracted text is ready' },
	);
	assert.equal(none.source, 'none');
	assert.match(none.note ?? '', /No extracted text is ready/);

	const metadataOnly = buildRagPrompt(
		'What is in it?',
		[{ ...createChatAttachment(file as File), status: 'ready', fileId: 'file-x' }],
		[{ ...none, name: 'report.pdf', mimeType: 'application/pdf' }],
	);
	assert.equal(metadataOnly.attachmentSources[0]?.hasContext, false);
	assert.match(metadataOnly.prompt, /No extracted text is ready/);
});

test('buildRagPrompt keeps the total attachment context within the shared budget', () => {
	const attachments = ['a.pdf', 'b.pdf'].map((name, index) => ({
		...createChatAttachment({ name, type: 'application/pdf', size: 1 } as File),
		id: `att-${index}`,
		status: 'ready' as const,
		fileId: `file-${index}`,
	}));
	const contexts = attachments.map((attachment, index) => ({
		fileId: attachment.fileId,
		name: attachment.name,
		mimeType: attachment.mimeType,
		text: `${String.fromCharCode(65 + index)}`.repeat(30_000),
		source: 'chunks' as const,
	}));
	const built = buildRagPrompt('Compare them', attachments, contexts);
	const body = built.prompt.split('\n\n').slice(1, -1).join('\n\n');
	const markers = built.prompt.match(/\[truncated\]/g) ?? [];
	assert.equal(markers.length, 2);
	assert.ok(body.length <= 40_000 + 2_000);
});

test('resolveAttachmentSources marks attachments unused when ragQuery returns no sources or short-circuits', () => {
	const sources = [
		{ name: 'report.pdf', fileId: 'file-1', hasContext: true },
		{ name: 'scan.pdf', fileId: 'file-2', hasContext: false },
	];
	const withSources = resolveAttachmentSources(sources, {
		answer: 'Grounded answer',
		sources: [{ content: 'Revenue grew', artifactId: 'artifact-1' }],
	});
	assert.deepEqual(
		withSources.map((item) => item.used),
		[true, false],
	);
	const noSources = resolveAttachmentSources(sources, {
		answer: 'No relevant context found for your query. Try rephrasing.',
		sources: [],
	});
	assert.deepEqual(
		noSources.map((item) => item.used),
		[false, false],
	);
	const emptySources = resolveAttachmentSources(sources, { answer: 'Model answer', sources: [] });
	assert.deepEqual(
		emptySources.map((item) => item.used),
		[false, false],
	);
});

test('classifyAttachmentTables maps dynamic *FilesArtifact / *FilesChunk table names and FK fields', () => {
	const refs = classifyAttachmentTables([
		{
			name: 'DataRoomFilesArtifact',
			query: { all: 'dataRoomFilesArtifacts' },
			fields: [{ name: 'id' }, { name: 'dataRoomFilesId' }, { name: 'content' }],
		},
		{
			name: 'DataRoomFilesChunk',
			query: { all: 'dataRoomFilesChunks' },
			fields: [{ name: 'id' }, { name: 'dataRoomFilesId' }, { name: 'chunkIndex' }],
		},
		{
			name: 'PlatformFilesArtifact',
			query: { all: 'platformFilesArtifacts' },
			fields: [{ name: 'platformFilesId' }],
		},
		{
			name: 'SomethingElse',
			query: { all: 'somethingElse' },
			fields: [{ name: 'id' }],
		},
	]);
	assert.deepEqual(refs, [
		{
			tableName: 'DataRoomFilesArtifact',
			queryAll: 'dataRoomFilesArtifacts',
			fkField: 'dataRoomFilesId',
			kind: 'artifact',
			platform: false,
		},
		{
			tableName: 'DataRoomFilesChunk',
			queryAll: 'dataRoomFilesChunks',
			fkField: 'dataRoomFilesId',
			kind: 'chunk',
			platform: false,
		},
		{
			tableName: 'PlatformFilesArtifact',
			queryAll: 'platformFilesArtifacts',
			fkField: 'platformFilesId',
			kind: 'artifact',
			platform: true,
		},
	]);
});

test('loadAttachmentContexts reads tenant artifacts/chunks through typed storage queries', async () => {
	let tenantCalls = 0;
	let platformCalls = 0;
	const contexts = await loadAttachmentContexts({
		fileIds: ['file-1'],
		query: {
			async listTenant(fileId) {
				tenantCalls += 1;
				assert.equal(fileId, 'file-1');
				return {
					artifacts: [
						{
							id: 'artifact-1',
							kind: 'text',
							name: '',
							status: 'READY',
							content: 'Extracted body',
						},
					],
					chunks: [
						{ id: 'chunk-1', chunkIndex: 0, artifactId: 'artifact-1', content: 'Extracted body' },
					],
				};
			},
			async listPlatform() {
				platformCalls += 1;
				return { artifacts: [], chunks: [] };
			},
		},
	});
	const context = contexts.get('file-1');
	assert.equal(context?.source, 'artifacts');
	assert.equal(context?.artifactId, 'artifact-1');
	assert.match(context?.text ?? '', /Extracted body/);
	assert.equal(tenantCalls, 1);
	assert.equal(platformCalls, 0);
});

test('loadAttachmentContexts falls back independently to platform rows when tenant fails', async () => {
	let platformCalls = 0;
	const contexts = await loadAttachmentContexts({
		fileIds: ['file-p'],
		query: {
			async listTenant() {
				throw new Error('tenant table unavailable');
			},
			async listPlatform(fileId) {
				platformCalls += 1;
				assert.equal(fileId, 'file-p');
				return {
					artifacts: [
						{ id: 'p-artifact', kind: 'text', status: 'READY', content: 'Platform body' },
					],
					chunks: [],
				};
			},
		},
	});
	assert.equal(contexts.get('file-p')?.source, 'artifacts');
	assert.match(contexts.get('file-p')?.text ?? '', /Platform body/);
	assert.equal(platformCalls, 1);

	const none = await loadAttachmentContexts({
		fileIds: ['file-z'],
		query: {
			async listTenant() {
				throw new Error('missing');
			},
			async listPlatform() {
				throw new Error('missing');
			},
		},
	});
	assert.equal(none.get('file-z')?.source, 'none');
	assert.match(none.get('file-z')?.note ?? '', /No extracted artifacts or chunks/);
	assert.match(none.get('file-z')?.note ?? '', /Some extracted-text queries failed.*missing/);

	const withNote = await loadAttachmentContexts({
		fileIds: ['file-n'],
		query: {
			async listTenant() {
				return {
					artifacts: [{ id: 'a1', kind: 'text', status: 'READY', content: 'Body' }],
					chunks: [],
					errors: ['DataRoomFilesChunk: permission denied'],
					truncated: true,
				};
			},
			async listPlatform() {
				return { artifacts: [], chunks: [] };
			},
		},
	});
	assert.match(withNote.get('file-n')?.note ?? '', /permission denied/);
	assert.match(withNote.get('file-n')?.note ?? '', /truncated at the table row limit/);
});
